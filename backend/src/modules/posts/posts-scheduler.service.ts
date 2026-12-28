import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, LessThanOrEqual, In } from 'typeorm';
import { PostSchedule } from './entities/post-schedule.entity';
import { Post } from './entities/post.entity';
import { PostPlatform } from './entities/post-platform.entity';
import { PostStatus, PublishStatus, ScheduleFrequency, ContentType } from '../../common/enums';
import { SocialAccountsService } from '../social-accounts/social-accounts.service';
import { PublishGateService } from '../organizations/publish-gate.service';
import { SubscriptionLimitsService } from '../subscriptions/subscription-limits.service';
import { ContentQueueService } from '../content-categories/content-queue.service';
import { LinksService } from '../links/links.service';
import { DeveloperService } from '../developer/developer.service';
import { PlatformAdapterFactory } from '../social-accounts/adapters/platform-adapter.factory';
import { canCommentOnOwnPost } from '../inbox/inbox-capability';
import { publishThreadReplies } from './services/thread-publisher';
import { appendLink, appendTags } from './services/post-publisher.service';
import { SocialAccount } from '../social-accounts/entities/social-account.entity';
import { NotificationEmailService } from '../notifications/notification-email.service';
import { Organization } from '../organizations/entities/organization.entity';
import { resolveApprovalSettings } from '../organizations/organization-settings';

@Injectable()
export class PostsSchedulerService {
  private readonly logger = new Logger(PostsSchedulerService.name);

  constructor(
    @InjectRepository(PostSchedule)
    private postScheduleRepository: Repository<PostSchedule>,
    @InjectRepository(Post)
    private postRepository: Repository<Post>,
    @InjectRepository(PostPlatform)
    private postPlatformRepository: Repository<PostPlatform>,
    @InjectRepository(Organization)
    private organizationRepository: Repository<Organization>,
    private socialAccountsService: SocialAccountsService,
    private notificationEmailService: NotificationEmailService,
    private publishGate: PublishGateService,
    private subscriptionLimits: SubscriptionLimitsService,
    private contentQueue: ContentQueueService,
    private linksService: LinksService,
    private platformAdapterFactory: PlatformAdapterFactory,
    private developerService: DeveloperService,
  ) {}

  /**
   * Run every 5 minutes to process scheduled posts for publishing
   * This is where you'll add logic to auto-publish posts when their scheduled time arrives
   */
  @Cron(CronExpression.EVERY_5_MINUTES)
  async processScheduledPosts() {
    this.logger.log('[Scheduler] Processing scheduled posts for auto-publish...');
    try {
      const now = new Date();

      // 1. Find all PostSchedule where scheduledFor <= now and isActive = true
      const dueSchedules = await this.postScheduleRepository.find({
        where: {
          scheduledFor: LessThanOrEqual(now),
          isActive: true,
        },
        relations: ['post', 'post.platforms', 'post.platforms.socialAccount'],
      });

      this.logger.log(`[Scheduler] Found ${dueSchedules.length} posts due for publishing`);

      for (const schedule of dueSchedules) {
        try {
          // Only publish what is actually cleared to go out. A rejected or
          // still-pending post can hold an active schedule row, and publishing
          // on the date alone would put unapproved content live.
          const status = schedule.post?.status;
          if (status !== PostStatus.SCHEDULED && status !== PostStatus.APPROVED) {
            this.logger.log(
              `[Scheduler] Skipping post ${schedule.postId}: status is ${status}, not cleared to publish`,
            );
            continue;
          }

          // Every backend sharing this database runs this job at the same moment, and
          // each read the schedule as due. Only the one that claims the run publishes.
          const previousRunAt = schedule.lastRunAt ?? null;
          const claimedAt = await this.claimRun(schedule.id);
          if (!claimedAt) {
            this.logger.log(`[Scheduler] Skipping post ${schedule.postId}: run already claimed elsewhere`);
            continue;
          }

          const sent = await this.publishPost(schedule);
          if (!sent) {
            await this.releaseRun(schedule.id, claimedAt, previousRunAt);
          }
        } catch (error) {
          this.logger.error(`[Scheduler] Failed to publish post ${schedule.postId}:`, error);
          // Continue with other posts even if one fails
        }
      }

      this.logger.log('[Scheduler] ✅ Scheduled posts processing complete');
    } catch (error) {
      this.logger.error('[Scheduler] Error processing scheduled posts:', error);
    }
  }

