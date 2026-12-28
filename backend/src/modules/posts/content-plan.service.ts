import { Injectable, Logger, NotFoundException, ForbiddenException, BadRequestException } from '@nestjs/common';
import { UserRole } from '../../common/enums';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, Between, LessThanOrEqual } from 'typeorm';
import { ContentPlan } from './entities/content-plan.entity';
import { Post } from './entities/post.entity';
import { PostSchedule } from './entities/post-schedule.entity';
import { PostStatus, ScheduleFrequency } from '../../common/enums';

@Injectable()
export class ContentPlanService {
  private readonly logger = new Logger(ContentPlanService.name);

  constructor(
    @InjectRepository(ContentPlan)
    private contentPlanRepository: Repository<ContentPlan>,
    @InjectRepository(Post)
    private postRepository: Repository<Post>,
    @InjectRepository(PostSchedule)
    private postScheduleRepository: Repository<PostSchedule>,
  ) {}

  /**
   * Get all content plans within a date range
   */
  async getContentPlans(
    organizationId: string,
    startDate?: Date,
    endDate?: Date,
    clientId?: string,
    isFulfilled?: boolean,
  ) {
    this.logger.log(`[Get Content Plans] Fetching for org: ${organizationId}`);

    const queryBuilder = this.contentPlanRepository
      .createQueryBuilder('plan')
      .leftJoinAndSelect('plan.client', 'client')
      .leftJoinAndSelect('plan.createdBy', 'createdBy')
      .leftJoinAndSelect('plan.fulfilledByPost', 'post')
      .where('plan.organizationId = :organizationId', { organizationId });

    // Filter by date range if provided
    if (startDate && endDate) {
      queryBuilder.andWhere('plan.plannedDate BETWEEN :startDate AND :endDate', {
        startDate,
        endDate,
      });
    }

    // Filter by client if provided
    if (clientId) {
      queryBuilder.andWhere('plan.clientId = :clientId', { clientId });
    }

    // Filter by fulfillment status if provided
    if (isFulfilled !== undefined) {
      queryBuilder.andWhere('plan.isFulfilled = :isFulfilled', { isFulfilled });
    }

    queryBuilder.orderBy('plan.plannedDate', 'ASC');

    const plans = await queryBuilder.getMany();

    this.logger.log(`[Get Content Plans] Found ${plans.length} plans`);
    return plans;
  }

  /**
   * Get content plans for a specific client
   */
  async getContentPlansByClient(
    organizationId: string,
    clientId: string,
    startDate?: Date,
    endDate?: Date,
  ) {
    this.logger.log(`[Get Client Plans] Client: ${clientId}, Org: ${organizationId}`);
    return this.getContentPlans(organizationId, startDate, endDate, clientId);
  }

  /**
   * Create a content plan
   */
  async createContentPlan(
    organizationId: string,
    userId: string,
    data: {
      plannedDate: string | Date;
      clientId?: string;
      title?: string;
      description?: string;
      platforms?: string[];
      timezone?: string;
      frequency?: string;
      frequencyDetails?: Record<string, any>;
      endDate?: string | Date;
    },
  ) {
    this.logger.log(`[Create Content Plan] Creating for org: ${organizationId}`);

    const plan = this.contentPlanRepository.create({
      organizationId,
      clientId: data.clientId,
      createdById: userId,
      plannedDate: new Date(data.plannedDate),
      title: data.title,
      description: data.description,
      platforms: data.platforms || [],
      timezone: data.timezone || 'UTC',
      frequency: data.frequency as any || 'once',
      frequencyDetails: data.frequencyDetails || {},
      endDate: data.endDate ? new Date(data.endDate) : undefined,
      isFulfilled: false,
      isActive: true,
    });

    const savedPlan = await this.contentPlanRepository.save(plan);

    this.logger.log(`[Create Content Plan] Created plan ${savedPlan.id} with frequency: ${savedPlan.frequency}`);

    return this.contentPlanRepository.findOne({
      where: { id: savedPlan.id },
      relations: ['client', 'createdBy'],
    });
  }

