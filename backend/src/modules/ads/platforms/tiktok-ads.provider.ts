import { BadRequestException, Injectable } from '@nestjs/common';
import axios from 'axios';
import {
  AdAccountRow,
  AdCampaignInput,
  AdCampaignRow,
  AdCampaignState,
  AdContext,
  AdPlatformProvider,
  AdTokens,
  DateRange,
  isoDate,
  platformError,
  rangeDates,
} from './types';

const BASE = 'https://business-api.tiktok.com/open_api/v1.3';

const AGE_GROUPS: Array<[number, number, string]> = [
  [18, 24, 'AGE_18_24'],
  [25, 34, 'AGE_25_34'],
  [35, 44, 'AGE_35_44'],
  [45, 54, 'AGE_45_54'],
  [55, 100, 'AGE_55_100'],
];

export function tiktokAgeGroups(min?: number, max?: number): string[] | undefined {
  if (!min && !max) return undefined;
  const lo = min ?? 18;
  const hi = max ?? 100;
  const groups = AGE_GROUPS.filter(([a, b]) => b >= lo && a <= hi).map(([, , g]) => g);
  return groups.length ? groups : undefined;
}

const tiktokTime = (date: Date) => date.toISOString().slice(0, 19).replace('T', ' ');

/**
 * TikTok for Business (Marketing API v1.3). Tokens do not expire. Budgets live
 * on the ad group; the ad group and ad are created enabled under a disabled
 * campaign, so the campaign's status is what turns spending on and off.
 */
@Injectable()
export class TikTokAdsProvider implements AdPlatformProvider {
  readonly platform = 'tiktok' as const;
  readonly displayName = 'TikTok Ads';
  readonly requiredEnv = ['TIKTOK_ADS_APP_ID', 'TIKTOK_ADS_SECRET'];
  readonly canCreate = true;

  isConfigured() {
    return Boolean(process.env.TIKTOK_ADS_APP_ID && process.env.TIKTOK_ADS_SECRET);
  }

  authorizeUrl(state: string, redirectUri: string) {
    const params = new URLSearchParams({ app_id: process.env.TIKTOK_ADS_APP_ID || '', state, redirect_uri: redirectUri });
    return `https://business-api.tiktok.com/portal/auth?${params}`;
  }

  async exchangeCode(code: string): Promise<AdTokens> {
    const data = await this.call<any>('post', '/oauth2/access_token/', null, {
      app_id: process.env.TIKTOK_ADS_APP_ID,
      secret: process.env.TIKTOK_ADS_SECRET,
      auth_code: code,
    });
    return {
      accessToken: data.access_token,
      refreshToken: null,
      expiresAt: null,
      metadata: { advertiserIds: (data.advertiser_ids || []).map(String) },
    };
  }

  async refresh() {
    return null;
  }

