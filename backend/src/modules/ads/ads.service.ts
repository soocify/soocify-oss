import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import axios from 'axios';
import { SocialAccount } from '../social-accounts/entities/social-account.entity';
import { Post } from '../posts/entities/post.entity';
import { PostPlatform } from '../posts/entities/post-platform.entity';
import { PlatformType } from '../../common/enums';
import { AdsSettings } from './entities/ads-settings.entity';
import { AdAction, AdActionOutcome } from './entities/ad-action.entity';
import { AdActor, checkSpend, daysLeftInMonth, minorFactor } from './ad-limits';
import { MetaAdsProvider, MetaCampaignInput } from './meta-ads.provider';
import { AdNetworksService } from './ad-networks.service';
import { AdCampaignInput, DateRange } from './platforms/types';

export type { AdActor } from './ad-limits';

const GRAPH = 'https://graph.facebook.com/v18.0';

/** What a campaign costs and returns, in the shape the UI reads. */
export interface CampaignRow {
  id: string;
  name: string;
  status: string;
  objective?: string;
  dailyBudget?: number;
  lifetimeBudget?: number;
  spend: number;
  impressions: number;
  clicks: number;
  reach: number;
  cpc: number | null;
  ctr: number | null;
  results?: number;
}

/**
 * Ads: reading spend, building campaigns, and running them — by people in the
 * app, the API, and AI assistants over MCP.
 *
 * Everything that can start or raise spending goes through `guardSpend`, which
 * checks the workspace's spend limits first, and everything that changes an ad
 * is written to the ad_actions log with who did it. Building is always paused;
 * launching is its own step.
 */
@Injectable()
export class AdsService {
  private readonly logger = new Logger(AdsService.name);

  constructor(
    @InjectRepository(SocialAccount)
    private readonly accountRepository: Repository<SocialAccount>,
    @InjectRepository(Post)
    private readonly postRepository: Repository<Post>,
    @InjectRepository(PostPlatform)
    private readonly postPlatformRepository: Repository<PostPlatform>,
    @InjectRepository(AdsSettings)
    private readonly settingsRepository: Repository<AdsSettings>,
    @InjectRepository(AdAction)
    private readonly actionRepository: Repository<AdAction>,
    private readonly meta: MetaAdsProvider,
    private readonly networks: AdNetworksService,
  ) {}

  // ---- spend limits and the log -------------------------------------------------

  async getSettings(organizationId: string): Promise<AdsSettings> {
    const existing = await this.settingsRepository.findOne({ where: { organizationId } });
    return (
      existing ??
      this.settingsRepository.create({
        organizationId,
        currency: null,
        dailyLimit: null,
        monthlyLimit: null,
        maxCampaignDailyBudget: null,
        aiMayLaunch: true,
      })
    );
  }

  async updateSettings(
    organizationId: string,
    input: Partial<Pick<AdsSettings, 'currency' | 'dailyLimit' | 'monthlyLimit' | 'maxCampaignDailyBudget' | 'aiMayLaunch'>>,
  ): Promise<AdsSettings> {
    const settings = await this.getSettings(organizationId);
    const amount = (value: unknown) => {
      if (value === null || value === '' ) return null;
      const number = Number(value);
      if (!Number.isFinite(number) || number < 0) throw new BadRequestException('Limits must be positive numbers, or empty for none.');
      return number;
    };
    if ('dailyLimit' in input) settings.dailyLimit = amount(input.dailyLimit);
    if ('monthlyLimit' in input) settings.monthlyLimit = amount(input.monthlyLimit);
    if ('maxCampaignDailyBudget' in input) settings.maxCampaignDailyBudget = amount(input.maxCampaignDailyBudget);
    if ('aiMayLaunch' in input) settings.aiMayLaunch = Boolean(input.aiMayLaunch);
    if ('currency' in input) {
      const currency = input.currency ? String(input.currency).trim().toUpperCase() : null;
      if (currency && !/^[A-Z]{3}$/.test(currency)) throw new BadRequestException('Currency must be a 3-letter code, e.g. USD.');
      settings.currency = currency;
    }
    if ((settings.dailyLimit !== null || settings.monthlyLimit !== null || settings.maxCampaignDailyBudget !== null) && !settings.currency) {
      throw new BadRequestException('Choose the currency the limits are in.');
    }
    return this.settingsRepository.save(settings);
  }

  async listActions(organizationId: string, limit = 50): Promise<AdAction[]> {
    return this.actionRepository.find({
      where: { organizationId },
      order: { createdAt: 'DESC' },
      take: Math.min(200, Math.max(1, limit)),
    });
  }

