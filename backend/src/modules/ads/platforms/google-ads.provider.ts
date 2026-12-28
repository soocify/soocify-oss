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

const VERSION = () => process.env.GOOGLE_ADS_API_VERSION || 'v22';
const BASE = () => `https://googleads.googleapis.com/${VERSION()}`;

/**
 * Google Ads, through its REST interface.
 *
 * Account ids are the customer id, or "client@manager" for an account reached
 * through a manager (MCC) account — Google needs the manager's id in a header
 * for those, so it travels with the id.
 *
 * Campaigns built here are Search campaigns: keywords and a responsive search
 * ad, the format that works from text alone.
 */
@Injectable()
export class GoogleAdsProvider implements AdPlatformProvider {
  readonly platform = 'google' as const;
  readonly displayName = 'Google Ads';
  readonly requiredEnv = ['GOOGLE_ADS_DEVELOPER_TOKEN', 'GOOGLE_ADS_CLIENT_ID (or GOOGLE_CLIENT_ID)', 'GOOGLE_ADS_CLIENT_SECRET (or GOOGLE_CLIENT_SECRET)'];
  readonly canCreate = true;

  private clientId = () => process.env.GOOGLE_ADS_CLIENT_ID || process.env.GOOGLE_CLIENT_ID || '';
  private clientSecret = () => process.env.GOOGLE_ADS_CLIENT_SECRET || process.env.GOOGLE_CLIENT_SECRET || '';

  isConfigured(): boolean {
    return Boolean(process.env.GOOGLE_ADS_DEVELOPER_TOKEN && this.clientId() && this.clientSecret());
  }

