import { Injectable, NotFoundException, ForbiddenException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, Between, MoreThan, MoreThanOrEqual, LessThanOrEqual } from 'typeorm';
import { Post } from '../posts/entities/post.entity';
import { PostPlatform } from '../posts/entities/post-platform.entity';
import { PostSchedule } from '../posts/entities/post-schedule.entity';
import { SocialAccount } from '../social-accounts/entities/social-account.entity';
import { PostStatus } from '../../common/enums';
import { SubscriptionLimitsService } from '../subscriptions/subscription-limits.service';

interface AnalyticsQuery {
  startDate?: Date;
  endDate?: Date;
  clientId?: string;
  socialAccountId?: string;
}

export interface PostAnalytics {
  impressions: number;
  reach: number;
  engagement: number;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
  clicks: number;
  videoViews?: number;
}

@Injectable()
export class AnalyticsService {
  constructor(
    @InjectRepository(Post)
    private readonly postRepository: Repository<Post>,
    @InjectRepository(PostPlatform)
    private readonly postPlatformRepository: Repository<PostPlatform>,
    @InjectRepository(PostSchedule)
    private readonly postScheduleRepository: Repository<PostSchedule>,
    @InjectRepository(SocialAccount)
    private readonly socialAccountRepository: Repository<SocialAccount>,
    // Which channels the plan still covers — the same rule the channel list uses.
    private readonly limitsService: SubscriptionLimitsService,
  ) {}