  private async log(
    organizationId: string,
    actor: AdActor,
    entry: {
      action: string;
      outcome: AdActionOutcome;
      adAccountId?: string | null;
      objectId?: string | null;
      amount?: number | null;
      currency?: string | null;
      message?: string | null;
      detail?: Record<string, any> | null;
      platform?: string;
    },
  ) {
    await this.actionRepository
      .save(
        this.actionRepository.create({
          organizationId,
          platform: entry.platform ?? 'meta',
          action: entry.action,
          outcome: entry.outcome,
          adAccountId: entry.adAccountId ?? null,
          objectId: entry.objectId ?? null,
          amount: entry.amount ?? null,
          currency: entry.currency ?? null,
          message: entry.message ?? null,
          detail: entry.detail ?? null,
          actorType: actor.type,
          actorId: actor.id,
          actorLabel: actor.label?.slice(0, 160) ?? null,
        }),
      )
      .catch((error) => this.logger.error(`Could not log ad action ${entry.action}: ${error?.message}`));
  }

  /**
   * Refuse, and log the refusal, if this would break a spend limit.
   *
   * Counts every running campaign, on every connected ad platform, that spends
   * in the same currency, so two accounts or two platforms cannot be used to
   * step round a limit.
   */
  private async guardSpend(
    organizationId: string,
    actor: AdActor,
    action: {
      name: string;
      adAccountId: string;
      currency: string;
      additionalDaily: number;
      campaignDaily: number;
      objectId?: string;
      platform?: string;
    },
  ) {
    const settings = await this.getSettings(organizationId);
    const needsNumbers =
      settings.dailyLimit !== null || settings.monthlyLimit !== null || settings.maxCampaignDailyBudget !== null;

    let committedDaily = 0;
    let monthToDateSpend = 0;
    if (needsNumbers) {
      const platform = action.platform ?? 'meta';
      try {
        const facebook = await this.facebookAccount(organizationId);
        const token = this.adsToken(facebook);
        const accounts = (await this.listAdAccounts(organizationId)).filter(
          (account: any) => account.currency === action.currency,
        );
        for (const account of accounts) {
          committedDaily += await this.meta.committedDaily(account.id, token, action.currency);
          monthToDateSpend += await this.meta.monthToDateSpend(account.id, token);
        }
      } catch (error) {
        // Without a Facebook login with ads access, Soocify can run no Meta ads,
        // so there is no Meta spend to count. For a Meta action it is an error.
        if (platform === 'meta') throw error;
      }
      const others = await this.networks.spendIn(organizationId, action.currency);
      committedDaily += others.committedDaily;
      monthToDateSpend += others.monthToDateSpend;
    }

    const verdict = checkSpend(settings, actor, {
      currency: action.currency,
      committedDaily,
      additionalDaily: action.additionalDaily,
      campaignDaily: action.campaignDaily,
      monthToDateSpend,
      daysLeftInMonth: daysLeftInMonth(),
    });

    if (!verdict.allowed) {
      await this.log(organizationId, actor, {
        platform: action.platform ?? 'meta',
        action: action.name,
        outcome: 'blocked',
        adAccountId: action.adAccountId,
        objectId: action.objectId,
        amount: action.campaignDaily,
        currency: action.currency,
        message: verdict.reason,
      });
      throw new BadRequestException(verdict.reason);
    }
  }

  /** The ad account must be one this workspace's Facebook login can see. */
  private async assertOwnAdAccount(organizationId: string, adAccountId: string) {
    const normalized = adAccountId.startsWith('act_') ? adAccountId : `act_${adAccountId}`;
    const accounts = await this.listAdAccounts(organizationId);
    const match = accounts.find((account: any) => account.id === normalized);
    if (!match) throw new BadRequestException(`Ad account ${adAccountId} is not one this workspace can use.`);
    if (!match.active) throw new BadRequestException(`Ad account ${match.name} is not active in Meta.`);
    return match as { id: string; name: string; currency: string };
  }

  // ---- the campaign builder ------------------------------------------------------

  /** Interests, countries and cities to target, found by name. */
  async searchTargeting(organizationId: string, type: 'interest' | 'country' | 'city', query: string) {
    if (!query?.trim()) throw new BadRequestException('Search for something.');
    const account = await this.facebookAccount(organizationId);
    return this.meta.searchTargeting(this.adsToken(account), type, query.trim());
  }

