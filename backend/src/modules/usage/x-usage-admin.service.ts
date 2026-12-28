import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { PlatformSettingsService } from '../platform/platform-settings.service';
import { UsageRange, dayBounds } from './usage-range';
import { X_CATEGORIES, XCategory } from './x-api-meter.service';
import { NO_API_KEY as UNATTRIBUTED } from './api-usage-meter.service';

/** Postgres version of the meter's link test, for posts published before counting began. */
const LINK_PATTERN =
  '(https?://[^[:space:]]|www\\.[^[:space:]]|[a-z0-9][a-z0-9-]*\\.(com|net|org|io|co|ly|me|app|dev|ai|gg|tv|info|biz|link|to|gl|so|xyz|site|shop|store|online|news|np|in|uk|us|ca|au)([/[:space:]]|$))';

export const X_RATES_SETTING = 'X_API_RATES';

/** USD per request and per item returned, for one category of X call. */
export interface XRate {
  perRequest: number;
  perResource: number;
}
export type XRates = Partial<Record<XCategory, XRate>>;

/** What X has billed for the whole account, per month: a fixed plan fee if there is one. */
export interface XPlanSettings {
  rates: XRates;
  monthlyFeeUsd: number;
  note: string;
}

const num = (v: unknown): number => Number(v) || 0;
const usd = (v: number) => Math.round(v * 10000) / 10000;

/**
 * What the X API is used for and what it costs.
 *
 * Counts come from XApiMeter. Cost is an estimate from the rates set here by a
 * super admin, matching whatever X charges this account (per call, per item
 * read, or a flat monthly fee). Nothing is assumed: with no rates set, the
 * cost reads as zero and the page says so.
 */
@Injectable()
export class XUsageAdminService {
  constructor(
    private readonly db: DataSource,
    private readonly settings: PlatformSettingsService,
  ) {}

  async getRates(): Promise<XPlanSettings> {
    const raw = await this.settings.get(X_RATES_SETTING);
    try {
      const parsed = raw ? JSON.parse(raw) : {};
      return { rates: parsed.rates ?? {}, monthlyFeeUsd: num(parsed.monthlyFeeUsd), note: String(parsed.note ?? '') };
    } catch {
      return { rates: {}, monthlyFeeUsd: 0, note: '' };
    }
  }

  async setRates(input: XPlanSettings, userId?: string): Promise<XPlanSettings> {
    const rates: XRates = {};
    for (const { id } of X_CATEGORIES) {
      const r = input.rates?.[id];
      if (!r) continue;
      const perRequest = Number(r.perRequest ?? 0);
      const perResource = Number(r.perResource ?? 0);
      if (![perRequest, perResource].every((n) => Number.isFinite(n) && n >= 0 && n <= 100)) {
        throw new BadRequestException(`Rates for ${id} must be between $0 and $100.`);
      }
      if (perRequest || perResource) rates[id] = { perRequest, perResource };
    }
    const monthlyFeeUsd = Number(input.monthlyFeeUsd ?? 0);
    if (!Number.isFinite(monthlyFeeUsd) || monthlyFeeUsd < 0 || monthlyFeeUsd > 1_000_000) {
      throw new BadRequestException('The monthly fee must be between $0 and $1,000,000.');
    }
    const value: XPlanSettings = { rates, monthlyFeeUsd, note: String(input.note ?? '').slice(0, 300) };
    await this.settings.set(X_RATES_SETTING, JSON.stringify(value), userId, 'X API cost rates for usage estimates');
    return value;
  }