  /**
   * Aggregated overview for the main dashboard: headline stats (with
   * month-over-month deltas), recent published-post performance, and the next
   * few upcoming scheduled posts — all scoped to the organization.
   */
  /**
   * The dashboard's headline figures.
   *
   * `retentionDays` is the plan's analytics window; -1 keeps everything. The
   * comparison period is the same length immediately before, so a seven-day plan
   * reads "this week against last week" rather than a month it cannot see.
   */
  async getDashboard(organizationId: string, retentionDays = -1, clientId?: string) {
    const now = new Date();
    const DAY_MS = 24 * 60 * 60 * 1000;

    // The window the figures cover. A plan with no retention limit keeps the
    // month-over-month comparison this dashboard has always shown.
    const windowDays = retentionDays === -1 ? 30 : retentionDays;
    const monthAgo = new Date(now.getTime() - windowDays * DAY_MS);
    const twoMonthsAgo = new Date(now.getTime() - 2 * windowDays * DAY_MS);

    // Nothing older than the plan allows is counted at all.
    const earliest = retentionDays === -1 ? null : monthAgo;

    const pctChange = (current: number, previous: number): number => {
      if (previous === 0) return current > 0 ? 100 : 0;
      return Math.round(((current - previous) / previous) * 100);
    };

    const clientFilter = clientId ? { clientId } : {};

    // --- Post counts (exclude templates) ---
    const [totalPosts, postsThisMonth, postsPrevMonth] = await Promise.all([
      this.postRepository.count({
        where: {
          organizationId,
          isTemplate: false,
          ...clientFilter,
          // "Total" means total within the window the plan covers. Counting the
          // whole history here is what showed 658 posts beside figures that only
          // described seven days.
          ...(earliest ? { createdAt: MoreThanOrEqual(earliest) } : {}),
        },
      }),
      this.postRepository.count({
        where: {
          organizationId,
          isTemplate: false,
          ...clientFilter,
          createdAt: Between(monthAgo, now),
        },
      }),
      this.postRepository.count({
        where: {
          organizationId,
          isTemplate: false,
          ...clientFilter,
          createdAt: Between(twoMonthsAgo, monthAgo),
        },
      }),
    ]);

    // --- Upcoming scheduled posts ---
    const upcomingSchedules = await this.postScheduleRepository.find({
      where: {
        isActive: true,
        scheduledFor: MoreThan(now),
        post: { organizationId, ...clientFilter },
      },
      relations: ['post', 'post.platforms', 'post.platforms.socialAccount', 'post.client'],
      order: { scheduledFor: 'ASC' },
      take: 5,
    });
    const scheduledCount = await this.postScheduleRepository.count({
      where: {
        isActive: true,
        scheduledFor: MoreThan(now),
        post: { organizationId, ...clientFilter },
      },
    });

    // --- Reach / engagement from published posts ---
    const allPublished = await this.postRepository.find({
      where: {
        organizationId,
        status: PostStatus.PUBLISHED,
        ...clientFilter,
        ...(earliest ? { createdAt: MoreThanOrEqual(earliest) } : {}),
      },
      relations: ['platforms', 'platforms.socialAccount', 'client'],
      order: { createdAt: 'DESC' },
    });

    /**
     * Channels the plan no longer covers are left out of the figures entirely.
     *
     * Those channels are greyed in the sidebar and `assertWithinPlan` already
     * refuses to sync, publish or report on them — but the dashboard read every
     * post in the organization, so a downgraded account's reach kept arriving in
     * the headline numbers and its posts kept appearing in the recent list. The
     * figures said one thing and the rest of the product said another.
     *
     * A post published to several channels is not dropped: only the readings from
     * the uncovered ones are, so a post that also went to a covered channel still
     * counts for that channel alone.
     */
    const overLimitAccounts = await this.limitsService.overPlanLimitAccountIds(organizationId);
    const covered = (platform: PostPlatform): boolean =>
      !platform.socialAccountId || !overLimitAccounts.has(platform.socialAccountId);

    const publishedPosts = allPublished
      .map((post) => ({ ...post, platforms: (post.platforms || []).filter(covered) }) as Post)
      // Nothing left to report on: the post only ever went to uncovered channels.
      .filter((post) => (post.platforms || []).length > 0);

    const totals = this.calculateAggregatedAnalytics(publishedPosts);
    const engagementRate =
      totals.impressions > 0
        ? Math.round((totals.engagement / totals.impressions) * 1000) / 10
        : totals.reach > 0
          ? Math.round((totals.engagement / totals.reach) * 1000) / 10
          : 0;

    // Month-over-month reach delta based on when posts were created.
    const reachThisMonth = this.calculateAggregatedAnalytics(
      publishedPosts.filter((p) => p.createdAt >= monthAgo),
    ).reach;
    const reachPrevMonth = this.calculateAggregatedAnalytics(
      publishedPosts.filter((p) => p.createdAt >= twoMonthsAgo && p.createdAt < monthAgo),
    ).reach;

    const recentPosts = publishedPosts.slice(0, 5).map((post) => {
      const a = this.calculatePostAnalytics(post.platforms || []);
      return {
        id: post.id,
        title: post.title || (post.content ? post.content.slice(0, 60) : 'Untitled post'),
        status: post.status,
        createdAt: post.createdAt,
        client: post.client ? { id: post.client.id, name: post.client.name } : null,
        platforms: (post.platforms || [])
          .map((pl) => pl.socialAccount?.platform)
          .filter(Boolean),
        reach: a.reach,
        // Video views where the platform reports them, otherwise impressions.
        views: a.videoViews || a.impressions || 0,
        engagement: a.engagement,
        likes: a.likes,
        comments: a.comments,
        shares: a.shares,
        // Per-platform breakdown for the expandable row.
        platformBreakdown: (post.platforms || [])
          .filter((pl) => pl.socialAccount?.platform)
          .map((pl) => {
            const an = pl.analytics || {};
            return {
              platform: pl.socialAccount!.platform,
              accountName: pl.socialAccount?.accountName || null,
              reach: an.reach || 0,
              // Video views where the platform reports them, otherwise impressions.
              views: an.videoViews || an.impressions || 0,
              engagement: an.engagement || 0,
              likes: an.likes || 0,
              comments: an.comments || 0,
              shares: an.shares || 0,
            };
          }),
      };
    });

    const upcomingPosts = upcomingSchedules
      .filter((s) => s.post)
      .map((s) => ({
        id: s.id,
        postId: s.post.id,
        title: s.post.title || (s.post.content ? s.post.content.slice(0, 60) : 'Untitled post'),
        scheduledFor: s.scheduledFor,
        client: s.post.client ? { id: s.post.client.id, name: s.post.client.name } : null,
        platforms: (s.post.platforms || [])
          .map((pl) => pl.socialAccount?.platform)
          .filter(Boolean),
      }));

    return {
      stats: {
        totalPosts,
        totalPostsChange: pctChange(postsThisMonth, postsPrevMonth),
        scheduled: scheduledCount,
        totalReach: totals.reach,
        totalReachChange: pctChange(reachThisMonth, reachPrevMonth),
        engagementRate,
      },
      recentPosts,
      upcomingPosts,
      // What the figures above actually describe, so the dashboard can say so
      // rather than leaving "+11% from last month" to be read literally.
      period: {
        retentionDays,
        windowDays,
        from: monthAgo,
        to: now,
        // The comparison the percentages are against.
        comparedToFrom: twoMonthsAgo,
        comparedToTo: monthAgo,
      },
    };
  }