  /**
   * Build a whole campaign — campaign, audience, ad — paused, and launch it too
   * if asked and the spend limits allow. If launching is refused the campaign
   * stays, paused, and the answer says why.
   */
  async createCampaign(
    organizationId: string,
    actor: AdActor,
    input: Omit<MetaCampaignInput, 'pageId'> & { pageAccountId?: string; launch?: boolean },
  ) {
    const page = await this.facebookAccount(organizationId, input.pageAccountId);
    const token = this.adsToken(page);
    const adAccount = await this.assertOwnAdAccount(organizationId, input.adAccountId);
    const daily = input.dailyBudget ?? 0;

    // The per-campaign maximum is checked before anything is built: a campaign
    // that can never be launched is not worth creating.
    const settings = await this.getSettings(organizationId);
    if (settings.maxCampaignDailyBudget !== null && input.dailyBudget && input.dailyBudget > settings.maxCampaignDailyBudget) {
      throw new BadRequestException(
        `The most any one campaign may spend is ${settings.maxCampaignDailyBudget} ${settings.currency} a day.`,
      );
    }

    let ids: { campaignId: string; adSetId: string; adId: string };
    try {
      ids = await this.meta.createCampaign({ ...input, adAccountId: adAccount.id, pageId: page.accountId }, token, adAccount.currency);
    } catch (error: any) {
      await this.log(organizationId, actor, {
        action: 'create_campaign', outcome: 'failed', adAccountId: adAccount.id,
        amount: input.dailyBudget ?? input.lifetimeBudget ?? null, currency: adAccount.currency,
        message: error?.message, detail: { name: input.name, objective: input.objective },
      });
      throw error;
    }

    await this.log(organizationId, actor, {
      action: 'create_campaign', outcome: 'ok', adAccountId: adAccount.id, objectId: ids.campaignId,
      amount: input.dailyBudget ?? input.lifetimeBudget ?? null, currency: adAccount.currency,
      detail: { name: input.name, objective: input.objective, ...ids, targeting: input.targeting },
    });

    if (!input.launch) {
      return { ...ids, status: 'PAUSED', currency: adAccount.currency, next: 'Built paused. Call launch to start it.' };
    }

    try {
      const launched = await this.launchCampaign(organizationId, actor, ids.campaignId);
      return { ...ids, ...launched, currency: adAccount.currency };
    } catch (error: any) {
      return { ...ids, status: 'PAUSED', currency: adAccount.currency, launchRefused: error?.message || 'Could not launch.', dailyEquivalent: daily };
    }
  }

  /** Start a paused campaign (or resume one), within the spend limits. */
  async launchCampaign(organizationId: string, actor: AdActor, campaignId: string) {
    const account = await this.facebookAccount(organizationId);
    const token = this.adsToken(account);
    const probe = await this.meta.campaignTree(campaignId, token, 'USD');
    const adAccount = await this.assertOwnAdAccount(organizationId, probe.campaign.adAccountId);
    const tree = await this.meta.campaignTree(campaignId, token, adAccount.currency);
    const daily = this.meta.dailyOf(tree);

    if (tree.campaign.status === 'ACTIVE' && tree.adSets.every((s) => s.status === 'ACTIVE')) {
      return { campaignId, status: 'ACTIVE', dailyBudget: daily, message: 'Already running.' };
    }

    await this.guardSpend(organizationId, actor, {
      name: 'launch', adAccountId: adAccount.id, currency: adAccount.currency,
      additionalDaily: daily, campaignDaily: daily, objectId: campaignId,
    });

    try {
      await this.meta.activate(tree, token);
    } catch (error: any) {
      await this.log(organizationId, actor, {
        action: 'launch', outcome: 'failed', adAccountId: adAccount.id, objectId: campaignId,
        amount: daily, currency: adAccount.currency, message: error?.message,
      });
      throw error;
    }

    await this.log(organizationId, actor, {
      action: 'launch', outcome: 'ok', adAccountId: adAccount.id, objectId: campaignId,
      amount: daily, currency: adAccount.currency, detail: { name: tree.campaign.name },
    });
    return { campaignId, status: 'ACTIVE', dailyBudget: daily, currency: adAccount.currency };
  }

  /** Stop a campaign spending. Always allowed: stopping can only save money. */
  async pauseCampaign(organizationId: string, actor: AdActor, campaignId: string) {
    const account = await this.facebookAccount(organizationId);
    const token = this.adsToken(account);
    const tree = await this.meta.campaignTree(campaignId, token, 'USD');
    await this.assertOwnAdAccount(organizationId, tree.campaign.adAccountId);
    await this.meta.setStatus(campaignId, token, 'PAUSED');
    await this.log(organizationId, actor, {
      action: 'pause', outcome: 'ok', adAccountId: tree.campaign.adAccountId, objectId: campaignId,
      detail: { name: tree.campaign.name },
    });
    return { campaignId, status: 'PAUSED' };
  }

