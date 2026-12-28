import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import axios, { AxiosError } from 'axios';
import { lifetimeAsDaily, minorFactor } from './ad-limits';

/**
 * Meta's Marketing API, for building and running campaigns.
 *
 * Its own version, separate from the publishing adapters, because the ads
 * surface changes on its own schedule; override with META_ADS_API_VERSION.
 */
const VERSION = process.env.META_ADS_API_VERSION || 'v23.0';
const GRAPH = `https://graph.facebook.com/${VERSION}`;

export const META_OBJECTIVES = ['awareness', 'traffic', 'engagement', 'sales'] as const;
export type MetaObjective = (typeof META_OBJECTIVES)[number];

/** What each plain objective means to Meta: the campaign objective and how the ad set optimises. */
const OBJECTIVE_SPEC: Record<
  MetaObjective,
  { objective: string; optimizationGoal: string; billingEvent: string; destinationType?: string }
> = {
  awareness: { objective: 'OUTCOME_AWARENESS', optimizationGoal: 'REACH', billingEvent: 'IMPRESSIONS' },
  traffic: {
    objective: 'OUTCOME_TRAFFIC',
    optimizationGoal: 'LINK_CLICKS',
    billingEvent: 'IMPRESSIONS',
    destinationType: 'WEBSITE',
  },
  engagement: {
    objective: 'OUTCOME_ENGAGEMENT',
    optimizationGoal: 'POST_ENGAGEMENT',
    billingEvent: 'IMPRESSIONS',
    destinationType: 'ON_POST',
  },
  sales: {
    objective: 'OUTCOME_SALES',
    optimizationGoal: 'OFFSITE_CONVERSIONS',
    billingEvent: 'IMPRESSIONS',
    destinationType: 'WEBSITE',
  },
};

export interface MetaTargeting {
  /** ISO country codes. */
  countries?: string[];
  /** City keys from searchTargeting(type: 'city'), with an optional radius in km. */
  cities?: Array<{ key: string; radiusKm?: number }>;
  ageMin?: number;
  ageMax?: number;
  /** 'all' (default), 'male' or 'female'. */
  gender?: 'all' | 'male' | 'female';
  /** Interest ids from searchTargeting(type: 'interest'). */
  interests?: Array<{ id: string; name?: string }>;
}

export interface MetaCreative {
  /** Promote a post already published to the Facebook Page (its platform post id). */
  existingPostId?: string;
  /** Otherwise a new ad: */
  message?: string;
  headline?: string;
  description?: string;
  /** Where the ad sends people. Required for traffic and sales, and for new ads in general. */
  link?: string;
  imageUrl?: string;
  videoUrl?: string;
  /** Required with videoUrl: the frame shown before it plays. */
  thumbnailUrl?: string;
  /** LEARN_MORE, SHOP_NOW, SIGN_UP, BOOK_TRAVEL, CONTACT_US, GET_OFFER, ORDER_NOW… */
  callToAction?: string;
}

export interface MetaCampaignInput {
  adAccountId: string;
  pageId: string;
  name: string;
  objective: MetaObjective;
  dailyBudget?: number;
  lifetimeBudget?: number;
  startTime?: string;
  endTime?: string;
  targeting: MetaTargeting;
  /** 'automatic' (default) or a choice of facebook / instagram. */
  placements?: 'automatic' | Array<'facebook' | 'instagram'>;
  creative: MetaCreative;
  /** For sales: the pixel and the event to optimise for (e.g. PURCHASE). */
  pixelId?: string;
  conversionEvent?: string;
  specialAdCategories?: string[];
}

export interface MetaObjectBudget {
  id: string;
  status: string;
  dailyBudget: number | null;
  lifetimeBudget: number | null;
  endTime: string | null;
}

/** A Meta failure as a message a person (or a model) can act on. */
function graphMessage(error: unknown, fallback: string): string {
  const data = (error as AxiosError<any>)?.response?.data?.error;
  return data?.error_user_msg || data?.error_user_title || data?.message || fallback;
}

@Injectable()
export class MetaAdsProvider {
  private readonly logger = new Logger(MetaAdsProvider.name);

  private async get<T = any>(path: string, token: string, params: Record<string, unknown> = {}): Promise<T> {
    try {
      const response = await axios.get(`${GRAPH}/${path}`, {
        params: { ...params, access_token: token },
        timeout: 30000,
      });
      return response.data;
    } catch (error) {
      throw new BadRequestException(graphMessage(error, `Meta refused ${path}`));
    }
  }