  async getAnalytics(organizationId: string, query: AnalyticsQuery) {
    const qb = this.postRepository
      .createQueryBuilder('post')
      .leftJoinAndSelect('post.platforms', 'platform')
      .leftJoinAndSelect('platform.socialAccount', 'socialAccount')
      .leftJoinAndSelect('post.client', 'client')
      .where('post.organizationId = :organizationId', { organizationId })
      .andWhere('post.status IN (:...statuses)', {
        statuses: [PostStatus.PUBLISHED, PostStatus.PARTIALLY_PUBLISHED],
      });

    if (query.clientId) {
      qb.andWhere('post.clientId = :clientId', { clientId: query.clientId });
    }

    // Match the post's effective publish timestamp (platform.publishedAt, falling
    // back to post.createdAt) so imported/synced posts whose createdAt differs from
    // their platform publish date are counted in the same window as the post table.
    const dateClauses: string[] = [];
    const dateParams: Record<string, Date | string> = {};
    if (query.startDate) {
      dateClauses.push('COALESCE(pp.published_at, post.created_at) >= :startDate');
      dateParams.startDate = query.startDate;
    }
    if (query.endDate) {
      dateClauses.push('COALESCE(pp.published_at, post.created_at) <= :endDate');
      dateParams.endDate = query.endDate;
    }

    if (query.socialAccountId) {
      dateParams.socialAccountId = query.socialAccountId;
      const dateSql = dateClauses.length ? ` AND ${dateClauses.join(' AND ')}` : '';
      qb.andWhere(
        `EXISTS (SELECT 1 FROM post_platforms pp WHERE pp.post_id = post.id AND pp.social_account_id = :socialAccountId${dateSql})`,
        dateParams,
      );
    } else if (dateClauses.length) {
      const ppDateSql = dateClauses.join(' AND ');
      const postDateSql = dateClauses
        .map((c) => c.replace('COALESCE(pp.published_at, post.created_at)', 'post.created_at'))
        .join(' AND ');
      qb.andWhere(
        `(EXISTS (SELECT 1 FROM post_platforms pp WHERE pp.post_id = post.id AND ${ppDateSql}) OR (NOT EXISTS (SELECT 1 FROM post_platforms pp WHERE pp.post_id = post.id) AND ${postDateSql}))`,
        dateParams,
      );
    }

    qb.orderBy('post.createdAt', 'DESC');

    let filteredPosts = await qb.getMany();

    /*
     * Channels beyond the plan are left out here for the reason the dashboard
     * already leaves them out: they are greyed in the sidebar, refused by sync
     * and excluded from scheduling, so counting their readings on this page
     * made the charts disagree with the rest of the product — a downgraded
     * channel kept drawing its own line and adding to the headline totals.
     *
     * The filter lived only in getDashboard, and this page is served by a
     * different method, so it never applied here.
     *
     * A post published to several channels is not dropped: only the readings
     * from uncovered ones are, so a post that also went to a covered channel
     * still counts for that channel alone.
     */
    const overLimitAccounts = await this.limitsService.overPlanLimitAccountIds(organizationId);
    const covered = (platform: PostPlatform): boolean =>
      (!platform.socialAccountId || !overLimitAccounts.has(platform.socialAccountId)) &&
      (!query.socialAccountId || platform.socialAccountId === query.socialAccountId);

    filteredPosts = filteredPosts
      .map((post) => ({ ...post, platforms: (post.platforms || []).filter(covered) }) as Post)
      .filter((post) => (post.platforms || []).length > 0);

    // Calculate aggregate analytics
    const aggregatedAnalytics = this.calculateAggregatedAnalytics(filteredPosts);

    // Get posts with analytics data
    const postsWithAnalytics = filteredPosts.map(post => {
      const postAnalytics = this.calculatePostAnalytics(post.platforms || []);

      return {
        id: post.id,
        title: post.title,
        content: post.content,
        contentType: post.contentType,
        mediaUrls: post.mediaUrls,
        createdAt: post.createdAt,
        client: post.client ? {
          id: post.client.id,
          name: post.client.name,
          companyName: post.client.companyName,
        } : null,
        platforms: post.platforms?.map(platform => ({
          id: platform.id,
          socialAccountId: platform.socialAccountId,
          platform: platform.socialAccount?.platform,
          accountName: platform.socialAccount?.accountName,
          platformPostId: platform.platformPostId,
          publishedAt: platform.publishedAt,
          analytics: platform.analytics || {},
        })),
        analytics: postAnalytics,
      };
    });

    return {
      summary: aggregatedAnalytics,
      posts: postsWithAnalytics,
      totalPosts: filteredPosts.length,
    };
  }

