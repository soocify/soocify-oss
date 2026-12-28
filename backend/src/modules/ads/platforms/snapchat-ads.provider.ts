import { BadRequestException, Injectable } from '@nestjs/common';
import axios from 'axios';
import { fromUrl } from '../../mcp/mcp-media';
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
  platformError,
  rangeDates,
  toMicros,
} from './types';

const BASE = 'https://adsapi.snapchat.com/v1';
/** Snapchat takes files up to this size in one request; larger need chunking. */
const SIMPLE_UPLOAD_BYTES = 32 * 1024 * 1024;

/**
 * Snapchat Marketing API. A campaign is campaign → ad squad (budget, targeting)
 * → ad → creative → media. The squad and ad are created active under a paused
 * campaign. Access tokens last 30 minutes and are refreshed as needed.
 */
@Injectable()
export class SnapchatAdsProvider implements AdPlatformProvider {
  readonly platform = 'snapchat' as const;
  readonly displayName = 'Snapchat Ads';
  readonly requiredEnv = ['SNAPCHAT_ADS_CLIENT_ID', 'SNAPCHAT_ADS_CLIENT_SECRET'];
  readonly canCreate = true;

  private clientId = () => process.env.SNAPCHAT_ADS_CLIENT_ID || '';
  private clientSecret = () => process.env.SNAPCHAT_ADS_CLIENT_SECRET || '';

  isConfigured() {
    return Boolean(this.clientId() && this.clientSecret());
  }

  authorizeUrl(state: string, redirectUri: string) {
    const params = new URLSearchParams({
      client_id: this.clientId(),
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'snapchat-marketing-api',
      state,
    });
    return `https://accounts.snapchat.com/login/oauth2/authorize?${params}`;
  }

