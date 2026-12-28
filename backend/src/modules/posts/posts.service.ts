import { parseInTimeZone } from '../../common/utils/zoned-time';
import { Injectable, Logger, OnModuleInit, NotFoundException, BadRequestException, ForbiddenException, ConflictException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, Between, In } from 'typeorm';
import { Post } from './entities/post.entity';
import { PostSchedule } from './entities/post-schedule.entity';
import { PostPlatform } from './entities/post-platform.entity';
import { PostStatus, PublishStatus, ScheduleFrequency, ContentType, UserRole } from '../../common/enums';
import { Organization } from '../organizations/entities/organization.entity';
import { resolveApprovalSettings } from '../organizations/organization-settings';
import { PermissionsService } from '../permissions/permissions.service';
import { PostPublisherService } from './services/post-publisher.service';
import { PublishGateService } from '../organizations/publish-gate.service';
import { SubscriptionLimitsService } from '../subscriptions/subscription-limits.service';
import { ContentCategoriesService } from '../content-categories/content-categories.service';
import { NotificationEmailService } from '../notifications/notification-email.service';
import { InAppNotificationsService } from '../notifications/in-app-notifications.service';

@Injectable()
export class PostsService implements OnModuleInit {
  private readonly logger = new Logger(PostsService.name);

  constructor(
    @InjectRepository(Post)
    private postRepository: Repository<Post>,
    @InjectRepository(PostSchedule)
    private postScheduleRepository: Repository<PostSchedule>,
    @InjectRepository(PostPlatform)
    private postPlatformRepository: Repository<PostPlatform>,
    @InjectRepository(Organization)
    private organizationRepository: Repository<Organization>,
    private readonly postPublisher: PostPublisherService,
    private readonly permissionsService: PermissionsService,
    private readonly publishGate: PublishGateService,
    private readonly subscriptionLimits: SubscriptionLimitsService,
    private readonly contentCategories: ContentCategoriesService,
    private readonly notificationEmail: NotificationEmailService,
    private readonly inApp: InAppNotificationsService,
  ) {}

  /** The workspace's timezone, which a time sent without one is read in. */
  private async workspaceTimezone(organizationId: string): Promise<string> {
    const organization = await this.organizationRepository.findOne({
      where: { id: organizationId },
      select: ['id', 'timezone'],
    });
    return organization?.timezone || 'UTC';
  }

  /**
   * Background publish jobs live in-process, so any channel still marked PUBLISHING
   * when the server boots was interrupted by a restart/crash. Flip those orphaned rows
   * back to FAILED and release their locks so users can immediately see and retry them.
   */
  async onModuleInit(): Promise<void> {
    try {
      const stale = await this.postPlatformRepository.find({
        where: { publishStatus: PublishStatus.PUBLISHING },
      });
      if (stale.length === 0) return;

      const postIds = Array.from(new Set(stale.map((p) => p.postId).filter(Boolean)));
      await this.postPlatformRepository.update(
        { id: In(stale.map((p) => p.id)) },
        {
          publishStatus: PublishStatus.FAILED,
          errorMessage: 'Publishing was interrupted by a server restart. Click Retry to try again.',
        },
      );
      if (postIds.length > 0) {
        await this.postRepository.query(
          `UPDATE posts SET metadata = metadata - 'publishingSince' WHERE id = ANY($1::uuid[])`,
          [postIds],
        );
      }
      this.logger.warn(
        `Recovered ${stale.length} orphaned publishing channel(s) across ${postIds.length} post(s) after restart`,
      );
    } catch (err: any) {
      this.logger.warn(`Could not recover orphaned publishing channels on startup: ${err?.message || err}`);
    }
  }
  /**
   * Publish a post immediately to all its enabled platforms (bypasses scheduling).
   */
  /**
   * Publish now. `actor` is who clicked it; the scheduler and other internal
   * callers pass nobody and are not held to the approval rule below.
   */
  async publishNow(
    postId: string,
    organizationId: string,
    actor?: { role: UserRole; roleId?: string | null },
    background = false,
  ) {
    // Organizations awaiting platform review can draft, but not publish.
    await this.publishGate.assertCanPublish(organizationId);
    // Nor can a lapsed trial or subscription — the scheduler holds those posts,
    // and publishing by hand must not be the way around it.
    await this.subscriptionLimits.checkSubscriptionExpiration(organizationId);

    const post = await this.postRepository.findOne({
      where: { id: postId, organizationId },
      relations: ['platforms', 'platforms.socialAccount'],
    });
    if (!post) {
      throw new NotFoundException('Post not found');
    }

    // Checked again here, not only at creation: a post written while a channel
    // was covered can be published after a downgrade, and the plan at the moment
    // of publishing is the one that counts.
    await this.subscriptionLimits.assertChannelsWithinPlan(
      organizationId,
      (post.platforms || []).map(platform => platform.socialAccountId).filter(Boolean),
    );
    if (post.status === PostStatus.PUBLISHED) {
      throw new BadRequestException('This post is already published.');
    }

    // Someone who cannot publish on their own (a Content Creator) may publish now
    // while approvals are off. With approvals on, only a post that has been
    // approved; otherwise publishing now would be the way around the approval step.
    if (
      actor &&
      post.status !== PostStatus.APPROVED &&
      post.status !== PostStatus.PARTIALLY_PUBLISHED &&
      (await this.requiresApproval(organizationId, actor.role, actor.roleId))
    ) {
      throw new ForbiddenException(
        'Approvals are turned on in this workspace, so this post has to be approved before it can be published.',
      );
    }

    const enabled = (post.platforms || []).filter((p) => p.isEnabled);
    if (enabled.length === 0) {
      throw new BadRequestException('Add at least one connected platform before publishing.');
    }
    const unpublished = enabled.filter((p) => p.publishStatus !== PublishStatus.PUBLISHED);
    if (unpublished.length === 0) {
      throw new BadRequestException('This post has already been published to all enabled platforms.');
    }
    // Only publish enabled platforms that have not already succeeded.
    post.platforms = unpublished;

    // Publishing a video takes tens of seconds, and nothing marks the post as busy until
    // it ends, so a second click (or API call) meanwhile would publish it all again.
    // The claim is one conditional UPDATE, so of several requests exactly one wins; it
    // expires after ten minutes so a crash mid-publish cannot lock the post forever.
    const claimed = await this.postRepository.query(
      `UPDATE posts
          SET metadata = jsonb_set(COALESCE(metadata, '{}'::jsonb), '{publishingSince}', to_jsonb(now()::text))
        WHERE id = $1
          AND (metadata->>'publishingSince' IS NULL
               OR (metadata->>'publishingSince')::timestamptz < now() - interval '10 minutes')
        RETURNING id`,
      [postId],
    );
    if (claimed.length === 0) {
      throw new ConflictException('This post is already being published. Give it a moment.');
    }

    return this.runPublishTargets(post, unpublished, background);
  }

