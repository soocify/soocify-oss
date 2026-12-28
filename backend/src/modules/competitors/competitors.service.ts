import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { PlatformType } from '../../common/enums';
import { getErrorMessage } from '../../common/utils';
import { PlatformAdapterFactory } from '../social-accounts/adapters/platform-adapter.factory';
import { SocialAccount } from '../social-accounts/entities/social-account.entity';
import { PostPlatform } from '../posts/entities/post-platform.entity';
import { CompetitorAccount } from './entities/competitor-account.entity';
import { CompetitorSnapshot } from './entities/competitor-snapshot.entity';
import { CompetitorPost } from './entities/competitor-post.entity';
import {
  CompetitorSyncRun,
  SyncRunStatus,
  SyncTrigger,
} from './entities/competitor-sync-run.entity';
import { CreateCompetitorDto } from './dto/create-competitor.dto';
import { ScraperRegistry } from './scrapers/scraper.registry';
import { PublicPost, PublicProfile } from '../../common/interfaces/platform.interface';
import { ConfigService } from '@nestjs/config';
import { CreditsService } from '../credits/credits.service';
import { TransactionReason } from '../credits/entities/credit-transaction.entity';

/**
 * Benchmarking against competitors' public data.
 *
 * The comparison is built on engagement relative to audience size, not on absolute
 * delivery. Impressions and reach are owner-only on every platform, so we hold them for
 * your own accounts and never for a competitor's — comparing the two would be comparing
 * a number against a blank.
 */
@Injectable()
export class CompetitorsService {
  private readonly logger = new Logger(CompetitorsService.name);

  constructor(
    @InjectRepository(CompetitorAccount)
    private readonly competitorRepository: Repository<CompetitorAccount>,
    @InjectRepository(CompetitorSnapshot)
    private readonly snapshotRepository: Repository<CompetitorSnapshot>,
    @InjectRepository(CompetitorPost)
    private readonly competitorPostRepository: Repository<CompetitorPost>,
    @InjectRepository(CompetitorSyncRun)
    private readonly syncRunRepository: Repository<CompetitorSyncRun>,
    @InjectRepository(SocialAccount)
    private readonly socialAccountRepository: Repository<SocialAccount>,
    @InjectRepository(PostPlatform)
    private readonly postPlatformRepository: Repository<PostPlatform>,
    private readonly platformAdapterFactory: PlatformAdapterFactory,
    private readonly scrapers: ScraperRegistry,
    private readonly credits: CreditsService,
    private readonly config: ConfigService,
  ) {}

  /**
   * What a run costs, given how many posts it returned.
   *
   * Rounded to whole cents, because the wallet is stored as numeric(10,2). Returning a
   * finer number would not charge it — Postgres rounds on insert — and the run log would
   * then disagree with the balance it claims to explain. Rounding here keeps the check,
   * the charge and the audit row all quoting the same figure.
   *
   * The practical floor is a cent: the base alone rounds up to $0.01, so no successful
   * run is ever free.
   */
  /** Ceiling on one fetch. A hung scrape otherwise holds the run open forever. */
  private readonly FETCH_TIMEOUT_MS = Number(process.env.COMPETITOR_FETCH_TIMEOUT_MS || 180_000);