  /**
   * Update a content plan
   */
  async updateContentPlan(
    planId: string,
    organizationId: string,
    data: Partial<{
      plannedDate: string | Date;
      title: string;
      description: string;
      platforms: string[];
      timezone: string;
      clientId: string;
      frequency: ScheduleFrequency;
      frequencyDetails: Record<string, any>;
      endDate?: string | Date;
    }>,
  ) {
    this.logger.log(`[Update Content Plan] Plan: ${planId}`);

    const plan = await this.contentPlanRepository.findOne({
      where: { id: planId, organizationId },
    });

    if (!plan) {
      throw new NotFoundException('Content plan not found');
    }

    // A plan with a post under it is a record of what that post was for. Editing it
    // would either leave the two disagreeing or quietly move a post someone else may be
    // relying on, so it is view-only from then on.
    if (plan.isFulfilled || plan.fulfilledByPostId) {
      throw new BadRequestException('This plan already has a post, so it can no longer be edited.');
    }

    const previousDate = plan.plannedDate;

    // Update fields
    if (data.plannedDate !== undefined) plan.plannedDate = new Date(data.plannedDate);
    if (data.title !== undefined) plan.title = data.title;
    if (data.description !== undefined) plan.description = data.description;
    if (data.platforms !== undefined) plan.platforms = data.platforms;
    if (data.timezone !== undefined) plan.timezone = data.timezone;
    if (data.clientId !== undefined) plan.clientId = (data.clientId || null) as any;
    if (data.frequency !== undefined) plan.frequency = data.frequency;
    if (data.frequencyDetails !== undefined) plan.frequencyDetails = data.frequencyDetails || {};
    if (data.endDate !== undefined) plan.endDate = data.endDate ? new Date(data.endDate) : null;

    // A plan that is no longer recurring must not keep the day/date selections
    // of the frequency it used to have — they would resurface if it were set
    // back to weekly later, and the calendar reads them regardless of frequency.
    if (plan.frequency === ScheduleFrequency.ONCE) {
      plan.frequencyDetails = {};
      plan.endDate = null;
    }

    await this.contentPlanRepository.save(plan);

    if (
      plan.fulfilledByPostId &&
      new Date(plan.plannedDate).getTime() !== new Date(previousDate).getTime()
    ) {
      await this.moveFulfillingPost(plan.fulfilledByPostId, organizationId, plan.plannedDate);
    }

    this.logger.log(`[Update Content Plan] Updated plan ${planId}`);

    return this.contentPlanRepository.findOne({
      where: { id: planId, organizationId },
      relations: ['client', 'createdBy', 'fulfilledByPost'],
    });
  }

  /**
   * A filled plan and its post share one time: moving the plan moves the post, as
   * long as the post has not gone out yet. Otherwise the calendar would show the
   * plan at one time while the post still published at the old one.
   */
  private async moveFulfillingPost(postId: string, organizationId: string, when: Date) {
    const post = await this.postRepository.findOne({
      where: { id: postId, organizationId },
      relations: ['schedules'],
    });
    const schedule = post?.schedules?.[0];
    const alreadyOut = [
      PostStatus.PUBLISHED,
      PostStatus.PARTIALLY_PUBLISHED,
      PostStatus.ARCHIVED,
    ].includes(post?.status as PostStatus);
    if (!post || !schedule || alreadyOut) return;

    schedule.scheduledFor = when;
    schedule.nextRunAt = when;
    // A new time is a new run; see PostsService.updateScheduledPost.
    schedule.lastRunAt = null as any;
    await this.postScheduleRepository.save(schedule);
    this.logger.log(`[Update Content Plan] Moved post ${postId} to ${when.toISOString()}`);
  }

  /**
   * Mark a content plan as fulfilled by a post
   */
  async fulfillContentPlan(
    planId: string,
    organizationId: string,
    postId: string,
  ) {
    this.logger.log(`[Fulfill Content Plan] Plan: ${planId}, Post: ${postId}`);

    const plan = await this.contentPlanRepository.findOne({
      where: { id: planId, organizationId },
    });

    if (!plan) {
      throw new NotFoundException('Content plan not found');
    }

    const post = await this.postRepository.findOne({
      where: { id: postId, organizationId },
      select: ['id'],
    });
    if (!post) {
      throw new NotFoundException('Post not found');
    }

    plan.isFulfilled = true;
    plan.fulfilledByPostId = postId;
    plan.fulfilledAt = new Date();

    await this.contentPlanRepository.save(plan);

    this.logger.log(`[Fulfill Content Plan] Plan ${planId} fulfilled by post ${postId}`);

    return this.contentPlanRepository.findOne({
      where: { id: planId, organizationId },
      relations: ['client', 'createdBy', 'fulfilledByPost'],
    });
  }