  /**
   * Retry publishing only the failed platform(s) of a post — either one specific
   * PostPlatform row or every failed platform on the post — without touching channels
   * that are already live.
   */
  async retryFailedPlatforms(
    postId: string,
    organizationId: string,
    postPlatformId?: string,
    actor?: { role: UserRole; roleId?: string | null },
    background = false,
  ) {
    await this.publishGate.assertCanPublish(organizationId);
    await this.subscriptionLimits.checkSubscriptionExpiration(organizationId);

    const post = await this.postRepository.findOne({
      where: { id: postId, organizationId },
      relations: ['platforms', 'platforms.socialAccount'],
    });
    if (!post) {
      throw new NotFoundException('Post not found');
    }

    if (
      actor &&
      post.status !== PostStatus.APPROVED &&
      post.status !== PostStatus.PARTIALLY_PUBLISHED &&
      post.status !== PostStatus.PUBLISHED &&
      (await this.requiresApproval(organizationId, actor.role, actor.roleId))
    ) {
      throw new ForbiddenException(
        'Approvals are turned on in this workspace, so this post has to be approved before it can be published.',
      );
    }

    let targets: PostPlatform[];
    if (postPlatformId) {
      const target = (post.platforms || []).find((p) => p.id === postPlatformId);
      if (!target) {
        throw new NotFoundException('Platform entry not found on this post.');
      }
      if (target.publishStatus === PublishStatus.PUBLISHED) {
        throw new BadRequestException('This post is already published to that platform.');
      }
      if (!target.socialAccount) {
        throw new BadRequestException(
          'The connected social account for this platform is no longer available.',
        );
      }
      targets = [target];
    } else {
      targets = (post.platforms || []).filter(
        (p) => p.isEnabled && p.publishStatus === PublishStatus.FAILED && p.socialAccount,
      );
      if (targets.length === 0) {
        throw new BadRequestException('There are no failed platforms to retry on this post.');
      }
    }

    await this.subscriptionLimits.assertChannelsWithinPlan(
      organizationId,
      targets.map((p) => p.socialAccountId).filter(Boolean),
    );

    const claimed = await this.postRepository.query(
      `UPDATE posts
          SET metadata = jsonb_set(COALESCE(metadata, '{}'::jsonb), '{publishingSince}', to_jsonb(now()::text))
        WHERE id = $1
          AND (metadata->>'publishingSince' IS NULL
               OR (metadata->>'publishingSince')::timestamptz < now() - interval '10 minutes')
        RETURNING id`,
      [postId],
    );
    if (claimed.length === 0) {
      throw new ConflictException('This post is already being published. Give it a moment.');
    }

    return this.runPublishTargets(post, targets, background);
  }

  /**
   * Mark target channels as PUBLISHING and either run them in the background (returning
   * immediately while realtime events stream each channel's outcome) or await completion.
   */
  private async runPublishTargets(
    post: Post,
    targets: PostPlatform[],
    background: boolean,
  ) {
    const releaseLock = async () => {
      await this.postRepository
        .query(`UPDATE posts SET metadata = metadata - 'publishingSince' WHERE id = $1`, [post.id])
        .catch((err) =>
          this.logger.warn(`Failed to release publishingSince lock on post ${post.id}: ${err.message}`),
        );
    };

    try {
      const targetIds = targets.map((p) => p.id).filter(Boolean);
      if (targetIds.length > 0) {
        await this.postPlatformRepository.update(
          { id: In(targetIds) },
          { publishStatus: PublishStatus.PUBLISHING, errorMessage: null },
        );
        for (const t of targets) {
          t.publishStatus = PublishStatus.PUBLISHING;
          t.errorMessage = null;
        }
      }
    } catch (err) {
      await releaseLock();
      throw err;
    }

    this.postPublisher.emitPublishStarted(post, targets);

    if (background) {
      void (async () => {
        try {
          const outcome = await this.postPublisher.retryPlatforms(post, targets);
          if (outcome.success > 0) await this.notificationEmail.notifyPostPublished(post);
        } catch (err: any) {
          this.logger.error(
            `Background publishing failed unexpectedly for post ${post.id}: ${err?.message || err}`,
          );
        } finally {
          await releaseLock();
        }
      })();

      return {
        queued: true,
        postId: post.id,
        total: targets.length,
        channels: targets.map((p) => ({
          postPlatformId: p.id,
          platform: p.socialAccount?.platform,
          accountName: p.socialAccount?.accountName,
        })),
        post,
      };
    }

    let result;
    try {
      result = await this.postPublisher.retryPlatforms(post, targets);
    } finally {
      await releaseLock();
    }

    // Same "your post is live" email a scheduled post sends, with its links.
    if (result.success > 0) await this.notificationEmail.notifyPostPublished(post);

    const updated = await this.postRepository.findOne({
      where: { id: post.id },
      relations: ['platforms', 'platforms.socialAccount'],
    });
    return { ...result, post: updated };
  }