  private async withTimeout<T>(work: Promise<T>, label: string): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        work,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`${label} timed out after ${Math.round(this.FETCH_TIMEOUT_MS / 1000)}s`)),
            this.FETCH_TIMEOUT_MS,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private priceRun(postsFound: number): number {
    const base = Number(this.config.get('competitors.baseCost') ?? 0.005);
    const perPost = Number(this.config.get('competitors.perPostCost') ?? 0.001);
    const ceiling = Number(this.config.get('competitors.maxCostPerRun') ?? 0.25);

    const raw = Math.min(base + perPost * postsFound, ceiling);
    return Math.round(raw * 100) / 100;
  }

  /**
   * Whether a competitor can be read on this platform at all, by either route.
   *
   * The API is always preferred — it is stable, permitted, and richer. Scraping is a
   * fallback for platforms that publish no competitor API, and only when explicitly
   * enabled.
   */
  private canTrack(platform: PlatformType): boolean {
    return (
      this.platformAdapterFactory.getAdapter(platform).supportsPublicLookup ||
      this.scrapers.supports(platform)
    );
  }

  /**
   * Read a public profile by whichever route this platform supports.
   *
   * The official API is preferred where the platform has one, but "this platform supports
   * public lookup" is not the same as "this organization can use it" — Instagram's
   * business_discovery needs an Instagram Business account linked to a Page you own, and
   * without one it fails for every competitor rather than for a particular handle. That
   * is a condition of the caller's setup, not of the competitor, so it falls back to the
   * scraper instead of failing the sync.
   */
  private async readProfile(
    platform: PlatformType,
    handle: string,
    account?: SocialAccount,
  ): Promise<PublicProfile> {
    const adapter = this.platformAdapterFactory.getAdapter(platform);

    if (adapter.supportsPublicLookup) {
      try {
        const profile = await adapter.fetchPublicProfile(handle, account);
        this.logger.log(
          `${platform}/${handle}: fetched profile via official API${
            platform === PlatformType.INSTAGRAM ? ' (business_discovery)' : ''
          }`,
        );
        return profile;
      } catch (error) {
        this.logger.warn(
          `${platform}/${handle}: the official lookup failed (${error.message}) — ` +
            `falling back to the scraper.`,
        );
      }
    }

    this.logger.log(`${platform}/${handle}: fetching profile via scraper`);
    return this.scrapers.run(() => this.scrapers.get(platform).scrapeProfile(handle));
  }

  private async readPosts(
    platform: PlatformType,
    handle: string,
    days: number,
    account?: SocialAccount,
  ): Promise<PublicPost[]> {
    const adapter = this.platformAdapterFactory.getAdapter(platform);

    if (adapter.supportsPublicLookup) {
      try {
        const posts = await adapter.fetchPublicPosts(handle, days, account);
        this.logger.log(
          `${platform}/${handle}: fetched ${posts.length} posts via official API${
            platform === PlatformType.INSTAGRAM ? ' (business_discovery)' : ''
          }`,
        );
        return posts;
      } catch (error) {
        this.logger.warn(
          `${platform}/${handle}: the official post lookup failed (${error.message}) — ` +
            `falling back to the scraper.`,
        );
      }
    }

    this.logger.log(`${platform}/${handle}: fetching posts (${days}d) via scraper`);
    return this.scrapers.run(() => this.scrapers.get(platform).scrapePosts(handle, days));
  }

  /**
   * Platforms a competitor can actually be tracked on, and whether this organization has
   * connected an account there.
   *
   * Both facts matter and they are different constraints. A platform has to publish data
   * about accounts nobody connected, and you have to be on it yourself — tracking a rival
   * on a channel you do not use gives a table with nothing to compare against.
   */
  async getSupportedPlatforms(organizationId: string) {
    const viaApi = this.platformAdapterFactory
      .getAllAdapters()
      .filter(adapter => adapter.supportsPublicLookup)
      .map(adapter => adapter.platform);

    const viaScraper = this.scrapers.isEnabled()
      ? this.scrapers.availablePlatforms().map(s => s.platform as PlatformType)
      : [];

    const trackable = [...new Set([...viaApi, ...viaScraper])];

    const connected = await this.socialAccountRepository.find({
      where: { organizationId, isActive: true },
      select: ['platform'],
    });
    const connectedPlatforms = new Set(connected.map(account => account.platform));

    // Every platform worth showing: the ones you are on, plus the ones you could track
    // if you connected them. Listing a connected platform that cannot be tracked — and
    // saying so — is more useful than hiding it and leaving an empty dropdown.
    const relevant = [...new Set([...trackable, ...connectedPlatforms])];

    return {
      platforms: relevant.map(platform => ({
        platform,
        connected: connectedPlatforms.has(platform),
        trackable: trackable.includes(platform),
        // Surfaced so the UI can be honest about which numbers are API-backed and which
        // come from a page that may stop parsing at any time.
        source: viaApi.includes(platform)
          ? 'api'
          : viaScraper.includes(platform)
            ? 'scraper'
            : null,
        limitations:
          this.scrapers.availablePlatforms().find(s => s.platform === platform)
            ?.limitations ?? null,
      })),
      scrapingEnabled: this.scrapers.isEnabled(),
    };
  }

  async list(organizationId: string, clientId?: string): Promise<CompetitorAccount[]> {
    return this.competitorRepository.find({
      where: { organizationId, ...(clientId ? { clientId } : {}) },
      order: { platform: 'ASC', handle: 'ASC' },
    });
  }

  /**
   * Add a competitor and resolve it in the background.
   *
   * Resolving up front would validate the handle immediately, but a browser scrape
   * through a residential proxy takes 30-60 seconds and the caller is a dialog someone is
   * staring at. The row is created first and populated by a sync that outlives the
   * request, so closing or refreshing the page does not abandon the work.
   *
   * A bad handle therefore surfaces as lastSyncError on the row rather than as an error
   * from this call — which the UI already renders, since sources fail routinely anyway.
   */
  async add(
    organizationId: string,
    dto: CreateCompetitorDto,
  ): Promise<CompetitorAccount> {
    if (!this.canTrack(dto.platform)) {
      throw new BadRequestException(
        `${dto.platform} does not publish data about accounts you have not connected, ` +
          `so competitors cannot be tracked there.`,
      );
    }

    const ownAccount = await this.findAccountForPlatform(dto.platform, organizationId);
    if (!ownAccount) {
      throw new BadRequestException(
        `Connect your own ${dto.platform} account first — there is nothing to compare a ` +
          `competitor against until then.`,
      );
    }

    const handle = dto.handle.trim().replace(/^@/, '');
    const existing = await this.competitorRepository.findOne({
      where: {
        organizationId,
        clientId: dto.clientId ?? IsNull(),
        platform: dto.platform,
        handle,
      },
    });

    if (existing) {
      throw new BadRequestException(`${handle} is already tracked on ${dto.platform}`);
    }

    const competitor = this.competitorRepository.create({
      organizationId,
      clientId: dto.clientId ?? null,
      platform: dto.platform,
      handle,
      // Everything below is filled in by the first sync. lastSyncedAt staying null is
      // what tells the UI this row is still being fetched.
      platformAccountId: null,
      displayName: null,
      profileImageUrl: null,
      followerCount: null,
      isActive: true,
      lastSyncedAt: null,
      lastSyncError: null,
    });

    const saved = await this.competitorRepository.save(competitor);

    // Deliberately not awaited. The request returns as soon as the row exists; the scrape
    // continues in this process and writes its result whether or not the client is still
    // listening. Errors are recorded on the row by sync() itself.
    void this.sync(saved.id, organizationId).catch(error =>
      this.logger.warn(`First sync for ${handle} failed: ${getErrorMessage(error)}`),
    );

    return saved;
  }

  async remove(id: string, organizationId: string): Promise<void> {
    const competitor = await this.competitorRepository.findOne({
      where: { id, organizationId },
    });

    if (!competitor) {
      throw new NotFoundException('Competitor not found');
    }

    // Snapshots and posts cascade from the foreign keys.
    await this.competitorRepository.remove(competitor);
  }

  /**
   * Refresh one competitor: a follower snapshot plus their recent public posts.
   */
  async sync(
    id: string,
    organizationId: string,
    days = 30,
    trigger: SyncTrigger = SyncTrigger.MANUAL,
    userId?: string,
  ) {
    const competitor = await this.competitorRepository.findOne({
      where: { id, organizationId },
    });

    if (!competitor) {
      throw new NotFoundException('Competitor not found');
    }

    // Checked before any scraping, against the cheapest a run can be. A run costs
    // metered residential bandwidth whether or not it is paid for, so the refusal has to
    // come first — and it is recorded, so "nothing happened" is explainable later.
    const balance = await this.credits.getCreditBalance(organizationId);
    const minimumCost = this.priceRun(0);

    if (balance.balance < minimumCost) {
      const message =
        `Not enough credits to refresh ${competitor.handle}. A refresh starts at ` +
        `$${minimumCost.toFixed(3)} and the balance is $${balance.balance.toFixed(2)}.`;

      competitor.lastSyncError = message;
      await this.competitorRepository.save(competitor);

      await this.recordRun({
        competitor,
        organizationId,
        userId,
        trigger,
        days,
        status: SyncRunStatus.SKIPPED_NO_CREDITS,
        error: message,
      });

      throw new BadRequestException(message);
    }

    const borrowedAccount = await this.findAccountForPlatform(
      competitor.platform,
      organizationId,
    );

    const startedAt = Date.now();

    try {
      const profile = await this.readProfile(
        competitor.platform,
        competitor.handle,
        borrowedAccount ?? undefined,
      );

      competitor.platformAccountId = profile.platformAccountId;
      competitor.displayName = profile.displayName ?? competitor.displayName;
      competitor.profileImageUrl = profile.profileImageUrl ?? competitor.profileImageUrl;
      competitor.followerCount = profile.followerCount ?? competitor.followerCount;
      competitor.lastSyncedAt = new Date();
      competitor.lastSyncError = null;
      await this.competitorRepository.save(competitor);

      await this.snapshotRepository.save(
        this.snapshotRepository.create({
          competitorAccountId: competitor.id,
          organizationId,
          followerCount: profile.followerCount ?? null,
          followingCount: profile.followingCount ?? null,
          postsCount: profile.postsCount ?? null,
          totalViews: profile.totalViews ?? null,
          capturedAt: new Date(),
          raw: profile.raw ?? {},
        }),
      );

      // A break here — timeout, block, rename — must not throw away posts that
      // already arrived, nor skip the charge for bandwidth already spent.
      let posts: Awaited<ReturnType<typeof this.readPosts>> = [];
      let fetchError: string | null = null;
      try {
        posts = await this.withTimeout(
          this.readPosts(
            competitor.platform,
            competitor.handle,
            days,
            borrowedAccount ?? undefined,
          ),
          `${competitor.platform} fetch for ${competitor.handle}`,
        );
      } catch (error) {
        fetchError = getErrorMessage(error);
        this.logger.warn(
          `Fetch for ${competitor.platform}/${competitor.handle} ended early: ${fetchError}`,
        );
      }

      for (const post of posts) {
        const existing = await this.competitorPostRepository.findOne({
          where: { competitorAccountId: competitor.id, platformPostId: post.platformPostId },
        });

        const values = {
          competitorAccountId: competitor.id,
          organizationId,
          platformPostId: post.platformPostId,
          content: post.content ?? null,
          url: post.url ?? null,
          mediaUrls: post.mediaUrls ?? [],
          contentType: this.inferContentType(post.mediaUrls),
          likes: post.likes ?? 0,
          comments: post.comments ?? 0,
          shares: post.shares ?? 0,
          views: post.views ?? null,
          publishedAt: post.publishedAt,
          raw: post.raw ?? {},
        };

        if (existing) {
          // Engagement keeps accruing after publication, so an existing post is updated.
          // followerCountAtCapture is deliberately left as first recorded, so historic
          // engagement rates do not drift as the competitor gains followers.
          await this.competitorPostRepository.save({ ...existing, ...values });
        } else {
          await this.competitorPostRepository.save(
            this.competitorPostRepository.create({
              ...values,
              followerCountAtCapture: profile.followerCount ?? null,
            }),
          );
        }
      }

      // Charged on what the run actually fetched, after it succeeded. Charging up front
      // would bill for posts that never arrived when a platform blocks mid-run.
      const cost = posts.length > 0 ? this.priceRun(posts.length) : 0;

      if (cost > 0) await this.credits
        .deductCredits(
          organizationId,
          cost,
          TransactionReason.API_CALL,
          userId,
          `Competitor refresh: ${competitor.platform}/${competitor.handle} (${posts.length} posts)`,
          {
            competitorAccountId: competitor.id,
            platform: competitor.platform,
            handle: competitor.handle,
            postsFound: posts.length,
            days,
            trigger,
          },
        )
        .catch(error => {
          // The data is already stored and the bandwidth already spent; losing the
          // charge is better than losing the sync, but it must not pass silently.
          this.logger.error(
            `Refreshed ${competitor.handle} but could not charge $${cost}: ${getErrorMessage(error)}`,
          );
        });

      // A fetch that broke after returning posts is partial, not a success and
      // not a failure: the data is real and the cost was incurred.
      const status = fetchError
        ? posts.length > 0
          ? SyncRunStatus.PARTIAL
          : SyncRunStatus.FAILED
        : SyncRunStatus.SUCCESS;

      if (fetchError) {
        competitor.lastSyncError = fetchError;
        await this.competitorRepository.save(competitor);
      }

      await this.recordRun({
        competitor,
        organizationId,
        userId,
        trigger,
        days,
        status,
        postsFound: posts.length,
        creditsCharged: cost,
        durationMs: Date.now() - startedAt,
        error: fetchError ?? undefined,
      });

      this.logger.log(
        `Synced ${competitor.platform} competitor ${competitor.handle}: ${posts.length} posts ` +
          `($${cost.toFixed(4)})`,
      );

      return { competitor, postsSynced: posts.length, creditsCharged: cost };
    } catch (error) {
      // Competitors go private, get renamed, or are deleted. That is ordinary, so the
      // reason is stored against the row rather than only logged.
      competitor.lastSyncError = getErrorMessage(error);
      competitor.lastSyncedAt = new Date();
      await this.competitorRepository.save(competitor);

      // Nothing is charged for a failed run. The bandwidth is spent either way, but
      // billing for a refresh that returned nothing is not defensible to the customer.
      await this.recordRun({
        competitor,
        organizationId,
        userId,
        trigger,
        days,
        status: SyncRunStatus.FAILED,
        error: competitor.lastSyncError,
        durationMs: Date.now() - startedAt,
      });

      this.logger.warn(
        `Failed to sync ${competitor.handle} on ${competitor.platform}: ${competitor.lastSyncError}`,
      );
      throw new BadRequestException(competitor.lastSyncError);
    }
  }

  /** Write the audit row for one attempt. Never throws — it must not fail a good sync. */
  private async recordRun(input: {
    competitor: CompetitorAccount;
    organizationId: string;
    userId?: string;
    trigger: SyncTrigger;
    days: number;
    status: SyncRunStatus;
    postsFound?: number;
    creditsCharged?: number;
    durationMs?: number;
    error?: string;
  }): Promise<void> {
    try {
      await this.syncRunRepository.save(
        this.syncRunRepository.create({
          competitorAccountId: input.competitor.id,
          organizationId: input.organizationId,
          userId: input.userId ?? null,
          trigger: input.trigger,
          status: input.status,
          days: input.days,
          postsFound: input.postsFound ?? 0,
          postsStored: input.postsFound ?? 0,
          creditsCharged: (input.creditsCharged ?? 0).toFixed(2),
          durationMs: input.durationMs ?? null,
          via: null,
          error: input.error ?? null,
        }),
      );
    } catch (error) {
      this.logger.error(`Could not record sync run: ${getErrorMessage(error)}`);
    }
  }

  /**
   * Recent runs for one competitor, newest first.
   *
   * Includes failures and refusals: the interesting question is usually why a row stopped
   * updating, and a success-only list cannot answer it.
   */
  async getSyncRuns(competitorId: string, organizationId: string, limit = 20) {
    const competitor = await this.competitorRepository.findOne({
      where: { id: competitorId, organizationId },
    });

    if (!competitor) {
      throw new NotFoundException('Competitor not found');
    }

    return this.syncRunRepository.find({
      where: { competitorAccountId: competitorId, organizationId },
      order: { createdAt: 'DESC' },
      take: Math.min(limit, 100),
    });
  }

  /** What competitor tracking has cost this organization over a window. */
  async getUsageSummary(organizationId: string, days = 30) {
    const since = new Date();
    since.setDate(since.getDate() - days);

    const runs = await this.syncRunRepository
      .createQueryBuilder('run')
      .where('run.organization_id = :organizationId', { organizationId })
      .andWhere('run.created_at >= :since', { since })
      .getMany();

    const spent = runs.reduce((total, run) => total + Number(run.creditsCharged), 0);
    const byStatus = (status: SyncRunStatus) => runs.filter(run => run.status === status).length;

    return {
      periodDays: days,
      runs: runs.length,
      successful: byStatus(SyncRunStatus.SUCCESS),
      failed: byStatus(SyncRunStatus.FAILED),
      skippedNoCredits: byStatus(SyncRunStatus.SKIPPED_NO_CREDITS),
      postsFetched: runs.reduce((total, run) => total + run.postsFound, 0),
      creditsSpent: Number(spent.toFixed(4)),
      balance: (await this.credits.getCreditBalance(organizationId)).balance,
    };
  }

  /**
   * Turn a competitor's own schedule on or off.
   *
   * The time is stored as the customer wrote it and interpreted in the organization's
   * timezone at run time, rather than converted to UTC on the way in. Converting here
   * would silently move everybody's schedule the next time an organization changed its
   * timezone.
   */
  async setSchedule(
    id: string,
    organizationId: string,
    schedule: { enabled: boolean; at?: string; days?: number; intervalDays?: number },
  ) {
    const competitor = await this.competitorRepository.findOne({
      where: { id, organizationId },
    });

    if (!competitor) {
      throw new NotFoundException('Competitor not found');
    }

    if (schedule.enabled) {
      const at = schedule.at ?? competitor.autoSyncAt ?? '05:00';

      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) {
        throw new BadRequestException('Time must be HH:MM in 24-hour form, such as 05:30');
      }

      competitor.autoSyncAt = at;
      competitor.autoSyncDays = schedule.days ?? competitor.autoSyncDays ?? 30;
      competitor.autoSyncIntervalDays = Math.max(
        1,
        schedule.intervalDays ?? competitor.autoSyncIntervalDays ?? 1,
      );
    }

    competitor.autoSyncEnabled = schedule.enabled;

    // Clearing the claim lets a newly enabled schedule run today rather than waiting for
    // tomorrow, which is what someone switching it on at 09:00 for an 08:00 slot expects.
    competitor.lastAutoSyncOn = null;

    await this.competitorRepository.save(competitor);

    return {
      id: competitor.id,
      autoSyncEnabled: competitor.autoSyncEnabled,
      autoSyncAt: competitor.autoSyncAt,
      autoSyncDays: competitor.autoSyncDays,
      autoSyncIntervalDays: competitor.autoSyncIntervalDays,
    };
  }

  async syncAll(organizationId: string, days = 30, userId?: string) {
    const competitors = await this.competitorRepository.find({
      where: { organizationId, isActive: true },
    });

    let synced = 0;
    let failed = 0;

    // Sequential on purpose: these are rate-limited public endpoints, and a burst across
    // every competitor is the quickest way to get throttled.
    for (const competitor of competitors) {
      try {
        await this.sync(competitor.id, organizationId, days, SyncTrigger.MANUAL, userId);
        synced++;
      } catch {
        failed++;
      }
    }

    return { total: competitors.length, synced, failed };
  }

  /**
   * You against each competitor, per platform.
   *
   * Engagement rate — engagement per post divided by followers — is the only figure that
   * compares fairly: it is computable from public data on both sides and is not skewed by
   * audience size the way raw engagement is.
   */
  /**
   * `days` is the rolling window ending now. Pass `from`/`to` instead for an
   * explicit range — a custom period can end in the past, which a day count
   * alone cannot express.
   */
  async getComparison(
    organizationId: string,
    days = 30,
    clientId?: string,
    range?: { from?: Date; to?: Date },
  ) {
    const until = range?.to ?? new Date();
    let since: Date;
    if (range?.from) {
      since = range.from;
    } else {
      since = new Date(until);
      since.setDate(since.getDate() - days);
    }
    const periodDays = windowDays(since, until);

    const competitors = await this.list(organizationId, clientId);
    const platforms = [...new Set(competitors.map(c => c.platform))];

    const results = [];

    for (const platform of platforms) {
      const own = await this.getOwnPerformance(organizationId, platform, since, clientId, until);

      const rivals = [];
      for (const competitor of competitors.filter(c => c.platform === platform)) {
        const posts = await this.competitorPostRepository.find({
          where: { competitorAccountId: competitor.id },
        });
        const recent = posts.filter(post => post.publishedAt >= since && post.publishedAt <= until);

        rivals.push({
          id: competitor.id,
          handle: competitor.handle,
          displayName: competitor.displayName,
          profileImageUrl: competitor.profileImageUrl,
          followers: competitor.followerCount,
          lastSyncedAt: competitor.lastSyncedAt,
          lastSyncError: competitor.lastSyncError,
          autoSyncEnabled: competitor.autoSyncEnabled,
          autoSyncAt: competitor.autoSyncAt,
          autoSyncDays: competitor.autoSyncDays,
          autoSyncIntervalDays: competitor.autoSyncIntervalDays,
          ...this.summarise(recent, competitor.followerCount, periodDays),
        });
      }

      results.push({ platform, own, competitors: rivals });
    }

    return {
      periodDays,
      from: since.toISOString(),
      to: until.toISOString(),
      platforms: results,
    };
  }

  /**
   * Engagement over time, bucketed, for you and each competitor on one platform.
   *
   * Buckets are keyed by date rather than by index so a day with no posts is a genuine
   * gap in the series instead of shifting every later point left — which is what turns a
   * quiet week into a fake decline on the chart.
   *
   * Note the absence of impressions and reach. Those are owner-only on every platform, so
   * a competitor series could never carry them and plotting yours alone would invite a
   * comparison that does not exist.
   */
  async getTimeSeries(
    organizationId: string,
    platform: PlatformType,
    days = 30,
    interval: 'day' | 'week' = 'day',
    clientId?: string,
  ) {
    const since = new Date();
    since.setDate(since.getDate() - days);

    const bucketOf = (date: Date): string => {
      const value = new Date(date);
      if (interval === 'week') {
        // Monday-start weeks, so bucket labels line up with how people plan content.
        const day = (value.getDay() + 6) % 7;
        value.setDate(value.getDate() - day);
      }
      value.setHours(0, 0, 0, 0);
      return value.toISOString().slice(0, 10);
    };

    const summarise = (
      posts: Array<{ likes: number; comments: number; shares: number; views?: string | null; publishedAt: Date }>,
    ) => {
      const buckets = new Map<string, any>();

      for (const post of posts) {
        const key = bucketOf(post.publishedAt);
        const bucket = buckets.get(key) || {
          date: key,
          posts: 0,
          likes: 0,
          comments: 0,
          shares: 0,
          views: 0,
          engagement: 0,
        };

        bucket.posts += 1;
        bucket.likes += post.likes || 0;
        bucket.comments += post.comments || 0;
        bucket.shares += post.shares || 0;
        bucket.views += Number(post.views || 0);
        bucket.engagement += (post.likes || 0) + (post.comments || 0) + (post.shares || 0);

        buckets.set(key, bucket);
      }

      return [...buckets.values()].sort((a, b) => a.date.localeCompare(b.date));
    };

    // Your own posts, from what the platforms reported at publish time.
    const accounts = await this.socialAccountRepository.find({
      where: { organizationId, platform, ...(clientId ? { clientId } : {}) },
    });

    const ownPosts = accounts.length
      ? (
          await this.postPlatformRepository
            .createQueryBuilder('pp')
            .where('pp.socialAccountId IN (:...ids)', { ids: accounts.map(a => a.id) })
            .andWhere('pp.publishedAt >= :since', { since })
            .getMany()
        ).map(pp => ({
          likes: Number(pp.analytics?.likes || 0),
          comments: Number(pp.analytics?.comments || 0),
          shares: Number(pp.analytics?.shares || 0),
          views: pp.analytics?.videoViews ?? null,
          publishedAt: pp.publishedAt,
        }))
      : [];

    const competitors = (await this.list(organizationId, clientId)).filter(
      competitor => competitor.platform === platform,
    );

    const series = [];

    for (const competitor of competitors) {
      const posts = await this.competitorPostRepository.find({
        where: { competitorAccountId: competitor.id },
      });

      series.push({
        id: competitor.id,
        label: competitor.displayName || competitor.handle,
        followers: competitor.followerCount,
        buckets: summarise(posts.filter(post => post.publishedAt >= since)),
      });
    }

    return {
      platform,
      interval,
      periodDays: days,
      own: accounts.length
        ? {
            id: 'own',
            label: 'You',
            followers: accounts.reduce((sum, a) => sum + (a.followerCount || 0), 0),
            buckets: summarise(ownPosts),
          }
        : null,
      competitors: series,
    };
  }

  /**
   * Every stored post for one competitor, newest first.
   *
   * Backs the per-post table: what was published, when, and the engagement each piece
   * actually earned.
   */
  async getPosts(competitorId: string, organizationId: string, days = 30) {
    const competitor = await this.competitorRepository.findOne({
      where: { id: competitorId, organizationId },
    });

    if (!competitor) {
      throw new NotFoundException('Competitor not found');
    }

    const since = new Date();
    since.setDate(since.getDate() - days);

    const posts = await this.competitorPostRepository.find({
      where: { competitorAccountId: competitorId },
      order: { publishedAt: 'DESC' },
    });

    return {
      competitor: {
        id: competitor.id,
        handle: competitor.handle,
        displayName: competitor.displayName,
        platform: competitor.platform,
        followers: competitor.followerCount,
      },
      posts: posts
        .filter(post => post.publishedAt >= since)
        .map(post => ({
          id: post.id,
          url: post.url,
          content: post.content,
          contentType: post.contentType,
          // The thumbnails the feed renders. These are platform CDN links that expire and
          // often refuse hotlinking, so the client treats a broken image as ordinary.
          mediaUrls: post.mediaUrls ?? [],
          publishedAt: post.publishedAt,
          likes: post.likes,
          comments: post.comments,
          shares: post.shares,
          views: post.views ? Number(post.views) : null,
          engagement: post.likes + post.comments + post.shares,
          // Against the audience at capture time, so old rows do not drift as the
          // competitor grows.
          engagementRate: post.followerCountAtCapture
            ? Number(
                (((post.likes + post.comments + post.shares) / post.followerCountAtCapture) * 100).toFixed(
                  4,
                ),
              )
            : null,
        })),
    };
  }

  /** The same summary shape for your own accounts, so the two sit side by side. */
  private async getOwnPerformance(
    organizationId: string,
    platform: PlatformType,
    since: Date,
    clientId?: string,
    until?: Date,
  ) {
    const accounts = await this.socialAccountRepository.find({
      where: { organizationId, platform, ...(clientId ? { clientId } : {}) },
    });

    if (accounts.length === 0) {
      return null;
    }

    const followers = accounts.reduce((sum, a) => sum + (a.followerCount || 0), 0);

    const postPlatforms = await this.postPlatformRepository
      .createQueryBuilder('pp')
      .where('pp.socialAccountId IN (:...ids)', { ids: accounts.map(a => a.id) })
      .andWhere('pp.publishedAt >= :since', { since })
      .andWhere(until ? 'pp.publishedAt <= :until' : '1=1', until ? { until } : {})
      .getMany();

    const posts = postPlatforms.map(pp => ({
      likes: Number(pp.analytics?.likes || 0),
      comments: Number(pp.analytics?.comments || 0),
      shares: Number(pp.analytics?.shares || 0),
      publishedAt: pp.publishedAt,
    }));

    return {
      accountNames: accounts.map(a => a.accountName),
      followers,
      ...this.summarise(posts, followers, until ? windowDays(since, until) : days_(since)),
    };
  }

  private summarise(
    posts: Array<{ likes: number; comments: number; shares: number; publishedAt: Date }>,
    followers: number | null,
    days: number,
  ) {
    const engagement = posts.reduce(
      (sum, post) => sum + (post.likes || 0) + (post.comments || 0) + (post.shares || 0),
      0,
    );

    const averageEngagement = posts.length ? engagement / posts.length : 0;

    return {
      postCount: posts.length,
      totalEngagement: engagement,
      averageEngagement: Number(averageEngagement.toFixed(1)),
      // Percent of the audience engaging with an average post.
      engagementRate: followers
        ? Number(((averageEngagement / followers) * 100).toFixed(4))
        : null,
      postsPerWeek: days > 0 ? Number(((posts.length / days) * 7).toFixed(1)) : 0,
    };
  }

  private async lookupProfile(
    platform: PlatformType,
    handle: string,
    organizationId: string,
  ) {
    const account = await this.findAccountForPlatform(platform, organizationId);

    try {
      return await this.readProfile(platform, handle, account ?? undefined);
    } catch (error) {
      throw new BadRequestException(
        `Could not find "${handle}" on ${platform}: ${getErrorMessage(error)}`,
      );
    }
  }

  /**
   * A connected account on the same platform, where one exists.
   *
   * Some platforms will not serve public data anonymously; borrowing an existing token
   * keeps those reads inside an authenticated rate limit. Adapters that need nothing
   * ignore it.
   */
  private async findAccountForPlatform(
    platform: PlatformType,
    organizationId: string,
  ): Promise<SocialAccount | null> {
    // Instagram is the exception, and the order matters. business_discovery is a Facebook
    // Graph edge that rejects Instagram-Login tokens outright, so a connected Facebook
    // Page is *preferred* here rather than used as a fallback — having an Instagram
    // account connected must not shadow the only token that works.
    if (platform === PlatformType.INSTAGRAM) {
      const page = await this.socialAccountRepository.findOne({
        where: { organizationId, platform: PlatformType.FACEBOOK, isActive: true },
      });

      if (page) return page;
    }

    return this.socialAccountRepository.findOne({
      where: { organizationId, platform, isActive: true },
    });
  }

  private inferContentType(mediaUrls?: string[]): string {
    if (!mediaUrls || mediaUrls.length === 0) return 'text';
    if (mediaUrls.length > 1) return 'carousel';
    return /\.(mp4|mov|m4v|webm|avi)(\?|$)/i.test(mediaUrls[0]) ? 'video' : 'image';
  }
}

/** Days between a start date and now, floored at 1 so rates never divide by zero. */
function days_(since: Date): number {
  return Math.max(1, Math.round((Date.now() - since.getTime()) / (1000 * 60 * 60 * 24)));
}

/** Length of an explicit window, used for the per-week rate. */
function windowDays(since: Date, until: Date): number {
  return Math.max(1, Math.round((until.getTime() - since.getTime()) / (1000 * 60 * 60 * 24)));
}
