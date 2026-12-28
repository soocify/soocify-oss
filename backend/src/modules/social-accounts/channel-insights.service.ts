import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, Repository } from 'typeorm';
import { SocialAccount } from './entities/social-account.entity';
import { AccountMetricSnapshot } from './entities/account-metric-snapshot.entity';
import { PlatformAdapterFactory } from './adapters/platform-adapter.factory';
import { PlatformPost } from '../../common/interfaces/platform.interface';
import { getErrorMessage } from '../../common/utils';
import { SubscriptionLimitsService } from '../subscriptions/subscription-limits.service';

export interface ChannelGrowth {
  socialAccountId: string;
  platform: string;
  accountName: string;
  followers: number | null;
  followersStart: number | null;
  followerChange: number | null;
  followerChangePercent: number | null;
  postsPublished: number;
  totalEngagement: number;
  totalImpressions: number;
  engagementRate: number | null;
  latestPost: PlatformPost | null;
  error?: string;
}

/**
 * Fetches recent posts and audience metrics from every connected channel, stores a
 * metric snapshot per sync, and derives growth by differencing snapshots over a window.
 */
/**
 * One day's reading of a channel's audience-level figures.
 *
 * A measure the platform did not report is null rather than 0 — "we do not know"
 * and "it was nothing" draw very different lines.
 */
export interface SeriesPoint {
  date: string;
  followers: number | null;
  views: number | null;
  likes: number | null;
  posts: number | null;
}

@Injectable()
export class ChannelInsightsService {
  private readonly logger = new Logger(ChannelInsightsService.name);

  constructor(
    @InjectRepository(SocialAccount)
    private readonly socialAccountRepository: Repository<SocialAccount>,
    @InjectRepository(AccountMetricSnapshot)
    private readonly snapshotRepository: Repository<AccountMetricSnapshot>,
    private readonly platformAdapterFactory: PlatformAdapterFactory,
    private readonly limits: SubscriptionLimitsService,
  ) {}

  /**
   * Pull current audience metrics for one account and record a snapshot.
   */
  async syncAccount(account: SocialAccount): Promise<AccountMetricSnapshot | null> {
    try {
      const adapter = this.platformAdapterFactory.getAdapter(account.platform);
      const metrics = await adapter.getAudienceMetrics(account);

      const snapshot = this.snapshotRepository.create({
        socialAccountId: account.id,
        organizationId: account.organizationId,
        platform: account.platform,
        followers: metrics.followers ?? null,
        following: metrics.following ?? null,
        postsCount: metrics.postsCount ?? null,
        views: metrics.views != null ? String(metrics.views) : null,
        likes: metrics.likes != null ? String(metrics.likes) : null,
        capturedAt: metrics.fetchedAt || new Date(),
        raw: metrics.raw || {},
      });

      const saved = await this.snapshotRepository.save(snapshot);

      // Keep the denormalised counter on the account in step with the snapshot.
      // Use a targeted update so we never overwrite tokens that may have been
      // refreshed inside adapter.getAudienceMetrics().
      const now = new Date();
      const accountPatch: Partial<SocialAccount> = { lastSyncedAt: now };
      if (metrics.followers != null) {
        account.followerCount = metrics.followers;
        accountPatch.followerCount = metrics.followers;
      }
      account.lastSyncedAt = now;
      await this.socialAccountRepository.update(account.id, accountPatch);

      return saved;
    } catch (error) {
      this.logger.warn(
        `Metric sync failed for ${account.platform} account ${account.id}: ${getErrorMessage(error)}`,
      );
      return null;
    }
  }

  /**
   * Snapshot every active account in an organization.
   */
  async syncOrganization(
    organizationId: string,
    options: { automatic?: boolean } = {},
  ): Promise<{ synced: number; failed: number; skipped: number }> {
    const accounts = await this.socialAccountRepository.find({
      where: {
        organizationId,
        isActive: true,
        // The nightly snapshot leaves an account needing reconnection alone; a
        // refresh someone asks for still tries it.
        ...(options.automatic ? { needsReconnect: false } : {}),
      },
    });

    // Channels beyond the plan are skipped here as they are everywhere else.
    // This loop read every active account, so the snapshot job kept spending a
    // platform call on channels the organization is not entitled to read.
    const overLimit = await this.limits.overPlanLimitAccountIds(organizationId);

    let synced = 0;
    let failed = 0;
    let skipped = 0;

    // Sequential: platforms rate-limit per app, and a burst across many accounts is
    // the fastest way to get throttled.
    for (const account of accounts) {
      if (overLimit.has(account.id)) {
        skipped++;
        continue;
      }
      const result = await this.syncAccount(account);
      result ? synced++ : failed++;
    }

    this.logger.log(
      `Synced metrics for organization ${organizationId}: ${synced} succeeded, ${failed} failed`,
    );

    return { synced, failed, skipped };
  }

  /**
   * Growth report across every connected channel for the trailing `days` window.
   */
  async getGrowthReport(organizationId: string, days = 30): Promise<ChannelGrowth[]> {
    const accounts = await this.socialAccountRepository.find({
      where: { organizationId, isActive: true },
    });

    return Promise.all(accounts.map(account => this.buildChannelGrowth(account, days)));
  }