  /**
   * Publish a scheduled post to all its configured platforms
   */
  /**
   * A post can sit in approval until its scheduled moment goes by. What happens
   * then is the organization's call: drop it, or let it publish late.
   *
   * Runs every 5 minutes alongside the publisher, so a decision follows shortly
   * after the window closes.
   */
  @Cron(CronExpression.EVERY_5_MINUTES)
  async processMissedApprovals() {
    try {
      const now = new Date();

      const overdue = await this.postScheduleRepository.find({
        where: { scheduledFor: LessThanOrEqual(now), isActive: false },
        relations: ['post', 'post.platforms', 'post.platforms.socialAccount'],
      });

      const pending = overdue.filter(
        (schedule) => schedule.post?.status === PostStatus.PENDING_APPROVAL,
      );
      if (pending.length === 0) {
        return;
      }

      this.logger.log(`[Scheduler] ${pending.length} post(s) missed their slot awaiting approval`);

      // One lookup per organization rather than per post.
      const organizationIds = Array.from(new Set(pending.map((s) => s.post.organizationId)));
      const organizations = await this.organizationRepository.find({
        where: { id: In(organizationIds) },
      });
      const actionByOrg = new Map(
        organizations.map((org) => [org.id, resolveApprovalSettings(org.settings).onMissedSchedule]),
      );

      for (const schedule of pending) {
        const post = schedule.post;
        const action = actionByOrg.get(post.organizationId) || 'reject';

        try {
          if (action === 'publish') {
            this.logger.log(`[Scheduler] Publishing late (unapproved): post ${post.id}`);
            post.status = PostStatus.APPROVED;
            await this.postRepository.save(post);
            schedule.isActive = true;
            await this.postScheduleRepository.save(schedule);

            const previousRunAt = schedule.lastRunAt ?? null;
            const claimedAt = await this.claimRun(schedule.id);
            if (!claimedAt) {
              this.logger.log(`[Scheduler] Skipping late post ${post.id}: run already claimed elsewhere`);
              continue;
            }

            const sent = await this.publishPost(schedule);
            if (!sent) {
              await this.releaseRun(schedule.id, claimedAt, previousRunAt);
            }
          } else {
            this.logger.log(`[Scheduler] Rejecting unapproved post past its slot: ${post.id}`);
            post.status = PostStatus.REJECTED;
            await this.postRepository.save(post);
            // Nothing further is due for a rejected post.
            schedule.isActive = false;
            await this.postScheduleRepository.save(schedule);
            await this.notificationEmailService.notifyPostFailed(
              post,
              'The scheduled time passed before the post was approved.',
            );
          }
        } catch (error) {
          this.logger.error(`[Scheduler] Missed-approval handling failed for ${post.id}:`, error);
        }
      }
    } catch (error) {
      this.logger.error('[Scheduler] Error processing missed approvals:', error);
    }
  }

  /**
   * Take this run of a schedule for this process, or learn that another took it.
   *
   * The claim is `last_run_at`: a run is open while it is older than `scheduled_for`.
   * Setting it is a single conditional UPDATE, so of several backends racing for the
   * same run exactly one changes the row. After publishing, `scheduled_for` either moves
   * past it (recurring, opening the next run) or the schedule goes inactive (once).
   *
   * Returns the claim time, needed to release the claim, or null if it was not won.
   */
  private async claimRun(scheduleId: string): Promise<Date | null> {
    const claimedAt = new Date();
    const result = await this.postScheduleRepository
      .createQueryBuilder()
      .update(PostSchedule)
      .set({ lastRunAt: claimedAt })
      .where('id = :id', { id: scheduleId })
      .andWhere('is_active = true')
      .andWhere('scheduled_for <= :claimedAt', { claimedAt })
      .andWhere('(last_run_at IS NULL OR last_run_at < scheduled_for)')
      .execute();

    return result.affected === 1 ? claimedAt : null;
  }

