import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { UsageRange, dayBounds } from './usage-range';
import { NO_API_KEY } from './api-usage-meter.service';

const num = (v: unknown): number => Number(v) || 0;
const usd = (v: unknown): number => Math.round(num(v) * 10000) / 10000;

/**
 * Everything an organization uses, in one place, for super admins: requests
 * (from the app and the public API), AI tokens and credits, platform credits.
 *
 * Plain SQL because each figure lives in its own table (api_usage_daily,
 * ai_generations, credit_transactions) and is summed per organization first,
 * then joined, which an ORM query builder makes harder to read, not easier.
 */
@Injectable()
export class UsageAdminService {
  constructor(private readonly db: DataSource) {}

  /** Parameters and conditions shared by every query: $1 since, $2 until, $3/$4 the same as days. */
  private window(range: UsageRange) {
    const { fromDay, untilDay } = dayBounds(range);
    return {
      params: [range.since, range.until, fromDay, untilDay] as unknown[],
      at: (col: string) => `($1::timestamptz IS NULL OR ${col} >= $1) AND ($2::timestamptz IS NULL OR ${col} < $2)`,
      onDay: (col: string) => `($3::date IS NULL OR ${col} >= $3::date) AND ($4::date IS NULL OR ${col} < $4::date)`,
    };
  }

  /** One row per organization active in the window, busiest first. */
  async overview(range: UsageRange, q?: string) {
    const w = this.window(range);
    const params = [...w.params, q?.trim() ? `%${q.trim()}%` : null];

    const rows: Record<string, any>[] = await this.db.query(
      `WITH api AS (
         SELECT organization_id,
                SUM(request_count) AS calls,
                SUM(request_count) FILTER (WHERE source = 'api_key') AS api_key_calls,
                SUM(error_count) AS errors,
                MAX(updated_at) AS last_at
           FROM api_usage_daily
          WHERE ${w.onDay('day')}
          GROUP BY organization_id
       ), ai AS (
         SELECT organization_id,
                COUNT(*) AS generations,
                COALESCE(SUM(total_tokens), 0) AS tokens,
                COALESCE(SUM(credits_spent), 0) AS ai_credits,
                COALESCE(SUM((params->'billing'->>'creditsIncluded')::numeric), 0) AS ai_included,
                COALESCE(SUM((params->'billing'->>'creditsPurchased')::numeric), 0) AS ai_purchased,
                COALESCE(SUM((params->'billing'->>'revenueUsd')::numeric), 0) AS ai_revenue,
                COALESCE(SUM(cost_usd), 0) AS ai_cost,
                MAX(created_at) AS last_at
           FROM ai_generations
          WHERE ${w.at('created_at')}
          GROUP BY organization_id
       ), cr AS (
         SELECT organization_id,
                COALESCE(SUM(amount) FILTER (WHERE type = 'debit'), 0) AS spent,
                COALESCE(SUM(amount) FILTER (WHERE type = 'credit'), 0) AS added,
                MAX(created_at) AS last_at
           FROM credit_transactions
          WHERE ${w.at('created_at')}
          GROUP BY organization_id
       ), ids AS (
         SELECT organization_id FROM api UNION SELECT organization_id FROM ai UNION SELECT organization_id FROM cr
       )
       SELECT o.id AS "organizationId",
              o.name AS "organizationName",
              o.credit_balance AS "creditBalance",
              plan.name AS "planName",
              api.calls, api.api_key_calls AS "apiKeyCalls", api.errors,
              ai.generations, ai.tokens, ai.ai_credits AS "aiCredits", ai.ai_included AS "aiIncluded",
              ai.ai_purchased AS "aiPurchased", ai.ai_revenue AS "aiRevenue", ai.ai_cost AS "aiCost",
              cr.spent AS "creditsSpent", cr.added AS "creditsAdded",
              GREATEST(api.last_at, ai.last_at, cr.last_at) AS "lastActiveAt"
         FROM ids
         JOIN organizations o ON o.id = ids.organization_id
         LEFT JOIN api ON api.organization_id = o.id
         LEFT JOIN ai ON ai.organization_id = o.id
         LEFT JOIN cr ON cr.organization_id = o.id
         LEFT JOIN LATERAL (
           SELECT sp.name FROM subscriptions s JOIN subscription_plans sp ON sp.id = s.plan_id
            WHERE s.organization_id = o.id ORDER BY s.created_at DESC LIMIT 1
         ) plan ON true
        WHERE ($5::text IS NULL OR o.name ILIKE $5)
        ORDER BY COALESCE(api.calls, 0) DESC, COALESCE(ai.tokens, 0) DESC
        LIMIT 500`,
      params,
    );

    const organizations = rows.map((r) => ({
      organizationId: r.organizationId,
      organizationName: r.organizationName,
      planName: r.planName ?? null,
      creditBalance: num(r.creditBalance),
      apiCalls: num(r.calls),
      apiKeyCalls: num(r.apiKeyCalls),
      appCalls: num(r.calls) - num(r.apiKeyCalls),
      apiErrors: num(r.errors),
      aiGenerations: num(r.generations),
      aiTokens: num(r.tokens),
      aiCredits: num(r.aiCredits),
      aiCreditsIncluded: num(r.aiIncluded),
      aiCreditsPurchased: num(r.aiPurchased),
      aiRevenueUsd: usd(r.aiRevenue),
      aiCostUsd: usd(r.aiCost),
      platformCreditsSpent: num(r.creditsSpent),
      platformCreditsAdded: num(r.creditsAdded),
      lastActiveAt: r.lastActiveAt ?? null,
    }));

    const sum = (k: keyof (typeof organizations)[number]) =>
      organizations.reduce((acc, o) => acc + num(o[k]), 0);
    return {
      range: { from: range.from, to: range.to, days: range.days },
      totals: {
        organizations: organizations.length,
        apiCalls: sum('apiCalls'),
        apiKeyCalls: sum('apiKeyCalls'),
        appCalls: sum('appCalls'),
        apiErrors: sum('apiErrors'),
        aiGenerations: sum('aiGenerations'),
        aiTokens: sum('aiTokens'),
        aiCredits: sum('aiCredits'),
        aiCreditsIncluded: sum('aiCreditsIncluded'),
        aiCreditsPurchased: sum('aiCreditsPurchased'),
        aiRevenueUsd: usd(sum('aiRevenueUsd')),
        aiCostUsd: usd(sum('aiCostUsd')),
        platformCreditsSpent: sum('platformCreditsSpent'),
        platformCreditsAdded: sum('platformCreditsAdded'),
      },
      organizations,
    };
  }

