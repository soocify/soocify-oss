import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Organization } from '../organizations/entities/organization.entity';
import { AnalyticsService } from '../analytics/analytics.service';
import { MailService } from '../mail/mail.service';
import { NotificationEmailService } from './notification-email.service';

type Period = 'weekly' | 'monthly';

/**
 * Weekly and monthly performance summaries.
 *
 * Numbers come from the same aggregation the analytics page uses, so a report
 * and the dashboard can never disagree. Recipients are gated by the per-user
 * notification preferences (`weeklyReport` / `monthlyReport`).
 */
@Injectable()
export class PerformanceReportService {
  private readonly logger = new Logger(PerformanceReportService.name);

  constructor(
    @InjectRepository(Organization)
    private readonly organizationRepository: Repository<Organization>,
    private readonly analyticsService: AnalyticsService,
    private readonly mailService: MailService,
    private readonly notificationEmailService: NotificationEmailService,
  ) {}

  /** Mondays at 08:00 — the week just gone. */
  @Cron('0 8 * * 1')
  async sendWeeklyReports(): Promise<void> {
    await this.sendReports('weekly');
  }

  /** 1st of the month at 08:00 — the month just gone. */
  @Cron('0 8 1 * *')
  async sendMonthlyReports(): Promise<void> {
    await this.sendReports('monthly');
  }

  /** The window a report covers, ending at midnight today. */
  private periodRange(period: Period): { startDate: Date; endDate: Date } {
    const endDate = new Date();
    endDate.setHours(0, 0, 0, 0);

    const startDate = new Date(endDate);
    if (period === 'weekly') {
      startDate.setDate(startDate.getDate() - 7);
    } else {
      startDate.setMonth(startDate.getMonth() - 1);
    }
    return { startDate, endDate };
  }

  async sendReports(period: Period): Promise<void> {
    const preferenceKey = period === 'weekly' ? 'weeklyReport' : 'monthlyReport';
    const { startDate, endDate } = this.periodRange(period);

    let organizations: Organization[];
    try {
      organizations = await this.organizationRepository.find({ where: { isActive: true } });
    } catch (err: any) {
      this.logger.error(`[${period} report] Could not list organizations: ${err.message}`);
      return;
    }

    this.logger.log(`[${period} report] Building for ${organizations.length} organization(s)`);

    for (const organization of organizations) {
      try {
        const recipients = await this.notificationEmailService.recipientsFor(
          organization.id,
          preferenceKey,
        );
        // Do the analytics work only when somebody is going to read it.
        if (!recipients.length) continue;

        await this.sendFor(organization, period, startDate, endDate, recipients);
      } catch (err: any) {
        this.logger.error(
          `[${period} report] Failed for organization ${organization.id}: ${err.message}`,
        );
      }
    }
  }

  private async sendFor(
    organization: Organization,
    period: Period,
    startDate: Date,
    endDate: Date,
    recipients: string[],
  ): Promise<void> {
    const { summary, posts, totalPosts } = await this.analyticsService.getAnalytics(
      organization.id,
      { startDate, endDate } as any,
    );

    // Engagement per platform, summed across every post that reached it.
    const byPlatform = new Map<string, { name: string; posts: number; engagement: number }>();
    for (const post of posts as any[]) {
      for (const platform of post.platforms || []) {
        const name = platform.platform;
        if (!name) continue;
        const entry = byPlatform.get(name) || { name, posts: 0, engagement: 0 };
        entry.posts += 1;
        entry.engagement += platform.analytics?.engagement || 0;
        byPlatform.set(name, entry);
      }
    }

    const topPosts = (posts as any[])
      .slice()
      .sort((a, b) => (b.analytics?.engagement || 0) - (a.analytics?.engagement || 0))
      .slice(0, 3)
      .map((post) => ({
        label: post.title || (post.content || '').slice(0, 60) || 'Untitled post',
        impressions: (post.analytics?.impressions || 0).toLocaleString(),
        engagement: (post.analytics?.engagement || 0).toLocaleString(),
      }));

    const format = (value?: number) => (value || 0).toLocaleString();
    const rangeLabel = `${startDate.toDateString()} – ${endDate.toDateString()}`;
    const heading = period === 'weekly' ? 'Your weekly performance report' : 'Your monthly performance report';

    await this.mailService.sendTemplate({
      to: recipients,
      subject: `${heading} — ${organization.name}`,
      template: 'performance-report',
      data: {
        heading,
        preheader: `${totalPosts} post${totalPosts === 1 ? '' : 's'} · ${format(summary.engagement)} engagement`,
        accent: '#1976d2',
        orgName: organization.name,
        periodLabel: period === 'weekly' ? 'this week' : 'this month',
        rangeLabel,
        totalPosts,
        stats: {
          impressions: format(summary.impressions),
          reach: format(summary.reach),
          engagement: format(summary.engagement),
          likes: format(summary.likes),
          comments: format(summary.comments),
          shares: format(summary.shares),
          videoViews: summary.videoViews ? format(summary.videoViews) : null,
        },
        platforms: Array.from(byPlatform.values()).sort((a, b) => b.engagement - a.engagement),
        topPosts,
        dashboardUrl: `${process.env.FRONTEND_URL || ''}/analytics`,
        footerNote:
          period === 'weekly'
            ? 'You receive this because weekly reports are on in your notification settings.'
            : 'You receive this because monthly reports are on in your notification settings.',
      },
    });

    this.logger.log(
      `[${period} report] Sent to ${recipients.length} recipient(s) for ${organization.name}`,
    );
  }
}