  private async post<T = any>(path: string, token: string, body: Record<string, unknown>): Promise<T> {
    // Meta reads nested objects as JSON strings in form fields.
    const params: Record<string, string> = { access_token: token };
    for (const [key, value] of Object.entries(body)) {
      if (value === undefined || value === null) continue;
      params[key] = typeof value === 'object' ? JSON.stringify(value) : String(value);
    }
    try {
      const response = await axios.post(`${GRAPH}/${path}`, new URLSearchParams(params).toString(), {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        timeout: 60000,
      });
      return response.data;
    } catch (error) {
      throw new BadRequestException(graphMessage(error, `Meta refused ${path}`));
    }
  }

  // ---- reading ---------------------------------------------------------------

  async accountCurrency(adAccountId: string, token: string): Promise<string> {
    const account = await this.get<{ currency: string }>(adAccountId, token, { fields: 'currency' });
    return account.currency;
  }

  /**
   * What everything running in this ad account is set to spend per day.
   *
   * A campaign with its own budget counts once; otherwise its running ad sets'
   * budgets count. Lifetime budgets are spread over the days they have left.
   */
  async committedDaily(adAccountId: string, token: string, currency: string): Promise<number> {
    const factor = minorFactor(currency);
    const campaigns = await this.get<{ data: any[] }>(`${adAccountId}/campaigns`, token, {
      fields: 'id,daily_budget,lifetime_budget,stop_time',
      effective_status: JSON.stringify(['ACTIVE']),
      limit: 200,
    });
    const adSets = await this.get<{ data: any[] }>(`${adAccountId}/adsets`, token, {
      fields: 'id,campaign_id,daily_budget,lifetime_budget,end_time',
      effective_status: JSON.stringify(['ACTIVE']),
      limit: 500,
    });

    let total = 0;
    const budgetedCampaigns = new Set<string>();
    for (const campaign of campaigns.data || []) {
      if (campaign.daily_budget) {
        total += Number(campaign.daily_budget) / factor;
        budgetedCampaigns.add(campaign.id);
      } else if (campaign.lifetime_budget) {
        total += lifetimeAsDaily(Number(campaign.lifetime_budget) / factor, campaign.stop_time);
        budgetedCampaigns.add(campaign.id);
      }
    }
    for (const adSet of adSets.data || []) {
      if (budgetedCampaigns.has(adSet.campaign_id)) continue;
      if (adSet.daily_budget) total += Number(adSet.daily_budget) / factor;
      else if (adSet.lifetime_budget) total += lifetimeAsDaily(Number(adSet.lifetime_budget) / factor, adSet.end_time);
    }
    return total;
  }

  async monthToDateSpend(adAccountId: string, token: string): Promise<number> {
    const insights = await this.get<{ data: any[] }>(`${adAccountId}/insights`, token, {
      fields: 'spend',
      date_preset: 'this_month',
    });
    return Number(insights.data?.[0]?.spend || 0);
  }

  /** A campaign, its ad sets and ads, with budgets in currency units. */
  async campaignTree(campaignId: string, token: string, currency: string) {
    const factor = minorFactor(currency);
    const campaign = await this.get<any>(campaignId, token, {
      fields: 'id,name,status,objective,daily_budget,lifetime_budget,stop_time,account_id',
    });
    const adSets = await this.get<{ data: any[] }>(`${campaignId}/adsets`, token, {
      fields: 'id,name,status,daily_budget,lifetime_budget,end_time',
      limit: 100,
    });
    const ads = await this.get<{ data: any[] }>(`${campaignId}/ads`, token, { fields: 'id,name,status', limit: 200 });
    const budget = (row: any): MetaObjectBudget => ({
      id: row.id,
      status: row.status,
      dailyBudget: row.daily_budget ? Number(row.daily_budget) / factor : null,
      lifetimeBudget: row.lifetime_budget ? Number(row.lifetime_budget) / factor : null,
      endTime: row.stop_time || row.end_time || null,
    });
    return {
      campaign: { ...budget(campaign), name: campaign.name, objective: campaign.objective, adAccountId: `act_${campaign.account_id}` },
      adSets: (adSets.data || []).map((row) => ({ ...budget(row), name: row.name })),
      ads: (ads.data || []).map((row) => ({ id: row.id, name: row.name, status: row.status })),
    };
  }

  /** The per-day spend a campaign tree represents, however its budget is set. */
  dailyOf(tree: Awaited<ReturnType<MetaAdsProvider['campaignTree']>>): number {
    const one = (row: MetaObjectBudget) =>
      row.dailyBudget ?? (row.lifetimeBudget !== null ? lifetimeAsDaily(row.lifetimeBudget, row.endTime) : 0);
    const own = one(tree.campaign);
    if (own > 0) return own;
    return tree.adSets.reduce((total, adSet) => total + one(adSet), 0);
  }