  /**
   * Change a campaign's budget. Lowering is always allowed; raising one that is
   * running is checked against the limits.
   */
  async updateBudget(
    organizationId: string,
    actor: AdActor,
    campaignId: string,
    budget: { dailyBudget?: number; lifetimeBudget?: number },
  ) {
    if (budget.dailyBudget === undefined && budget.lifetimeBudget === undefined) {
      throw new BadRequestException('Give dailyBudget or lifetimeBudget.');
    }
    for (const value of [budget.dailyBudget, budget.lifetimeBudget]) {
      if (value !== undefined && !(Number(value) > 0)) throw new BadRequestException('Budgets must be more than 0.');
    }

    const account = await this.facebookAccount(organizationId);
    const token = this.adsToken(account);
    const probe = await this.meta.campaignTree(campaignId, token, 'USD');
    const adAccount = await this.assertOwnAdAccount(organizationId, probe.campaign.adAccountId);
    const tree = await this.meta.campaignTree(campaignId, token, adAccount.currency);

    // Where the money lives: the campaign if it has its own budget, else its one ad set.
    const target =
      tree.campaign.dailyBudget !== null || tree.campaign.lifetimeBudget !== null
        ? tree.campaign
        : tree.adSets.length === 1
          ? tree.adSets[0]
          : null;
    if (!target) {
      throw new BadRequestException('This campaign has several ad sets with their own budgets; change them in Meta Ads Manager.');
    }

    const before = this.meta.dailyOf(tree);
    const afterTree = {
      ...tree,
      campaign: target === tree.campaign ? { ...tree.campaign, dailyBudget: budget.dailyBudget ?? null, lifetimeBudget: budget.lifetimeBudget ?? null } : tree.campaign,
      adSets: tree.adSets.map((s) => (s === target ? { ...s, dailyBudget: budget.dailyBudget ?? null, lifetimeBudget: budget.lifetimeBudget ?? null } : s)),
    };
    const after = this.meta.dailyOf(afterTree);
    const running = tree.campaign.status === 'ACTIVE';

    if (after > before || !running) {
      await this.guardSpend(organizationId, actor, {
        name: 'update_budget', adAccountId: adAccount.id, currency: adAccount.currency,
        additionalDaily: running ? after - before : 0, campaignDaily: after, objectId: campaignId,
      });
    }

    await this.meta.setBudget(target.id, token, adAccount.currency, { daily: budget.dailyBudget, lifetime: budget.lifetimeBudget });
    await this.log(organizationId, actor, {
      action: 'update_budget', outcome: 'ok', adAccountId: adAccount.id, objectId: campaignId,
      amount: after, currency: adAccount.currency, detail: { before, after, ...budget },
    });
    return { campaignId, dailyBefore: before, dailyAfter: after, currency: adAccount.currency };
  }

  /** How a campaign, ad set, ad or whole ad account performed. */
  async insights(organizationId: string, objectId: string, datePreset = 'last_7d', level?: 'campaign' | 'adset' | 'ad') {
    const account = await this.facebookAccount(organizationId);
    const token = this.adsToken(account);
    if (objectId.startsWith('act_')) {
      await this.assertOwnAdAccount(organizationId, objectId);
    } else {
      const probe = await this.meta.campaignTree(objectId, token, 'USD').catch(() => null);
      if (probe) await this.assertOwnAdAccount(organizationId, probe.campaign.adAccountId);
    }
    return this.meta.insights(objectId, token, datePreset, level);
  }

  // ---- the overall dashboard ---------------------------------------------------------