  /**
   * Clone an existing post onto a user-selected set of social accounts, leaving the
   * original post's live links and analytics untouched, and either publish now,
   * schedule for a chosen time, or save as a draft.
   */
  async repostPost(
    postId: string,
    organizationId: string,
    userId: string,
    data: {
      socialAccountIds: string[];
      mode?: 'now' | 'schedule' | 'draft';
      scheduledFor?: string;
      timezone?: string;
      title?: string;
      content?: string;
      pinterestBoardId?: string;
      discordChannelId?: string;
    },
    actor?: { role: UserRole; roleId?: string | null },
    background = false,
  ) {
    const original = await this.postRepository.findOne({
      where: { id: postId, organizationId },
      relations: ['platforms'],
    });
    if (!original) {
      throw new NotFoundException('Post not found');
    }

    const socialAccountIds = Array.from(new Set(data.socialAccountIds || [])).filter(Boolean);
    if (socialAccountIds.length === 0) {
      throw new BadRequestException('Select at least one social account to repost to.');
    }

    const mode: 'now' | 'schedule' | 'draft' =
      data.mode || (data.scheduledFor ? 'schedule' : 'now');

    await this.subscriptionLimits.checkMonthlyPostLimit(organizationId);
    await this.subscriptionLimits.checkPostCreationLimit(organizationId);
    await this.subscriptionLimits.assertChannelsWithinPlan(organizationId, socialAccountIds);

    if (original.hashtags?.length) {
      await this.subscriptionLimits.assertCapability(organizationId, 'hasHashtags', 'Hashtags');
    }

    if (mode !== 'draft') {
      await this.publishGate.assertCanPublish(organizationId);
      await this.subscriptionLimits.checkSubscriptionExpiration(organizationId);
    }

    let scheduledDate: Date | null = null;
    if (mode === 'schedule') {
      if (!data.scheduledFor) {
        throw new BadRequestException('Choose a date and time to schedule this repost.');
      }
      data.timezone = data.timezone || (await this.workspaceTimezone(organizationId));
      scheduledDate = parseInTimeZone(data.scheduledFor, data.timezone);
      if (isNaN(scheduledDate.getTime()) || scheduledDate.getTime() <= Date.now()) {
        throw new BadRequestException('Scheduled time must be in the future.');
      }
    }

    const needsApproval =
      actor && mode !== 'draft'
        ? await this.requiresApproval(organizationId, actor.role, actor.roleId)
        : false;

    const initialStatus =
      mode === 'draft'
        ? PostStatus.DRAFT
        : needsApproval
          ? PostStatus.PENDING_APPROVAL
          : mode === 'schedule'
            ? PostStatus.SCHEDULED
            : PostStatus.DRAFT;

    // Preserve publishing preferences (cover, Shorts flag, story copy, TikTok options)
    // while stripping transient lock/result state from the original post.
    const originalMeta = (original.metadata || {}) as Record<string, any>;
    const clonedMetadata: Record<string, any> = {
      repostedFromPostId: original.id,
      ...(originalMeta.cover ? { cover: originalMeta.cover } : {}),
      ...(originalMeta.isShort !== undefined ? { isShort: originalMeta.isShort } : {}),
      ...(originalMeta.shareToStory ? { shareToStory: true } : {}),
      ...(originalMeta.tiktok ? { tiktok: originalMeta.tiktok } : {}),
      ...(Array.isArray(originalMeta.thread) && originalMeta.thread.length ? { thread: originalMeta.thread } : {}),
      ...(data.discordChannelId || originalMeta.discordChannelId
        ? { discordChannelId: data.discordChannelId || originalMeta.discordChannelId }
        : {}),
      ...(data.pinterestBoardId || originalMeta.pinterestBoardId
        ? { pinterestBoardId: data.pinterestBoardId || originalMeta.pinterestBoardId }
        : {}),
    };

    const nextContent = data.content !== undefined ? data.content : original.content;
    const nextTitle = data.title !== undefined ? data.title : original.title;
    const contentUnchanged = data.content === undefined || data.content === original.content;

    const originalOverrides = new Map<string, string>();
    if (contentUnchanged) {
      for (const pp of original.platforms || []) {
        if (pp.socialAccountId && pp.platformSpecificContent) {
          originalOverrides.set(pp.socialAccountId, pp.platformSpecificContent);
        }
      }
    }

    const repost = this.postRepository.create({
      organizationId,
      clientId: original.clientId,
      createdById: userId,
      title: nextTitle,
      content: nextContent,
      contentType: original.contentType,
      mediaUrls: original.mediaUrls ? [...original.mediaUrls] : [],
      hashtags: original.hashtags ? [...original.hashtags] : [],
      mentions: original.mentions ? [...original.mentions] : [],
      linkUrl: original.linkUrl,
      firstComment: original.firstComment || null,
      status: initialStatus,
      metadata: clonedMetadata,
    });

    const savedRepost = (await this.postRepository.save(repost)) as Post;

    const platformRows = socialAccountIds.map((socialAccountId) =>
      this.postPlatformRepository.create({
        postId: savedRepost.id,
        socialAccountId,
        platformSpecificContent: originalOverrides.get(socialAccountId) || undefined,
        isEnabled: true,
        publishStatus: PublishStatus.PENDING,
      }),
    );
    await this.postPlatformRepository.save(platformRows);

    if (mode === 'schedule' && scheduledDate) {
      const schedule = this.postScheduleRepository.create({
        postId: savedRepost.id,
        scheduledFor: scheduledDate,
        nextRunAt: scheduledDate,
        frequency: ScheduleFrequency.ONCE,
        timezone: data.timezone || 'UTC',
        isActive: !needsApproval,
      });
      await this.postScheduleRepository.save(schedule);
    }

    if (mode === 'now' && !needsApproval) {
      return this.publishNow(savedRepost.id, organizationId, actor, background);
    }

    const hydrated = await this.postRepository.findOne({
      where: { id: savedRepost.id },
      relations: ['platforms', 'platforms.socialAccount', 'schedules'],
    });

    return {
      postId: savedRepost.id,
      post: hydrated,
      mode,
      submittedForApproval: needsApproval,
    };
  }

  /**
   * Get all scheduled posts within a date range
   */
  async getScheduledPosts(
    organizationId: string,
    startDate?: Date,
    endDate?: Date,
    clientId?: string,
    status?: string,
  ) {
    this.logger.log(`[Get Scheduled Posts] Fetching for org: ${organizationId}`);

    const queryBuilder = this.postRepository
      .createQueryBuilder('post')
      .leftJoinAndSelect('post.schedules', 'schedule')
      .leftJoinAndSelect('post.platforms', 'platform')
      .leftJoinAndSelect('post.client', 'client')
      .leftJoinAndSelect('post.createdBy', 'createdBy')
      // The calendar colours and labels each entry by its category, so the
      // category travels with the post rather than being fetched per row.
      .leftJoinAndSelect('post.category', 'category')
      .where('post.organizationId = :organizationId', { organizationId })
      .andWhere('schedule.isActive = :isActive', { isActive: true });

    // Filter by date range if provided
    if (startDate && endDate) {
      queryBuilder.andWhere('schedule.scheduledFor BETWEEN :startDate AND :endDate', {
        startDate,
        endDate,
      });
    }

    // Filter by client if provided
    if (clientId) {
      queryBuilder.andWhere('post.clientId = :clientId', { clientId });
    }

    // Filter by status if provided
    if (status) {
      queryBuilder.andWhere('post.status = :status', { status });
    }

    queryBuilder.orderBy('schedule.scheduledFor', 'ASC');

    const posts = await queryBuilder.getMany();

    // Transform to include schedule data at top level
    const transformedPosts = posts.map((post) => {
      const activeSchedule = post.schedules?.[0];
      return {
        id: post.id,
        title: post.title,
        content: post.content,
        scheduledFor: activeSchedule?.scheduledFor,
        frequency: activeSchedule?.frequency || 'once',
        frequencyDetails: activeSchedule?.frequencyDetails || {},
        endDate: activeSchedule?.endDate,
        timezone: activeSchedule?.timezone || 'UTC',
        status: post.status,
        platforms: post.platforms?.map((p) => p.socialAccountId) || [],
        client: post.client
          ? {
              id: post.client.id,
              name: post.client.name,
              companyName: post.client.companyName,
            }
          : null,
        // Enough for the calendar to colour and label the entry. A post put
        // there by a category's queue is otherwise indistinguishable from one
        // somebody dated by hand, which is exactly the distinction that matters
        // when a slot publishes something unexpected.
        category: post.category
          ? {
              id: post.category.id,
              name: post.category.name,
              color: post.category.color,
            }
          : null,
        createdAt: post.createdAt,
        updatedAt: post.updatedAt,
      };
    });

    this.logger.log(`[Get Scheduled Posts] Found ${transformedPosts.length} posts`);
    return transformedPosts;
  }

