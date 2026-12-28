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
  fromMicros,
  isoDate,
  platformError,
  rangeDates,
  toMicros,
} from './types';

const BASE = () => process.env.PINTEREST_API_URL || 'https://api.pinterest.com/v5';

const AGE_BUCKETS: Array<[number, number, string]> = [
  [18, 24, '18-24'],
  [25, 34, '25-34'],
  [35, 44, '35-44'],
  [45, 49, '45-49'],
  [50, 54, '50-54'],
  [55, 64, '55-64'],
  [65, 120, '65+'],
];

/**
 * Pinterest Ads (API v5). A campaign built here promotes a pin the account has
 * already published, through one ad group that carries the daily budget.
 * Uses the same Pinterest app as posting, with the ads scopes added.
 */
@Injectable()
export class PinterestAdsProvider implements AdPlatformProvider {
  readonly platform = 'pinterest' as const;
  readonly displayName = 'Pinterest Ads';
  readonly requiredEnv = ['PINTEREST_APP_ID', 'PINTEREST_APP_SECRET'];
  readonly canCreate = true;

  private appId = () => process.env.PINTEREST_ADS_APP_ID || process.env.PINTEREST_APP_ID || '';
  private secret = () => process.env.PINTEREST_ADS_APP_SECRET || process.env.PINTEREST_APP_SECRET || '';

  isConfigured() {
    return Boolean(this.appId() && this.secret());
  }

  authorizeUrl(state: string, redirectUri: string) {
    const params = new URLSearchParams({
      client_id: this.appId(),
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'ads:read,ads:write,pins:read,boards:read,user_accounts:read',
      state,
    });
    return `https://www.pinterest.com/oauth/?${params}`;
  }

  private async token(body: Record<string, string>): Promise<AdTokens> {
    try {
      const { data } = await axios.post(`${BASE()}/oauth/token`, new URLSearchParams(body).toString(), {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        auth: { username: this.appId(), password: this.secret() },
      });
      return {
        accessToken: data.access_token,
        refreshToken: data.refresh_token ?? body.refresh_token ?? null,
        expiresAt: new Date(Date.now() + Number(data.expires_in || 2592000) * 1000),
      };
    } catch (error) {
      throw platformError(error, 'Pinterest Ads', 'Could not sign in');
    }
  }

  exchangeCode(code: string, redirectUri: string) {
    return this.token({ grant_type: 'authorization_code', code, redirect_uri: redirectUri });
  }

  refresh(refreshToken: string) {
    return this.token({ grant_type: 'refresh_token', refresh_token: refreshToken });
  }

  private async req(ctx: AdContext, method: 'get' | 'post' | 'patch', path: string, body?: any, params?: Record<string, any>) {
    try {
      const { data } = await axios.request({
        method,
        url: `${BASE()}${path}`,
        data: body,
        params,
        headers: { Authorization: `Bearer ${ctx.accessToken}`, 'Content-Type': 'application/json' },
        timeout: 30000,
      });
      // Bulk writes report each item's failure inside a 200.
      const failure = Array.isArray(data?.items) ? data.items.find((item: any) => item.exceptions?.length)?.exceptions?.[0] : null;
      if (failure) throw new BadRequestException(`Pinterest Ads: ${failure.message || failure.code}`);
      return data;
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw platformError(error, 'Pinterest Ads', 'request failed');
    }
  }

  private async all(ctx: AdContext, path: string, params: Record<string, any> = {}) {
    const items: any[] = [];
    let bookmark: string | undefined;
    for (let i = 0; i < 20; i++) {
      const data = await this.req(ctx, 'get', path, undefined, { page_size: 250, ...params, ...(bookmark ? { bookmark } : {}) });
      items.push(...(data.items || []));
      bookmark = data.bookmark;
      if (!bookmark) break;
    }
    return items;
  }

  async listAccounts(ctx: AdContext): Promise<AdAccountRow[]> {
    return (await this.all(ctx, '/ad_accounts')).map((a: any) => ({ id: String(a.id), name: a.name, currency: a.currency, active: true }));
  }

