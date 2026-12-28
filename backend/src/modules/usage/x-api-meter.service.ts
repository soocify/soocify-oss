import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import axios, { AxiosError, AxiosResponse, InternalAxiosRequestConfig } from 'axios';
import { DataSource } from 'typeorm';
import { getErrorMessage } from '../../common/utils';
import { requestContext, tokenOwners } from './request-context';
import { NO_API_KEY as UNATTRIBUTED } from './api-usage-meter.service';

const X_HOSTS = /(^|\.)(x\.com|twitter\.com)$/i;
const FLUSH_EVERY_MS = 30_000;

/** What X bills differently, so it is counted separately. */
export type XCategory =
  | 'post_create'
  | 'post_create_link'
  | 'post_delete'
  | 'media_upload'
  | 'post_read'
  | 'dm'
  | 'dm_send'
  | 'user_read'
  | 'auth'
  | 'other';

export const X_CATEGORIES: { id: XCategory; label: string }[] = [
  { id: 'post_create', label: 'Posts created' },
  { id: 'post_create_link', label: 'Posts created with a link' },
  { id: 'post_delete', label: 'Posts deleted' },
  { id: 'media_upload', label: 'Media uploads' },
  { id: 'post_read', label: 'Posts read' },
  { id: 'dm', label: 'Direct messages read' },
  { id: 'dm_send', label: 'Direct messages sent' },
  { id: 'user_read', label: 'Profile lookups' },
  { id: 'auth', label: 'Sign-in and token refresh' },
  { id: 'other', label: 'Other' },
];

/** The path with ids replaced, so /2/users/123/tweets and /2/users/456/tweets are one endpoint. */
export function normalizeXPath(path: string): string {
  return (
    path
      .split('?')[0]
      .split('/')
      .map((part) => (/^\d{5,}$/.test(part) || /^[A-Za-z0-9_-]{20,}$/.test(part) ? ':id' : part))
      .join('/')
      .slice(0, 200) || '/'
  );
}

/**
 * Whether post text has a link X will turn into one, which X prices far higher
 * ($0.20 against $0.015). X links full URLs and bare domains alike.
 */
const LINK = /\bhttps?:\/\/\S|\bwww\.\S|\b[a-z0-9][a-z0-9-]*\.(com|net|org|io|co|ly|me|app|dev|ai|gg|tv|info|biz|link|to|gl|so|xyz|site|shop|store|online|news|np|in|uk|us|ca|au)\b(\/|\s|$)/i;
export function hasLink(text: unknown): boolean {
  return typeof text === 'string' && LINK.test(text);
}

/** The text of an outgoing post, from the request body however axios was given it. */
function postText(body: unknown): string | null {
  try {
    const data = typeof body === 'string' ? JSON.parse(body) : body;
    return typeof (data as any)?.text === 'string' ? (data as any).text : null;
  } catch {
    return null;
  }
}