  /**
   * Every connected ad platform at once: totals per currency (amounts in
   * different currencies are never added together), a row per platform, the
   * campaigns that spent most, and how much of the spend limits is in use.
   * A platform that cannot be read shows its error instead of failing the page.
   */
  async overview(organizationId: string, range: DateRange = 'last_30d') {
    type Row = {
      platform: string; platformName: string; accountId: string; accountName: string; currency: string;
      id: string; name: string; status: string; dailyBudget: number | null;
      spend: number; impressions: number; clicks: number; conversions: number | null;
    };
    type PlatformSummary = {
      platform: string; name: string; status: 'connected' | 'not_connected' | 'unavailable' | 'error';
      error?: string; accounts: number; rows: Row[];
    };

    const metaSummary = async (): Promise<PlatformSummary> => {
      const base = { platform: 'meta', name: 'Meta', accounts: 0, rows: [] as Row[] };
      try {
        await this.facebookAccount(organizationId);
      } catch {
        return { ...base, status: 'not_connected' };
      }
      try {
        const accounts = (await this.listAdAccounts(organizationId)).filter((a: any) => a.active);
        const rows: Row[] = [];
        for (const account of accounts) {
          for (const c of await this.listCampaigns(organizationId, account.id, range)) {
            rows.push({
              platform: 'meta', platformName: 'Meta', accountId: account.id, accountName: account.name, currency: account.currency,
              id: c.id, name: c.name, status: c.status, dailyBudget: c.dailyBudget ?? null,
              spend: c.spend, impressions: c.impressions, clicks: c.clicks, conversions: c.results ?? null,
            });
          }
        }
        return { ...base, status: 'connected', accounts: accounts.length, rows };
      } catch (error: any) {
        return { ...base, status: 'error', error: error?.message || 'Could not read Meta ads' };
      }
    };

    const networkSummary = async (info: { platform: string; name: string; available: boolean; connected: boolean }): Promise<PlatformSummary> => {
      const base = { platform: info.platform, name: info.name.replace(/ Ads$/, ''), accounts: 0, rows: [] as Row[] };
      if (!info.connected) return { ...base, status: info.available ? 'not_connected' : 'unavailable' };
      try {
        const { provider, ctx } = await this.networks.context(organizationId, info.platform);
        const accounts = (await provider.listAccounts(ctx)).filter((a) => a.active);
        const rows: Row[] = [];
        for (const account of accounts) {
          for (const c of await provider.listCampaigns(ctx, account.id, range)) {
            rows.push({
              platform: info.platform, platformName: base.name, accountId: account.id, accountName: account.name, currency: account.currency,
              id: c.id, name: c.name, status: c.status, dailyBudget: c.dailyBudget ?? null,
              spend: c.spend, impressions: c.impressions, clicks: c.clicks, conversions: c.conversions ?? null,
            });
          }
        }
        return { ...base, status: 'connected', accounts: accounts.length, rows };
      } catch (error: any) {
        return { ...base, status: 'error', error: error?.message || `Could not read ${info.name}` };
      }
    };

    const networkList = await this.networks.listPlatforms(organizationId);
    const summaries = await Promise.all([metaSummary(), ...networkList.map(networkSummary)]);
    const rows = summaries.flatMap((summary) => summary.rows);

    const totalsOf = (list: Row[]) => {
      const byCurrency = new Map<string, Row[]>();
      for (const row of list) byCurrency.set(row.currency, [...(byCurrency.get(row.currency) || []), row]);
      return [...byCurrency.entries()].map(([currency, group]) => {
        const spend = group.reduce((t, r) => t + r.spend, 0);
        const impressions = group.reduce((t, r) => t + r.impressions, 0);
        const clicks = group.reduce((t, r) => t + r.clicks, 0);
        const active = group.filter((r) => r.status === 'ACTIVE');
        return {
          currency,
          spend,
          impressions,
          clicks,
          conversions: group.reduce((t, r) => t + (r.conversions || 0), 0),
          ctr: impressions ? (clicks / impressions) * 100 : null,
          cpc: clicks ? spend / clicks : null,
          cpm: impressions ? (spend / impressions) * 1000 : null,
          campaigns: group.length,
          activeCampaigns: active.length,
          runningDailyBudget: active.reduce((t, r) => t + (r.dailyBudget || 0), 0),
        };
      }).sort((a, b) => b.spend - a.spend);
    };

    // How much of the limits is in use, in the limits' currency.
    const settings = await this.getSettings(organizationId);
    const limitCurrency = settings.currency || totalsOf(rows)[0]?.currency || null;
    let usage: { committedDaily: number; monthToDateSpend: number } | null = null;
    let usageError: string | null = null;
    if (limitCurrency) {
      try {
        let committedDaily = 0;
        let monthToDateSpend = 0;
        if (summaries[0].status === 'connected') {
          const token = this.adsToken(await this.facebookAccount(organizationId));
          for (const account of (await this.listAdAccounts(organizationId)).filter((a: any) => a.currency === limitCurrency)) {
            committedDaily += await this.meta.committedDaily(account.id, token, limitCurrency);
            monthToDateSpend += await this.meta.monthToDateSpend(account.id, token);
          }
        }
        const others = await this.networks.spendIn(organizationId, limitCurrency);
        usage = { committedDaily: committedDaily + others.committedDaily, monthToDateSpend: monthToDateSpend + others.monthToDateSpend };
      } catch (error: any) {
        usageError = error?.message || 'Could not work out spend against the limits.';
      }
    }

    return {
      range,
      generatedAt: new Date().toISOString(),
      totals: totalsOf(rows),
      platforms: summaries.map(({ rows: platformRows, ...summary }) => ({
        ...summary,
        campaigns: platformRows.length,
        activeCampaigns: platformRows.filter((r) => r.status === 'ACTIVE').length,
        totals: totalsOf(platformRows),
      })),
      topCampaigns: [...rows].sort((a, b) => b.spend - a.spend || b.impressions - a.impressions).slice(0, 15).map((r) => ({
        ...r,
        ctr: r.impressions ? (r.clicks / r.impressions) * 100 : null,
        cpc: r.clicks ? r.spend / r.clicks : null,
      })),
      limits: {
        currency: limitCurrency,
        dailyLimit: settings.dailyLimit,
        monthlyLimit: settings.monthlyLimit,
        maxCampaignDailyBudget: settings.maxCampaignDailyBudget,
        aiMayLaunch: settings.aiMayLaunch,
        committedDaily: usage?.committedDaily ?? null,
        monthToDateSpend: usage?.monthToDateSpend ?? null,
        error: usageError,
      },
    };
  }

  // ---- Google, TikTok, LinkedIn, Pinterest, Snapchat ------------------------------
  //
  // Same rules as Meta: everything is built paused, launching and raising a
  // budget go through the spend limits, pausing and lowering always may, and
  // every attempt is logged with who made it.

  listAdPlatforms(organizationId: string) {
    return this.networks.listPlatforms(organizationId);
  }

  connectAdPlatform(organizationId: string, userId: string, platform: string) {
    return { url: this.networks.connectUrl(organizationId, userId, platform) };
  }

  async disconnectAdPlatform(organizationId: string, actor: AdActor, platform: string) {
    await this.networks.disconnect(organizationId, platform);
    await this.log(organizationId, actor, { platform, action: 'disconnect', outcome: 'ok' });
    return { platform, connected: false };
  }

  async networkAccounts(organizationId: string, platform: string) {
    const { provider, ctx } = await this.networks.context(organizationId, platform);
    return provider.listAccounts(ctx);
  }

  async networkCampaigns(organizationId: string, platform: string, accountId: string, range: DateRange = 'last_30d') {
    const { provider, ctx } = await this.networks.ownAccount(organizationId, platform, accountId);
    return provider.listCampaigns(ctx, accountId, range);
  }