  private async call<T = any>(method: 'get' | 'post', path: string, token: string | null, payload: Record<string, any> = {}): Promise<T> {
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers['Access-Token'] = token;
      const response =
        method === 'get'
          ? await axios.get(`${BASE}${path}`, {
              headers,
              timeout: 60000,
              // TikTok reads arrays and objects in a query string as JSON.
              params: Object.fromEntries(
                Object.entries(payload)
                  .filter(([, v]) => v !== undefined)
                  .map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v) : v]),
              ),
            })
          : await axios.post(`${BASE}${path}`, payload, { headers, timeout: 60000 });
      if (response.data?.code !== 0) {
        throw new BadRequestException(`TikTok Ads: ${response.data?.message || 'request refused'}`);
      }
      return response.data.data as T;
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw platformError(error, 'TikTok Ads', 'request failed');
    }
  }

  async listAccounts(ctx: AdContext): Promise<AdAccountRow[]> {
    let ids: string[] = ctx.metadata?.advertiserIds || [];
    if (!ids.length) {
      const data = await this.call('get', '/oauth2/advertiser/get/', ctx.accessToken, {
        app_id: process.env.TIKTOK_ADS_APP_ID,
        secret: process.env.TIKTOK_ADS_SECRET,
      });
      ids = (data.list || []).map((row: any) => String(row.advertiser_id));
    }
    if (!ids.length) return [];
    const data = await this.call('get', '/advertiser/info/', ctx.accessToken, {
      advertiser_ids: ids,
      fields: ['advertiser_id', 'name', 'currency', 'status'],
    });
    return (data.list || []).map((row: any) => ({
      id: String(row.advertiser_id),
      name: row.name,
      currency: row.currency,
      active: row.status === 'STATUS_ENABLE',
    }));
  }

  private async paged(ctx: AdContext, path: string, accountId: string, filtering?: Record<string, any>) {
    const rows: any[] = [];
    for (let page = 1; page <= 20; page++) {
      const data = await this.call('get', path, ctx.accessToken, {
        advertiser_id: accountId,
        page,
        page_size: 1000,
        ...(filtering ? { filtering } : {}),
      });
      rows.push(...(data.list || []));
      if (page >= (data.page_info?.total_page || 1)) break;
    }
    return rows;
  }

  private campaigns = (ctx: AdContext, accountId: string, filtering?: Record<string, any>) =>
    this.paged(ctx, '/campaign/get/', accountId, filtering);
  private adGroups = (ctx: AdContext, accountId: string, filtering?: Record<string, any>) =>
    this.paged(ctx, '/adgroup/get/', accountId, filtering);

  /** What a campaign spends per day: its own daily budget, or its enabled ad groups'. */
  private dailyOf(campaign: any, groups: any[]): number {
    if (campaign.budget_mode === 'BUDGET_MODE_DAY') return Number(campaign.budget || 0);
    return groups
      .filter((g) => String(g.campaign_id) === String(campaign.campaign_id) && g.operation_status === 'ENABLE')
      .reduce((total, g) => {
        if (g.budget_mode === 'BUDGET_MODE_DAY') return total + Number(g.budget || 0);
        if (g.budget_mode === 'BUDGET_MODE_TOTAL' && g.schedule_end_time) {
          const days = Math.max(1, Math.ceil((Date.parse(g.schedule_end_time.replace(' ', 'T') + 'Z') - Date.now()) / 86400000));
          return total + Number(g.budget || 0) / days;
        }
        return total;
      }, 0);
  }

  private async report(ctx: AdContext, accountId: string, start: Date, end: Date, level: 'AUCTION_CAMPAIGN' | 'AUCTION_ADVERTISER') {
    const data = await this.call('get', '/report/integrated/get/', ctx.accessToken, {
      advertiser_id: accountId,
      report_type: 'BASIC',
      data_level: level,
      dimensions: level === 'AUCTION_CAMPAIGN' ? ['campaign_id'] : ['advertiser_id'],
      metrics: ['spend', 'impressions', 'clicks', 'ctr', 'cpc', 'conversion'],
      start_date: isoDate(start),
      end_date: isoDate(end),
      page_size: 1000,
    });
    return data.list || [];
  }

  async listCampaigns(ctx: AdContext, accountId: string, range: DateRange): Promise<AdCampaignRow[]> {
    const { start, end } = rangeDates(range);
    const [campaigns, groups, stats] = await Promise.all([
      this.campaigns(ctx, accountId),
      this.adGroups(ctx, accountId),
      this.report(ctx, accountId, start, end, 'AUCTION_CAMPAIGN'),
    ]);
    const byId = new Map<string, any>(stats.map((row: any) => [String(row.dimensions?.campaign_id), row.metrics || {}]));
    return campaigns
      .filter((c) => !String(c.secondary_status || '').includes('DELETE'))
      .map((c) => {
        const m: any = byId.get(String(c.campaign_id)) || {};
        return {
          id: String(c.campaign_id),
          name: c.campaign_name,
          status: c.operation_status === 'ENABLE' ? 'ACTIVE' : 'PAUSED',
          objective: c.objective_type,
          dailyBudget: this.dailyOf(c, groups) || null,
          spend: Number(m.spend || 0),
          impressions: Number(m.impressions || 0),
          clicks: Number(m.clicks || 0),
          ctr: m.ctr !== undefined ? Number(m.ctr) : null,
          cpc: m.cpc !== undefined ? Number(m.cpc) : null,
          conversions: m.conversion !== undefined ? Number(m.conversion) : null,
        };
      });
  }

  async campaignState(ctx: AdContext, accountId: string, campaignId: string): Promise<AdCampaignState> {
    const [campaign] = await this.campaigns(ctx, accountId, { campaign_ids: [campaignId] });
    if (!campaign) throw new BadRequestException(`TikTok Ads: campaign ${campaignId} is not in advertiser ${accountId}.`);
    const groups = await this.adGroups(ctx, accountId, { campaign_ids: [campaignId] });
    return {
      id: String(campaign.campaign_id),
      name: campaign.campaign_name,
      status: campaign.operation_status === 'ENABLE' ? 'ACTIVE' : 'PAUSED',
      dailyBudget: this.dailyOf(campaign, groups),
    };
  }

  async committedDaily(ctx: AdContext, accountId: string) {
    const [campaigns, groups] = await Promise.all([this.campaigns(ctx, accountId), this.adGroups(ctx, accountId)]);
    return campaigns.filter((c) => c.operation_status === 'ENABLE').reduce((t, c) => t + this.dailyOf(c, groups), 0);
  }

  async monthToDateSpend(ctx: AdContext, accountId: string) {
    const now = new Date();
    const rows = await this.report(ctx, accountId, new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)), now, 'AUCTION_ADVERTISER');
    return rows.reduce((t: number, row: any) => t + Number(row.metrics?.spend || 0), 0);
  }

  private async regions(ctx: AdContext, accountId: string, objective = 'TRAFFIC') {
    const data = await this.call('get', '/tool/region/', ctx.accessToken, {
      advertiser_id: accountId,
      placements: ['PLACEMENT_TIKTOK'],
      objective_type: objective,
    });
    return data.region_info || [];
  }

  async searchLocations(ctx: AdContext, accountId: string, query: string) {
    const needle = query.toLowerCase();
    return (await this.regions(ctx, accountId))
      .filter((r: any) => String(r.name || '').toLowerCase().includes(needle))
      .slice(0, 20)
      .map((r: any) => ({ id: String(r.location_id), name: r.name, type: r.level }));
  }

  async createCampaign(ctx: AdContext, input: AdCampaignInput) {
    const creative = input.creative || {};
    if (!creative.videoUrl) throw new BadRequestException('TikTok Ads: creative.videoUrl is required; TikTok ads are videos.');
    if (!creative.message) throw new BadRequestException('TikTok Ads: creative.message (the ad text) is required.');
    if (!creative.link) throw new BadRequestException('TikTok Ads: creative.link (the landing page) is required.');

    const objective = input.objective === 'traffic' ? 'TRAFFIC' : 'REACH';
    const locationIds = [...(input.targeting.locationIds || [])];
    if (input.targeting.countries?.length) {
      const wanted = new Set(input.targeting.countries.map((c) => c.toUpperCase()));
      for (const r of await this.regions(ctx, input.accountId, objective)) {
        if (r.level === 'COUNTRY' && wanted.has(String(r.region_code).toUpperCase())) locationIds.push(String(r.location_id));
      }
    }
    if (!locationIds.length) throw new BadRequestException('TikTok Ads: target at least one country or location.');

    const advertiser_id = input.accountId;
    const campaign = await this.call('post', '/campaign/create/', ctx.accessToken, {
      advertiser_id,
      campaign_name: input.name,
      objective_type: objective,
      budget_mode: 'BUDGET_MODE_INFINITE',
      operation_status: 'DISABLE',
    });
    const campaignId = String(campaign.campaign_id);

    try {
      const start = input.startTime ? new Date(input.startTime) : new Date(Date.now() + 5 * 60000);
      const gender =
        input.targeting.gender === 'male' ? 'GENDER_MALE' : input.targeting.gender === 'female' ? 'GENDER_FEMALE' : 'GENDER_UNLIMITED';
      const group = await this.call('post', '/adgroup/create/', ctx.accessToken, {
        advertiser_id,
        campaign_id: campaignId,
        adgroup_name: `${input.name} ad group`,
        promotion_type: 'WEBSITE',
        placement_type: 'PLACEMENT_TYPE_NORMAL',
        placements: ['PLACEMENT_TIKTOK'],
        location_ids: locationIds,
        gender,
        age_groups: tiktokAgeGroups(input.targeting.ageMin, input.targeting.ageMax),
        budget_mode: 'BUDGET_MODE_DAY',
        budget: input.dailyBudget,
        schedule_type: input.endTime ? 'SCHEDULE_START_END' : 'SCHEDULE_FROM_NOW',
        schedule_start_time: tiktokTime(start),
        ...(input.endTime ? { schedule_end_time: tiktokTime(new Date(input.endTime)) } : {}),
        optimization_goal: objective === 'TRAFFIC' ? 'CLICK' : 'REACH',
        billing_event: objective === 'TRAFFIC' ? 'CPC' : 'CPM',
        bid_type: 'BID_TYPE_NO_BID',
        pacing: 'PACING_MODE_SMOOTH',
        operation_status: 'ENABLE',
      });

      const video = await this.call('post', '/file/video/ad/upload/', ctx.accessToken, {
        advertiser_id,
        upload_type: 'UPLOAD_BY_URL',
        video_url: creative.videoUrl,
        file_name: `soocify-${Date.now()}`,
      });
      const videoInfo = Array.isArray(video) ? video[0] : video;
      if (!videoInfo?.video_id) throw new BadRequestException('TikTok Ads: the video was not accepted.');

      // A video ad needs a cover: the image given, or the frame TikTok picked.
      const coverUrl = creative.imageUrl || videoInfo.video_cover_url;
      const cover = coverUrl
        ? await this.call('post', '/file/image/ad/upload/', ctx.accessToken, {
            advertiser_id,
            upload_type: 'UPLOAD_BY_URL',
            image_url: coverUrl,
            file_name: `soocify-cover-${Date.now()}`,
          })
        : null;

      const identity = await this.call('post', '/identity/create/', ctx.accessToken, {
        advertiser_id,
        display_name: (creative.displayName || input.name).slice(0, 40),
      });

      await this.call('post', '/ad/create/', ctx.accessToken, {
        advertiser_id,
        adgroup_id: String(group.adgroup_id),
        creatives: [
          {
            ad_name: `${input.name} ad`,
            identity_type: 'CUSTOMIZED_USER',
            identity_id: identity.identity_id,
            ad_format: 'SINGLE_VIDEO',
            video_id: videoInfo.video_id,
            ...(cover?.image_id ? { image_ids: [cover.image_id] } : {}),
            ad_text: creative.message.slice(0, 100),
            call_to_action: creative.callToAction || 'LEARN_MORE',
            landing_page_url: creative.link,
          },
        ],
      });
      return { campaignId, details: { adGroupId: String(group.adgroup_id) } };
    } catch (error) {
      // Leave nothing half-built behind.
      await this.call('post', '/campaign/status/update/', ctx.accessToken, {
        advertiser_id,
        campaign_ids: [campaignId],
        operation_status: 'DELETE',
      }).catch(() => undefined);
      throw error;
    }
  }

  async setStatus(ctx: AdContext, accountId: string, campaignId: string, active: boolean) {
    await this.call('post', '/campaign/status/update/', ctx.accessToken, {
      advertiser_id: accountId,
      campaign_ids: [campaignId],
      operation_status: active ? 'ENABLE' : 'DISABLE',
    });
  }

  async setDailyBudget(ctx: AdContext, accountId: string, campaignId: string, amount: number) {
    const [campaign] = await this.campaigns(ctx, accountId, { campaign_ids: [campaignId] });
    if (!campaign) throw new BadRequestException(`TikTok Ads: campaign ${campaignId} not found.`);
    if (campaign.budget_mode === 'BUDGET_MODE_DAY') {
      await this.call('post', '/campaign/update/', ctx.accessToken, { advertiser_id: accountId, campaign_id: campaignId, budget: amount });
      return;
    }
    const groups = (await this.adGroups(ctx, accountId, { campaign_ids: [campaignId] })).filter((g) => g.operation_status === 'ENABLE');
    if (groups.length !== 1 || groups[0].budget_mode !== 'BUDGET_MODE_DAY') {
      throw new BadRequestException('TikTok Ads: this campaign has several ad groups or no daily budget; change it in TikTok Ads Manager.');
    }
    await this.call('post', '/adgroup/budget/update/', ctx.accessToken, {
      advertiser_id: accountId,
      budget: [{ adgroup_id: String(groups[0].adgroup_id), budget: amount }],
    });
  }
}