  /**
   * Delete a content plan
   */
  async deleteContentPlan(
    planId: string,
    organizationId: string,
    actor?: { id: string; role: UserRole },
  ) {
    this.logger.log(`[Delete Content Plan] Plan: ${planId}`);

    const plan = await this.contentPlanRepository.findOne({
      where: { id: planId, organizationId },
    });

    if (!plan) {
      throw new NotFoundException('Content plan not found');
    }

    // A Content Creator edits anyone's plans but deletes only their own.
    if (actor?.role === UserRole.CONTENT_CREATOR && plan.createdById !== actor.id) {
      throw new ForbiddenException('You can only delete planned content you created.');
    }

    await this.contentPlanRepository.delete(planId);

    this.logger.log(`[Delete Content Plan] Deleted plan ${planId}`);

    return { success: true, message: 'Content plan deleted successfully' };
  }

  /**
   * Is there already content for this occurrence?
   *
   * A plan is a goal — "post something funny at 5:30" — not a slot that one particular
   * post fills. The `isFulfilled` flag on the row can only answer this once, which is
   * useless for a plan due six times a week: the first post posted would silence every
   * reminder after it, and skipping the flag entirely means nagging somebody who has
   * already done the thing.
   *
   * So the question is asked of the posts instead: is anything scheduled or published
   * near this occurrence? Half the distance to the neighbouring occurrences, capped at
   * twelve hours, so a daily plan looks at its own day and no further.
   */
  async hasContentForOccurrence(
    organizationId: string,
    occurrence: Date,
    /** The channels the plan is about. Content on other channels does not count. */
    platforms: string[] = [],
    windowHours = 12,
  ): Promise<boolean> {
    const half = Math.min(windowHours, 12) * 60 * 60 * 1000;
    const from = new Date(occurrence.getTime() - half);
    const to = new Date(occurrence.getTime() + half);

    // Narrowed to the plan's own channels where it names any. A plan about TikTok is
    // not satisfied by a LinkedIn post that happened to go out the same afternoon,
    // and without this the check is little more than "did anything happen today".
    const wanted = platforms.filter(Boolean).map((platform) => platform.toLowerCase());

    const found = await this.contentPlanRepository.manager.query(
      `
      SELECT 1
      FROM posts p
      LEFT JOIN post_schedules s ON s.post_id = p.id AND s.is_active = true
      LEFT JOIN post_platforms pp ON pp.post_id = p.id
      LEFT JOIN social_accounts sa ON sa.id = pp.social_account_id
      WHERE p.organization_id = $1
        -- A draft is an intention, not content. Counting it would let an empty
        -- draft silence the reminder that exists to get the post written.
        AND p.status <> 'draft'
        AND (
          (s.scheduled_for BETWEEN $2 AND $3)
          OR (pp.published_at BETWEEN $2 AND $3)
          OR (p.last_published_at BETWEEN $2 AND $3)
        )
        -- sa.platform is an enum; compared as text so the parameter can stay a plain array.
        AND ($4::text[] IS NULL OR cardinality($4::text[]) = 0 OR sa.platform::text = ANY($4::text[]))
      LIMIT 1
      `,
      [organizationId, from.toISOString(), to.toISOString(), wanted],
    );

    return found.length > 0;
  }

  /**
   * Get unfulfilled plans that need reminders
   * Used by the cron job to send reminder emails
   */
  async getUnfulfilledPlansNeedingReminders() {
    const now = new Date();
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(23, 59, 59, 999);

    const plans = await this.contentPlanRepository
      .createQueryBuilder('plan')
      .leftJoinAndSelect('plan.client', 'client')
      .leftJoinAndSelect('plan.createdBy', 'createdBy')
      .where('plan.isActive = :isActive', { isActive: true })
      // A repeating plan is due again whatever happened last time. Filtering on
      // isFulfilled alone silenced a whole series the first time one occurrence was
      // posted, which is the opposite of what a recurring plan is for.
      .andWhere('(plan.isFulfilled = false OR plan.frequency <> :once)', { once: 'once' })
      .andWhere('plan.plannedDate <= :tomorrow', { tomorrow })
      .getMany();

    return plans;
  }

  /**
   * Update reminder tracking fields
   */
  async updateReminderTracking(
    planId: string,
    type: '24hour' | '2hour',
  ) {
    const plan = await this.contentPlanRepository.findOne({
      where: { id: planId },
    });

    if (!plan) {
      return;
    }

    const now = new Date();

    if (type === '24hour') {
      plan.dayBeforeReminderSent = true;
      plan.dayBeforeReminderSentAt = now;
    } else if (type === '2hour') {
      const sentReminders = plan.twoHourRemindersSent || [];
      sentReminders.push(now);
      plan.twoHourRemindersSent = sentReminders;
    }

    plan.lastReminderSentAt = now;

    await this.contentPlanRepository.save(plan);
  }
}