  /**
   * Give a claimed run back when nothing was sent, so a held post is picked up again
   * on a later tick. Only undone while the claim is still ours.
   */
  private async releaseRun(scheduleId: string, claimedAt: Date, previousRunAt: Date | null): Promise<void> {
    await this.postScheduleRepository
      .createQueryBuilder()
      .update(PostSchedule)
      .set({ lastRunAt: previousRunAt as any })
      .where('id = :id', { id: scheduleId })
      .andWhere('last_run_at = :claimedAt', { claimedAt })
      .execute();
  }

  /** Returns false when the post was held and nothing was sent. */
  private async publishPost(schedule: PostSchedule): Promise<boolean> {
    const post = schedule.post;

    // An organization still awaiting platform review keeps its schedule: the
    // post is held rather than failed, and goes out once it is approved.
    if (!(await this.publishGate.canPublish(post.organizationId))) {
      this.logger.log(
        `[Scheduler] Holding post ${post.id}: organization ${post.organizationId} is not approved to publish`,
      );
      return false;
    }

    // The same for a lapsed trial or subscription: held, and it goes out once the
    // organization renews. Without this, the check at creation was the only one, so
    // anything scheduled before the lapse — recurring schedules included — kept
    // publishing for free indefinitely. The same rule post creation uses, so the two
    // cannot disagree about who is paid up.
    try {
      await this.subscriptionLimits.checkSubscriptionExpiration(post.organizationId);
    } catch (error) {
      // Debug, not log: a held post is retried every tick until the organization
      // renews, and at the default level that is one line per post every 5 minutes.
      this.logger.debug(
        `[Scheduler] Holding post ${post.id}: ${error instanceof Error ? error.message : error}`,
      );
      return false;
    }

    // Cleared to publish, but long past its moment — usually because it was held
    // above until a renewal. A post that late is no longer what anyone scheduled.
    const lateBy = Date.now() - new Date(schedule.scheduledFor).getTime();
    if (lateBy > PostsSchedulerService.MAX_LATENESS_MS) {
      await this.handleTooLate(schedule);
      return true;
    }

    // Channels the plan no longer covers are skipped, not failed.
    //
    // A post scheduled while a channel was covered will come due after a
    // downgrade. Publishing to it anyway would make the limit meaningless;
    // failing the whole post would punish the channels that are still covered.
    // So the over-limit ones are dropped and the rest go out.
    const overLimitChannels = await this.subscriptionLimits.overPlanLimitChannelIds(
      post.organizationId,
    );

    this.logger.log(`[Scheduler] Publishing post ${post.id} to ${post.platforms?.length || 0} platforms`);

    let allSucceeded = true;
    const publishedAt = new Date();

    // Resolved before the loop: picking a variation marks it used, and marking it
    // once per platform would burn through them several times faster.
    const queuedContent = await this.contentQueue.contentForPublish(post);

    // Publish to each platform
    for (const postPlatform of post.platforms || []) {
      if (overLimitChannels.has(postPlatform.socialAccountId)) {
        this.logger.log(
          `[Scheduler] Skipping channel ${postPlatform.socialAccountId} for post ${post.id}: not covered by the organization's plan`,
        );
        continue;
      }

      if (!postPlatform.isEnabled) {
        this.logger.log(`[Scheduler] Skipping disabled platform for post ${post.id}`);
        continue;
      }

      try {
        const socialAccount = postPlatform.socialAccount;
        // A queued post can carry several wordings; the least recently used one is
        // chosen once per run so every platform gets the same text this time round.
        // Hashtags, mentions and the link live in their own fields; publish-now
        // added them to the caption but timed and queued posts went out without.
        const baseContent = appendLink(
          appendTags(
            postPlatform.platformSpecificContent || queuedContent.content,
            post.hashtags,
            post.mentions,
          ),
          post.linkUrl,
          // This path's own Facebook call takes no link field, so it goes in the caption.
          ['pinterest', 'google_business'].includes(socialAccount.platform),
        );

        // Campaign tagging and shortening happen per platform, because the campaign
        // usually names the platform the click came from.
        const content = await this.linksService.decorateContent(post.organizationId, baseContent, {
          platform: socialAccount.platform,
          postId: post.id,
          postTitle: post.title,
        });

        this.logger.log(`[Scheduler] Publishing to ${socialAccount.platform} (account: ${socialAccount.id})`);

        // Call the social accounts service to publish
        const result = await this.socialAccountsService.publishPost(
          socialAccount.id,
          {
            content,
            mediaUrls: queuedContent.mediaUrls || post.mediaUrls || [],
            linkUrl: post.linkUrl,
            // The scheduler publishes the same post the composer built, so the
            // story/short choice has to travel with it.
            isStory: post.contentType === ContentType.STORY,
            isShort: (post as any).metadata?.isShort,
            coverUrl: (post as any).metadata?.cover?.url,
            coverAtSec: (post as any).metadata?.cover?.atSec,
            tiktok: (post as any).metadata?.tiktok,
            boardId: (post as any).metadata?.pinterestBoardId,
            discordChannelId: (post as any).metadata?.discordChannelId,
          },
        );

        // Update platform-specific status
        postPlatform.publishStatus = PublishStatus.PUBLISHED;
        postPlatform.publishedAt = publishedAt;
        postPlatform.platformPostId = result.platformPostId || null;
        // Adapters hand back `url`, Instagram `permalink`; without saving it the card
        // has no "View on" link for anything that went out on a schedule.
        postPlatform.publishedUrl = result.result?.url || result.result?.permalink || null;
        postPlatform.errorMessage = null;

        await this.postPlatformRepository.save(postPlatform);

        this.logger.log(`[Scheduler] ✅ Published to ${socialAccount.platform} successfully`);

        await this.publishStoryCopy(post, socialAccount, content, queuedContent.mediaUrls || post.mediaUrls || []);

        await publishThreadReplies(
          post,
          socialAccount,
          this.platformAdapterFactory.getAdapter(socialAccount.platform),
          result.platformPostId,
          this.logger,
          (text) => this.linksService.decorateContent(post.organizationId, text, { platform: socialAccount.platform, postId: post.id }),
        ).catch((err) => this.logger.warn(`[Scheduler] Thread replies failed: ${err?.message}`));
        await this.postFirstComment(post, socialAccount, result.platformPostId);
      } catch (error) {
        const errorMessage = error?.message || 'Unknown error during publishing';
        const errorStack = error?.stack || '';

        this.logger.error(`[Scheduler] ❌ Failed to publish to platform ${postPlatform.id}`);
        this.logger.error(`[Scheduler] Error: ${errorMessage}`);
        this.logger.error(`[Scheduler] Stack: ${errorStack}`);

        // Update platform-specific status with error
        postPlatform.publishStatus = PublishStatus.FAILED;
        postPlatform.errorMessage = errorMessage;
        await this.postPlatformRepository.save(postPlatform);

        allSucceeded = false;
      }
    }

    // 3. Update post status.
    //
    // A scheduled run that published nothing returns the post to DRAFT so it stays
    // visible and editable — FAILED posts appear in no tab in the UI, which made a
    // failed schedule look as though the post had vanished. The per-platform rows keep
    // the failure and its message.
    const anySucceeded = (post.platforms || []).some(
      (p) => p.publishStatus === PublishStatus.PUBLISHED,
    );

    post.status = allSucceeded
      ? PostStatus.PUBLISHED
      : anySucceeded
        ? PostStatus.PARTIALLY_PUBLISHED
        : PostStatus.DRAFT;
    await this.postRepository.save(post);

    // An evergreen post goes back to the end of its queue; anything else is spent.
    // Counted on any successful platform, so a partial publish still advances.
    if (anySucceeded) {
      await this.contentQueue.onPublished(post);
    }

    // Anything listening on a webhook hears about it too.
    await this.developerService.dispatch(
      post.organizationId,
      anySucceeded ? 'post.published' : 'post.failed',
      {
        postId: post.id,
        title: post.title,
        status: post.status,
        publishedAt,
        platforms: (post.platforms || []).map((platform) => ({
          socialAccountId: platform.socialAccountId,
          status: platform.publishStatus,
          url: platform.publishedUrl,
          error: platform.errorMessage,
        })),
      },
    );

    // Notify org users who opted in (preference-gated; never blocks publishing).
    // Any success gets the "live" email (it lists failures too); only a run that
    // reached nothing gets the failure email.
    if (anySucceeded) {
      await this.notificationEmailService.notifyPostPublished(post);
    } else {
      const failed = (post.platforms || []).find((p) => p.errorMessage);
      await this.notificationEmailService.notifyPostFailed(post, failed?.errorMessage || undefined);
    }

    // 4. Update schedule
    schedule.lastRunAt = publishedAt;

    if (schedule.frequency === ScheduleFrequency.ONCE) {
      // One-time post, mark as inactive
      schedule.isActive = false;
      this.logger.log(`[Scheduler] One-time post ${post.id} completed, marking schedule inactive`);
    } else {
      // Recurring post, calculate next run
      schedule.nextRunAt = this.calculateNextRun(schedule);
      schedule.scheduledFor = schedule.nextRunAt;
      this.logger.log(`[Scheduler] Recurring post ${post.id} next run: ${schedule.nextRunAt}`);
    }

    await this.postScheduleRepository.save(schedule);

    this.logger.log(`[Scheduler] ✅ Post ${post.id} publishing complete (status: ${post.status})`);
    return true;
  }

