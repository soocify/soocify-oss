import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DataSource } from 'typeorm';

const FLUSH_EVERY_MS = 30_000;
const MAX_PENDING_BUCKETS = 2_000;

export interface McpCall {
  organizationId: string;
  apiKeyId: string;
  /** The assistant, e.g. "Claude", read from the key's name. */
  client: string;
  /** The tool called, or "(connect)" for a session starting. */
  tool: string;
  failed: boolean;
  durationMs: number;
}

interface Bucket {
  day: string;
  organizationId: string;
  apiKeyId: string;
  client: string;
  tool: string;
  calls: number;
  errors: number;
  durationMs: number;
}

/**
 * Keys made by the AI sign-in are named "<client> (connected 2026-12-21)".
 * The client is what's worth reporting; a hand-made key keeps its own name.
 */
export function clientFromKeyName(name?: string | null): string {
  const trimmed = (name || '').trim();
  if (!trimmed) return 'API key';
  return trimmed.replace(/\s*\(connected \d{4}-\d{2}-\d{2}\)\s*$/, '').slice(0, 80) || 'API key';
}

/**
 * Counts MCP tool calls per organization, day, key and tool, so admins can see
 * what AI assistants actually do in Soocify. The general request counter only
 * sees "/mcp"; this sees "schedule_post", "generate_image" and the rest.
 * Buffered and written every 30 seconds, like ApiUsageMeter.
 */
@Injectable()
export class McpUsageMeter implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(McpUsageMeter.name);
  private pending = new Map<string, Bucket>();
  private timer: NodeJS.Timeout | null = null;
  private flushing: Promise<void> | null = null;

  constructor(private readonly dataSource: DataSource) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.flush(), FLUSH_EVERY_MS);
    this.timer.unref?.();
  }

  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    await this.flush();
  }

  record(call: McpCall): void {
    const day = new Date().toISOString().slice(0, 10);
    const tool = (call.tool || '(unknown)').slice(0, 80);
    const client = call.client.slice(0, 80);
    const key = [day, call.organizationId, call.apiKeyId, tool].join('|');
    const bucket = this.pending.get(key) ?? {
      day,
      organizationId: call.organizationId,
      apiKeyId: call.apiKeyId,
      client,
      tool,
      calls: 0,
      errors: 0,
      durationMs: 0,
    };
    bucket.calls += 1;
    if (call.failed) bucket.errors += 1;
    bucket.durationMs += Math.max(0, Math.round(call.durationMs));
    bucket.client = client;
    this.pending.set(key, bucket);
    if (this.pending.size >= MAX_PENDING_BUCKETS) void this.flush();
  }

  /** Write everything waiting. Safe to call at any time; flushes never overlap. */
  async flush(): Promise<void> {
    if (this.flushing) return this.flushing;
    if (this.pending.size === 0) return;
    const batch = [...this.pending.values()];
    this.pending = new Map();

    this.flushing = (async () => {
      try {
        const values: unknown[] = [];
        const rows = batch.map((b, i) => {
          const o = i * 8;
          values.push(b.day, b.organizationId, b.apiKeyId, b.client, b.tool, b.calls, b.errors, b.durationMs);
          const p = (n: number) => `$${o + n}`;
          return `(${p(1)}::date, ${p(2)}::uuid, ${p(3)}::uuid, ${p(4)}, ${p(5)}, ${p(6)}::int, ${p(7)}::int, ${p(8)}::bigint)`;
        });
        await this.dataSource.query(
          `INSERT INTO mcp_usage_daily
             (day, organization_id, api_key_id, client, tool, call_count, error_count, total_duration_ms)
           VALUES ${rows.join(', ')}
           ON CONFLICT (day, organization_id, api_key_id, tool) DO UPDATE SET
             client = EXCLUDED.client,
             call_count = mcp_usage_daily.call_count + EXCLUDED.call_count,
             error_count = mcp_usage_daily.error_count + EXCLUDED.error_count,
             total_duration_ms = mcp_usage_daily.total_duration_ms + EXCLUDED.total_duration_ms,
             updated_at = now()`,
          values,
        );
      } catch (error: any) {
        // Usage counts are not worth failing anything over.
        this.logger.warn(`Could not write ${batch.length} MCP usage bucket(s): ${error?.message}`);
      } finally {
        this.flushing = null;
      }
    })();
    return this.flushing;
  }
}
