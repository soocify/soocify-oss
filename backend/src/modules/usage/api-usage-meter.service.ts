import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { getErrorMessage } from '../../common/utils';

/** Stands in for "no API key" in the bucket key, so the unique constraint holds. */
export const NO_API_KEY = '00000000-0000-0000-0000-000000000000';

const FLUSH_EVERY_MS = 30_000;
/** Flush early when this many distinct buckets are waiting. */
const MAX_PENDING_BUCKETS = 2_000;

export interface ApiCall {
  organizationId: string;
  source: 'app' | 'api_key';
  apiKeyId: string | null;
  method: string;
  route: string;
  failed: boolean;
  durationMs: number;
}

interface Bucket {
  day: string;
  organizationId: string;
  source: string;
  apiKeyId: string;
  method: string;
  route: string;
  requests: number;
  errors: number;
  durationMs: number;
}

/**
 * Counts requests per organization, day and route.
 *
 * Counted in memory and written in one statement every 30 seconds, so metering
 * adds no database round trip to any request. A crash loses at most the last
 * half-minute of counts, which is acceptable for usage figures (not billing).
 */
@Injectable()
export class ApiUsageMeter implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ApiUsageMeter.name);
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

  record(call: ApiCall): void {
    const day = new Date().toISOString().slice(0, 10);
    const apiKeyId = call.apiKeyId ?? NO_API_KEY;
    const method = call.method.slice(0, 8).toUpperCase();
    const route = call.route.slice(0, 200);
    const key = [day, call.organizationId, call.source, apiKeyId, method, route].join('|');

    const bucket = this.pending.get(key) ?? {
      day,
      organizationId: call.organizationId,
      source: call.source,
      apiKeyId,
      method,
      route,
      requests: 0,
      errors: 0,
      durationMs: 0,
    };
    bucket.requests += 1;
    if (call.failed) bucket.errors += 1;
    bucket.durationMs += Math.max(0, Math.round(call.durationMs));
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
          const o = i * 9;
          values.push(b.day, b.organizationId, b.source, b.apiKeyId, b.method, b.route, b.requests, b.errors, b.durationMs);
          return `($${o + 1}::date, $${o + 2}::uuid, $${o + 3}, $${o + 4}::uuid, $${o + 5}, $${o + 6}, $${o + 7}::int, $${o + 8}::int, $${o + 9}::bigint)`;
        });
        await this.dataSource.query(
          `INSERT INTO api_usage_daily
             (day, organization_id, source, api_key_id, method, route, request_count, error_count, total_duration_ms)
           VALUES ${rows.join(', ')}
           ON CONFLICT (day, organization_id, source, api_key_id, method, route) DO UPDATE SET
             request_count = api_usage_daily.request_count + EXCLUDED.request_count,
             error_count = api_usage_daily.error_count + EXCLUDED.error_count,
             total_duration_ms = api_usage_daily.total_duration_ms + EXCLUDED.total_duration_ms,
             updated_at = now()`,
          values,
        );
      } catch (error) {
        // Usage counts are not worth failing anything over; say so and move on.
        this.logger.warn(`Could not write ${batch.length} API usage bucket(s): ${getErrorMessage(error)}`);
      } finally {
        this.flushing = null;
      }
    })();
    return this.flushing;
  }
}
