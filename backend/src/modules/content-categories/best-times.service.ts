import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PostPlatform } from '../posts/entities/post-platform.entity';
import { SocialAccount } from '../social-accounts/entities/social-account.entity';
import { PlatformType, PublishStatus } from '../../common/enums';

/** A weekly slot, in the shape a category's time slots take. */
export interface SuggestedSlot {
  dayOfWeek: number;
  timeOfDay: string;
  /** 'history' when it came from this account's own results. */
  basis: 'history' | 'default';
  averageEngagement?: number;
  postCount?: number;
}

/**
 * Where the industry's usual advice lives, used until an account has posted
 * enough for its own audience to have an opinion. Weekday mornings and early
 * evenings, with the platforms that skew later moved accordingly.
 */
const PLATFORM_DEFAULTS: Partial<Record<PlatformType, [number, string][]>> = {
  [PlatformType.LINKEDIN]: [[2, '08:00'], [3, '08:00'], [4, '12:00']],
  [PlatformType.FACEBOOK]: [[1, '09:00'], [3, '13:00'], [5, '15:00']],
  [PlatformType.INSTAGRAM]: [[1, '11:00'], [3, '14:00'], [6, '10:00']],
  [PlatformType.TWITTER]: [[1, '08:00'], [2, '12:00'], [4, '17:00']],
  [PlatformType.TIKTOK]: [[2, '19:00'], [4, '20:00'], [6, '11:00']],
  [PlatformType.YOUTUBE]: [[4, '17:00'], [5, '15:00'], [6, '10:00']],
  [PlatformType.THREADS]: [[1, '10:00'], [3, '13:00'], [5, '16:00']],
  [PlatformType.PINTEREST]: [[5, '20:00'], [6, '10:00'], [0, '14:00']],
};

const GENERIC_DEFAULTS: [number, string][] = [[1, '09:00'], [3, '13:00'], [5, '16:00']];

/**
 * When this organization's posts have actually done well.
 *
 * Derived from what has been published, not from a blog post about posting times:
 * an account with enough history gets its own answer, and only a quiet account
 * falls back to the general advice — labelled as such, so nobody mistakes a
 * default for a finding.
 */
@Injectable()
export class BestTimesService {
  private readonly logger = new Logger(BestTimesService.name);

  /** Below this many measured posts, an account's own numbers are noise. */
  private static readonly MIN_POSTS_FOR_HISTORY = 8;

  /**
   * How much evidence a slot needs before its own average outweighs the overall one.
   *
   * Expressed as a number of imaginary posts sitting at the account's average: a slot
   * with one post is judged mostly on the average, a slot with twenty almost entirely on
   * itself. Three is deliberately gentle — enough to stop a single post winning, not so
   * much that a genuinely good slot has to wait a month to surface.
   */
  private static readonly PRIOR_WEIGHT = 3;

  constructor(
    @InjectRepository(PostPlatform)
    private readonly postPlatformRepository: Repository<PostPlatform>,
    @InjectRepository(SocialAccount)
    private readonly accountRepository: Repository<SocialAccount>,
  ) {}

  async suggest(
    organizationId: string,
    options: { socialAccountId?: string; limit?: number } = {},
  ): Promise<{ slots: SuggestedSlot[]; basis: 'history' | 'default'; measuredPosts: number }> {
    const limit = options.limit ?? 3;

    const query = this.postPlatformRepository
      .createQueryBuilder('pp')
      .innerJoin('pp.post', 'post')
      .innerJoin('pp.socialAccount', 'account')
      .where('post.organizationId = :organizationId', { organizationId })
      .andWhere('pp.publishStatus = :status', { status: PublishStatus.PUBLISHED })
      .andWhere('pp.publishedAt IS NOT NULL');

    if (options.socialAccountId) {
      query.andWhere('pp.socialAccountId = :accountId', { accountId: options.socialAccountId });
    }

    const published = await query.select(['pp.publishedAt', 'pp.analytics']).getMany();

    const measured = published.filter((row) => this.engagementOf(row) !== null);

    if (measured.length >= BestTimesService.MIN_POSTS_FOR_HISTORY) {
      return {
        slots: this.fromHistory(measured, limit),
        basis: 'history',
        measuredPosts: measured.length,
      };
    }

    return {
      slots: await this.fromDefaults(organizationId, options.socialAccountId, limit),
      basis: 'default',
      measuredPosts: measured.length,
    };
  }