  /** Requests by day, route, API key and organization; one organization's when given. */
  async api(range: UsageRange, organizationId?: string) {
    const { fromDay, untilDay } = dayBounds(range);
    const params = [fromDay, untilDay, organizationId ?? null];
    const scope = `($1::date IS NULL OR u.day >= $1::date) AND ($2::date IS NULL OR u.day < $2::date)
      AND ($3::uuid IS NULL OR u.organization_id = $3)`;

    const [daily, routes, keys, orgs] = await Promise.all([
      this.db.query(
        `SELECT to_char(u.day, 'YYYY-MM-DD') AS day,
                SUM(u.request_count) FILTER (WHERE u.source = 'app') AS app,
                SUM(u.request_count) FILTER (WHERE u.source = 'api_key') AS "apiKey",
                SUM(u.error_count) AS errors
           FROM api_usage_daily u WHERE ${scope}
          GROUP BY u.day ORDER BY u.day`,
        params,
      ),
      this.db.query(
        `SELECT u.method, u.route,
                SUM(u.request_count) AS calls, SUM(u.error_count) AS errors,
                SUM(u.total_duration_ms) / NULLIF(SUM(u.request_count), 0) AS "avgMs"
           FROM api_usage_daily u WHERE ${scope}
          GROUP BY u.method, u.route ORDER BY calls DESC LIMIT 100`,
        params,
      ),
      this.db.query(
        `SELECT u.api_key_id AS "apiKeyId", k.name, k.key_prefix AS "keyPrefix", o.name AS "organizationName",
                SUM(u.request_count) AS calls, SUM(u.error_count) AS errors, MAX(u.updated_at) AS "lastUsedAt"
           FROM api_usage_daily u
           LEFT JOIN api_keys k ON k.id = u.api_key_id
           LEFT JOIN organizations o ON o.id = u.organization_id
          WHERE ${scope} AND u.source = 'api_key' AND u.api_key_id <> '${NO_API_KEY}'
          GROUP BY u.api_key_id, k.name, k.key_prefix, o.name ORDER BY calls DESC LIMIT 100`,
        params,
      ),
      this.db.query(
        `SELECT u.organization_id AS "organizationId", o.name AS "organizationName",
                SUM(u.request_count) AS calls,
                SUM(u.request_count) FILTER (WHERE u.source = 'api_key') AS "apiKeyCalls",
                SUM(u.error_count) AS errors
           FROM api_usage_daily u LEFT JOIN organizations o ON o.id = u.organization_id
          WHERE ${scope}
          GROUP BY u.organization_id, o.name ORDER BY calls DESC LIMIT 100`,
        params,
      ),
    ]);

    return {
      range: { from: range.from, to: range.to, days: range.days },
      daily: daily.map((d: any) => ({ day: d.day, app: num(d.app), apiKey: num(d.apiKey), errors: num(d.errors) })),
      routes: routes.map((r: any) => ({
        method: r.method,
        route: r.route,
        calls: num(r.calls),
        errors: num(r.errors),
        avgMs: Math.round(num(r.avgMs)),
      })),
      keys: keys.map((k: any) => ({
        apiKeyId: k.apiKeyId,
        name: k.name ?? '(deleted key)',
        keyPrefix: k.keyPrefix ?? null,
        organizationName: k.organizationName ?? null,
        calls: num(k.calls),
        errors: num(k.errors),
        lastUsedAt: k.lastUsedAt,
      })),
      organizations: orgs.map((o: any) => ({
        organizationId: o.organizationId,
        organizationName: o.organizationName ?? '(deleted organization)',
        calls: num(o.calls),
        apiKeyCalls: num(o.apiKeyCalls),
        errors: num(o.errors),
      })),
    };
  }