  private async token(body: Record<string, string>): Promise<AdTokens> {
    try {
      const { data } = await axios.post(
        'https://accounts.snapchat.com/login/oauth2/access_token',
        new URLSearchParams({ ...body, client_id: this.clientId(), client_secret: this.clientSecret() }).toString(),
        { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
      );
      return {
        accessToken: data.access_token,
        refreshToken: data.refresh_token ?? body.refresh_token ?? null,
        expiresAt: new Date(Date.now() + Number(data.expires_in || 1800) * 1000),
      };
    } catch (error) {
      throw platformError(error, 'Snapchat Ads', 'Could not sign in');
    }
  }

  exchangeCode(code: string, redirectUri: string) {
    return this.token({ grant_type: 'authorization_code', code, redirect_uri: redirectUri });
  }

  refresh(refreshToken: string) {
    return this.token({ grant_type: 'refresh_token', refresh_token: refreshToken });
  }

  private async req(ctx: AdContext, method: 'get' | 'post' | 'put', path: string, body?: any, params?: Record<string, any>) {
    try {
      const { data } = await axios.request({
        method,
        url: path.startsWith('http') ? path : `${BASE}${path}`,
        data: body,
        params,
        headers: { Authorization: `Bearer ${ctx.accessToken}` },
        timeout: 60000,
      });
      if (data?.request_status && data.request_status !== 'SUCCESS') {
        const sub = Object.values(data).find((v: any) => Array.isArray(v)) as any[] | undefined;
        const reason = sub?.find((item: any) => item.sub_request_status !== 'SUCCESS')?.sub_request_error_reason;
        throw new BadRequestException(`Snapchat Ads: ${reason || data.debug_message || data.request_status}`);
      }
      return data;
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw platformError(error, 'Snapchat Ads', 'request failed');
    }
  }

  private async all(ctx: AdContext, path: string, key: string) {
    const items: any[] = [];
    let url: string | undefined = path;
    for (let i = 0; url && i < 20; i++) {
      const data = await this.req(ctx, 'get', url, undefined, i === 0 ? { limit: 1000 } : undefined);
      items.push(...(data[key] || []).map((row: any) => row[key.slice(0, -1)]));
      url = data.paging?.next_link;
    }
    return items;
  }

  async listAccounts(ctx: AdContext): Promise<AdAccountRow[]> {
    const data = await this.req(ctx, 'get', '/me/organizations', undefined, { with_ad_accounts: true });
    const rows: AdAccountRow[] = [];
    for (const wrapper of data.organizations || []) {
      for (const account of wrapper.organization?.ad_accounts || []) {
        rows.push({ id: account.id, name: account.name, currency: account.currency, active: account.status === 'ACTIVE' });
      }
    }
    return rows;
  }

  private squadDaily(squad: any) {
    if (squad.daily_budget_micro) return fromMicros(squad.daily_budget_micro);
    if (squad.lifetime_budget_micro && squad.end_time) {
      return fromMicros(squad.lifetime_budget_micro) / Math.max(1, Math.ceil((Date.parse(squad.end_time) - Date.now()) / 86400000));
    }
    return 0;
  }

  private dailyOf(campaign: any, squads: any[]) {
    const fromSquads = squads
      .filter((s) => s.campaign_id === campaign.id && s.status === 'ACTIVE')
      .reduce((t, s) => t + this.squadDaily(s), 0);
    const cap = campaign.daily_budget_micro ? fromMicros(campaign.daily_budget_micro) : null;
    return cap !== null ? Math.min(cap, fromSquads || cap) : fromSquads;
  }

  /** Snapchat wants stats windows on whole hours. */
  private hour(date: Date) {
    const d = new Date(date);
    d.setUTCMinutes(0, 0, 0);
    return d.toISOString();
  }

  async listCampaigns(ctx: AdContext, accountId: string, range: DateRange): Promise<AdCampaignRow[]> {
    const [campaigns, squads] = await Promise.all([
      this.all(ctx, `/adaccounts/${accountId}/campaigns`, 'campaigns'),
      this.all(ctx, `/adaccounts/${accountId}/adsquads`, 'adsquads'),
    ]);
    const { start, end } = rangeDates(range);
    const stats = new Map<string, any>();
    try {
      const data = await this.req(ctx, 'get', `/adaccounts/${accountId}/stats`, undefined, {
        granularity: 'TOTAL',
        breakdown: 'campaign',
        fields: 'impressions,swipes,spend,conversion_purchases',
        start_time: this.hour(start),
        end_time: this.hour(new Date(end.getTime() + 86400000)),
      });
      for (const row of data.total_stats?.[0]?.total_stat?.breakdown_stats?.campaign || []) stats.set(row.id, row.stats || {});
    } catch {
      // Campaigns still list without their numbers.
    }
    return campaigns
      .filter((c: any) => c.status !== 'DELETED')
      .map((c: any) => {
        const m = stats.get(c.id) || {};
        const spend = fromMicros(m.spend);
        const impressions = Number(m.impressions || 0);
        const clicks = Number(m.swipes || 0);
        return {
          id: c.id,
          name: c.name,
          status: c.status,
          objective: c.objective,
          dailyBudget: this.dailyOf(c, squads) || null,
          spend,
          impressions,
          clicks,
          ctr: impressions ? (clicks / impressions) * 100 : null,
          cpc: clicks ? spend / clicks : null,
          conversions: m.conversion_purchases ?? null,
        };
      });
  }

  private async campaign(ctx: AdContext, campaignId: string) {
    const data = await this.req(ctx, 'get', `/campaigns/${campaignId}`);
    const campaign = data.campaigns?.[0]?.campaign;
    if (!campaign) throw new BadRequestException(`Snapchat Ads: campaign ${campaignId} not found.`);
    return campaign;
  }

  async campaignState(ctx: AdContext, _accountId: string, campaignId: string): Promise<AdCampaignState> {
    const campaign = await this.campaign(ctx, campaignId);
    const squads = await this.all(ctx, `/campaigns/${campaignId}/adsquads`, 'adsquads');
    return { id: campaign.id, name: campaign.name, status: campaign.status, dailyBudget: this.dailyOf(campaign, squads) };
  }

  async committedDaily(ctx: AdContext, accountId: string) {
    const [campaigns, squads] = await Promise.all([
      this.all(ctx, `/adaccounts/${accountId}/campaigns`, 'campaigns'),
      this.all(ctx, `/adaccounts/${accountId}/adsquads`, 'adsquads'),
    ]);
    return campaigns.filter((c: any) => c.status === 'ACTIVE').reduce((t: number, c: any) => t + this.dailyOf(c, squads), 0);
  }

  async monthToDateSpend(ctx: AdContext, accountId: string) {
    const now = new Date();
    const data = await this.req(ctx, 'get', `/adaccounts/${accountId}/stats`, undefined, {
      granularity: 'TOTAL',
      fields: 'spend',
      start_time: this.hour(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))),
      end_time: this.hour(new Date(now.getTime() + 3600000)),
    });
    return fromMicros(data.total_stats?.[0]?.total_stat?.stats?.spend);
  }

  /** Download the creative (public https only) and hand it to Snapchat. */
  private async uploadMedia(ctx: AdContext, accountId: string, url: string, type: 'IMAGE' | 'VIDEO') {
    const file = await fromUrl(url);
    if (file.buffer.length > SIMPLE_UPLOAD_BYTES) {
      throw new BadRequestException('Snapchat Ads: the file is over 32 MB; use a smaller one.');
    }
    const created = await this.req(ctx, 'post', `/adaccounts/${accountId}/media`, {
      media: [{ name: `soocify-${Date.now()}`, type, ad_account_id: accountId }],
    });
    const mediaId = created.media?.[0]?.media?.id;
    if (!mediaId) throw new BadRequestException('Snapchat Ads: the media slot was not created.');
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(file.buffer)], { type: file.mimeType }), file.fileName);
    try {
      await axios.post(`${BASE}/media/${mediaId}/upload`, form, {
        headers: { Authorization: `Bearer ${ctx.accessToken}` },
        maxBodyLength: Infinity,
        timeout: 120000,
      });
    } catch (error) {
      throw platformError(error, 'Snapchat Ads', 'the upload failed');
    }
    return mediaId as string;
  }

  async createCampaign(ctx: AdContext, input: AdCampaignInput) {
    const creative = input.creative || {};
    const mediaUrl = creative.videoUrl || creative.imageUrl;
    if (!mediaUrl) throw new BadRequestException('Snapchat Ads: give creative.videoUrl or creative.imageUrl (vertical 9:16).');
    if (!creative.link) throw new BadRequestException('Snapchat Ads: creative.link (the web page a swipe opens) is required.');
    const countries = (input.targeting.countries || []).map((c) => c.toLowerCase());
    if (!countries.length) throw new BadRequestException('Snapchat Ads: target at least one country.');

    const accountId = input.accountId;
    const start = input.startTime ? new Date(input.startTime) : new Date();
    const created = await this.req(ctx, 'post', `/adaccounts/${accountId}/campaigns`, {
      campaigns: [
        {
          name: input.name,
          ad_account_id: accountId,
          status: 'PAUSED',
          start_time: start.toISOString(),
          ...(input.endTime ? { end_time: new Date(input.endTime).toISOString() } : {}),
          objective_v2_properties: { objective_v2_type: input.objective === 'traffic' ? 'TRAFFIC' : 'AWARENESS_AND_ENGAGEMENT' },
        },
      ],
    });
    const campaignId = created.campaigns?.[0]?.campaign?.id;
    if (!campaignId) throw new BadRequestException('Snapchat Ads: the campaign was not created.');

    try {
      const demographic: Record<string, any> = {};
      if (input.targeting.ageMin) demographic.min_age = String(input.targeting.ageMin);
      if (input.targeting.ageMax) demographic.max_age = String(input.targeting.ageMax);
      if (input.targeting.gender && input.targeting.gender !== 'all') demographic.gender = input.targeting.gender.toUpperCase();
      const squad = await this.req(ctx, 'post', `/campaigns/${campaignId}/adsquads`, {
        adsquads: [
          {
            campaign_id: campaignId,
            name: `${input.name} ad squad`,
            type: 'SNAP_ADS',
            placement_v2: { config: 'AUTOMATIC' },
            billing_event: 'IMPRESSION',
            bid_strategy: 'AUTO_BID',
            optimization_goal: input.objective === 'traffic' ? 'SWIPES' : 'IMPRESSIONS',
            daily_budget_micro: toMicros(input.dailyBudget),
            start_time: start.toISOString(),
            ...(input.endTime ? { end_time: new Date(input.endTime).toISOString() } : {}),
            status: 'ACTIVE',
            targeting: {
              geos: countries.map((country_code) => ({ country_code })),
              ...(Object.keys(demographic).length ? { demographics: [demographic] } : {}),
            },
          },
        ],
      });
      const squadId = squad.adsquads?.[0]?.adsquad?.id;

      const mediaId = await this.uploadMedia(ctx, accountId, mediaUrl, creative.videoUrl ? 'VIDEO' : 'IMAGE');
      const made = await this.req(ctx, 'post', `/adaccounts/${accountId}/creatives`, {
        creatives: [
          {
            ad_account_id: accountId,
            name: `${input.name} creative`,
            type: 'WEB_VIEW',
            headline: (creative.headlines?.[0] || creative.message || input.name).slice(0, 34),
            brand_name: (creative.displayName || input.name).slice(0, 25),
            shareable: true,
            top_snap_media_id: mediaId,
            call_to_action: creative.callToAction || 'MORE',
            web_view_properties: { url: creative.link },
          },
        ],
      });
      const creativeId = made.creatives?.[0]?.creative?.id;
      await this.req(ctx, 'post', `/adsquads/${squadId}/ads`, {
        ads: [{ ad_squad_id: squadId, creative_id: creativeId, name: `${input.name} ad`, type: 'REMOTE_WEBPAGE', status: 'ACTIVE' }],
      });
      return { campaignId, details: { adSquadId: squadId } };
    } catch (error) {
      await this.req(ctx, 'put', `/adaccounts/${accountId}/campaigns`, {
        campaigns: [{ ...(await this.campaign(ctx, campaignId).catch(() => ({ id: campaignId }))), status: 'PAUSED', name: `${input.name} (failed)` }],
      }).catch(() => undefined);
      throw error;
    }
  }

  /** Snapchat updates replace the whole object, so read it first. */
  private async putCampaign(ctx: AdContext, accountId: string, campaignId: string, change: Record<string, any>) {
    const current = await this.campaign(ctx, campaignId);
    await this.req(ctx, 'put', `/adaccounts/${accountId}/campaigns`, { campaigns: [{ ...current, ...change }] });
  }

  async setStatus(ctx: AdContext, accountId: string, campaignId: string, active: boolean) {
    await this.putCampaign(ctx, accountId, campaignId, { status: active ? 'ACTIVE' : 'PAUSED' });
  }

  async setDailyBudget(ctx: AdContext, _accountId: string, campaignId: string, amount: number) {
    const squads = (await this.all(ctx, `/campaigns/${campaignId}/adsquads`, 'adsquads')).filter((s: any) => s.status !== 'DELETED');
    if (squads.length !== 1 || !squads[0].daily_budget_micro) {
      throw new BadRequestException('Snapchat Ads: this campaign has several ad squads or no daily budget; change it in Ads Manager.');
    }
    await this.req(ctx, 'put', `/campaigns/${campaignId}/adsquads`, {
      adsquads: [{ ...squads[0], daily_budget_micro: toMicros(amount) }],
    });
  }
}