  /** Average engagement per weekday-and-hour, best first. */
  private fromHistory(rows: PostPlatform[], limit: number): SuggestedSlot[] {
    const buckets = new Map<string, { total: number; count: number }>();

    for (const row of rows) {
      const engagement = this.engagementOf(row);
      if (engagement === null) continue;

      const published = new Date(row.publishedAt);
      const key = `${published.getUTCDay()}-${published.getUTCHours()}`;
      const bucket = buckets.get(key) || { total: 0, count: 0 };

      bucket.total += engagement;
      bucket.count++;
      buckets.set(key, bucket);
    }

    // The average across everything published, which thin slots are pulled towards.
    const overallTotal = [...buckets.values()].reduce((sum, bucket) => sum + bucket.total, 0);
    const overallCount = [...buckets.values()].reduce((sum, bucket) => sum + bucket.count, 0);
    const overallMean = overallCount ? overallTotal / overallCount : 0;

    return [...buckets.entries()]
      .map(([key, bucket]) => {
        const [day, hour] = key.split('-').map(Number);
        const average = bucket.total / bucket.count;

        // Ranked on a score that starts at the overall average and moves towards the
        // slot's own as evidence accumulates, rather than on the raw average.
        //
        // A raw average puts a slot with one lucky post above one with ten steady ones —
        // which is what this did, recommending two slots backed by a single post each
        // over a Monday with ten behind it. With 168 weekday-hour slots and a few
        // hundred posts, most buckets are far too thin to speak for themselves.
        //
        // The reported average stays the real one; only the ordering is smoothed, so
        // nobody is shown a number that was never measured.
        const score =
          (bucket.total + BestTimesService.PRIOR_WEIGHT * overallMean) /
          (bucket.count + BestTimesService.PRIOR_WEIGHT);

        return {
          dayOfWeek: day,
          timeOfDay: `${String(hour).padStart(2, '0')}:00`,
          basis: 'history' as const,
          averageEngagement: Math.round(average * 10) / 10,
          postCount: bucket.count,
          score,
        };
      })
      // Ties break towards more evidence.
      .sort((a, b) => b.score - a.score || b.postCount - a.postCount)
      .slice(0, limit)
      .map(({ score: _score, ...slot }) => slot);
  }

  /** The general advice for whichever platforms this organization actually uses. */
  private async fromDefaults(
    organizationId: string,
    socialAccountId: string | undefined,
    limit: number,
  ): Promise<SuggestedSlot[]> {
    const accounts = await this.accountRepository.find({
      where: socialAccountId
        ? { id: socialAccountId, organizationId }
        : { organizationId, isActive: true },
    });

    const platform = accounts[0]?.platform;
    const times = (platform && PLATFORM_DEFAULTS[platform]) || GENERIC_DEFAULTS;

    return times.slice(0, limit).map(([dayOfWeek, timeOfDay]) => ({
      dayOfWeek,
      timeOfDay,
      basis: 'default' as const,
    }));
  }

  /**
   * Engagement as the platform reported it. Adapters store different names, so
   * the common ones are added up rather than insisting on one shape.
   */
  private engagementOf(row: PostPlatform): number | null {
    const analytics = (row as any).analytics;
    if (!analytics) return null;

    if (typeof analytics.engagement === 'number') return analytics.engagement;

    const parts = ['likes', 'comments', 'shares', 'saves', 'reactions', 'retweets'];
    const total = parts.reduce(
      (sum, key) => sum + (typeof analytics[key] === 'number' ? analytics[key] : 0),
      0,
    );

    return total > 0 ? total : null;
  }
}