  /**
   * One account's follower history, and the same window immediately before it.
   *
   * Platforms report a current total and no history, so the series is the snapshots
   * this app has taken. The previous window is returned alongside rather than as a
   * single percentage: "up 4%" tells you less than seeing when it moved.
   */
  async getFollowerSeries(
    organizationId: string,
    socialAccountId: string,
    days: number,
  ): Promise<{
    days: number;
    current: SeriesPoint[];
    previous: SeriesPoint[];
    currentGain: number | null;
    previousGain: number | null;
  }> {
    const safeDays = Number.isFinite(days) && days > 0 ? Math.floor(days) : 30;
    const account = await this.socialAccountRepository.findOne({
      where: { id: socialAccountId, organizationId },
    });
    if (!account) {
      return { days: safeDays, current: [], previous: [], currentGain: null, previousGain: null };
    }

    const now = new Date();
    const windowStart = new Date(now.getTime() - safeDays * 86400000);
    const previousStart = new Date(now.getTime() - safeDays * 2 * 86400000);

    const snapshots = await this.snapshotRepository
      .createQueryBuilder('snapshot')
      .where('snapshot.socialAccountId = :socialAccountId', { socialAccountId })
      .andWhere('snapshot.capturedAt >= :previousStart', { previousStart })
      .orderBy('snapshot.capturedAt', 'ASC')
      .getMany();

    // One point per day: several syncs in a day would otherwise draw a jagged line
    // that says nothing about the audience. The last reading of a day wins.
    const perDay = new Map<string, SeriesPoint>();
    for (const snapshot of snapshots) {
      const date = new Date(snapshot.capturedAt).toISOString().slice(0, 10);
      perDay.set(date, {
        date,
        followers: snapshot.followers == null ? null : Number(snapshot.followers),
        views: snapshot.views == null ? null : Number(snapshot.views),
        likes: snapshot.likes == null ? null : Number(snapshot.likes),
        posts: snapshot.postsCount == null ? null : Number(snapshot.postsCount),
      });
    }

    const points = [...perDay.values()].sort((a, b) => a.date.localeCompare(b.date));
    const cutoff = windowStart.toISOString().slice(0, 10);

    const current = points.filter((point) => point.date >= cutoff);
    const previous = points.filter((point) => point.date < cutoff);

    const gain = (series: SeriesPoint[]) => {
      const withFollowers = series.filter((point) => point.followers != null);
      return withFollowers.length >= 2
        ? (withFollowers[withFollowers.length - 1].followers as number) -
            (withFollowers[0].followers as number)
        : null;
    };

    return {
      days: safeDays,
      current,
      previous,
      currentGain: gain(current),
      previousGain: gain(previous),
    };
  }

  /**
   * The most recent post from each connected channel.
   */
  async getLatestPosts(
    organizationId: string,
    days = 30,
  ): Promise<Array<{ platform: string; accountName: string; post: PlatformPost | null }>> {
    const accounts = await this.socialAccountRepository.find({
      where: { organizationId, isActive: true },
    });

    return Promise.all(
      accounts.map(async account => ({
        platform: account.platform,
        accountName: account.accountName,
        post: (await this.fetchRecentPosts(account, days))[0] || null,
      })),
    );
  }

  private async buildChannelGrowth(
    account: SocialAccount,
    days: number,
  ): Promise<ChannelGrowth> {
    const base: ChannelGrowth = {
      socialAccountId: account.id,
      platform: account.platform,
      accountName: account.accountName,
      followers: account.followerCount ?? null,
      followersStart: null,
      followerChange: null,
      followerChangePercent: null,
      postsPublished: 0,
      totalEngagement: 0,
      totalImpressions: 0,
      engagementRate: null,
      latestPost: null,
    };

    try {
      const since = new Date();
      since.setDate(since.getDate() - days);

      const [snapshots, posts] = await Promise.all([
        this.snapshotRepository.find({
          where: {
            socialAccountId: account.id,
            capturedAt: Between(since, new Date()),
          },
          order: { capturedAt: 'ASC' },
        }),
        this.fetchRecentPosts(account, days),
      ]);

      const first = snapshots[0];
      const last = snapshots[snapshots.length - 1];

      if (last?.followers != null) {
        base.followers = last.followers;
      }

      // Growth needs two snapshots; a single one only establishes the baseline.
      if (first?.followers != null && last?.followers != null && snapshots.length > 1) {
        base.followersStart = first.followers;
        base.followerChange = last.followers - first.followers;
        base.followerChangePercent =
          first.followers > 0 ? (base.followerChange / first.followers) * 100 : null;
      }

      base.postsPublished = posts.length;
      base.latestPost = posts[0] || null;

      for (const post of posts) {
        base.totalEngagement +=
          post.analytics?.engagement ??
          (post.analytics?.likes || 0) +
            (post.analytics?.comments || 0) +
            (post.analytics?.shares || 0);
        base.totalImpressions += post.analytics?.impressions || post.analytics?.views || 0;
      }

      base.engagementRate =
        base.totalImpressions > 0 ? (base.totalEngagement / base.totalImpressions) * 100 : null;
    } catch (error) {
      base.error = getErrorMessage(error);
      this.logger.warn(
        `Growth report failed for ${account.platform} account ${account.id}: ${base.error}`,
      );
    }

    return base;
  }

  /**
   * Recent posts newest-first. Never throws: one dead channel must not empty the
   * whole report.
   */
  private async fetchRecentPosts(
    account: SocialAccount,
    days: number,
  ): Promise<PlatformPost[]> {
    try {
      const adapter = this.platformAdapterFactory.getAdapter(account.platform);
      const posts = await adapter.fetchPosts(account, days);

      return posts.sort(
        (a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime(),
      );
    } catch (error) {
      this.logger.warn(
        `Post fetch failed for ${account.platform} account ${account.id}: ${getErrorMessage(error)}`,
      );
      return [];
    }
  }
}