  /** How late a scheduled post may still go out on its own. */
  private static readonly MAX_LATENESS_MS = 3 * 24 * 60 * 60 * 1000;

  /**
   * A post that came due more than MAX_LATENESS_MS ago.
   *
   * A one-off goes back to draft and its owners are emailed a link that publishes
   * it, so the decision to post late is theirs. A recurring schedule skips the runs
   * it missed and picks up at its next future time — publishing each missed run
   * would put out a burst of stale copies, one per tick, until it caught up.
   */
  private async handleTooLate(schedule: PostSchedule): Promise<void> {
    const post = schedule.post;
    const missedFor = new Date(schedule.scheduledFor);

    if (schedule.frequency === ScheduleFrequency.ONCE) {
      schedule.isActive = false;
      await this.postScheduleRepository.save(schedule);
      post.status = PostStatus.DRAFT;
      await this.postRepository.save(post);
      this.logger.log(`[Scheduler] Post ${post.id} missed its slot (${missedFor.toISOString()}); back to draft`);
      await this.notificationEmailService.notifyPostMissed(post, missedFor);
      return;
    }

    const now = new Date();
    while (schedule.isActive && new Date(schedule.scheduledFor) <= now) {
      const next = this.calculateNextRun(schedule);
      // A custom schedule with no interval never moves; stop rather than spin.
      if (next.getTime() <= new Date(schedule.scheduledFor).getTime()) {
        schedule.isActive = false;
        break;
      }
      schedule.scheduledFor = schedule.nextRunAt = next;
    }
    await this.postScheduleRepository.save(schedule);
    this.logger.log(
      `[Scheduler] Recurring post ${post.id} skipped runs missed since ${missedFor.toISOString()}; ` +
        (schedule.isActive ? `next run ${schedule.scheduledFor.toISOString()}` : 'schedule has ended'),
    );
  }