  private adGroupDaily(group: any) {
    if (group.budget_type === 'DAILY') return fromMicros(group.budget_in_micro_currency);
    if (group.budget_type === 'LIFETIME' && group.end_time) {
      return fromMicros(group.budget_in_micro_currency) / Math.max(1, Math.ceil((group.end_time * 1000 - Date.now()) / 86400000));
    }
    return 0;
  }

  private dailyOf(campaign: any, groups: any[]) {
    const fromGroups = groups
      .filter((g) => String(g.campaign_id) === String(campaign.id) && g.status === 'ACTIVE')
      .reduce((t, g) => t + this.adGroupDaily(g), 0);
    const cap = campaign.daily_spend_cap ? fromMicros(campaign.daily_spend_cap) : null;
    return cap !== null ? Math.min(cap, fromGroups || cap) : fromGroups;
  }

  async listCampaigns(ctx: AdContext, accountId: string, range: DateRange): Promise<AdCampaignRow[]> {
    const campaigns = (await this.all(ctx, `/ad_accounts/${accountId}/campaigns`)).filter((c: any) => c.status !== 'ARCHIVED');
    const groups = await this.all(ctx, `/ad_accounts/${accountId}/ad_groups`, { entity_statuses: 'ACTIVE,PAUSED' });
    const stats = new Map<string, any>();
    const { start, end } = rangeDates(range);
    for (let i = 0; i < campaigns.length; i += 250) {
      const rows = await this.req(ctx, 'get', `/ad_accounts/${accountId}/campaigns/analytics`, undefined, {
        start_date: isoDate(start),
        end_date: isoDate(end),
        campaign_ids: campaigns.slice(i, i + 250).map((c: any) => c.id).join(','),
        columns: 'SPEND_IN_MICRO_DOLLAR,IMPRESSION_1,CLICKTHROUGH_1,CTR,CPC_IN_MICRO_DOLLAR,TOTAL_CONVERSIONS',
        granularity: 'TOTAL',
      });
      for (const row of rows || []) stats.set(String(row.CAMPAIGN_ID), row);
    }
    return campaigns.map((c: any) => {
      const m = stats.get(String(c.id)) || {};
      return {
        id: String(c.id),
        name: c.name,
        status: c.status,
        objective: c.objective_type,
        dailyBudget: this.dailyOf(c, groups) || null,
        spend: fromMicros(m.SPEND_IN_MICRO_DOLLAR),
        impressions: Number(m.IMPRESSION_1 || 0),
        clicks: Number(m.CLICKTHROUGH_1 || 0),
        ctr: m.CTR !== undefined ? Number(m.CTR) * 100 : null,
        cpc: m.CPC_IN_MICRO_DOLLAR !== undefined ? fromMicros(m.CPC_IN_MICRO_DOLLAR) : null,
        conversions: m.TOTAL_CONVERSIONS ?? null,
      };
    });
  }

  async campaignState(ctx: AdContext, accountId: string, campaignId: string): Promise<AdCampaignState> {
    const c = await this.req(ctx, 'get', `/ad_accounts/${accountId}/campaigns/${campaignId}`);
    const groups = await this.all(ctx, `/ad_accounts/${accountId}/ad_groups`, { campaign_ids: campaignId });
    return { id: String(c.id), name: c.name, status: c.status, dailyBudget: this.dailyOf(c, groups) };
  }

  async committedDaily(ctx: AdContext, accountId: string) {
    const campaigns = await this.all(ctx, `/ad_accounts/${accountId}/campaigns`, { entity_statuses: 'ACTIVE' });
    if (!campaigns.length) return 0;
    const groups = await this.all(ctx, `/ad_accounts/${accountId}/ad_groups`, { entity_statuses: 'ACTIVE' });
    return campaigns.reduce((t: number, c: any) => t + this.dailyOf(c, groups), 0);
  }