  async insights(objectId: string, token: string, datePreset = 'last_7d', level?: 'campaign' | 'adset' | 'ad') {
    const response = await this.get<{ data: any[] }>(`${objectId}/insights`, token, {
      fields: 'campaign_name,adset_name,ad_name,spend,impressions,reach,clicks,ctr,cpc,cpm,frequency,actions',
      date_preset: datePreset,
      ...(level ? { level } : {}),
      limit: 100,
    });
    return (response.data || []).map((row) => ({
      campaign: row.campaign_name,
      adSet: row.adset_name,
      ad: row.ad_name,
      spend: Number(row.spend || 0),
      impressions: Number(row.impressions || 0),
      reach: Number(row.reach || 0),
      clicks: Number(row.clicks || 0),
      ctr: row.ctr ? Number(row.ctr) : null,
      cpc: row.cpc ? Number(row.cpc) : null,
      cpm: row.cpm ? Number(row.cpm) : null,
      frequency: row.frequency ? Number(row.frequency) : null,
      actions: Object.fromEntries((row.actions || []).map((action: any) => [action.action_type, Number(action.value)])),
    }));
  }

  /** Interests, countries and cities to target, by name. */
  async searchTargeting(token: string, type: 'interest' | 'country' | 'city', query: string) {
    const params: Record<string, unknown> =
      type === 'interest'
        ? { type: 'adinterest', q: query, limit: 15 }
        : { type: 'adgeolocation', q: query, location_types: JSON.stringify([type]), limit: 15 };
    const response = await this.get<{ data: any[] }>('search', token, params);
    return (response.data || []).map((row) => ({
      id: String(row.key ?? row.id),
      name: row.name,
      type,
      country: row.country_code ?? row.country_name ?? undefined,
      region: row.region ?? undefined,
      audienceSize: row.audience_size_upper_bound ?? row.audience_size ?? undefined,
    }));
  }

  // ---- building ----------------------------------------------------------------

  /**
   * Campaign, ad set and ad, all PAUSED. Nothing here can spend: launching is a
   * separate step that goes through the workspace's spend limits.
   *
   * If a later step fails, the objects already made are deleted so a half-built
   * campaign is never left behind in the ad account.
   */
  async createCampaign(input: MetaCampaignInput, token: string, currency: string) {
    const spec = OBJECTIVE_SPEC[input.objective];
    if (!spec) throw new BadRequestException(`Objective must be one of: ${META_OBJECTIVES.join(', ')}.`);
    if (!input.dailyBudget === !input.lifetimeBudget) {
      throw new BadRequestException('Give exactly one of dailyBudget or lifetimeBudget.');
    }
    if (input.lifetimeBudget && !input.endTime) {
      throw new BadRequestException('A lifetime budget needs an endTime.');
    }
    if (input.objective === 'sales' && !(input.pixelId && input.conversionEvent)) {
      throw new BadRequestException('A sales campaign needs pixelId and conversionEvent (e.g. PURCHASE).');
    }
    const creative = input.creative || {};
    if (!creative.existingPostId && !creative.link) {
      throw new BadRequestException('A new ad needs a link (where it sends people), or use existingPostId to promote a post.');
    }
    if (creative.videoUrl && !creative.thumbnailUrl) {
      throw new BadRequestException('A video ad needs thumbnailUrl.');
    }

    const factor = minorFactor(currency);
    const created: string[] = [];
    try {
      // Budget at the ad set: one ad set per campaign here, so the two are equivalent,
      // and it keeps start and end dates with the money.
      const campaign = await this.post<{ id: string }>(`${input.adAccountId}/campaigns`, token, {
        name: input.name.slice(0, 200),
        objective: spec.objective,
        status: 'PAUSED',
        special_ad_categories: input.specialAdCategories ?? [],
        is_adset_budget_sharing_enabled: false,
      });
      created.push(campaign.id);

      const targeting = await this.buildTargeting(input, token);
      const adSet = await this.post<{ id: string }>(`${input.adAccountId}/adsets`, token, {
        name: `${input.name} — audience`.slice(0, 200),
        campaign_id: campaign.id,
        status: 'PAUSED',
        optimization_goal: spec.optimizationGoal,
        billing_event: spec.billingEvent,
        bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
        destination_type: spec.destinationType,
        daily_budget: input.dailyBudget ? Math.round(input.dailyBudget * factor) : undefined,
        lifetime_budget: input.lifetimeBudget ? Math.round(input.lifetimeBudget * factor) : undefined,
        start_time: input.startTime,
        end_time: input.endTime,
        targeting,
        promoted_object:
          input.objective === 'sales'
            ? { pixel_id: input.pixelId, custom_event_type: input.conversionEvent }
            : { page_id: input.pageId },
      });
      created.push(adSet.id);

      const creativeSpec = await this.buildCreative(input, token);
      const ad = await this.post<{ id: string }>(`${input.adAccountId}/ads`, token, {
        name: `${input.name} — ad`.slice(0, 200),
        adset_id: adSet.id,
        status: 'PAUSED',
        creative: creativeSpec,
      });
      created.push(ad.id);

      return { campaignId: campaign.id, adSetId: adSet.id, adId: ad.id };
    } catch (error) {
      for (const id of created.reverse()) {
        await this.post(id, token, { status: 'DELETED' }).catch(() => undefined);
      }
      throw error;
    }
  }