  /** Platform credit movements: totals by reason, and the transactions themselves. */
  async credits(
    range: UsageRange,
    opts: { organizationId?: string; reason?: string; type?: string; page?: number; limit?: number },
  ) {
    const w = this.window(range);
    // Interpolated into the SQL below, so only ever whole numbers in range.
    const whole = (v: number | undefined, fallback: number) => (Number.isFinite(v) ? Math.floor(v as number) : fallback);
    const limit = Math.min(200, Math.max(1, whole(opts.limit, 50)));
    const page = Math.min(10_000, Math.max(1, whole(opts.page, 1)));
    const params = [range.since, range.until, opts.organizationId ?? null, opts.reason || null, opts.type || null];
    const scope = `${w.at('t.created_at')}
      AND ($3::uuid IS NULL OR t.organization_id = $3)
      AND ($4::text IS NULL OR t.reason::text = $4)
      AND ($5::text IS NULL OR t.type::text = $5)`;

    const [byReason, countRow, items] = await Promise.all([
      this.db.query(
        `SELECT t.reason::text AS reason, t.type::text AS type, COUNT(*) AS count, SUM(t.amount) AS amount
           FROM credit_transactions t WHERE ${scope}
          GROUP BY t.reason, t.type ORDER BY SUM(t.amount) DESC`,
        params,
      ),
      this.db.query(`SELECT COUNT(*) AS n FROM credit_transactions t WHERE ${scope}`, params),
      this.db.query(
        `SELECT t.id, t.created_at AS "createdAt", t.type::text AS type, t.reason::text AS reason, t.amount,
                t.balance_after AS "balanceAfter", t.description,
                t.organization_id AS "organizationId", o.name AS "organizationName",
                u.email AS "userEmail"
           FROM credit_transactions t
           LEFT JOIN organizations o ON o.id = t.organization_id
           LEFT JOIN users u ON u.id = t.user_id
          WHERE ${scope}
          ORDER BY t.created_at DESC
          LIMIT ${limit} OFFSET ${(page - 1) * limit}`,
        params,
      ),
    ]);

    return {
      range: { from: range.from, to: range.to, days: range.days },
      byReason: byReason.map((r: any) => ({ reason: r.reason, type: r.type, count: num(r.count), amount: num(r.amount) })),
      total: num(countRow[0]?.n),
      page,
      limit,
      items: items.map((t: any) => ({ ...t, amount: num(t.amount), balanceAfter: num(t.balanceAfter) })),
    };
  }