  async monthToDateSpend(ctx: AdContext, accountId: string) {
    const now = new Date();
    const rows = await this.req(ctx, 'get', `/ad_accounts/${accountId}/analytics`, undefined, {
      start_date: isoDate(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))),
      end_date: isoDate(now),
      columns: 'SPEND_IN_MICRO_DOLLAR',
      granularity: 'TOTAL',
    });
    return (rows || []).reduce((t: number, r: any) => t + fromMicros(r.SPEND_IN_MICRO_DOLLAR), 0);
  }

  async createCampaign(ctx: AdContext, input: AdCampaignInput) {
    const pinId = input.creative?.existingPostId;
    if (!pinId) throw new BadRequestException('Pinterest Ads: give creative.existingPostId, the id of a pin this account published.');
    const countries = (input.targeting.countries || []).map((c) => c.toUpperCase());
    if (!countries.length) throw new BadRequestException('Pinterest Ads: target at least one country.');

    const traffic = input.objective === 'traffic';
    const account = input.accountId;
    const created = await this.req(ctx, 'post', `/ad_accounts/${account}/campaigns`, [
      {
        ad_account_id: account,
        name: input.name,
        status: 'PAUSED',
        objective_type: traffic ? 'CONSIDERATION' : 'AWARENESS',
        daily_spend_cap: toMicros(input.dailyBudget),
        ...(input.startTime ? { start_time: Math.floor(Date.parse(input.startTime) / 1000) } : {}),
        ...(input.endTime ? { end_time: Math.floor(Date.parse(input.endTime) / 1000) } : {}),
      },
    ]);
    const campaignId = created.items?.[0]?.data?.id;
    if (!campaignId) throw new BadRequestException('Pinterest Ads: the campaign was not created.');

    try {
      const lo = input.targeting.ageMin ?? 18;
      const hi = input.targeting.ageMax ?? 120;
      const ages = input.targeting.ageMin || input.targeting.ageMax ? AGE_BUCKETS.filter(([a, b]) => b >= lo && a <= hi).map(([, , k]) => k) : [];
      const group = await this.req(ctx, 'post', `/ad_accounts/${account}/ad_groups`, [
        {
          ad_account_id: account,
          campaign_id: campaignId,
          name: `${input.name} ad group`,
          status: 'ACTIVE',
          budget_type: 'DAILY',
          budget_in_micro_currency: toMicros(input.dailyBudget),
          billable_event: traffic ? 'CLICKTHROUGH' : 'IMPRESSION',
          bid_strategy_type: 'AUTOMATIC_BID',
          auto_targeting_enabled: true,
          targeting_spec: {
            GEO: countries,
            ...(ages.length ? { AGE_BUCKET: ages } : {}),
            ...(input.targeting.gender && input.targeting.gender !== 'all' ? { GENDER: [input.targeting.gender] } : {}),
          },
        },
      ]);
      const adGroupId = group.items?.[0]?.data?.id;
      await this.req(ctx, 'post', `/ad_accounts/${account}/ads`, [
        {
          ad_group_id: adGroupId,
          creative_type: input.creative.videoUrl ? 'VIDEO' : 'REGULAR',
          pin_id: pinId,
          status: 'ACTIVE',
          name: `${input.name} ad`,
          ...(input.creative.link ? { destination_url: input.creative.link } : {}),
        },
      ]);
      return { campaignId: String(campaignId), details: { adGroupId: String(adGroupId) } };
    } catch (error) {
      await this.req(ctx, 'patch', `/ad_accounts/${account}/campaigns`, [{ id: campaignId, status: 'ARCHIVED' }]).catch(() => undefined);
      throw error;
    }
  }

  async setStatus(ctx: AdContext, accountId: string, campaignId: string, active: boolean) {
    await this.req(ctx, 'patch', `/ad_accounts/${accountId}/campaigns`, [{ id: campaignId, status: active ? 'ACTIVE' : 'PAUSED' }]);
  }

  async setDailyBudget(ctx: AdContext, accountId: string, campaignId: string, amount: number) {
    const groups = (await this.all(ctx, `/ad_accounts/${accountId}/ad_groups`, { campaign_ids: campaignId })).filter(
      (g: any) => g.status !== 'ARCHIVED',
    );
    if (groups.length !== 1 || groups[0].budget_type !== 'DAILY') {
      throw new BadRequestException('Pinterest Ads: this campaign has several ad groups or no daily budget; change it in Pinterest Ads Manager.');
    }
    await this.req(ctx, 'patch', `/ad_accounts/${accountId}/ad_groups`, [{ id: groups[0].id, budget_in_micro_currency: toMicros(amount) }]);
    await this.req(ctx, 'patch', `/ad_accounts/${accountId}/campaigns`, [{ id: campaignId, daily_spend_cap: toMicros(amount) }]);
  }
}