export function categorizeX(method: string, host: string, path: string, body?: unknown): XCategory {
  const m = method.toUpperCase();
  const p = normalizeXPath(path);
  if (/oauth2?\//.test(p)) return 'auth';
  if (host.startsWith('upload.') || p.includes('/media/upload')) return 'media_upload';
  if (p.startsWith('/2/dm_') || p.includes('/dm_')) return m === 'POST' ? 'dm_send' : 'dm';
  if (p === '/2/tweets' && m === 'POST') return hasLink(postText(body)) ? 'post_create_link' : 'post_create';
  if (p.startsWith('/2/tweets/') && m === 'DELETE') return 'post_delete';
  if (m === 'GET' && (p.startsWith('/2/tweets') || /\/2\/users\/:id\/(tweets|mentions|timelines|liked_tweets)/.test(p))) {
    return 'post_read';
  }
  if (p.startsWith('/2/users')) return 'user_read';
  return 'other';
}

/** How many items a response carried: X bills reads per item, not per request. */
function resourcesIn(data: any): number {
  if (!data || typeof data !== 'object') return 0;
  if (Array.isArray(data.data)) return data.data.length;
  if (data.data && typeof data.data === 'object') return 1;
  return 0;
}

interface Bucket {
  day: string;
  organizationId: string;
  category: XCategory;
  method: string;
  endpoint: string;
  requests: number;
  errors: number;
  rateLimited: number;
  resources: number;
}

/**
 * Counts every call Soocify makes to the X API, whichever code makes it.
 *
 * Hooks the shared axios instance, which every X call goes through, rather
 * than each call site. Each call is attributed to the organization whose work
 * it is: the current request's, else the owner of the access token it carries;
 * failing both it is kept as unattributed rather than dropped.
 */
@Injectable()
export class XApiMeter implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(XApiMeter.name);
  private pending = new Map<string, Bucket>();
  private timer: NodeJS.Timeout | null = null;
  private interceptors: { request: number; response: number } | null = null;
  private flushing: Promise<void> | null = null;

  constructor(private readonly dataSource: DataSource) {}

  onModuleInit() {
    const request = axios.interceptors.request.use((config: InternalAxiosRequestConfig) => {
      // Captured when the call starts: the async context is the caller's here.
      (config as any).__xOrg = requestContext.organizationId();
      return config;
    });
    const response = axios.interceptors.response.use(
      (res: AxiosResponse) => {
        this.observe(res.config, res.status, res.data);
        return res;
      },
      (error: AxiosError) => {
        if (error.config) this.observe(error.config, error.response?.status ?? 0, error.response?.data);
        return Promise.reject(error);
      },
    );
    this.interceptors = { request, response };
    this.timer = setInterval(() => void this.flush(), FLUSH_EVERY_MS);
    this.timer.unref?.();
  }

  async onModuleDestroy() {
    if (this.interceptors) {
      axios.interceptors.request.eject(this.interceptors.request);
      axios.interceptors.response.eject(this.interceptors.response);
    }
    if (this.timer) clearInterval(this.timer);
    await this.flush();
  }

  private observe(config: InternalAxiosRequestConfig, status: number, data: unknown) {
    try {
      const url = new URL(config.url ?? '', config.baseURL || undefined);
      if (!X_HOSTS.test(url.hostname)) return;

      const method = (config.method ?? 'get').toUpperCase();
      const auth = String((config.headers as any)?.Authorization ?? (config.headers as any)?.authorization ?? '');
      const bearer = auth.startsWith('Bearer ') ? auth.slice(7) : null;
      const organizationId = (config as any).__xOrg || tokenOwners.find(bearer) || UNATTRIBUTED;

      this.record({
        organizationId,
        category: categorizeX(method, url.hostname, url.pathname, config.data),
        method,
        endpoint: `${url.hostname === 'api.x.com' || url.hostname === 'api.twitter.com' ? '' : url.hostname}${normalizeXPath(url.pathname)}`,
        failed: status === 0 || status >= 400,
        rateLimited: status === 429,
        resources: status >= 200 && status < 300 ? resourcesIn(data) : 0,
      });
    } catch {
      // Counting must never break the call it is counting.
    }
  }

  record(call: {
    organizationId: string;
    category: XCategory;
    method: string;
    endpoint: string;
    failed: boolean;
    rateLimited: boolean;
    resources: number;
  }) {
    const day = new Date().toISOString().slice(0, 10);
    const key = [day, call.organizationId, call.category, call.method, call.endpoint].join('|');
    const b = this.pending.get(key) ?? {
      day,
      organizationId: call.organizationId,
      category: call.category,
      method: call.method.slice(0, 8),
      endpoint: call.endpoint.slice(0, 200),
      requests: 0,
      errors: 0,
      rateLimited: 0,
      resources: 0,
    };
    b.requests += 1;
    if (call.failed) b.errors += 1;
    if (call.rateLimited) b.rateLimited += 1;
    b.resources += call.resources;
    this.pending.set(key, b);
  }

  async flush(): Promise<void> {
    if (this.flushing) return this.flushing;
    if (this.pending.size === 0) return;
    const batch = [...this.pending.values()];
    this.pending = new Map();

    this.flushing = (async () => {
      try {
        const values: unknown[] = [];
        const rows = batch.map((b, i) => {
          const o = i * 10;
          values.push(b.day, 'x', b.organizationId, b.category, b.method, b.endpoint, b.requests, b.errors, b.rateLimited, b.resources);
          return `($${o + 1}::date, $${o + 2}, $${o + 3}::uuid, $${o + 4}, $${o + 5}, $${o + 6}, $${o + 7}::int, $${o + 8}::int, $${o + 9}::int, $${o + 10}::int)`;
        });
        await this.dataSource.query(
          `INSERT INTO external_api_usage_daily
             (day, provider, organization_id, category, method, endpoint, request_count, error_count, rate_limited_count, resource_count)
           VALUES ${rows.join(', ')}
           ON CONFLICT (day, provider, organization_id, category, method, endpoint) DO UPDATE SET
             request_count = external_api_usage_daily.request_count + EXCLUDED.request_count,
             error_count = external_api_usage_daily.error_count + EXCLUDED.error_count,
             rate_limited_count = external_api_usage_daily.rate_limited_count + EXCLUDED.rate_limited_count,
             resource_count = external_api_usage_daily.resource_count + EXCLUDED.resource_count,
             updated_at = now()`,
          values,
        );
      } catch (error) {
        this.logger.warn(`Could not write ${batch.length} X usage bucket(s): ${getErrorMessage(error)}`);
      } finally {
        this.flushing = null;
      }
    })();
    return this.flushing;
  }
}