  /**
   * AI credits sold: by card or converted from platform credits.
   *
   * Read from the credit ledger, where every purchase is a debit carrying what
   * it bought. Older purchases predate the kind/paidBy tags, so they are found
   * by their aiCreditsAdded and counted as paid with platform credits.
   */
  async aiCreditSales(range: UsageRange, organizationId?: string) {
    const w = this.window(range);
    const params = [range.since, range.until, organizationId ?? null];
    const scope = `${w.at('t.created_at')}
      AND ($3::uuid IS NULL OR t.organization_id = $3)
      AND t.type::text = 'debit'
      AND (t.metadata->>'kind' = 'ai_credit_purchase' OR t.metadata ? 'aiCreditsAdded')`;
    const paidBy = `COALESCE(t.metadata->>'paidBy', 'platform_credits')`;

    const [byMethod, byPack, items] = await Promise.all([
      this.db.query(
        `SELECT ${paidBy} AS "paidBy", COUNT(*) AS count,
                COALESCE(SUM((t.metadata->>'aiCreditsAdded')::numeric), 0) AS "aiCredits",
                COALESCE(SUM(t.amount), 0) AS usd
           FROM credit_transactions t WHERE ${scope}
          GROUP BY 1 ORDER BY usd DESC`,
        params,
      ),
      this.db.query(
        `SELECT COALESCE(NULLIF(t.metadata->>'packId', ''), 'custom') AS "packId", COUNT(*) AS count,
                COALESCE(SUM((t.metadata->>'aiCreditsAdded')::numeric), 0) AS "aiCredits",
                COALESCE(SUM(t.amount), 0) AS usd
           FROM credit_transactions t WHERE ${scope}
          GROUP BY 1 ORDER BY usd DESC`,
        params,
      ),
      this.db.query(
        `SELECT t.id, t.created_at AS "createdAt", t.amount AS usd,
                (t.metadata->>'aiCreditsAdded')::numeric AS "aiCredits",
                ${paidBy} AS "paidBy",
                NULLIF(t.metadata->>'packId', '') AS "packId",
                t.organization_id AS "organizationId", o.name AS "organizationName", u.email AS "userEmail"
           FROM credit_transactions t
           LEFT JOIN organizations o ON o.id = t.organization_id
           LEFT JOIN users u ON u.id = t.user_id
          WHERE ${scope}
          ORDER BY t.created_at DESC LIMIT 200`,
        params,
      ),
    ]);

    const shape = (r: any) => ({ count: num(r.count), aiCredits: num(r.aiCredits), usd: usd(r.usd) });
    return {
      range: { from: range.from, to: range.to, days: range.days },
      totals: {
        purchases: byMethod.reduce((a: number, r: any) => a + num(r.count), 0),
        aiCredits: byMethod.reduce((a: number, r: any) => a + num(r.aiCredits), 0),
        usd: usd(byMethod.reduce((a: number, r: any) => a + num(r.usd), 0)),
      },
      byMethod: byMethod.map((r: any) => ({ paidBy: r.paidBy, ...shape(r) })),
      byPack: byPack.map((r: any) => ({ packId: r.packId, ...shape(r) })),
      items: items.map((t: any) => ({ ...t, usd: usd(t.usd), aiCredits: num(t.aiCredits) })),
    };
  }
}