  /**
   * Calculate the next run time for recurring posts
   */
  private calculateNextRun(schedule: PostSchedule): Date {
    const now = new Date();
    const current = new Date(schedule.scheduledFor);

    switch (schedule.frequency) {
      case ScheduleFrequency.DAILY:
        current.setDate(current.getDate() + 1);
        break;

      case ScheduleFrequency.WEEKLY:
        current.setDate(current.getDate() + 7);
        break;

      case ScheduleFrequency.MONTHLY:
        current.setMonth(current.getMonth() + 1);
        break;

      case ScheduleFrequency.CUSTOM:
        // Use frequencyDetails if available
        if (schedule.frequencyDetails?.interval) {
          const interval = schedule.frequencyDetails.interval;
          const unit = schedule.frequencyDetails.unit || 'days';

          if (unit === 'hours') {
            current.setHours(current.getHours() + interval);
          } else if (unit === 'days') {
            current.setDate(current.getDate() + interval);
          } else if (unit === 'weeks') {
            current.setDate(current.getDate() + (interval * 7));
          } else if (unit === 'months') {
            current.setMonth(current.getMonth() + interval);
          }
        }
        break;

      default:
        // Default to daily if unknown
        current.setDate(current.getDate() + 1);
    }

    // Check if we've passed the end date
    if (schedule.endDate && current > new Date(schedule.endDate)) {
      schedule.isActive = false;
      return current; // Return it anyway, but schedule will be inactive
    }

    return current;
  }