  async getPostAnalytics(postId: string, organizationId: string) {
    const post = await this.postRepository.findOne({
      where: { id: postId, organizationId },
      relations: ['platforms', 'platforms.socialAccount', 'client'],
    });

    if (!post) {
      throw new NotFoundException('Post not found');
    }

    const postAnalytics = this.calculatePostAnalytics(post.platforms || []);

    return {
      id: post.id,
      title: post.title,
      content: post.content,
      contentType: post.contentType,
      mediaUrls: post.mediaUrls,
      createdAt: post.createdAt,
      client: post.client ? {
        id: post.client.id,
        name: post.client.name,
        companyName: post.client.companyName,
      } : null,
      platforms: post.platforms?.map(platform => ({
        id: platform.id,
        socialAccountId: platform.socialAccountId,
        platform: platform.socialAccount?.platform,
        accountName: platform.socialAccount?.accountName,
        platformPostId: platform.platformPostId,
        publishedAt: platform.publishedAt,
        publishStatus: platform.publishStatus,
        analytics: platform.analytics || {},
      })),
      analytics: postAnalytics,
    };
  }

  async getSocialAccountAnalytics(
    socialAccountId: string,
    organizationId: string,
    query: AnalyticsQuery,
  ) {
    const socialAccount = await this.socialAccountRepository.findOne({
      where: { id: socialAccountId, organizationId },
    });

    if (!socialAccount) {
      throw new NotFoundException('Social account not found');
    }

    // Reading one channel directly obeys the same cap as reading them all.
    // Without this the channel struck through in the sidebar still opened a
    // complete insights page from its own link.
    const overLimitIds = await this.limitsService.overPlanLimitAccountIds(organizationId);
    if (overLimitIds.has(socialAccountId)) {
      throw new ForbiddenException(
        'This channel is beyond what your plan covers. Upgrade, or disconnect another channel, to see its analytics.',
      );
    }

    const whereConditions: any = {
      socialAccountId,
    };

    // Same rule as above: either end of the range applies on its own, so the
    // retention clamp's start date is not silently dropped.
    if (query.startDate && query.endDate) {
      whereConditions.publishedAt = Between(query.startDate, query.endDate);
    } else if (query.startDate) {
      whereConditions.publishedAt = MoreThanOrEqual(query.startDate);
    } else if (query.endDate) {
      whereConditions.publishedAt = LessThanOrEqual(query.endDate);
    }

    const postPlatforms = await this.postPlatformRepository.find({
      where: whereConditions,
      relations: ['post', 'post.client', 'socialAccount'],
      order: { publishedAt: 'DESC' },
    });

    const aggregatedAnalytics = this.calculateAggregatedAnalyticsFromPlatforms(postPlatforms);

    const postsWithAnalytics = postPlatforms
      .filter(pp => pp.post)
      .map(postPlatform => ({
        id: postPlatform.post.id,
        title: postPlatform.post.title,
        content: postPlatform.post.content,
        contentType: postPlatform.post.contentType,
        mediaUrls: postPlatform.post.mediaUrls,
        publishedAt: postPlatform.publishedAt,
        platformPostId: postPlatform.platformPostId,
        publishStatus: postPlatform.publishStatus,
        client: postPlatform.post.client ? {
          id: postPlatform.post.client.id,
          name: postPlatform.post.client.name,
          companyName: postPlatform.post.client.companyName,
        } : null,
        analytics: postPlatform.analytics || {},
      }));

    return {
      socialAccount: {
        id: socialAccount.id,
        platform: socialAccount.platform,
        accountName: socialAccount.accountName,
        followerCount: socialAccount.followerCount,
        profileImageUrl: socialAccount.profileImageUrl,
      },
      summary: aggregatedAnalytics,
      posts: postsWithAnalytics,
      totalPosts: postsWithAnalytics.length,
    };
  }

