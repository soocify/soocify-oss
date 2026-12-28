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
  platformError,
  rangeDates,
} from './types';

const BASE = 'https://api.linkedin.com/rest';
const accountUrn = (id: string) => `urn:li:sponsoredAccount:${id}`;
const restliDate = (d: Date) => `(year:${d.getUTCFullYear()},month:${d.getUTCMonth() + 1},day:${d.getUTCDate()})`;

/**
 * LinkedIn Marketing (Campaign Manager). A campaign built here sponsors a post
 * the company page already published — Soocify publishes to LinkedIn, so the
 * post's URN is at hand.
 */
@Injectable()
export class LinkedInAdsProvider implements AdPlatformProvider {
  readonly platform = 'linkedin' as const;
  readonly displayName = 'LinkedIn Ads';
  readonly requiredEnv = ['LINKEDIN_ADS_CLIENT_ID', 'LINKEDIN_ADS_CLIENT_SECRET'];
  readonly canCreate = true;

  private clientId = () => process.env.LINKEDIN_ADS_CLIENT_ID || '';
  private clientSecret = () => process.env.LINKEDIN_ADS_CLIENT_SECRET || '';
  private version = () => process.env.LINKEDIN_ADS_API_VERSION || process.env.LINKEDIN_API_VERSION || '202511';

  isConfigured() {
    return Boolean(this.clientId() && this.clientSecret());
  }