  async usage(range: UsageRange, organizationId?: string) {
    const { fromDay, untilDay } = dayBounds(range);
    const params = [fromDay, untilDay, organizationId ?? null];
    const scope = `u.provider = 'x'
      AND ($1::date IS NULL OR u.day >= $1::date) AND ($2::date IS NULL OR u.day < $2::date)
      AND ($3::uuid IS NULL OR u.organization_id = $3)`;
    const sums = `SUM(u.request_count) AS requests, SUM(u.error_count) AS errors,
                  SUM(u.rate_limited_count) AS "rateLimited", SUM(u.resource_count) AS resources`;

    const [plan, byCategory, byOrgCategory, daily, endpoints, history] = await Promise.all([
      this.getRates(),
      this.db.query(`SELECT u.category, ${sums} FROM external_api_usage_daily u WHERE ${scope} GROUP BY u.category`, params),
      this.db.query(
        `SELECT u.organization_id AS "organizationId", o.name AS "organizationName", u.category, ${sums}
           FROM external_api_usage_daily u LEFT JOIN organizations o ON o.id = u.organization_id
          WHERE ${scope} GROUP BY u.organization_id, o.name, u.category`,
        params,
      ),
      this.db.query(
        `SELECT to_char(u.day, 'YYYY-MM-DD') AS day, u.category, ${sums}
           FROM external_api_usage_daily u WHERE ${scope} GROUP BY u.day, u.category ORDER BY u.day`,
        params,
      ),
      this.db.query(
        `SELECT u.method, u.endpoint, u.category, ${sums}
           FROM external_api_usage_daily u WHERE ${scope}
          GROUP BY u.method, u.endpoint, u.category ORDER BY requests DESC LIMIT 100`,
        params,
      ),
      // Posts published to X before counting began, from Soocify's own post
      // records: each was one "create post" call, so they are added as such.
      this.db.query(
        `WITH started AS (
           SELECT COALESCE(MIN(day), CURRENT_DATE + 1) AS day FROM external_api_usage_daily WHERE provider = 'x'
         )
         SELECT to_char(pp.published_at::date, 'YYYY-MM-DD') AS day,
                CASE WHEN COALESCE(NULLIF(pp.platform_specific_content, ''), p.content, '') ~* $4
                     THEN 'post_create_link' ELSE 'post_create' END AS category,
                p.organization_id AS "organizationId", o.name AS "organizationName",
                COUNT(*)::int AS requests, 0 AS errors, 0 AS "rateLimited", 0 AS resources
           FROM post_platforms pp
           JOIN social_accounts sa ON sa.id = pp.social_account_id
           JOIN posts p ON p.id = pp.post_id
           LEFT JOIN organizations o ON o.id = p.organization_id
           CROSS JOIN started
          WHERE sa.platform::text = 'twitter'
            AND pp.publish_status::text = 'published'
            AND pp.published_at IS NOT NULL
            AND pp.published_at::date < started.day
            AND ($1::date IS NULL OR pp.published_at::date >= $1::date)
            AND ($2::date IS NULL OR pp.published_at::date < $2::date)
            AND ($3::uuid IS NULL OR p.organization_id = $3)
          GROUP BY 1, 2, 3, 4`,
        [...params, LINK_PATTERN],
      ),
    ]);
    byCategory.push(...history);
    byOrgCategory.push(...history);
    daily.push(...history);
    daily.sort((a: any, b: any) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
    const recordedPosts = history.reduce((a: number, r: any) => a + num(r.requests), 0);

    const costOf = (category: string, requests: number, resources: number) => {
      const r = plan.rates[category as XCategory];
      return r ? requests * r.perRequest + resources * r.perResource : 0;
    };
    const shape = (r: any) => {
      const requests = num(r.requests);
      const errors = num(r.errors);
      const resources = num(r.resources);
      return {
        requests,
        errors,
        rateLimited: num(r.rateLimited),
        resources,
        // X does not bill a call that failed.
        costUsd: usd(costOf(r.category, Math.max(0, requests - errors), resources)),
      };
    };

    // Organizations: their categories rolled up, cost summed per category.
    const orgs = new Map<string, any>();
    for (const r of byOrgCategory) {
      const id = r.organizationId;
      const o = orgs.get(id) ?? {
        organizationId: id === UNATTRIBUTED ? null : id,
        organizationName: id === UNATTRIBUTED ? 'Not linked to an organization' : r.organizationName ?? '(deleted organization)',
        requests: 0,
        errors: 0,
        rateLimited: 0,
        resources: 0,
        costUsd: 0,
        postsCreated: 0,
        linkPosts: 0,
        mediaUploads: 0,
        postsRead: 0,
      };
      const s = shape(r);
      o.requests += s.requests;
      o.errors += s.errors;
      o.rateLimited += s.rateLimited;
      o.resources += s.resources;
      o.costUsd = usd(o.costUsd + s.costUsd);
      if (r.category === 'post_create' || r.category === 'post_create_link') o.postsCreated += s.requests - s.errors;
      if (r.category === 'post_create_link') o.linkPosts += s.requests - s.errors;
      if (r.category === 'media_upload') o.mediaUploads += s.requests;
      if (r.category === 'post_read') o.postsRead += s.resources;
      orgs.set(id, o);
    }

    const categories = X_CATEGORIES.map(({ id, label }) => {
      const rows = byCategory.filter((r: any) => r.category === id);
      const sum = (k: string) => rows.reduce((a: number, r: any) => a + num(r[k]), 0);
      const row = { category: id, requests: sum('requests'), errors: sum('errors'), rateLimited: sum('rateLimited'), resources: sum('resources') };
      return { category: id, label, rate: plan.rates[id] ?? null, ...shape(row) };
    }).filter((c) => c.requests > 0 || c.rate);

    const days = new Map<string, { day: string; requests: number; errors: number; costUsd: number }>();
    for (const r of daily) {
      const d = days.get(r.day) ?? { day: r.day, requests: 0, errors: 0, costUsd: 0 };
      const s = shape(r);
      d.requests += s.requests;
      d.errors += s.errors;
      d.costUsd = usd(d.costUsd + s.costUsd);
      days.set(r.day, d);
    }

    const usageCost = usd(categories.reduce((a, c) => a + c.costUsd, 0));
    const [{ started }] = await this.db.query(
      `SELECT to_char(MIN(day), 'YYYY-MM-DD') AS started FROM external_api_usage_daily WHERE provider = 'x'`,
    );
    return {
      range: { from: range.from, to: range.to, days: range.days },
      countingSince: started ?? null,
      plan,
      ratesSet: Object.keys(plan.rates).length > 0 || plan.monthlyFeeUsd > 0,
      totals: {
        requests: categories.reduce((a, c) => a + c.requests, 0),
        errors: categories.reduce((a, c) => a + c.errors, 0),
        rateLimited: categories.reduce((a, c) => a + c.rateLimited, 0),
        postsCreated: categories
          .filter((c) => c.category === 'post_create' || c.category === 'post_create_link')
          .reduce((a, c) => a + c.requests - c.errors, 0),
        linkPosts: categories
          .filter((c) => c.category === 'post_create_link')
          .reduce((a, c) => a + c.requests - c.errors, 0),
        mediaUploads: categories.find((c) => c.category === 'media_upload')?.requests ?? 0,
        postsRead: categories.find((c) => c.category === 'post_read')?.resources ?? 0,
        usageCostUsd: usageCost,
        // Of postsCreated, how many come from post records (before counting began).
        recordedPosts,
        monthlyFeeUsd: plan.monthlyFeeUsd,
      },
      categories,
      organizations: [...orgs.values()].sort((a, b) => b.costUsd - a.costUsd || b.requests - a.requests),
      daily: [...days.values()],
      endpoints: endpoints.map((e: any) => ({ method: e.method, endpoint: e.endpoint, category: e.category, ...shape(e) })),
    };
  }
}