  async getClientAnalytics(
    clientId: string,
    organizationId: string,
    query: AnalyticsQuery,
  ) {
    return this.getAnalytics(organizationId, {
      ...query,
      clientId,
    });
  }

  private calculatePostAnalytics(platforms: PostPlatform[]): PostAnalytics {
    const analytics: PostAnalytics = {
      impressions: 0,
      reach: 0,
      engagement: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      saves: 0,
      clicks: 0,
      videoViews: 0,
    };

    platforms.forEach(platform => {
      if (platform.analytics) {
        analytics.impressions += platform.analytics.impressions || 0;
        analytics.reach += platform.analytics.reach || 0;
        analytics.engagement += platform.analytics.engagement || 0;
        analytics.likes += platform.analytics.likes || 0;
        analytics.comments += platform.analytics.comments || 0;
        analytics.shares += platform.analytics.shares || 0;
        analytics.saves += platform.analytics.saves || 0;
        analytics.clicks += platform.analytics.clicks || 0;
        analytics.videoViews += platform.analytics.videoViews || 0;
      }
    });

    return analytics;
  }

  private calculateAggregatedAnalytics(posts: Post[]) {
    const analytics: PostAnalytics = {
      impressions: 0,
      reach: 0,
      engagement: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      saves: 0,
      clicks: 0,
      videoViews: 0,
    };

    posts.forEach(post => {
      if (post.platforms) {
        const postAnalytics = this.calculatePostAnalytics(post.platforms);
        analytics.impressions += postAnalytics.impressions;
        analytics.reach += postAnalytics.reach;
        analytics.engagement += postAnalytics.engagement;
        analytics.likes += postAnalytics.likes;
        analytics.comments += postAnalytics.comments;
        analytics.shares += postAnalytics.shares;
        analytics.saves += postAnalytics.saves;
        analytics.clicks += postAnalytics.clicks;
        analytics.videoViews = (analytics.videoViews || 0) + (postAnalytics.videoViews || 0);
      }
    });

    return analytics;
  }

  private calculateAggregatedAnalyticsFromPlatforms(postPlatforms: PostPlatform[]) {
    const analytics: PostAnalytics = {
      impressions: 0,
      reach: 0,
      engagement: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      saves: 0,
      clicks: 0,
      videoViews: 0,
    };

    postPlatforms.forEach(platform => {
      if (platform.analytics) {
        analytics.impressions += platform.analytics.impressions || 0;
        analytics.reach += platform.analytics.reach || 0;
        analytics.engagement += platform.analytics.engagement || 0;
        analytics.likes += platform.analytics.likes || 0;
        analytics.comments += platform.analytics.comments || 0;
        analytics.shares += platform.analytics.shares || 0;
        analytics.saves += platform.analytics.saves || 0;
        analytics.clicks += platform.analytics.clicks || 0;
        analytics.videoViews += platform.analytics.videoViews || 0;
      }
    });

    return analytics;
  }
}