  /**
   * Get scheduled posts for a specific client
   */
  async getScheduledPostsByClient(
    organizationId: string,
    clientId: string,
    startDate?: Date,
    endDate?: Date,
  ) {
    this.logger.log(`[Get Client Posts] Client: ${clientId}, Org: ${organizationId}`);
    return this.getScheduledPosts(organizationId, startDate, endDate, clientId);
  }

  /**
   * Create a scheduled post
   */
  /**
   * Whether this user's scheduled post has to go through approval first.
   *
   * Two things have to hold: the organization requires approval, and the user
   * cannot publish on their own. Anyone holding posts:publish (an admin or a
   * manager, typically) keeps scheduling directly.
   */
  private async requiresApproval(organizationId: string, userRole?: UserRole, roleId?: string | null): Promise<boolean> {
    const organization = await this.organizationRepository.findOne({
      where: { id: organizationId },
    });
    const { requireApproval } = resolveApprovalSettings(organization?.settings);
    if (!requireApproval) {
      return false;
    }

    // The plan has to include approvals, not just the setting.
    //
    // Enabling the setting is gated, but a plan can be downgraded afterwards and
    // the stored setting stays behind. Without this, a Free organization kept
    // routing posts into a queue its plan does not include — and since the
    // approvals screen belongs to a paid plan, nobody could clear it. The post
    // simply stopped, which is worse than never having been held.
    if (!(await this.subscriptionLimits.hasCapability(organizationId, 'hasApprovalWorkflows'))) {
      return false;
    }

    if (!userRole) {
      // Caller did not say who this is; the safe reading of "approval required"
      // is that it applies.
      return true;
    }

    const canPublish = await this.permissionsService.checkPermission(
      userRole,
      'posts',
      'publish',
      organizationId,
      roleId ?? null,
    );
    return !canPublish;
  }

  async schedulePost(
    organizationId: string,
    userId: string,
    data: {
      title?: string;
      content: string;
      clientId?: string;
      scheduledFor: string | Date;
      platforms: string[];
      mediaUrls?: string[];
      contentType?: string;
      frequency?: string;
      frequencyDetails?: Record<string, any>;
      endDate?: string | Date;
      timezone?: string;
      platformContent?: Record<string, string>;
      shareToStory?: boolean;
      coverUrl?: string;
      coverAtSec?: number;
      hashtags?: string[];
      mentions?: string[];
      linkUrl?: string;
      firstComment?: string;
      thread?: string[];
      tiktokOptions?: Record<string, any>;
      pinterestBoardId?: string;
      discordChannelId?: string;
    },
    userRole?: UserRole,
    roleId?: string | null,
  ) {
    // Same rule as createPost: refused rather than silently stripped, because a post
    // that goes out without the hashtags somebody typed is worse than one that says why.
    if (data.hashtags?.length) {
      await this.subscriptionLimits.assertCapability(organizationId, 'hasHashtags', 'Hashtags');
    }

    // Scheduling waits on platform review, not just publishing. Drafting is
    // untouched: createPost only ever writes a draft, so someone under review
    // can still prepare everything — they just cannot put it in the queue.
    await this.publishGate.assertCanPublish(organizationId);

    // Verify client belongs to this organization before linking it to the post.
    if (data.clientId) {
      const [ownedClient] = await this.postRepository.manager.query(
        `SELECT 1 FROM "clients" WHERE "id" = $1 AND "organization_id" = $2 LIMIT 1`,
        [data.clientId, organizationId],
      );
      if (!ownedClient) {
        throw new ForbiddenException('Client does not belong to your organization');
      }
    }

    // And the plan's channel cap applies here too. It was enforced when a post
    // was created and when one was published, but not when one was scheduled —
    // so scheduling was the way round it, from the composer as much as from
    // the assistant.
    await this.subscriptionLimits.assertChannelsWithinPlan(
      organizationId,
      data.platforms || [],
    );

    // The volume caps apply here for the same reason the channel cap does.
    // createPost enforced them, so composing a post respected the plan — but
    // scheduling one went straight past them, which made this the way round
    // the monthly allowance, and made it the way the assistant went round it.
    await this.subscriptionLimits.checkMonthlyPostLimit(organizationId);
    await this.subscriptionLimits.checkPostCreationLimit(organizationId);
    await this.subscriptionLimits.checkChannelQueueLimit(
      organizationId,
      data.platforms || [],
    );

    this.logger.log(`[Schedule Post] Creating for org: ${organizationId}`);

    // An organization can require approval before anything goes out. Users who
    // hold posts:publish are unaffected; everyone else gets their post queued
    // for approval, keeping the date and time they picked.
    const needsApproval = await this.requiresApproval(organizationId, userRole, roleId);

    // Convert string dates to Date objects if needed
    // A time with no offset is the wall-clock time in the timezone sent with it,
    // or the workspace's when none was sent.
    data.timezone = data.timezone || (await this.workspaceTimezone(organizationId));
    const scheduledForDate = parseInTimeZone(data.scheduledFor, data.timezone);

    const endDateObj = data.endDate
      ? (typeof data.endDate === 'string' ? new Date(data.endDate) : data.endDate)
      : undefined;

    // Create the post
    const post = this.postRepository.create({
      organizationId,
      clientId: data.clientId,
      createdById: userId,
      title: data.title,
      content: data.content,
      mediaUrls: data.mediaUrls || [],
      hashtags: data.hashtags || [],
      mentions: data.mentions || [],
      linkUrl: data.linkUrl,
      firstComment: data.firstComment || null,
      status: needsApproval ? PostStatus.PENDING_APPROVAL : PostStatus.SCHEDULED,
      contentType: (data.contentType as ContentType) || ContentType.TEXT,
      // "Feed and story" is a publishing choice, not a content type — the publisher
      // reads it back from here when the schedule fires.
      metadata: {
        ...(data.shareToStory ? { shareToStory: true } : {}),
        ...(data.coverUrl ? { cover: { url: data.coverUrl, atSec: data.coverAtSec ?? 0 } } : {}),
        ...(data.tiktokOptions ? { tiktok: data.tiktokOptions } : {}),
        ...(data.pinterestBoardId ? { pinterestBoardId: data.pinterestBoardId } : {}),
        ...(data.discordChannelId ? { discordChannelId: data.discordChannelId } : {}),
        ...(Array.isArray(data.thread) && data.thread.some((t) => t?.trim()) ? { thread: data.thread.map((t) => t.trim()).filter(Boolean).slice(0, 25) } : {}),
      },
    });

    const savedPost = await this.postRepository.save(post) as Post;

    // Create schedule with recurring support
    const schedule = this.postScheduleRepository.create({
      postId: savedPost.id,
      scheduledFor: scheduledForDate,
      frequency: (data.frequency as ScheduleFrequency) || ScheduleFrequency.ONCE,
      frequencyDetails: data.frequencyDetails || {},
      endDate: endDateObj,
      timezone: data.timezone || 'UTC',
      // Dormant until approved: the publisher only picks up active schedules,
      // so an unapproved post cannot go out even though its time is set.
      isActive: !needsApproval,
      nextRunAt: scheduledForDate,
    });

    await this.postScheduleRepository.save(schedule);

    // Create platform associations
    // Note: platforms should be an array of socialAccountIds
    if (data.platforms && data.platforms.length > 0) {
      const platformPromises = data.platforms.map((socialAccountId) => {
        const postPlatform = this.postPlatformRepository.create({
          postId: savedPost.id,
          socialAccountId: socialAccountId,
          publishStatus: PublishStatus.PENDING,
          platformSpecificContent: this.overrideFor(data.platformContent, socialAccountId, data.content),
        });
        return this.postPlatformRepository.save(postPlatform);
      });

      await Promise.all(platformPromises);
    }

    this.logger.log(
      `[Schedule Post] Created post ${savedPost.id} with frequency: ${schedule.frequency}`,
    );

    // Return the created post with relations
    return this.postRepository.findOne({
      where: { id: savedPost.id },
      relations: ['schedules', 'platforms', 'client', 'createdBy'],
    });
  }