  private async buildTargeting(input: MetaCampaignInput, token: string) {
    const t = input.targeting || {};
    const geo: Record<string, unknown> = {};
    if (t.countries?.length) geo.countries = t.countries.map((c) => c.toUpperCase());
    if (t.cities?.length) {
      geo.cities = t.cities.map((city) => ({ key: city.key, radius: city.radiusKm ?? 25, distance_unit: 'kilometer' }));
    }
    if (!geo.countries && !geo.cities) throw new BadRequestException('Target at least one country or city.');

    const targeting: Record<string, unknown> = {
      geo_locations: geo,
      age_min: Math.max(18, t.ageMin ?? 18),
      age_max: Math.min(65, t.ageMax ?? 65),
    };
    if (t.gender === 'male') targeting.genders = [1];
    if (t.gender === 'female') targeting.genders = [2];
    if (t.interests?.length) {
      targeting.flexible_spec = [{ interests: t.interests.map((i) => ({ id: i.id, name: i.name })) }];
    }
    if (Array.isArray(input.placements) && input.placements.length) {
      targeting.publisher_platforms = input.placements;
      if (input.placements.includes('facebook')) targeting.facebook_positions = ['feed', 'story', 'facebook_reels'];
      if (input.placements.includes('instagram')) targeting.instagram_positions = ['stream', 'story', 'reels', 'explore'];
    }
    return targeting;
  }

  private async buildCreative(input: MetaCampaignInput, token: string): Promise<Record<string, unknown>> {
    const creative = input.creative;

    if (creative.existingPostId) {
      // Page post ids come back from publishing as either "<post>" or "<page>_<post>".
      const storyId = creative.existingPostId.includes('_')
        ? creative.existingPostId
        : `${input.pageId}_${creative.existingPostId}`;
      return { object_story_id: storyId };
    }

    // The Page's Instagram account, so the ad can run on Instagram as that account.
    const page = await this.get<{ instagram_business_account?: { id: string } }>(input.pageId, token, {
      fields: 'instagram_business_account',
    }).catch(() => ({}) as { instagram_business_account?: { id: string } });
    const instagramUserId = page.instagram_business_account?.id;

    const callToAction = creative.link
      ? { type: creative.callToAction || 'LEARN_MORE', value: { link: creative.link } }
      : undefined;

    const storySpec: Record<string, unknown> = { page_id: input.pageId };
    if (instagramUserId) storySpec.instagram_user_id = instagramUserId;

    if (creative.videoUrl) {
      const video = await this.post<{ id: string }>(`${input.adAccountId}/advideos`, token, {
        file_url: creative.videoUrl,
        name: `${input.name} video`.slice(0, 100),
      });
      storySpec.video_data = {
        video_id: video.id,
        image_url: creative.thumbnailUrl,
        message: creative.message,
        title: creative.headline,
        link_description: creative.description,
        call_to_action: callToAction,
      };
    } else {
      storySpec.link_data = {
        link: creative.link,
        message: creative.message,
        name: creative.headline,
        description: creative.description,
        picture: creative.imageUrl,
        call_to_action: callToAction,
      };
    }

    return { name: `${input.name} creative`.slice(0, 100), object_story_spec: storySpec };
  }

  // ---- running -----------------------------------------------------------------

  /** Turn on everything paused in a campaign: ads, then ad sets, then the campaign. */
  async activate(tree: Awaited<ReturnType<MetaAdsProvider['campaignTree']>>, token: string) {
    for (const ad of tree.ads) if (ad.status === 'PAUSED') await this.post(ad.id, token, { status: 'ACTIVE' });
    for (const adSet of tree.adSets) if (adSet.status === 'PAUSED') await this.post(adSet.id, token, { status: 'ACTIVE' });
    if (tree.campaign.status !== 'ACTIVE') await this.post(tree.campaign.id, token, { status: 'ACTIVE' });
  }

  async setStatus(objectId: string, token: string, status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED') {
    await this.post(objectId, token, { status });
  }

  /** Set a campaign's or ad set's daily or lifetime budget. */
  async setBudget(objectId: string, token: string, currency: string, budget: { daily?: number; lifetime?: number }) {
    const factor = minorFactor(currency);
    await this.post(objectId, token, {
      daily_budget: budget.daily !== undefined ? Math.round(budget.daily * factor) : undefined,
      lifetime_budget: budget.lifetime !== undefined ? Math.round(budget.lifetime * factor) : undefined,
    });
  }
}