  async networkLocations(organizationId: string, platform: string, accountId: string, query: string) {
    if (!query?.trim()) throw new BadRequestException('Search for something.');
    const { provider, ctx } = await this.networks.ownAccount(organizationId, platform, accountId);
    if (!provider.searchLocations) {
      throw new BadRequestException(`${provider.displayName} targets by country code (e.g. US, NP); no search is needed.`);
    }
    return provider.searchLocations(ctx, accountId, query.trim());
  }

  async createNetworkCampaign(organizationId: string, actor: AdActor, platform: string, input: AdCampaignInput & { launch?: boolean }) {
    if (!input?.name?.trim()) throw new BadRequestException('Give the campaign a name.');
    if (!(Number(input.dailyBudget) > 0)) throw new BadRequestException('dailyBudget must be more than 0.');
    input.targeting = input.targeting || {};
    input.creative = input.creative || {};
    const { provider, ctx, account } = await this.networks.ownAccount(organizationId, platform, input.accountId);
    input.accountId = account.id;

    const settings = await this.getSettings(organizationId);
    if (settings.maxCampaignDailyBudget !== null && input.dailyBudget > settings.maxCampaignDailyBudget) {
      throw new BadRequestException(`The most any one campaign may spend is ${settings.maxCampaignDailyBudget} ${settings.currency} a day.`);
    }

    let created: { campaignId: string; details?: Record<string, string> };
    try {
      created = await provider.createCampaign(ctx, input, account.currency);
    } catch (error: any) {
      await this.log(organizationId, actor, {
        platform, action: 'create_campaign', outcome: 'failed', adAccountId: account.id,
        amount: input.dailyBudget, currency: account.currency, message: error?.message,
        detail: { name: input.name, objective: input.objective },
      });
      throw error;
    }
    await this.log(organizationId, actor, {
      platform, action: 'create_campaign', outcome: 'ok', adAccountId: account.id, objectId: created.campaignId,
      amount: input.dailyBudget, currency: account.currency,
      detail: { name: input.name, objective: input.objective, targeting: input.targeting, ...(created.details || {}) },
    });

    const base = { platform, accountId: account.id, campaignId: created.campaignId, currency: account.currency };
    if (!input.launch) return { ...base, status: 'PAUSED', next: 'Built paused. Launch it to start spending.' };
    try {
      return { ...base, ...(await this.launchNetworkCampaign(organizationId, actor, platform, account.id, created.campaignId)) };
    } catch (error: any) {
      return { ...base, status: 'PAUSED', launchRefused: error?.message || 'Could not launch.' };
    }
  }

  async launchNetworkCampaign(organizationId: string, actor: AdActor, platform: string, accountId: string, campaignId: string) {
    const { provider, ctx, account } = await this.networks.ownAccount(organizationId, platform, accountId);
    const state = await provider.campaignState(ctx, account.id, campaignId);
    if (state.status === 'ACTIVE') {
      return { campaignId, status: 'ACTIVE', dailyBudget: state.dailyBudget, currency: account.currency, message: 'Already running.' };
    }
    await this.guardSpend(organizationId, actor, {
      platform, name: 'launch', adAccountId: account.id, currency: account.currency,
      additionalDaily: state.dailyBudget, campaignDaily: state.dailyBudget, objectId: campaignId,
    });
    try {
      await provider.setStatus(ctx, account.id, campaignId, true);
    } catch (error: any) {
      await this.log(organizationId, actor, {
        platform, action: 'launch', outcome: 'failed', adAccountId: account.id, objectId: campaignId,
        amount: state.dailyBudget, currency: account.currency, message: error?.message,
      });
      throw error;
    }
    await this.log(organizationId, actor, {
      platform, action: 'launch', outcome: 'ok', adAccountId: account.id, objectId: campaignId,
      amount: state.dailyBudget, currency: account.currency, detail: { name: state.name },
    });
    return { campaignId, status: 'ACTIVE', dailyBudget: state.dailyBudget, currency: account.currency };
  }

  async pauseNetworkCampaign(organizationId: string, actor: AdActor, platform: string, accountId: string, campaignId: string) {
    const { provider, ctx, account } = await this.networks.ownAccount(organizationId, platform, accountId);
    await provider.setStatus(ctx, account.id, campaignId, false);
    await this.log(organizationId, actor, { platform, action: 'pause', outcome: 'ok', adAccountId: account.id, objectId: campaignId });
    return { campaignId, status: 'PAUSED' };
  }