  /**
   * Update a scheduled post
   */
  async updateScheduledPost(
    postId: string,
    organizationId: string,
    data: Partial<{
      title: string;
      content: string;
      scheduledFor: Date;
      platforms: string[];
      mediaUrls: string[];
      hashtags: string[];
      firstComment: string | null;
      thread: string[] | null;
      status: string;
      frequency: string;
      frequencyDetails: Record<string, any>;
      endDate: Date;
      timezone: string;
    }>,
    actor?: { role: UserRole; roleId?: string | null },
  ) {
    // Someone whose posts need approval cannot also decide their post's status: left in,
    // `status: 'approved'` was a way to mark their own post cleared.
    const needsApproval = Boolean(
      actor && (await this.requiresApproval(organizationId, actor.role, actor.roleId)),
    );
    if (needsApproval) data = { ...data, status: undefined };

    // Editing a post is always allowed. Moving one into the schedule is the
    // part that waits on review — otherwise this route is simply a way around
    // the check on schedulePost.
    if (data.status && (data.status as string) === (PostStatus.SCHEDULED as string)) {
      await this.publishGate.assertCanPublish(organizationId);
    }

    this.logger.log(`[Update Post] Post: ${postId}`);

    const post = await this.postRepository.findOne({
      where: { id: postId, organizationId },
      relations: ['schedules', 'platforms'],
    });

    if (!post) {
      throw new NotFoundException('Post not found');
    }

    // A published post is already live, and no platform adapter can edit it there —
    // an edit would only change our copy, and resending `platforms` would wipe the
    // per-channel rows that link to the live post. A partial publish is live too.
    if (post.status === PostStatus.PUBLISHED || post.status === PostStatus.PARTIALLY_PUBLISHED) {
      throw new BadRequestException('This post has already been published and can no longer be edited.');
    }

    // What was approved is the post as it stood. A change to what goes out, where or when
    // sends it back for a fresh decision; otherwise approval is a one-time pass to edit
    // freely afterwards.
    const sameList = (a: unknown[] = [], b: unknown[] = []) =>
      a.length === b.length && a.every((value, index) => value === b[index]);
    const currentSchedule = post.schedules?.[0];
    const changesWhatGoesOut =
      (data.content !== undefined && data.content !== post.content) ||
      (data.title !== undefined && data.title !== post.title) ||
      (data.mediaUrls !== undefined && !sameList(data.mediaUrls, post.mediaUrls ?? [])) ||
      (data.hashtags !== undefined && !sameList(data.hashtags, post.hashtags ?? [])) ||
      (data.firstComment !== undefined && (data.firstComment || null) !== (post.firstComment || null)) ||
      (data.thread !== undefined && !sameList(data.thread ?? [], (post.metadata as any)?.thread ?? [])) ||
      (data.scheduledFor !== undefined &&
        new Date(data.scheduledFor).getTime() !== new Date(currentSchedule?.scheduledFor ?? 0).getTime()) ||
      (data.platforms !== undefined &&
        !sameList(
          [...data.platforms].sort(),
          (post.platforms || []).map((p) => p.socialAccountId).sort(),
        ));
    const backForReview =
      needsApproval &&
      changesWhatGoesOut &&
      (post.status === PostStatus.SCHEDULED || post.status === PostStatus.APPROVED);
    if (backForReview) {
      post.status = PostStatus.PENDING_APPROVAL;
    }

    // Update post fields
    if (data.title !== undefined) post.title = data.title;
    if (data.content !== undefined) post.content = data.content;
    if (data.mediaUrls !== undefined) post.mediaUrls = data.mediaUrls;
    if (data.hashtags !== undefined) post.hashtags = data.hashtags;
    // Null clears it; undefined leaves it alone.
    if (data.firstComment !== undefined) post.firstComment = data.firstComment || null;
    if (data.thread !== undefined) {
      const parts = (data.thread || []).map((t) => String(t).trim()).filter(Boolean).slice(0, 25);
      const { thread: _old, ...rest } = (post.metadata || {}) as Record<string, any>;
      post.metadata = parts.length ? { ...rest, thread: parts } : rest;
    }
    if (data.status !== undefined) post.status = data.status as any;

    await this.postRepository.save(post);

    // Update schedule if any schedule-related fields are provided
    if (post.schedules?.length > 0) {
      const schedule = post.schedules[0];

      if (data.scheduledFor !== undefined) {
        const when = parseInTimeZone(data.scheduledFor as any, data.timezone ?? schedule.timezone);
        schedule.scheduledFor = when;
        schedule.nextRunAt = when;
        // A new time is a new run. The scheduler treats a run as already taken while
        // last_run_at is newer than scheduled_for, so an earlier attempt must not count.
        schedule.lastRunAt = null as any;
      }
      if (data.frequency !== undefined) schedule.frequency = data.frequency as ScheduleFrequency;
      if (data.frequencyDetails !== undefined) schedule.frequencyDetails = data.frequencyDetails;
      if (data.endDate !== undefined) schedule.endDate = data.endDate;
      if (data.timezone !== undefined) schedule.timezone = data.timezone;
      // Dormant again until approved, the same as when it was first submitted.
      if (backForReview) schedule.isActive = false;

      await this.postScheduleRepository.save(schedule);
    }

    // Update platforms if provided
    if (data.platforms) {
      await this.subscriptionLimits.assertChannelsWithinPlan(organizationId, data.platforms);

      // Remove old platforms
      await this.postPlatformRepository.delete({ postId });

      // Add new platforms (socialAccountIds)
      const platformPromises = data.platforms.map((socialAccountId) => {
        const postPlatform = this.postPlatformRepository.create({
          postId,
          socialAccountId: socialAccountId,
          publishStatus: PublishStatus.PENDING,
        });
        return this.postPlatformRepository.save(postPlatform);
      });

      await Promise.all(platformPromises);
    }

    this.logger.log(`[Update Post] Updated post ${postId}`);

    // Return updated post with relations
    return this.postRepository.findOne({
      where: { id: postId },
      relations: ['schedules', 'platforms', 'client', 'createdBy'],
    });
  }