  authorizeUrl(state: string, redirectUri: string): string {
    const params = new URLSearchParams({
      client_id: this.clientId(),
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'https://www.googleapis.com/auth/adwords https://www.googleapis.com/auth/userinfo.email',
      access_type: 'offline',
      prompt: 'consent',
      state,
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
  }

  async exchangeCode(code: string, redirectUri: string): Promise<AdTokens> {
    try {
      const { data } = await axios.post(
        'https://oauth2.googleapis.com/token',
        new URLSearchParams({
          code,
          client_id: this.clientId(),
          client_secret: this.clientSecret(),
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
        }).toString(),
        { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
      );
      let label: string | null = null;
      try {
        const me = await axios.get('https://www.googleapis.com/oauth2/v2/userinfo', {
          headers: { Authorization: `Bearer ${data.access_token}` },
        });
        label = me.data?.email ?? null;
      } catch {
        // The label is a nicety.
      }
      return {
        accessToken: data.access_token,
        refreshToken: data.refresh_token ?? null,
        expiresAt: new Date(Date.now() + Number(data.expires_in || 3600) * 1000),
        label,
      };
    } catch (error) {
      throw platformError(error, 'Google Ads', 'Could not finish signing in');
    }
  }

  async refresh(refreshToken: string): Promise<AdTokens> {
    try {
      const { data } = await axios.post(
        'https://oauth2.googleapis.com/token',
        new URLSearchParams({
          refresh_token: refreshToken,
          client_id: this.clientId(),
          client_secret: this.clientSecret(),
          grant_type: 'refresh_token',
        }).toString(),
        { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
      );
      return {
        accessToken: data.access_token,
        refreshToken,
        expiresAt: new Date(Date.now() + Number(data.expires_in || 3600) * 1000),
      };
    } catch (error) {
      throw platformError(error, 'Google Ads', 'The sign-in expired. Reconnect Google Ads.');
    }
  }

  // ---- plumbing ------------------------------------------------------------------

  /** "client@manager" or "client", digits only. */
  static parseAccount(accountId: string): { customerId: string; loginCustomerId: string } {
    const [client, manager] = String(accountId).split('@');
    const customerId = client.replace(/\D/g, '');
    if (!customerId) throw new BadRequestException(`Google Ads: "${accountId}" is not a customer id.`);
    return { customerId, loginCustomerId: (manager || client).replace(/\D/g, '') };
  }

  private headers(ctx: AdContext, loginCustomerId?: string) {
    return {
      Authorization: `Bearer ${ctx.accessToken}`,
      'developer-token': process.env.GOOGLE_ADS_DEVELOPER_TOKEN || '',
      ...(loginCustomerId ? { 'login-customer-id': loginCustomerId } : {}),
      'Content-Type': 'application/json',
    };
  }

  async search(ctx: AdContext, accountId: string, query: string): Promise<any[]> {
    const { customerId, loginCustomerId } = GoogleAdsProvider.parseAccount(accountId);
    const rows: any[] = [];
    let pageToken: string | undefined;
    try {
      do {
        const { data } = await axios.post(
          `${BASE()}/customers/${customerId}/googleAds:search`,
          { query, ...(pageToken ? { pageToken } : {}) },
          { headers: this.headers(ctx, loginCustomerId), timeout: 30000 },
        );
        rows.push(...(data.results || []));
        pageToken = data.nextPageToken;
      } while (pageToken && rows.length < 5000);
      return rows;
    } catch (error) {
      throw platformError(error, 'Google Ads', 'The report request failed');
    }
  }

  private async mutate(ctx: AdContext, accountId: string, mutateOperations: any[]) {
    const { customerId, loginCustomerId } = GoogleAdsProvider.parseAccount(accountId);
    try {
      const { data } = await axios.post(
        `${BASE()}/customers/${customerId}/googleAds:mutate`,
        { mutateOperations },
        { headers: this.headers(ctx, loginCustomerId), timeout: 60000 },
      );
      return data;
    } catch (error) {
      throw platformError(error, 'Google Ads', 'The change was refused');
    }
  }

  // ---- reading -------------------------------------------------------------------

  async listAccounts(ctx: AdContext): Promise<AdAccountRow[]> {
    let names: string[] = [];
    try {
      const { data } = await axios.get(`${BASE()}/customers:listAccessibleCustomers`, {
        headers: this.headers(ctx),
      });
      names = data.resourceNames || [];
    } catch (error) {
      throw platformError(error, 'Google Ads', 'Could not list ad accounts');
    }

    const accounts = new Map<string, AdAccountRow>();
    for (const name of names) {
      const id = name.split('/')[1];
      try {
        // A manager lists its clients; a plain account lists itself.
        const rows = await this.search(
          ctx,
          id,
          `SELECT customer_client.id, customer_client.descriptive_name, customer_client.currency_code,
                  customer_client.manager, customer_client.status
           FROM customer_client WHERE customer_client.level <= 1`,
        );
        for (const row of rows) {
          const client = row.customerClient;
          if (!client || client.manager) continue;
          const clientId = String(client.id);
          const key = clientId === id ? clientId : `${clientId}@${id}`;
          if ([...accounts.keys()].some((existing) => existing.split('@')[0] === clientId)) continue;
          accounts.set(key, {
            id: key,
            name: client.descriptiveName || clientId,
            currency: client.currencyCode,
            active: client.status === 'ENABLED',
          });
        }
      } catch {
        // An account this login cannot read (cancelled, no access) is skipped.
      }
    }
    return [...accounts.values()];
  }

  async listCampaigns(ctx: AdContext, accountId: string, range: DateRange): Promise<AdCampaignRow[]> {
    const { start, end } = rangeDates(range);
    const campaigns = await this.search(
      ctx,
      accountId,
      `SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type, campaign_budget.amount_micros
       FROM campaign WHERE campaign.status != 'REMOVED'`,
    );
    const metrics = await this.search(
      ctx,
      accountId,
      `SELECT campaign.id, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.ctr,
              metrics.average_cpc, metrics.conversions
       FROM campaign WHERE segments.date BETWEEN '${isoDate(start)}' AND '${isoDate(end)}'`,
    );
    const byId = new Map(metrics.map((row) => [String(row.campaign.id), row.metrics || {}]));
    return campaigns.map((row) => {
      const m: any = byId.get(String(row.campaign.id)) || {};
      return {
        id: String(row.campaign.id),
        name: row.campaign.name,
        status: row.campaign.status === 'ENABLED' ? 'ACTIVE' : row.campaign.status,
        objective: row.campaign.advertisingChannelType,
        dailyBudget: row.campaignBudget?.amountMicros ? fromMicros(row.campaignBudget.amountMicros) : null,
        spend: fromMicros(m.costMicros),
        impressions: Number(m.impressions || 0),
        clicks: Number(m.clicks || 0),
        ctr: m.ctr !== undefined ? Number(m.ctr) * 100 : null,
        cpc: m.averageCpc !== undefined ? fromMicros(m.averageCpc) : null,
        conversions: m.conversions !== undefined ? Number(m.conversions) : null,
      };
    });
  }

  async campaignState(ctx: AdContext, accountId: string, campaignId: string): Promise<AdCampaignState> {
    const id = campaignId.replace(/\D/g, '');
    const rows = await this.search(
      ctx,
      accountId,
      `SELECT campaign.id, campaign.name, campaign.status, campaign_budget.amount_micros, campaign_budget.resource_name
       FROM campaign WHERE campaign.id = ${id}`,
    );
    const row = rows[0];
    if (!row) throw new BadRequestException(`Google Ads: campaign ${campaignId} is not in account ${accountId}.`);
    return {
      id,
      name: row.campaign.name,
      status: row.campaign.status === 'ENABLED' ? 'ACTIVE' : row.campaign.status,
      dailyBudget: fromMicros(row.campaignBudget?.amountMicros),
    };
  }

  async committedDaily(ctx: AdContext, accountId: string): Promise<number> {
    const rows = await this.search(
      ctx,
      accountId,
      `SELECT campaign_budget.resource_name, campaign_budget.amount_micros
       FROM campaign WHERE campaign.status = 'ENABLED'`,
    );
    // A shared budget serves several campaigns but is spent once.
    const budgets = new Map<string, number>();
    for (const row of rows) {
      if (row.campaignBudget?.resourceName) {
        budgets.set(row.campaignBudget.resourceName, fromMicros(row.campaignBudget.amountMicros));
      }
    }
    return [...budgets.values()].reduce((a, b) => a + b, 0);
  }

  async monthToDateSpend(ctx: AdContext, accountId: string): Promise<number> {
    const rows = await this.search(ctx, accountId, `SELECT metrics.cost_micros FROM customer WHERE segments.date DURING THIS_MONTH`);
    return rows.reduce((total, row) => total + fromMicros(row.metrics?.costMicros), 0);
  }

  async searchLocations(ctx: AdContext, accountId: string, query: string) {
    const safe = query.replace(/['\\%]/g, '');
    const rows = await this.search(
      ctx,
      accountId,
      `SELECT geo_target_constant.id, geo_target_constant.canonical_name, geo_target_constant.target_type
       FROM geo_target_constant
       WHERE geo_target_constant.name LIKE '%${safe}%' AND geo_target_constant.status = 'ENABLED' LIMIT 20`,
    );
    return rows.map((row) => ({
      id: String(row.geoTargetConstant.id),
      name: row.geoTargetConstant.canonicalName,
      type: row.geoTargetConstant.targetType,
    }));
  }

  private async countryGeoIds(ctx: AdContext, accountId: string, countries: string[]): Promise<string[]> {
    if (!countries.length) return [];
    const codes = countries.map((c) => `'${c.toUpperCase().replace(/[^A-Z]/g, '')}'`).join(', ');
    const rows = await this.search(
      ctx,
      accountId,
      `SELECT geo_target_constant.id, geo_target_constant.country_code FROM geo_target_constant
       WHERE geo_target_constant.target_type = 'Country' AND geo_target_constant.country_code IN (${codes})`,
    );
    return rows.map((row) => String(row.geoTargetConstant.id));
  }

  // ---- building and running --------------------------------------------------------

  /**
   * A Search campaign in one atomic request: budget, campaign (paused), ad group,
   * responsive search ad, keywords and locations. Google applies all of it or
   * none of it, so a failure leaves nothing behind.
   */
  async createCampaign(ctx: AdContext, input: AdCampaignInput) {
    if (input.objective !== 'traffic') {
      throw new BadRequestException('Google Ads: Soocify builds Search campaigns, which are for traffic. Use objective "traffic".');
    }
    const creative = input.creative || {};
    const headlines = (creative.headlines || []).map((h) => h.trim()).filter(Boolean);
    const descriptions = (creative.descriptions || []).map((d) => d.trim()).filter(Boolean);
    const keywords = (input.targeting?.keywords || []).map((k) => k.trim()).filter(Boolean);
    if (!creative.link) throw new BadRequestException('Google Ads: creative.link (the landing page) is required.');
    if (headlines.length < 3 || headlines.length > 15) throw new BadRequestException('Google Ads: give 3 to 15 headlines.');
    if (headlines.some((h) => h.length > 30)) throw new BadRequestException('Google Ads: each headline must be 30 characters or fewer.');
    if (descriptions.length < 2 || descriptions.length > 4) throw new BadRequestException('Google Ads: give 2 to 4 descriptions.');
    if (descriptions.some((d) => d.length > 90)) throw new BadRequestException('Google Ads: each description must be 90 characters or fewer.');
    if (!keywords.length) throw new BadRequestException('Google Ads: give at least one keyword (targeting.keywords).');

    const { customerId } = GoogleAdsProvider.parseAccount(input.accountId);
    const prefix = `customers/${customerId}`;
    const budget = `${prefix}/campaignBudgets/-1`;
    const campaign = `${prefix}/campaigns/-2`;
    const adGroup = `${prefix}/adGroups/-3`;

    const geoIds = [
      ...(input.targeting.locationIds || []),
      ...(await this.countryGeoIds(ctx, input.accountId, input.targeting.countries || [])),
    ];
    if (!geoIds.length) throw new BadRequestException('Google Ads: target at least one country or location.');

    const operations: any[] = [
      {
        campaignBudgetOperation: {
          create: {
            resourceName: budget,
            name: `${input.name} budget ${Date.now()}`,
            amountMicros: String(toMicros(input.dailyBudget)),
            deliveryMethod: 'STANDARD',
            explicitlyShared: false,
          },
        },
      },
      {
        campaignOperation: {
          create: {
            resourceName: campaign,
            name: input.name,
            status: 'PAUSED',
            advertisingChannelType: 'SEARCH',
            campaignBudget: budget,
            // Maximise clicks within the budget.
            targetSpend: {},
            networkSettings: {
              targetGoogleSearch: true,
              targetSearchNetwork: true,
              targetContentNetwork: false,
              targetPartnerSearchNetwork: false,
            },
            containsEuPoliticalAdvertising: 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
            ...(input.startTime ? { startDate: input.startTime.slice(0, 10) } : {}),
            ...(input.endTime ? { endDate: input.endTime.slice(0, 10) } : {}),
          },
        },
      },
      {
        adGroupOperation: {
          create: { resourceName: adGroup, name: `${input.name} ad group`, campaign, status: 'ENABLED', type: 'SEARCH_STANDARD' },
        },
      },
      {
        adGroupAdOperation: {
          create: {
            adGroup,
            status: 'ENABLED',
            ad: {
              finalUrls: [creative.link],
              responsiveSearchAd: {
                headlines: headlines.map((text) => ({ text })),
                descriptions: descriptions.map((text) => ({ text })),
              },
            },
          },
        },
      },
      ...keywords.map((text) => ({
        adGroupCriterionOperation: {
          create: { adGroup, status: 'ENABLED', keyword: { text, matchType: 'BROAD' } },
        },
      })),
      ...geoIds.map((id) => ({
        campaignCriterionOperation: {
          create: { campaign, location: { geoTargetConstant: `geoTargetConstants/${id}` } },
        },
      })),
    ];

    const result = await this.mutate(ctx, input.accountId, operations);
    const created = result.mutateOperationResponses?.[1]?.campaignResult?.resourceName as string | undefined;
    if (!created) throw new BadRequestException('Google Ads: the campaign was not created.');
    return { campaignId: created.split('/').pop()!, details: { resourceName: created } };
  }

  async setStatus(ctx: AdContext, accountId: string, campaignId: string, active: boolean) {
    const { customerId } = GoogleAdsProvider.parseAccount(accountId);
    await this.mutate(ctx, accountId, [
      {
        campaignOperation: {
          update: { resourceName: `customers/${customerId}/campaigns/${campaignId.replace(/\D/g, '')}`, status: active ? 'ENABLED' : 'PAUSED' },
          updateMask: 'status',
        },
      },
    ]);
  }

  async setDailyBudget(ctx: AdContext, accountId: string, campaignId: string, amount: number) {
    const rows = await this.search(
      ctx,
      accountId,
      `SELECT campaign_budget.resource_name, campaign_budget.explicitly_shared FROM campaign WHERE campaign.id = ${campaignId.replace(/\D/g, '')}`,
    );
    const budget = rows[0]?.campaignBudget;
    if (!budget?.resourceName) throw new BadRequestException('Google Ads: that campaign has no budget to change.');
    if (budget.explicitlyShared) {
      throw new BadRequestException('Google Ads: this campaign uses a shared budget; change it in Google Ads so every campaign on it is considered.');
    }
    await this.mutate(ctx, accountId, [
      {
        campaignBudgetOperation: {
          update: { resourceName: budget.resourceName, amountMicros: String(toMicros(amount)) },
          updateMask: 'amount_micros',
        },
      },
    ]);
  }
}