  async updateNetworkBudget(organizationId: string, actor: AdActor, platform: string, accountId: string, campaignId: string, dailyBudget: number) {
    if (!(Number(dailyBudget) > 0)) throw new BadRequestException('dailyBudget must be more than 0.');
    const { provider, ctx, account } = await this.networks.ownAccount(organizationId, platform, accountId);
    const state = await provider.campaignState(ctx, account.id, campaignId);
    const before = state.dailyBudget;
    const running = state.status === 'ACTIVE';
    if (dailyBudget > before || !running) {
      await this.guardSpend(organizationId, actor, {
        platform, name: 'update_budget', adAccountId: account.id, currency: account.currency,
        additionalDaily: running ? dailyBudget - before : 0, campaignDaily: dailyBudget, objectId: campaignId,
      });
    }
    await provider.setDailyBudget(ctx, account.id, campaignId, dailyBudget, account.currency);
    await this.log(organizationId, actor, {
      platform, action: 'update_budget', outcome: 'ok', adAccountId: account.id, objectId: campaignId,
      amount: dailyBudget, currency: account.currency, detail: { before, after: dailyBudget },
    });
    return { campaignId, dailyBefore: before, dailyAfter: dailyBudget, currency: account.currency };
  }

  /** The Facebook connection whose token authorises ads calls for this organization. */
  private async facebookAccount(organizationId: string, socialAccountId?: string): Promise<SocialAccount> {
    const account = await this.accountRepository.findOne({
      where: {
        organizationId,
        platform: PlatformType.FACEBOOK,
        isActive: true,
        ...(socialAccountId ? { id: socialAccountId } : {}),
      },
    });
    if (!account) {
      throw new BadRequestException('Connect a Facebook page before using ads');
    }
    return account;
  }

  private adsToken(account: SocialAccount): string {
    return (account.metadata as any)?.userAccessToken || account.accessToken;
  }

  /**
   * Ad accounts this login can spend from.
   *
   * A missing ads permission surfaces as a clear message rather than an empty list:
   * "no ad accounts" and "we were not allowed to ask" look identical otherwise.
   */
  async listAdAccounts(organizationId: string) {
    const account = await this.facebookAccount(organizationId);

    try {
      const response = await axios.get(`${GRAPH}/me/adaccounts`, {
        params: {
          fields: 'id,account_id,name,currency,account_status,amount_spent,balance',
          access_token: this.adsToken(account),
        },
      });

      return (response.data?.data || []).map((row: any) => ({
        id: row.id,
        accountId: row.account_id,
        name: row.name,
        currency: row.currency,
        // 1 is active; anything else is disabled, closed or pending.
        active: row.account_status === 1,
        amountSpent: Number(row.amount_spent || 0) / minorFactor(row.currency),
      }));
    } catch (error: any) {
      const graphError = error.response?.data?.error;
      if (graphError?.code === 200 || graphError?.type === 'OAuthException') {
        throw new BadRequestException(
          'This connection has no ads permission yet. Reconnect Facebook to grant it.',
        );
      }
      throw new BadRequestException(graphError?.message || 'Could not read ad accounts');
    }
  }

  /** Campaigns in one ad account, with what each has spent and returned. */
  async listCampaigns(
    organizationId: string,
    adAccountId: string,
    datePreset = 'last_30d',
  ): Promise<CampaignRow[]> {
    const account = await this.facebookAccount(organizationId);

    try {
      const response = await axios.get(`${GRAPH}/${adAccountId}/campaigns`, {
        params: {
          fields: [
            'id,name,status,objective,daily_budget,lifetime_budget',
            `insights.date_preset(${datePreset}){spend,impressions,clicks,reach,cpc,ctr,actions}`,
          ].join(','),
          limit: 50,
          access_token: this.adsToken(account),
        },
      });

      return (response.data?.data || []).map((campaign: any) => {
        const insights = campaign.insights?.data?.[0] || {};

        // "Results" is objective-dependent; the closest honest single number is the
        // count of the actions Meta attributes to the campaign.
        const results = (insights.actions || []).reduce(
          (total: number, action: any) => total + Number(action.value || 0),
          0,
        );

        return {
          id: campaign.id,
          name: campaign.name,
          status: campaign.status,
          objective: campaign.objective,
          dailyBudget: campaign.daily_budget ? Number(campaign.daily_budget) / 100 : undefined,
          lifetimeBudget: campaign.lifetime_budget
            ? Number(campaign.lifetime_budget) / 100
            : undefined,
          spend: Number(insights.spend || 0),
          impressions: Number(insights.impressions || 0),
          clicks: Number(insights.clicks || 0),
          reach: Number(insights.reach || 0),
          cpc: insights.cpc ? Number(insights.cpc) : null,
          ctr: insights.ctr ? Number(insights.ctr) : null,
          results: results || undefined,
        };
      });
    } catch (error: any) {
      throw new BadRequestException(
        error.response?.data?.error?.message || 'Could not read campaigns',
      );
    }
  }

  /** Pause or resume a campaign. Resuming starts spending, so it goes through the limits. */
  async setCampaignStatus(organizationId: string, campaignId: string, paused: boolean, actor?: AdActor) {
    if (actor) {
      return paused
        ? this.pauseCampaign(organizationId, actor, campaignId)
        : this.launchCampaign(organizationId, actor, campaignId);
    }
    const account = await this.facebookAccount(organizationId);

    try {
      await axios.post(`${GRAPH}/${campaignId}`, null, {
        params: { status: paused ? 'PAUSED' : 'ACTIVE', access_token: this.adsToken(account) },
      });
      return { id: campaignId, status: paused ? 'PAUSED' : 'ACTIVE' };
    } catch (error: any) {
      throw new BadRequestException(
        error.response?.data?.error?.message || 'Could not change the campaign status',
      );
    }
  }