  /**
   * Delete a scheduled post
   */
  /**
   * Delete a post, whatever its status.
   *
   * A draft has no history worth keeping, so it is removed outright — its
   * schedules go with it via the FK's ON DELETE CASCADE. Anything past draft
   * (scheduled, published, failed, ...) has real history, so it is archived
   * instead: status flips to ARCHIVED and its schedules are deactivated, but
   * the row stays for whatever still references it.
   */
  async deleteScheduledPost(
    postId: string,
    organizationId: string,
    actor?: { id: string; role: UserRole },
  ) {
    this.logger.log(`[Delete Post] Post: ${postId}`);

    const post = await this.postRepository.findOne({
      where: { id: postId, organizationId },
    });

    if (!post) {
      throw new NotFoundException('Post not found');
    }

    // A Content Creator edits anyone's posts but deletes only their own.
    if (actor?.role === UserRole.CONTENT_CREATOR && post.createdById !== actor.id) {
      throw new ForbiddenException('You can only delete posts you created.');
    }

    if (post.status === PostStatus.DRAFT) {
      await this.postRepository.delete(postId);
      this.logger.log(`[Delete Post] Hard-deleted draft post ${postId}`);
      return { success: true, message: 'Post deleted successfully' };
    }

    await this.postScheduleRepository.update({ postId }, { isActive: false });
    post.status = PostStatus.ARCHIVED;
    await this.postRepository.save(post);

    this.logger.log(`[Delete Post] Archived post ${postId}`);

    return { success: true, message: 'Post deleted successfully' };
  }

  /**
   * Create a draft post
   */
  /**
   * The caption stored for one channel, or null to publish the shared content.
   *
   * Storing an override identical to the shared content would freeze that channel's copy:
   * later edits to the post would no longer reach it.
   */
  private overrideFor(
    platformContent: Record<string, string> | undefined,
    socialAccountId: string,
    sharedContent: string,
  ): string | undefined {
    const override = platformContent?.[socialAccountId]?.trim();
    return override && override !== sharedContent.trim() ? override : undefined;
  }

  async createPost(
    organizationId: string,
    userId: string,
    data: {
      title?: string;
      content: string;
      clientId?: string;
      socialAccountIds?: string[];
      mediaUrls?: string[];
      contentType?: ContentType;
      hashtags?: string[];
      mentions?: string[];
      linkUrl?: string;
      firstComment?: string;
      thread?: string[];
      categoryId?: string;
      expiresAt?: string;
      platformContent?: Record<string, string>;
      shareToStory?: boolean;
      coverUrl?: string;
      coverAtSec?: number;
      tiktokOptions?: Record<string, any>;
      pinterestBoardId?: string;
      discordChannelId?: string;
    },
    userRole?: UserRole,
    roleId?: string | null,
  ) {
    this.logger.log(`[Create Post] Creating for org: ${organizationId}`);

    if (data.clientId) {
      const [ownedClient] = await this.postRepository.manager.query(
        `SELECT 1 FROM "clients" WHERE "id" = $1 AND "organization_id" = $2 LIMIT 1`,
        [data.clientId, organizationId],
      );
      if (!ownedClient) {
        throw new ForbiddenException('Client does not belong to your organization');
      }
    }

    // The plan's post allowances. Both checks existed and were called from
    // nowhere, so "30 posts a month" on the pricing page bought nothing.
    await this.subscriptionLimits.checkMonthlyPostLimit(organizationId);
    await this.subscriptionLimits.checkPostCreationLimit(organizationId);
    await this.subscriptionLimits.checkChannelQueueLimit(
      organizationId,
      data.socialAccountIds || [],
    );
    // Refused where the channel is chosen, so every composer — this one, the
    // client one, the calendar — is covered by the same rule rather than each
    // needing to remember it.
    await this.subscriptionLimits.assertChannelsWithinPlan(
      organizationId,
      data.socialAccountIds || [],
    );

    // Queues carried over from a higher plan stay visible but are not usable —
    // otherwise a downgrade quietly keeps scheduling through them.
    if (data.categoryId) {
      await this.contentCategories.assertCategoryWithinPlan(organizationId, data.categoryId);
    }

    // Refused rather than silently stripped: a post that publishes without the
    // hashtags somebody typed is worse than one that does not publish and says
    // why.
    if (data.hashtags?.length) {
      await this.subscriptionLimits.assertCapability(
        organizationId,
        'hasHashtags',
        'Hashtags',
      );
    }

    // A category queue only picks up APPROVED posts (see ContentQueueService.nextPostFor)
    // and schedules them without asking again — so someone who needs no approval goes
    // straight in, while everyone else's queued draft waits for submit-and-approve.
    const status = data.categoryId && !(await this.requiresApproval(organizationId, userRole, roleId))
      ? PostStatus.APPROVED
      : PostStatus.DRAFT;

    const post = this.postRepository.create({
      organizationId,
      clientId: data.clientId,
      createdById: userId,
      title: data.title,
      content: data.content,
      mediaUrls: data.mediaUrls || [],
      hashtags: data.hashtags || [],
      mentions: data.mentions || [],
      linkUrl: data.linkUrl,
      firstComment: data.firstComment || null,
      // A post given a category joins its queue rather than carrying its own time.
      categoryId: data.categoryId || null,
      queuedAt: data.categoryId ? new Date() : null,
      expiresAt: data.expiresAt ? new Date(data.expiresAt) : null,
      status,
      contentType: data.contentType || ContentType.TEXT,
      // "Feed and story" is a publishing choice rather than a content type, so it
      // rides along in metadata and is read again at publish time.
      metadata: {
        ...(data.shareToStory ? { shareToStory: true } : {}),
        ...(data.coverUrl ? { cover: { url: data.coverUrl, atSec: data.coverAtSec ?? 0 } } : {}),
        ...(data.tiktokOptions ? { tiktok: data.tiktokOptions } : {}),
        ...(data.pinterestBoardId ? { pinterestBoardId: data.pinterestBoardId } : {}),
        ...(data.discordChannelId ? { discordChannelId: data.discordChannelId } : {}),
        ...(Array.isArray(data.thread) && data.thread.some((t) => t?.trim()) ? { thread: data.thread.map((t) => t.trim()).filter(Boolean).slice(0, 25) } : {}),
      },
    });

    const savedPost = await this.postRepository.save(post);

    // Create platform associations if provided
    if (data.socialAccountIds && data.socialAccountIds.length > 0) {
      const platformPromises = data.socialAccountIds.map((socialAccountId) => {
        const postPlatform = this.postPlatformRepository.create({
          postId: savedPost.id,
          socialAccountId: socialAccountId,
          publishStatus: PublishStatus.PENDING,
          // Only store an override when it actually differs; publishing falls back to
          // the shared content whenever this is null.
          platformSpecificContent: this.overrideFor(data.platformContent, socialAccountId, data.content),
        });
        return this.postPlatformRepository.save(postPlatform);
      });

      await Promise.all(platformPromises);
    }

    this.logger.log(`[Create Post] Created post ${savedPost.id}`);

    return this.postRepository.findOne({
      where: { id: savedPost.id },
      relations: ['platforms', 'client', 'createdBy'],
    });
  }

