import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { UsageRange, dayBounds } from './usage-range';

const num = (v: unknown): number => Number(v) || 0;

/**
 * How organizations use Soocify through AI assistants (MCP): calls by day,
 * tool, assistant, organization and connection, plus what those calls
 * produced — media uploaded and ad actions taken. For super admins.
 */
@Injectable()
export class McpUsageAdminService {
  constructor(private readonly db: DataSource) {}

  async report(range: UsageRange, organizationId?: string) {
    const { fromDay, untilDay } = dayBounds(range);
    // Day-bucketed tables take days; tables with timestamps take instants.
    const params = [fromDay, untilDay, organizationId ?? null];
    const timeParams = [range.since, range.until, organizationId ?? null];
    const scope = `($1::date IS NULL OR u.day >= $1::date) AND ($2::date IS NULL OR u.day < $2::date)
      AND ($3::uuid IS NULL OR u.organization_id = $3)`;
    // For tables with timestamps rather than days.
    const at = (alias: string, col = 'created_at') =>
      `($1::timestamptz IS NULL OR ${alias}.${col} >= $1) AND ($2::timestamptz IS NULL OR ${alias}.${col} < $2)
       AND ($3::uuid IS NULL OR ${alias}.organization_id = $3)`;
    // Calls exclude session starts, which are counted separately.
    const isCall = `u.tool <> '(connect)'`;

    const [totals, daily, tools, clients, orgs, connections, uploads, ads] = await Promise.all([
      this.db.query(
        `SELECT SUM(u.call_count) FILTER (WHERE ${isCall}) AS calls,
                SUM(u.error_count) FILTER (WHERE ${isCall}) AS errors,
                SUM(u.call_count) FILTER (WHERE u.tool = '(connect)') AS sessions,
                COUNT(DISTINCT u.organization_id) AS organizations,
                COUNT(DISTINCT u.api_key_id) AS connections,
                SUM(u.total_duration_ms) FILTER (WHERE ${isCall}) / NULLIF(SUM(u.call_count) FILTER (WHERE ${isCall}), 0) AS "avgMs"
           FROM mcp_usage_daily u WHERE ${scope}`,
        params,
      ),
      this.db.query(
        `SELECT to_char(u.day, 'YYYY-MM-DD') AS day,
                SUM(u.call_count) FILTER (WHERE ${isCall}) AS calls,
                SUM(u.error_count) FILTER (WHERE ${isCall}) AS errors,
                COUNT(DISTINCT u.organization_id) AS organizations
           FROM mcp_usage_daily u WHERE ${scope}
          GROUP BY u.day ORDER BY u.day`,
        params,
      ),
      this.db.query(
        `SELECT u.tool, SUM(u.call_count) AS calls, SUM(u.error_count) AS errors,
                COUNT(DISTINCT u.organization_id) AS organizations,
                SUM(u.total_duration_ms) / NULLIF(SUM(u.call_count), 0) AS "avgMs"
           FROM mcp_usage_daily u WHERE ${scope} AND ${isCall}
          GROUP BY u.tool ORDER BY calls DESC LIMIT 100`,
        params,
      ),
      this.db.query(
        `SELECT u.client, SUM(u.call_count) FILTER (WHERE ${isCall}) AS calls,
                SUM(u.error_count) FILTER (WHERE ${isCall}) AS errors,
                COUNT(DISTINCT u.organization_id) AS organizations,
                COUNT(DISTINCT u.api_key_id) AS connections
           FROM mcp_usage_daily u WHERE ${scope}
          GROUP BY u.client ORDER BY calls DESC NULLS LAST LIMIT 50`,
        params,
      ),
      this.db.query(
        `WITH per_tool AS (
           SELECT u.organization_id, u.tool, SUM(u.call_count) AS calls,
                  ROW_NUMBER() OVER (PARTITION BY u.organization_id ORDER BY SUM(u.call_count) DESC) AS rank
             FROM mcp_usage_daily u WHERE ${scope} AND ${isCall}
            GROUP BY u.organization_id, u.tool
         )
         SELECT u.organization_id AS "organizationId", o.name AS "organizationName",
                SUM(u.call_count) FILTER (WHERE ${isCall}) AS calls,
                SUM(u.error_count) FILTER (WHERE ${isCall}) AS errors,
                COUNT(DISTINCT u.tool) FILTER (WHERE ${isCall}) AS "toolsUsed",
                COUNT(DISTINCT u.api_key_id) AS connections,
                string_agg(DISTINCT u.client, ', ') AS clients,
                MAX(u.updated_at) AS "lastActiveAt",
                (SELECT t.tool FROM per_tool t WHERE t.organization_id = u.organization_id AND t.rank = 1) AS "topTool"
           FROM mcp_usage_daily u LEFT JOIN organizations o ON o.id = u.organization_id
          WHERE ${scope}
          GROUP BY u.organization_id, o.name ORDER BY calls DESC NULLS LAST LIMIT 200`,
        params,
      ),
      this.db.query(
        `SELECT u.api_key_id AS "apiKeyId", k.name, k.key_prefix AS "keyPrefix", k.is_active AS active,
                o.name AS "organizationName", MAX(u.client) AS client,
                SUM(u.call_count) FILTER (WHERE ${isCall}) AS calls,
                SUM(u.error_count) FILTER (WHERE ${isCall}) AS errors,
                MAX(u.updated_at) AS "lastUsedAt", k.created_at AS "connectedAt"
           FROM mcp_usage_daily u
           LEFT JOIN api_keys k ON k.id = u.api_key_id
           LEFT JOIN organizations o ON o.id = u.organization_id
          WHERE ${scope}
          GROUP BY u.api_key_id, k.name, k.key_prefix, k.is_active, k.created_at, o.name
          ORDER BY calls DESC NULLS LAST LIMIT 100`,
        params,
      ),
      this.db
        .query(
          `SELECT m.organization_id AS "organizationId", COUNT(*) AS files, SUM(m.size_bytes) AS bytes
             FROM media_assets m WHERE m.source = 'mcp' AND ${at('m')}
            GROUP BY m.organization_id`,
          timeParams,
        )
        .catch(() => []),
      this.db
        .query(
          `SELECT a.organization_id AS "organizationId", COUNT(*) AS actions,
                  COUNT(*) FILTER (WHERE a.outcome = 'blocked') AS blocked
             FROM ad_actions a WHERE a.actor_type = 'api_key' AND ${at('a')}
            GROUP BY a.organization_id`,
          timeParams,
        )
        .catch(() => []),
    ]);

    const uploadsBy = new Map<string, any>(uploads.map((r: any) => [r.organizationId, r]));
    const adsBy = new Map<string, any>(ads.map((r: any) => [r.organizationId, r]));
    const t = totals[0] || {};

    return {
      range: { from: range.from, to: range.to, days: range.days },
      totals: {
        calls: num(t.calls),
        errors: num(t.errors),
        sessions: num(t.sessions),
        organizations: num(t.organizations),
        connections: num(t.connections),
        avgMs: Math.round(num(t.avgMs)),
        uploadedFiles: uploads.reduce((s: number, r: any) => s + num(r.files), 0),
        uploadedBytes: uploads.reduce((s: number, r: any) => s + num(r.bytes), 0),
        adActions: ads.reduce((s: number, r: any) => s + num(r.actions), 0),
      },
      daily: daily.map((d: any) => ({ day: d.day, calls: num(d.calls), errors: num(d.errors), organizations: num(d.organizations) })),
      tools: tools.map((r: any) => ({
        tool: r.tool,
        calls: num(r.calls),
        errors: num(r.errors),
        organizations: num(r.organizations),
        avgMs: Math.round(num(r.avgMs)),
      })),
      clients: clients.map((r: any) => ({
        client: r.client,
        calls: num(r.calls),
        errors: num(r.errors),
        organizations: num(r.organizations),
        connections: num(r.connections),
      })),
      organizations: orgs.map((r: any) => ({
        organizationId: r.organizationId,
        organizationName: r.organizationName ?? '(deleted organization)',
        calls: num(r.calls),
        errors: num(r.errors),
        toolsUsed: num(r.toolsUsed),
        connections: num(r.connections),
        clients: r.clients || '',
        topTool: r.topTool,
        lastActiveAt: r.lastActiveAt,
        uploadedFiles: num(uploadsBy.get(r.organizationId)?.files),
        uploadedBytes: num(uploadsBy.get(r.organizationId)?.bytes),
        adActions: num(adsBy.get(r.organizationId)?.actions),
        adActionsBlocked: num(adsBy.get(r.organizationId)?.blocked),
      })),
      connections: connections.map((r: any) => ({
        apiKeyId: r.apiKeyId,
        name: r.name ?? '(deleted key)',
        keyPrefix: r.keyPrefix,
        active: r.active ?? false,
        organizationName: r.organizationName,
        client: r.client,
        calls: num(r.calls),
        errors: num(r.errors),
        lastUsedAt: r.lastUsedAt,
        connectedAt: r.connectedAt,
      })),
    };
  }
}
