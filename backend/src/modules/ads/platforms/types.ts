import { BadRequestException } from '@nestjs/common';
import { AxiosError } from 'axios';

/** Ad platforms other than Meta, which has its own provider. */
export const AD_PLATFORMS = ['google', 'tiktok', 'linkedin', 'pinterest', 'snapchat'] as const;
export type AdPlatform = (typeof AD_PLATFORMS)[number];
export type AnyAdPlatform = AdPlatform | 'meta';

export function isAdPlatform(value: unknown): value is AdPlatform {
  return typeof value === 'string' && (AD_PLATFORMS as readonly string[]).includes(value);
}

/** Tokens and whatever else a platform hands back at connection time. */
export interface AdTokens {
  accessToken: string;
  refreshToken?: string | null;
  expiresAt?: Date | null;
  /** Shown in the list of connections, e.g. the advertiser's name or email. */
  label?: string | null;
  metadata?: Record<string, any>;
}

/** What a provider is called with: a live token and the connection's metadata. */
export interface AdContext {
  accessToken: string;
  metadata: Record<string, any>;
}

export interface AdAccountRow {
  id: string;
  name: string;
  currency: string;
  active: boolean;
}

export interface AdCampaignRow {
  id: string;
  name: string;
  status: 'ACTIVE' | 'PAUSED' | string;
  objective?: string;
  dailyBudget?: number | null;
  spend: number;
  impressions: number;
  clicks: number;
  ctr: number | null;
  cpc: number | null;
  conversions?: number | null;
}

/** One campaign's state, as the spend limits need it. */
export interface AdCampaignState {
  id: string;
  name: string;
  status: 'ACTIVE' | 'PAUSED' | string;
  /** What it is set to spend per day, lifetime budgets spread over their days. */
  dailyBudget: number;
}

export type DateRange = 'today' | 'yesterday' | 'last_7d' | 'last_30d' | 'this_month' | 'last_month';

/**
 * A campaign, as one request across platforms. Each platform reads the parts it
 * uses and says clearly when something it needs is missing.
 */
export interface AdCampaignInput {
  accountId: string;
  name: string;
  /** traffic (clicks to a link) or awareness (reach). */
  objective: 'traffic' | 'awareness';
  dailyBudget: number;
  startTime?: string;
  endTime?: string;
  targeting: {
    /** ISO country codes. */
    countries?: string[];
    /** Platform location ids from search_ad_targeting, when finer than countries. */
    locationIds?: string[];
    ageMin?: number;
    ageMax?: number;
    gender?: 'all' | 'male' | 'female';
    /** Google search: what people type. */
    keywords?: string[];
  };
  creative: {
    link?: string;
    /** Google: 3–15 headlines (30 chars), 2–4 descriptions (90 chars). */
    headlines?: string[];
    descriptions?: string[];
    /** TikTok / LinkedIn / Snapchat ad text. */
    message?: string;
    videoUrl?: string;
    imageUrl?: string;
    callToAction?: string;
    /** Promote something already posted: a Pinterest pin id or a LinkedIn post URN. */
    existingPostId?: string;
    /** TikTok: the display name the ad runs under. */
    displayName?: string;
  };
}

export interface AdPlatformProvider {
  readonly platform: AdPlatform;
  readonly displayName: string;
  /** The app credentials this platform needs, as env names, for the missing-setup message. */
  readonly requiredEnv: string[];
  /** Whether this platform's campaigns can be built from Soocify yet. */
  readonly canCreate: boolean;

  isConfigured(): boolean;
  authorizeUrl(state: string, redirectUri: string): string;
  exchangeCode(code: string, redirectUri: string, query: Record<string, string>): Promise<AdTokens>;
  /** Null when the platform's tokens do not expire. */
  refresh(refreshToken: string): Promise<AdTokens | null>;

  listAccounts(ctx: AdContext): Promise<AdAccountRow[]>;
  listCampaigns(ctx: AdContext, accountId: string, range: DateRange): Promise<AdCampaignRow[]>;
  campaignState(ctx: AdContext, accountId: string, campaignId: string): Promise<AdCampaignState>;
  createCampaign(ctx: AdContext, input: AdCampaignInput, currency: string): Promise<{ campaignId: string; details?: Record<string, string> }>;
  setStatus(ctx: AdContext, accountId: string, campaignId: string, active: boolean): Promise<void>;
  setDailyBudget(ctx: AdContext, accountId: string, campaignId: string, amount: number, currency: string): Promise<void>;
  /** What everything running in this account is set to spend per day. */
  committedDaily(ctx: AdContext, accountId: string): Promise<number>;
  monthToDateSpend(ctx: AdContext, accountId: string): Promise<number>;
  searchLocations?(ctx: AdContext, accountId: string, query: string): Promise<Array<{ id: string; name: string; type?: string }>>;
}

/** A platform's error as something a person (or a model) can act on. */
export function platformError(error: unknown, platform: string, fallback: string): BadRequestException {
  const data: any = (error as AxiosError<any>)?.response?.data;
  const message =
    data?.error?.message ||
    data?.error?.details?.[0]?.errors?.[0]?.message ||
    data?.message ||
    data?.error_description ||
    (typeof data?.error === 'string' ? data.error : null) ||
    data?.request_status_message ||
    (error as Error)?.message ||
    fallback;
  return new BadRequestException(`${platform}: ${message}`);
}

/** Read a number of micros (millionths) as currency units. */
export const fromMicros = (value: unknown) => Number(value || 0) / 1_000_000;
export const toMicros = (value: number) => Math.round(value * 1_000_000);

/** Days left in the current month, today included (UTC). */
export function monthBounds(now = new Date()) {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  return { start, end: now };
}

export const isoDate = (date: Date) => date.toISOString().slice(0, 10);

/** A DateRange as a start and end date. */
export function rangeDates(range: DateRange, now = new Date()): { start: Date; end: Date } {
  const day = 86400000;
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  switch (range) {
    case 'today':
      return { start: today, end: today };
    case 'yesterday':
      return { start: new Date(today.getTime() - day), end: new Date(today.getTime() - day) };
    case 'last_7d':
      return { start: new Date(today.getTime() - 7 * day), end: new Date(today.getTime() - day) };
    case 'this_month':
      return { start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)), end: today };
    case 'last_month': {
      const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
      const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0));
      return { start, end };
    }
    case 'last_30d':
    default:
      return { start: new Date(today.getTime() - 30 * day), end: new Date(today.getTime() - day) };
  }
}