  /**
   * Put budget behind a post that is already live.
   *
   * Three objects in order — campaign, ad set, ad — because Meta has no single
   * "boost" endpoint; the button in the Facebook app builds exactly this. Created
   * PAUSED and then activated last, so a half-built promotion never starts spending.
   */
  async boostPost(
    organizationId: string,
    input: {
      postId: string;
      adAccountId: string;
      dailyBudget: number;
      days: number;
      targeting?: { countries?: string[]; ageMin?: number; ageMax?: number };
    },
    actor?: AdActor,
  ) {
    const account = await this.facebookAccount(organizationId);

    const post = await this.postRepository.findOne({
      where: { id: input.postId, organizationId },
      relations: ['platforms', 'platforms.socialAccount'],
    });
    if (!post) throw new NotFoundException('Post not found');

    const facebookRow = (post.platforms || []).find(
      (row) => row.socialAccount?.platform === PlatformType.FACEBOOK && row.platformPostId,
    );
    if (!facebookRow?.platformPostId) {
      throw new BadRequestException('That post has not been published to Facebook yet');
    }

    if (input.dailyBudget < 1) {
      throw new BadRequestException('A daily budget of at least 1 is required');
    }

    // A boost starts spending at once, so it is checked before anything is built.
    const boostAccount = await this.assertOwnAdAccount(organizationId, input.adAccountId);
    if (actor) {
      await this.guardSpend(organizationId, actor, {
        name: 'boost', adAccountId: boostAccount.id, currency: boostAccount.currency,
        additionalDaily: input.dailyBudget, campaignDaily: input.dailyBudget,
      });
    }

    const budgetMinor = Math.round(input.dailyBudget * minorFactor(boostAccount.currency));
    const endTime = Math.floor(Date.now() / 1000) + input.days * 86400;
    const token = this.adsToken(account);

    try {
      const campaign = await axios.post(`${GRAPH}/${input.adAccountId}/campaigns`, null, {
        params: {
          name: `Boost — ${post.title || post.id}`.slice(0, 100),
          objective: 'OUTCOME_ENGAGEMENT',
          status: 'PAUSED',
          special_ad_categories: JSON.stringify([]),
          access_token: token,
        },
      });

      const adSet = await axios.post(`${GRAPH}/${input.adAccountId}/adsets`, null, {
        params: {
          name: `Boost set — ${post.id}`.slice(0, 100),
          campaign_id: campaign.data.id,
          daily_budget: budgetMinor,
          billing_event: 'IMPRESSIONS',
          optimization_goal: 'POST_ENGAGEMENT',
          bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
          end_time: endTime,
          targeting: JSON.stringify({
            geo_locations: { countries: input.targeting?.countries || ['US'] },
            age_min: input.targeting?.ageMin || 18,
            age_max: input.targeting?.ageMax || 65,
          }),
          status: 'PAUSED',
          access_token: token,
        },
      });

      const ad = await axios.post(`${GRAPH}/${input.adAccountId}/ads`, null, {
        params: {
          name: `Boost ad — ${post.id}`.slice(0, 100),
          adset_id: adSet.data.id,
          creative: JSON.stringify({ object_story_id: facebookRow.platformPostId }),
          status: 'PAUSED',
          access_token: token,
        },
      });

      // Everything built: start it. Until this line nothing can spend.
      await axios.post(`${GRAPH}/${campaign.data.id}`, null, {
        params: { status: 'ACTIVE', access_token: token },
      });
      await axios.post(`${GRAPH}/${adSet.data.id}`, null, {
        params: { status: 'ACTIVE', access_token: token },
      });
      await axios.post(`${GRAPH}/${ad.data.id}`, null, {
        params: { status: 'ACTIVE', access_token: token },
      });

      // Recorded on the post, so the UI can show it is promoted without asking Meta.
      post.metadata = {
        ...((post as any).metadata || {}),
        boost: {
          campaignId: campaign.data.id,
          adSetId: adSet.data.id,
          adId: ad.data.id,
          dailyBudget: input.dailyBudget,
          days: input.days,
          startedAt: new Date().toISOString(),
        },
      };
      await this.postRepository.save(post);

      this.logger.log(`Boosted post ${post.id} as campaign ${campaign.data.id}`);
      if (actor) {
        await this.log(organizationId, actor, {
          action: 'boost', outcome: 'ok', adAccountId: boostAccount.id, objectId: campaign.data.id,
          amount: input.dailyBudget, currency: boostAccount.currency, detail: { postId: post.id, days: input.days },
        });
      }

      return { campaignId: campaign.data.id, adSetId: adSet.data.id, adId: ad.data.id };
    } catch (error: any) {
      const message = error.response?.data?.error?.error_user_msg ||
        error.response?.data?.error?.message ||
        'Could not boost that post';
      this.logger.warn(`Boost failed for post ${input.postId}: ${message}`);
      throw new BadRequestException(message);
    }
  }
}