  authorizeUrl(state: string, redirectUri: string) {
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: this.clientId(),
      redirect_uri: redirectUri,
      state,
      scope: 'r_ads rw_ads r_ads_reporting',
    });
    return `https://www.linkedin.com/oauth/v2/authorization?${params}`;
  }

  private async token(body: Record<string, string>): Promise<AdTokens> {
    try {
      const { data } = await axios.post(
        'https://www.linkedin.com/oauth/v2/accessToken',
        new URLSearchParams({ ...body, client_id: this.clientId(), client_secret: this.clientSecret() }).toString(),
        { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
      );
      return {
        accessToken: data.access_token,
        refreshToken: data.refresh_token ?? body.refresh_token ?? null,
        expiresAt: new Date(Date.now() + Number(data.expires_in || 5184000) * 1000),
      };
    } catch (error) {
      throw platformError(error, 'LinkedIn Ads', 'Could not sign in');
    }
  }

  exchangeCode(code: string, redirectUri: string) {
    return this.token({ grant_type: 'authorization_code', code, redirect_uri: redirectUri });
  }

  refresh(refreshToken: string) {
    return this.token({ grant_type: 'refresh_token', refresh_token: refreshToken });
  }

  private headers(ctx: AdContext, extra: Record<string, string> = {}) {
    return {
      Authorization: `Bearer ${ctx.accessToken}`,
      'LinkedIn-Version': this.version(),
      'X-Restli-Protocol-Version': '2.0.0',
      'Content-Type': 'application/json',
      ...extra,
    };
  }

  private async get(ctx: AdContext, path: string) {
    try {
      return (await axios.get(`${BASE}${path}`, { headers: this.headers(ctx), timeout: 30000 })).data;
    } catch (error) {
      throw platformError(error, 'LinkedIn Ads', 'request failed');
    }
  }

  private async post(ctx: AdContext, path: string, body: any, extra: Record<string, string> = {}) {
    try {
      const response = await axios.post(`${BASE}${path}`, body, { headers: this.headers(ctx, extra), timeout: 30000 });
      const id = (response.headers['x-restli-id'] || response.headers['x-linkedin-id']) as string | undefined;
      return { data: response.data, id: id ? String(id).split(':').pop() : undefined };
    } catch (error) {
      throw platformError(error, 'LinkedIn Ads', 'request refused');
    }
  }

  private patch(ctx: AdContext, path: string, set: Record<string, any>) {
    return this.post(ctx, path, { patch: { $set: set } }, { 'X-RestLi-Method': 'PARTIAL_UPDATE' });
  }

  async listAccounts(ctx: AdContext): Promise<AdAccountRow[]> {
    const users = await this.get(ctx, '/adAccountUsers?q=authenticatedUser');
    const rows: AdAccountRow[] = [];
    for (const user of users.elements || []) {
      const id = String(user.account).split(':').pop()!;
      try {
        const account = await this.get(ctx, `/adAccounts/${id}`);
        rows.push({ id, name: account.name, currency: account.currency, active: account.status === 'ACTIVE' });
      } catch {
        // An account this person lost access to is skipped.
      }
    }
    return rows;
  }

  private async campaigns(ctx: AdContext, accountId: string) {
    const data = await this.get(
      ctx,
      `/adAccounts/${accountId}/adCampaigns?q=search&search=(status:(values:List(ACTIVE,PAUSED,DRAFT)))&pageSize=1000`,
    );
    return data.elements || [];
  }

  private dailyOf(campaign: any): number {
    if (campaign.dailyBudget?.amount) return Number(campaign.dailyBudget.amount);
    const end = campaign.runSchedule?.end;
    if (campaign.totalBudget?.amount && end) {
      return Number(campaign.totalBudget.amount) / Math.max(1, Math.ceil((Number(end) - Date.now()) / 86400000));
    }
    return 0;
  }

  private async analytics(ctx: AdContext, accountId: string, start: Date, end: Date, pivot: 'CAMPAIGN' | 'ACCOUNT') {
    const data = await this.get(
      ctx,
      `/adAnalytics?q=analytics&pivot=${pivot}&timeGranularity=ALL&dateRange=(start:${restliDate(start)},end:${restliDate(end)})` +
        `&accounts=List(${encodeURIComponent(accountUrn(accountId))})&fields=costInLocalCurrency,impressions,clicks,externalWebsiteConversions,pivotValues`,
    );
    return data.elements || [];
  }

  async listCampaigns(ctx: AdContext, accountId: string, range: DateRange): Promise<AdCampaignRow[]> {
    const { start, end } = rangeDates(range);
    const [campaigns, stats] = await Promise.all([this.campaigns(ctx, accountId), this.analytics(ctx, accountId, start, end, 'CAMPAIGN')]);
    const byId = new Map<string, any>(stats.map((row: any) => [String(row.pivotValues?.[0] || '').split(':').pop(), row]));
    return campaigns.map((c: any) => {
      const m: any = byId.get(String(c.id)) || {};
      const spend = Number(m.costInLocalCurrency || 0);
      const impressions = Number(m.impressions || 0);
      const clicks = Number(m.clicks || 0);
      return {
        id: String(c.id),
        name: c.name,
        status: c.status,
        objective: c.objectiveType,
        dailyBudget: this.dailyOf(c) || null,
        spend,
        impressions,
        clicks,
        ctr: impressions ? (clicks / impressions) * 100 : null,
        cpc: clicks ? spend / clicks : null,
        conversions: m.externalWebsiteConversions ?? null,
      };
    });
  }

  async campaignState(ctx: AdContext, accountId: string, campaignId: string): Promise<AdCampaignState> {
    const c = await this.get(ctx, `/adAccounts/${accountId}/adCampaigns/${campaignId}`);
    return { id: String(c.id), name: c.name, status: c.status, dailyBudget: this.dailyOf(c) };
  }

  async committedDaily(ctx: AdContext, accountId: string) {
    return (await this.campaigns(ctx, accountId)).filter((c: any) => c.status === 'ACTIVE').reduce((t: number, c: any) => t + this.dailyOf(c), 0);
  }

  async monthToDateSpend(ctx: AdContext, accountId: string) {
    const now = new Date();
    const rows = await this.analytics(ctx, accountId, new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)), now, 'ACCOUNT');
    return rows.reduce((t: number, row: any) => t + Number(row.costInLocalCurrency || 0), 0);
  }

  async searchLocations(ctx: AdContext, _accountId: string, query: string) {
    const data = await this.get(
      ctx,
      `/adTargetingEntities?q=typeahead&facet=${encodeURIComponent('urn:li:adTargetingFacet:locations')}&query=${encodeURIComponent(query)}`,
    );
    return (data.elements || []).slice(0, 20).map((e: any) => ({ id: String(e.urn).split(':').pop()!, name: e.name, type: 'location' }));
  }

  private async countryGeoIds(ctx: AdContext, countries: string[]) {
    const names = new Intl.DisplayNames(['en'], { type: 'region' });
    const ids: string[] = [];
    for (const code of countries) {
      const name = names.of(code.toUpperCase());
      if (!name) continue;
      const hits = await this.searchLocations(ctx, '', name);
      const hit = hits.find((h: any) => h.name.toLowerCase() === name.toLowerCase()) || hits[0];
      if (hit) ids.push(hit.id);
    }
    return ids;
  }

  async createCampaign(ctx: AdContext, input: AdCampaignInput, currency: string) {
    const post = input.creative?.existingPostId;
    if (!post || !/^urn:li:(share|ugcPost):/.test(post)) {
      throw new BadRequestException(
        'LinkedIn Ads: give creative.existingPostId, the URN of a company-page post to sponsor (urn:li:share:… or urn:li:ugcPost:…).',
      );
    }
    const geoIds = [...(input.targeting.locationIds || []), ...(await this.countryGeoIds(ctx, input.targeting.countries || []))];
    if (!geoIds.length) throw new BadRequestException('LinkedIn Ads: target at least one country or location.');

    const account = accountUrn(input.accountId);
    const start = input.startTime ? Date.parse(input.startTime) : Date.now();
    const group = await this.post(ctx, `/adAccounts/${input.accountId}/adCampaignGroups`, {
      account,
      name: `${input.name} group`,
      status: 'ACTIVE',
      runSchedule: { start },
    });
    if (!group.id) throw new BadRequestException('LinkedIn Ads: the campaign group was not created.');

    const traffic = input.objective === 'traffic';
    const campaign = await this.post(ctx, `/adAccounts/${input.accountId}/adCampaigns`, {
      account,
      campaignGroup: `urn:li:sponsoredCampaignGroup:${group.id}`,
      name: input.name,
      type: 'SPONSORED_UPDATES',
      objectiveType: traffic ? 'WEBSITE_VISIT' : 'BRAND_AWARENESS',
      optimizationTargetType: traffic ? 'MAX_CLICK' : 'MAX_REACH',
      costType: traffic ? 'CPC' : 'CPM',
      dailyBudget: { amount: input.dailyBudget.toFixed(2), currencyCode: currency },
      locale: { country: 'US', language: 'en' },
      offsiteDeliveryEnabled: false,
      politicalIntent: 'NOT_POLITICAL',
      runSchedule: { start, ...(input.endTime ? { end: Date.parse(input.endTime) } : {}) },
      status: 'PAUSED',
      targetingCriteria: {
        include: {
          and: [
            { or: { 'urn:li:adTargetingFacet:locations': geoIds.map((id) => `urn:li:geo:${id}`) } },
            { or: { 'urn:li:adTargetingFacet:interfaceLocales': ['urn:li:locale:en_US'] } },
          ],
        },
      },
    });
    if (!campaign.id) throw new BadRequestException('LinkedIn Ads: the campaign was not created.');

    try {
      await this.post(ctx, `/adAccounts/${input.accountId}/creatives`, {
        campaign: `urn:li:sponsoredCampaign:${campaign.id}`,
        content: { reference: post },
        intendedStatus: 'ACTIVE',
      });
    } catch (error) {
      await this.patch(ctx, `/adAccounts/${input.accountId}/adCampaigns/${campaign.id}`, { status: 'ARCHIVED' }).catch(() => undefined);
      throw error;
    }
    return { campaignId: campaign.id };
  }

  async setStatus(ctx: AdContext, accountId: string, campaignId: string, active: boolean) {
    await this.patch(ctx, `/adAccounts/${accountId}/adCampaigns/${campaignId}`, { status: active ? 'ACTIVE' : 'PAUSED' });
  }

  async setDailyBudget(ctx: AdContext, accountId: string, campaignId: string, amount: number, currency: string) {
    await this.patch(ctx, `/adAccounts/${accountId}/adCampaigns/${campaignId}`, {
      dailyBudget: { amount: amount.toFixed(2), currencyCode: currency },
    });
  }
}
