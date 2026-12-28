import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Cron, CronExpression } from '@nestjs/schedule';
import { ContentPlan } from './entities/content-plan.entity';
import { ContentPlanService } from './content-plan.service';
import { MailService } from '../mail/mail.service';
import { NotificationLogService } from '../notifications-log/notification-log.service';
import { NotificationType } from '../notifications-log/entities/notification-log.entity';
import { nextOccurrence } from './content-plan-occurrence';

@Injectable()
export class ContentPlanNotificationService {
  private readonly logger = new Logger(ContentPlanNotificationService.name);

  constructor(
    @InjectRepository(ContentPlan)
    private contentPlanRepository: Repository<ContentPlan>,
    private contentPlanService: ContentPlanService,
    private readonly mailService: MailService,
    private readonly notifications: NotificationLogService,
  ) {}

  /**
   * Cron job that runs every hour to check for unfulfilled plans
   * and send reminder emails
   */
  // Every half hour rather than hourly. A reminder meant to land two hours out can
  // only ever be as punctual as the sweep that sends it, and an hour of slack on a
  // two-hour warning is most of the warning.
  @Cron(CronExpression.EVERY_30_MINUTES)
  async checkAndSendReminders() {
    this.logger.log('[Cron] Checking for unfulfilled content plans needing reminders');

    try {
      const plans = await this.contentPlanService.getUnfulfilledPlansNeedingReminders();

      for (const plan of plans) {
        await this.processContentPlanReminders(plan);
      }

      this.logger.log(`[Cron] Processed ${plans.length} unfulfilled content plans`);
    } catch (error) {
      this.logger.error('[Cron] Error checking content plan reminders:', error);
    }
  }

  /**
   * Process reminders for a single content plan
   */
  private async processContentPlanReminders(plan: ContentPlan) {
    const now = new Date();

    // The next time this plan is actually due, not the day the series started. A
    // weekly plan keeps one row with its first date on it; measuring against that
    // meant every occurrence after the first went unreminded, because the arithmetic
    // said the plan was already in the past.
    const occurrence = nextOccurrence(plan, now);
    if (!occurrence) return;

    const recipient = plan.createdBy?.email;
    if (!recipient) {
      this.logger.warn(`Content plan ${plan.id} has no author email; nobody to remind`);
      return;
    }

    // Nothing to warn about if the work is already done. Checked per occurrence rather
    // than from the plan's fulfilled flag, which cannot distinguish tonight's post from
    // one made a fortnight ago on the same repeating plan.
    if (
      await this.contentPlanService.hasContentForOccurrence(
        plan.organizationId,
        occurrence,
        plan.platforms || [],
      )
    ) {
      return;
    }

    const hoursUntil = (occurrence.getTime() - now.getTime()) / (1000 * 60 * 60);

    // Windows rather than narrow bands, and each one guarded by the notification log
    // instead of a flag on the plan. That combination is what makes this safe to run
    // often: a send that failed is simply not recorded, so the next sweep tries again
    // while the window is still open, and one that succeeded is never repeated.
    if (hoursUntil > 0 && hoursUntil <= 24) {
      await this.send24HourReminder(plan, occurrence, recipient);
    }

    if (hoursUntil > 0 && hoursUntil <= 2) {
      await this.send2HourReminder(plan, occurrence, recipient, hoursUntil);
    }
  }

  /**
   * The day-before reminder.
   *
   * Idempotent through the notification log rather than a flag on the plan: a repeating
   * plan is one row due many times, and a flag can only remember that some occurrence
   * was once reminded about.
   */
  private async send24HourReminder(plan: ContentPlan, occurrence: Date, recipient: string) {
    const clientName = plan.client?.name || 'N/A';
    const plannedTime = occurrence.toLocaleString();

    const subject = `Reminder: ${plan.title || 'Content'} is planned for tomorrow - ${clientName}`;
    const body = await this.compileTemplate('content-plan-day-before', plan.organizationId, subject, {
      heading: 'Content planned for tomorrow',
      plan,
      client: plan.client,
      plannedTime,
      title: plan.title || 'Planned Content',
      description: plan.description,
      platforms: plan.platforms,
      actionUrl: `${process.env.FRONTEND_URL}/calendar`,
      actionText: 'Open calendar',
    });

    const sent = await this.notifications.send({
      to: recipient,
      subject,
      html: body,
      type: NotificationType.CONTENT_PLAN_DAY_BEFORE,
      organizationId: plan.organizationId,
      userId: plan.createdById,
      relatedType: 'content_plan',
      relatedId: plan.id,
      occurrenceAt: occurrence,
    });

    if (sent) {
      this.logger.log(`[24hr Reminder] Sent for plan ${plan.id} (${occurrence.toISOString()})`);
      // Kept in step for anything still reading the plan's own flags.
      await this.contentPlanService.updateReminderTracking(plan.id, '24hour');
    }
  }

  /**
   * The two-hour reminder — the one that says the goal is about to be missed.
   */
  private async send2HourReminder(
    plan: ContentPlan,
    occurrence: Date,
    recipient: string,
    hoursRemaining: number,
  ) {
    const clientName = plan.client?.name || 'N/A';
    const plannedTime = occurrence.toLocaleString();
    const hours = Math.max(1, Math.ceil(hoursRemaining));

    const subject = `Due in ${hours} hour${hours === 1 ? '' : 's'}: ${plan.title || 'Planned content'} - ${clientName}`;
    const body = await this.compileTemplate('content-plan-two-hour', plan.organizationId, subject, {
      heading: `Content due in ${hours} hour${hours === 1 ? '' : 's'}`,
      plan,
      client: plan.client,
      plannedTime,
      hoursRemaining: hours,
      title: plan.title || 'Planned Content',
      description: plan.description,
      platforms: plan.platforms,
      actionUrl: `${process.env.FRONTEND_URL}/calendar`,
      actionText: 'Create the post',
    });

    const sent = await this.notifications.send({
      to: recipient,
      subject,
      html: body,
      type: NotificationType.CONTENT_PLAN_TWO_HOUR,
      organizationId: plan.organizationId,
      userId: plan.createdById,
      relatedType: 'content_plan',
      relatedId: plan.id,
      occurrenceAt: occurrence,
    });

    if (sent) {
      this.logger.log(`[2hr Reminder] Sent for plan ${plan.id} (${occurrence.toISOString()})`);
      await this.contentPlanService.updateReminderTracking(plan.id, '2hour');
    }
  }

  /**
   * Compile a Pug template. Templates live centrally in src/templates and are
   * resolved (and cached) by MailService, so this no longer looks beside itself.
   */
  private compileTemplate(
    templateName: string,
    organizationId: string,
    subject: string,
    data: any,
  ): Promise<string> {
    // In the organization's branding, the same as every other email it receives.
    return this.mailService.renderBranded({ template: templateName, subject, organizationId, data });
  }

  /**
   * Send email (placeholder - integrate with actual email service)
   */
  private async sendEmail(to: string, subject: string, body: string) {
    await this.mailService.sendMail({ to, subject, html: body });
  }
}