  /**
   * Submit post for approval
   */
  /** A short name for a post in a notification. */
  private postLabel(post: { title?: string | null; content?: string | null; id: string }): string {
    return post.title || (post.content ? post.content.slice(0, 80) : `Post ${post.id}`);
  }

  async submitForApproval(
    postId: string,
    organizationId: string,
    userId: string,
    data?: {
      message?: string;
      approverIds?: string[];
    },
  ) {
    this.logger.log(`[Submit For Approval] Post: ${postId}`);

    const post = await this.postRepository.findOne({
      where: { id: postId, organizationId },
    });

    if (!post) {
      throw new NotFoundException('Post not found');
    }

    // Validate that post is in DRAFT status
    if (post.status !== PostStatus.DRAFT) {
      throw new BadRequestException(
        `Cannot submit post for approval. Current status: ${post.status}`,
      );
    }

    // Update post status
    post.status = PostStatus.PENDING_APPROVAL;
    await this.postRepository.save(post);

    // Tell whoever can approve. Named approvers if the submitter picked some,
    // otherwise the workspace's admins and managers.
    await this.inApp.notify({
      organizationId,
      audience: data?.approverIds?.length ? { userIds: data.approverIds } : 'approvers',
      exceptUserId: userId,
      type: 'approval_requested',
      title: 'A post is waiting for your approval',
      body: data?.message || this.postLabel(post),
      link: '/posts/approvals',
      data: { postId },
    });
    // TODO: Store approval request metadata (message, approverIds)

    this.logger.log(`[Submit For Approval] Post ${postId} submitted for approval`);

    return this.postRepository.findOne({
      where: { id: postId },
      relations: ['platforms', 'client', 'createdBy'],
    });
  }

  /**
   * Approve a post
   */
  async approvePost(
    postId: string,
    organizationId: string,
    approverId: string,
    data?: {
      comments?: string;
    },
  ) {
    this.logger.log(`[Approve Post] Post: ${postId}, Approver: ${approverId}`);

    const post = await this.postRepository.findOne({
      where: { id: postId, organizationId },
      relations: ['schedules'],
    });

    if (!post) {
      throw new NotFoundException('Post not found');
    }

    // Validate that post is pending approval
    if (post.status !== PostStatus.PENDING_APPROVAL) {
      throw new BadRequestException(
        `Cannot approve post. Current status: ${post.status}`,
      );
    }

    // Update post status to approved
    post.status = PostStatus.APPROVED;
    await this.postRepository.save(post);

    // Arm the schedule that was parked while the post awaited approval, and
    // move the post back to SCHEDULED so the publisher will pick it up.
    if (post.schedules && post.schedules.length > 0) {
      const schedule = post.schedules.find((s) => s.isActive) || post.schedules[0];
      if (schedule) {
        if (!schedule.isActive) {
          schedule.isActive = true;
          await this.postScheduleRepository.save(schedule);
        }
        post.status = PostStatus.SCHEDULED;
        await this.postRepository.save(post);
      }
    }

    // A post with no time of its own was submitted to go out as soon as it is approved, so
    // approving it is what sends it. (One with a schedule was armed above and goes out then.)
    // The approval stands even if publishing fails: the post stays Approved and can be sent
    // again from its menu, rather than the approver being told the approval did not happen.
    if (!post.schedules || post.schedules.length === 0) {
      try {
        await this.publishNow(postId, organizationId);
      } catch (error) {
        this.logger.warn(
          `[Approve Post] Post ${postId} was approved but could not be published straight away: ${
            (error as Error).message
          }`,
        );
      }
    }

    if (post.createdById) {
      await this.inApp.notify({
        organizationId,
        audience: { userIds: [post.createdById] },
        exceptUserId: approverId,
        type: 'approval_decided',
        title: 'Your post was approved',
        body: data?.comments || this.postLabel(post),
        link: `/posts/${postId}`,
        data: { postId, decision: 'approved' },
      });
    }

    // TODO: Create approval history record
    // TODO: Store approver comments

    this.logger.log(`[Approve Post] Post ${postId} approved by ${approverId}`);

    return this.postRepository.findOne({
      where: { id: postId },
      relations: ['platforms', 'client', 'createdBy', 'schedules'],
    });
  }