  /**
   * Run every day at midnight to clean up old schedules
   */
  /**
   * Post the first comment, if the post has one and the platform allows it.
   *
   * Never fails the publish: the post is already out, and a missing comment is a
   * smaller problem than a post marked failed that actually went live.
   */

  /**
   * Put a published post out as a story too, when the author chose "feed and story".
   *
   * Facebook and Instagram treat the two surfaces as separate publishes, so this is a
   * second call. A failed story never fails the scheduled post — the feed copy is live —
   * it is recorded on the post's metadata instead.
   */
  private async publishStoryCopy(
    post: Post,
    socialAccount: SocialAccount,
    content: string,
    mediaUrls: string[],
  ): Promise<void> {
    const wantsStory = (post as any).metadata?.shareToStory === true;
    const storyCapable = socialAccount.platform === 'facebook' || socialAccount.platform === 'instagram';

    if (!wantsStory || !storyCapable || post.contentType === ContentType.STORY) return;
    if (!mediaUrls || mediaUrls.length === 0) return;

    let outcome: Record<string, any>;
    try {
      const story = await this.socialAccountsService.publishPost(socialAccount.id, {
        content,
        mediaUrls: [mediaUrls[0]],
        isStory: true,
      });
      outcome = { success: true, platformPostId: story.platformPostId };
      this.logger.log(`[Scheduler] ✅ Story copy published to ${socialAccount.platform}`);
    } catch (error) {
      outcome = { success: false, error: error?.message || 'Unknown error publishing story' };
      this.logger.warn(`[Scheduler] Story copy failed on ${socialAccount.platform}: ${outcome.error}`);
    }

    try {
      const metadata = { ...((post as any).metadata || {}) };
      metadata.storyResults = {
        ...(metadata.storyResults || {}),
        [socialAccount.id]: { ...outcome, at: new Date().toISOString() },
      };
      (post as any).metadata = metadata;
      await this.postRepository.update(post.id, { metadata } as any);
    } catch (error) {
      this.logger.warn(`[Scheduler] Could not record story outcome: ${error?.message}`);
    }
  }

  private async postFirstComment(
    post: Post,
    socialAccount: SocialAccount,
    platformPostId?: string | null,
  ): Promise<void> {
    if (!post.firstComment?.trim() || !platformPostId) return;

    try {
      const adapter = this.platformAdapterFactory.getAdapter(socialAccount.platform);

      if (!canCommentOnOwnPost(adapter)) {
        this.logger.log(
          `[Scheduler] ${socialAccount.platform} has no first comment; skipping for post ${post.id}`,
        );
        return;
      }

      const text = await this.linksService.decorateContent(
        post.organizationId,
        post.firstComment.trim(),
        { platform: socialAccount.platform, postId: post.id },
      );

      await adapter.commentOnOwnPost(socialAccount, platformPostId, text);
      this.logger.log(`[Scheduler] 💬 First comment posted on ${socialAccount.platform}`);
    } catch (error: any) {
      this.logger.warn(
        `[Scheduler] First comment failed on ${socialAccount.platform} for post ${post.id}: ${error.message}`,
      );
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT)
  async handleDailyCleanup() {
    this.logger.log('[Scheduler] Starting daily cleanup...');
    // TODO: Clean up old completed schedules, archive data, etc.
    this.logger.log('[Scheduler] ✅ Daily cleanup complete');
  }
}