  /**
   * Reject a post
   */
  async rejectPost(
    postId: string,
    organizationId: string,
    reviewerId: string,
    data: {
      reason: string;
      comments?: string;
    },
  ) {
    this.logger.log(`[Reject Post] Post: ${postId}, Reviewer: ${reviewerId}`);

    const post = await this.postRepository.findOne({
      where: { id: postId, organizationId },
    });

    if (!post) {
      throw new NotFoundException('Post not found');
    }

    // Validate that post is pending approval
    if (post.status !== PostStatus.PENDING_APPROVAL) {
      throw new BadRequestException(
        `Cannot reject post. Current status: ${post.status}`,
      );
    }

    // Update post status to rejected
    post.status = PostStatus.REJECTED;

    // Store rejection reason in metadata
    post.metadata = {
      ...post.metadata,
      rejectionReason: data.reason,
      rejectionComments: data.comments,
      rejectedBy: reviewerId,
      rejectedAt: new Date().toISOString(),
    };

    await this.postRepository.save(post);

    if (post.createdById) {
      await this.inApp.notify({
        organizationId,
        audience: { userIds: [post.createdById] },
        exceptUserId: reviewerId,
        type: 'approval_decided',
        title: 'Your post was sent back',
        body: data.reason || this.postLabel(post),
        link: `/posts/${postId}`,
        data: { postId, decision: 'rejected' },
      });
    }

    // TODO: Create rejection history record

    this.logger.log(`[Reject Post] Post ${postId} rejected by ${reviewerId}`);

    return this.postRepository.findOne({
      where: { id: postId },
      relations: ['platforms', 'client', 'createdBy'],
    });
  }

  /**
   * Get all posts pending approval
   */
  async getPendingApprovalPosts(
    organizationId: string,
    clientId?: string,
  ) {
    this.logger.log(`[Get Pending Approval] Org: ${organizationId}`);

    const queryBuilder = this.postRepository
      .createQueryBuilder('post')
      .leftJoinAndSelect('post.platforms', 'platform')
      .leftJoinAndSelect('platform.socialAccount', 'socialAccount')
      .leftJoinAndSelect('post.client', 'client')
      .leftJoinAndSelect('post.createdBy', 'createdBy')
      // The time the author chose travels with the post. Without it the queue could not tell
      // "scheduled for 5:40" from "no time set" and told reviewers the wrong thing.
      .leftJoinAndSelect('post.schedules', 'schedule')
      .where('post.organizationId = :organizationId', { organizationId })
      .andWhere('post.status = :status', { status: PostStatus.PENDING_APPROVAL });

    if (clientId) {
      queryBuilder.andWhere('post.clientId = :clientId', { clientId });
    }


    queryBuilder.orderBy('post.createdAt', 'DESC');

    const posts = await queryBuilder.getMany();

    this.logger.log(`[Get Pending Approval] Found ${posts.length} posts`);
    return posts;
  }

  /**
   * Get post by ID with all relations
   */
  async getPostById(postId: string, organizationId: string) {
    this.logger.log(`[Get Post] Post: ${postId}`);

    const post = await this.postRepository.findOne({
      where: { id: postId, organizationId },
      relations: ['platforms', 'platforms.socialAccount', 'client', 'createdBy', 'schedules'],
    });

    if (!post) {
      throw new NotFoundException('Post not found');
    }

    return post;
  }

  /**
   * Get all posts by status
   */
  /**
   * Accounts this organization has mentioned before, most used first.
   *
   * Read back from the posts themselves rather than kept in a table of its own: every
   * mention typed in the composer is already saved on its post, so there is nothing
   * second to keep in step. Case and a leading @ are ignored when counting.
   */
  async getRecentMentions(organizationId: string, limit = 15): Promise<{ mention: string; uses: number }[]> {
    const rows: { mention: string; uses: string }[] = await this.postRepository.query(
      `SELECT lower(ltrim(trim(m), '@')) AS mention, COUNT(*) AS uses, MAX(p.created_at) AS last_used
         FROM posts p, unnest(p.mentions) AS m
        WHERE p.organization_id = $1 AND trim(ltrim(trim(m), '@')) <> ''
        GROUP BY 1
        ORDER BY uses DESC, last_used DESC
        LIMIT $2`,
      [organizationId, limit],
    );
    return rows.map((row) => ({ mention: row.mention, uses: Number(row.uses) }));
  }

  async getPostsByStatus(
    organizationId: string,
    status: PostStatus | PostStatus[],
    clientId?: string,
    /** Only posts going out on this connected account. */
    socialAccountId?: string,
  ) {
    this.logger.log(`[Get Posts By Status] Status: ${status}`);

    const queryBuilder = this.postRepository
      .createQueryBuilder('post')
      .leftJoinAndSelect('post.platforms', 'platform')
      .leftJoinAndSelect('platform.socialAccount', 'socialAccount')
      .leftJoinAndSelect('post.client', 'client')
      .leftJoinAndSelect('post.createdBy', 'createdBy')
      .leftJoinAndSelect('post.schedules', 'schedule')
      .leftJoinAndSelect('post.category', 'category')
      .where('post.organizationId = :organizationId', { organizationId });

    // A partially-published post succeeded on at least one platform. Callers
    // querying for 'published' expect to see it: excluding it made every post
    // with even one failing platform invisible across all tabs in the UI.
    const effectiveStatuses = Array.isArray(status)
      ? status
      : status === PostStatus.PUBLISHED
        ? [PostStatus.PUBLISHED, PostStatus.PARTIALLY_PUBLISHED]
        : [status as PostStatus];

    queryBuilder.andWhere('post.status IN (:...statuses)', { statuses: effectiveStatuses });

    if (clientId) {
      queryBuilder.andWhere('post.clientId = :clientId', { clientId });
    }

    if (socialAccountId) {
      // A sub-query, not a condition on the joined row: filtering the join would
      // return the post with only that one platform attached, and the caller needs
      // to see everywhere it goes.
      queryBuilder.andWhere(
        'EXISTS (SELECT 1 FROM post_platforms pp WHERE pp.post_id = post.id AND pp.social_account_id = :socialAccountId)',
        { socialAccountId },
      );
    }

    queryBuilder.orderBy('post.createdAt', 'DESC');

    return await queryBuilder.getMany();
  }

  /**
   * Cancel a scheduled post (revert to draft)
   */
  async cancelScheduledPost(postId: string, organizationId: string) {
    this.logger.log(`[Cancel Scheduled Post] Post: ${postId}`);

    const post = await this.postRepository.findOne({
      where: { id: postId, organizationId },
      relations: ['schedules'],
    });

    if (!post) {
      throw new NotFoundException('Post not found');
    }

    if (post.status !== PostStatus.SCHEDULED && post.status !== PostStatus.APPROVED) {
      throw new BadRequestException(
        `Cannot cancel post. Current status: ${post.status}`,
      );
    }

    // Mark schedules as inactive
    if (post.schedules && post.schedules.length > 0) {
      await this.postScheduleRepository.update(
        { postId },
        { isActive: false },
      );
    }

    // Revert to draft
    post.status = PostStatus.DRAFT;
    await this.postRepository.save(post);

    this.logger.log(`[Cancel Scheduled Post] Post ${postId} cancelled`);

    return this.postRepository.findOne({
      where: { id: postId },
      relations: ['platforms', 'client', 'createdBy', 'schedules'],
    });
  }
}
