'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { safeEmbedUrl, safeExternalUrl } from '@/utils/safeUrl';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  CardBody,
  IconButton,
  Input,
  Loading,
  Modal,
  Pagination,
  Select,
  TBody,
  TD,
  TH,
  THead,
  TR,
  Table,
  Tabs,
  Tooltip,
} from '@/components/ui';
import {
  Add as AddIcon,
  ChevronLeft as ChevronLeftIcon,
  ChevronRight as ChevronRightIcon,
  Refresh as RefreshIcon,
  Download as DownloadIcon,
  ThumbUpOutlined as ThumbUpIcon,
  ChatBubbleOutline as CommentIcon,
  Timeline as TimelineIcon,
  VisibilityOutlined as VisibilityIcon,
  ShareOutlined as ShareIcon,
  BookmarkBorder as BookmarkIcon,
  BarChart as BarChartIcon,
  InfoOutlined as InfoOutlinedIcon,
  OpenInNew as OpenInNewIcon,
  Verified as VerifiedIcon,
  TrendingUp as TrendingUpIcon,
  TrendingDown as TrendingDownIcon,
} from '@/components/icons';
import dynamic from 'next/dynamic';
import api from '@/services/api';

const MetricLineChart = dynamic(() => import('@/components/charts/MetricLineChart'), {
  ssr: false,
  loading: () => <div className="h-full animate-pulse rounded-lg bg-surface-muted" />,
});
import { usePlanLimits } from '@/hooks/usePlanLimits';
import {
  queryKeys,
  useAccountFollowers,
  useAccountPosts,
  useAnalytics,
  useContentCategories,
  useContentPlans,
  useInboxThreads,
  useMetricSupport,
  useSocialAccounts,
} from '@/hooks/useQueries';
import { ThreadPanel, type ThreadSummary } from '@/components/inbox/ThreadPanel';
import { PlatformIcon, getPlatformColor, getPlatformName } from '@/config/platforms';

interface Account {
  id: string;
  platform: string;
  accountName: string;
  profileImageUrl?: string;
  followerCount?: number;
  isActive?: boolean;
  metadata?: {
    username?: string;
    bioDescription?: string;
    biography?: string;
    isVerified?: boolean;
    profileDeepLink?: string;
    profileWebLink?: string;
    [key: string]: unknown;
  };
}

interface CategorySlot {
  id: string;
  /** 0 = Sunday … 6 = Saturday. */
  dayOfWeek: number;
  /** "HH:MM" in the organization's timezone. */
  timeOfDay: string;
  isActive: boolean;
}

interface ContentCategory {
  id: string;
  name: string;
  color?: string;
  isActive: boolean;
  slots?: CategorySlot[];
}

interface ContentPlan {
  id: string;
  title?: string;
  description?: string;
  plannedDate: string;
  endDate?: string;
  platforms: string[];
  isFulfilled: boolean;
  frequency: string;
  frequencyDetails?: { daysOfWeek?: number[]; datesOfMonth?: number[] };
}

interface PostPlatformRow {
  id: string;
  socialAccountId?: string;
  platform?: string;
  analytics?: Record<string, number>;
  publishedAt?: string;
  publishedUrl?: string | null;
}

interface PostRow {
  id: string;
  title?: string;
  content?: string;
  status?: string;
  contentType?: string;
  publishedAt?: string;
  createdAt?: string;
  scheduledFor?: string;
  schedules?: Array<{ scheduledFor?: string; nextRunAt?: string }>;
  mediaUrls?: string[];
  /** The post's address on the platform, stored at import. */
  linkUrl?: string;
  metadata?: { embedUrl?: string; thumbnailUrl?: string; [key: string]: unknown };
  analytics?: Record<string, number>;
  platforms?: PostPlatformRow[];
}

/**
 * The windows the insights can be read over.
 *
 * `days` is what the plan's analytics retention is checked against — a window
 * reaching further back than the plan keeps is shown disabled rather than
 * removed, so it is clear what an upgrade would buy. 31 for month-to-date is the
 * worst case, on the last day of a long month.
 */
const PERIODS = [
  { key: '7', label: '7 days', days: 7 },
  { key: '30', label: '30 days', days: 30 },
  { key: 'mtd', label: 'Month to date', days: 31 },
  { key: '90', label: '90 days', days: 90 },
  { key: 'custom', label: 'Custom', days: -1 },
];

/**
 * Whether the plan's retention covers a window. -1 retention covers everything.
 *
 * A custom range is always offered. It has no fixed depth, and the server clamps
 * whatever dates are picked to the plan's window anyway — so refusing it outright
 * stopped a customer on a year of retention from choosing any range inside that
 * year, which is the opposite of what the limit is for.
 */
function periodAllowed(entry: { key: string; days: number }, analyticsDays: number): boolean {
  if (analyticsDays === -1) return true;
  if (entry.key === 'custom') return true;
  if (entry.days === -1) return false;
  return entry.days <= analyticsDays;
}

/**
 * The window a period names, and the window immediately before it.
 *
 * Every figure on the insights tab is read against the previous period, so the two
 * ranges are derived together — otherwise "compared to" and the numbers it compares
 * can drift apart.
 */
function resolveRange(
  period: string,
  custom: { from: string; to: string },
): { start: Date; end: Date; previousStart: Date; previousEnd: Date } {
  const parsedTo = period === 'custom' && custom.to ? new Date(`${custom.to}T23:59:59`) : null;
  // "Now" rounded up to the next 10 minutes. Exact to the millisecond, every visit
  // made a new analytics cache key, so coming back to a channel always re-ran both
  // (slow) analytics requests. A window ending a few minutes ahead counts the same.
  const step = 10 * 60 * 1000;
  const end =
    parsedTo && !Number.isNaN(parsedTo.getTime())
      ? parsedTo
      : new Date(Math.ceil(Date.now() / step) * step);

  let start: Date;
  if (period === 'mtd') {
    start = new Date(end.getFullYear(), end.getMonth(), 1);
  } else if (period === 'custom') {
    const parsedFrom = custom.from ? new Date(`${custom.from}T00:00:00`) : null;
    start =
      parsedFrom && !Number.isNaN(parsedFrom.getTime())
        ? parsedFrom
        : new Date(end.getTime() - 30 * 86400000);
  } else {
    const days = Number(period);
    start = new Date(end.getTime() - (Number.isFinite(days) && days > 0 ? days : 30) * 86400000);
  }

  if (start.getTime() > end.getTime()) {
    start = new Date(end.getFullYear(), end.getMonth(), end.getDate(), 0, 0, 0);
  }

  // The previous window is the same length, ending where this one begins.
  const span = end.getTime() - start.getTime();
  const previousEnd = new Date(start.getTime() - 1);
  const previousStart = new Date(previousEnd.getTime() - span);

  return { start, end, previousStart, previousEnd };
}

function toDateInputValue(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** "Aug 12 – Sep 10, 2026" */
function rangeLabel(start: Date, end: Date): string {
  const sameYear = start.getFullYear() === end.getFullYear();
  const from = start.toLocaleDateString([], {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
  const to = end.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
  return `${from} – ${to}`;
}

/**
 * Insights first: opening a channel is usually to ask how it is doing, not to read
 * its queue. The queue is what you go to when you already know.
 */
const VIEWS = [
  { key: 'insights', label: 'Insights' },
  { key: 'publish', label: 'Queue' },
  { key: 'calendar', label: 'Calendar' },
  { key: 'published', label: 'Published' },
  { key: 'inbox', label: 'Inbox' },
];

/** Every hour of the day, the rows of the day and week grids. */
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const HOUR_HEIGHT = 64;

/** "8 AM", "12 PM" — the gutter labels. */
function hourLabel(hour: number): string {
  if (hour === 0) return '12 AM';
  if (hour === 12) return '12 PM';
  return hour < 12 ? `${hour} AM` : `${hour - 12} PM`;
}

/** Midnight on the Sunday of this date's week. */
function startOfWeek(date: Date): Date {
  const start = new Date(date);
  start.setDate(start.getDate() - start.getDay());
  start.setHours(0, 0, 0, 0);
  return start;
}

/** Whether a plan lands on a given day.
 *
 * The same recurrence rules the calendar uses: a plan is one row that can land on
 * many days, so its `plannedDate` is when it started, not when it next happens.
 */
function planFallsOn(plan: ContentPlan, date: Date): boolean {
  const start = new Date(plan.plannedDate);
  start.setHours(0, 0, 0, 0);

  const day = new Date(date);
  day.setHours(0, 0, 0, 0);

  if (day < start) return false;

  if (plan.endDate) {
    const end = new Date(plan.endDate);
    end.setHours(23, 59, 59, 999);
    if (day > end) return false;
  }

  switch (plan.frequency) {
    case 'once':
      return start.getTime() === day.getTime();
    case 'daily':
      return true;
    case 'weekly':
      return (plan.frequencyDetails?.daysOfWeek || []).includes(day.getDay());
    case 'monthly':
      return (plan.frequencyDetails?.datesOfMonth || []).includes(day.getDate());
    default:
      return false;
  }
}

/** The plan's own time of day, applied to the day it lands on. */
function planAt(plan: ContentPlan, date: Date): Date {
  const planned = new Date(plan.plannedDate);
  const when = new Date(date);
  when.setHours(planned.getHours(), planned.getMinutes(), 0, 0);
  return when;
}

/**
 * The kinds of post a channel carries.
 *
 * Derived from what the account actually has rather than listed statically — a
 * Facebook page has no Reels, and offering the filter anyway makes the list look
 * broken when it empties.
 */
const CONTENT_TYPES = ['text', 'image', 'video', 'carousel', 'story', 'reel'];

const TYPE_LABELS: Record<string, string> = {
  text: 'Text',
  image: 'Image',
  video: 'Video',
  carousel: 'Carousel',
  story: 'Story',
  reel: 'Reel',
};

/** Videos have no thumbnail of their own here, so they get a tile rather than a broken image. */
function isVideoUrl(url?: string): boolean {
  return !!url && /\.(mp4|mov|m4v|webm|avi|mkv)(\?|$)/i.test(url);
}

/**
 * The numbers for this channel, not for the post as a whole.
 *
 * A post can go out on several accounts, and the platform reports against each one
 * separately — `post.analytics` is the sum across all of them, which on a channel
 * page is the wrong figure, and is often absent entirely. The per-account row is
 * the true one; the total is only a fallback.
 */
function analyticsFor(post: PostRow, accountId: string): Record<string, number> {
  const row = (post.platforms || []).find((entry) => entry.socialAccountId === accountId);
  return row?.analytics || post.analytics || {};
}

const PLATFORM_URL_HOSTS: Record<string, string[]> = {
  youtube: ['youtube.com', 'youtu.be'],
  threads: ['threads.net', 'threads.com'],
  instagram: ['instagram.com', 'instagr.am'],
  facebook: ['facebook.com', 'fb.watch', 'fb.com'],
  twitter: ['x.com', 'twitter.com'],
  tiktok: ['tiktok.com'],
  linkedin: ['linkedin.com'],
  pinterest: ['pinterest.'],
  bluesky: ['bsky.app'],
  google_business: ['google.com', 'g.page'],
};

function urlMatchesPlatform(url: string, platform?: string): boolean {
  const safe = safeExternalUrl(url);
  if (!safe) return false;
  if (!platform) return true;
  const hosts = PLATFORM_URL_HOSTS[platform.toLowerCase()];
  if (!hosts) return true;
  try {
    const hostname = new URL(safe).hostname.toLowerCase();
    return hosts.some((host) => {
      const normalized = host.replace(/\.$/, '');
      return hostname === normalized || hostname.endsWith(`.${normalized}`) || hostname.startsWith(`${normalized}.`);
    });
  } catch {
    return false;
  }
}

/**
 * The post's URL on *this* channel, not whichever platform happened to write to
 * the shared `post.linkUrl` last.
 */
function postUrlFor(post: PostRow, accountId: string, platform?: string): string | undefined {
  const row = (post.platforms || []).find((entry) => entry.socialAccountId === accountId);
  if (row?.publishedUrl) return row.publishedUrl;
  if (post.linkUrl && urlMatchesPlatform(post.linkUrl, platform)) return post.linkUrl;
  return undefined;
}

/** The day a post belongs on, whether it is scheduled, queued or already out. */
function dateOf(post: PostRow): Date | null {
  const raw =
    post.publishedAt ||
    post.scheduledFor ||
    post.schedules?.[0]?.scheduledFor ||
    post.schedules?.[0]?.nextRunAt;
  if (!raw) return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** "1.2K", "17.2K" — counts in a stat tile are read, not audited. */
function compact(value: number): string {
  if (!Number.isFinite(value)) return '0';
  if (Math.abs(value) >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (Math.abs(value) >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return String(Math.round(value));
}

function whenOf(post: PostRow): string {
  const raw =
    post.publishedAt ||
    post.scheduledFor ||
    post.schedules?.[0]?.scheduledFor ||
    post.schedules?.[0]?.nextRunAt ||
    post.createdAt;
  return raw ? new Date(raw).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '';
}

/** A planned slot on the grid: an intention, drawn as one. */
function PlanChip({
  plan,
  when,
  filled,
  onCompose,
}: {
  plan: ContentPlan;
  when: Date;
  /** Whether a post is already queued for this slot. */
  filled: boolean;
  onCompose: () => void;
}) {
  return (
    <div
      onClick={(event) => {
        event.stopPropagation();
        if (!filled) onCompose();
      }}
      title={
        filled
          ? `${plan.title || 'Planned'} — already filled`
          : `${plan.title || 'Planned'} — empty, click to write one`
      }
      className={`mt-1 rounded border border-dashed border-warning px-1.5 py-1 ${
        filled ? 'cursor-default opacity-55' : 'cursor-pointer hover:bg-surface-muted'
      }`}
    >
      <div className="flex items-center gap-1">
        <span className="text-xs text-text-muted">
          {when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
        </span>
        {!filled && <span className="text-xs font-bold text-brand">+</span>}
      </div>
      <span className="block truncate text-xs font-semibold text-text">
        {plan.title || 'Planned'}
      </span>
    </div>
  );
}

/**
 * A category's recurring slot.
 *
 * Distinct from a plan on purpose: a plan is a date somebody chose, a category slot
 * is a standing rhythm that will keep coming round.
 */
function CategoryChip({
  entry,
  filled,
  onCompose,
}: {
  entry: { category: ContentCategory; slot: CategorySlot; when: Date };
  /** Whether something is already queued to go out in this slot. */
  filled: boolean;
  onCompose: () => void;
}) {
  return (
    <div
      onClick={(event) => {
        event.stopPropagation();
        if (!filled) onCompose();
      }}
      title={
        filled
          ? `${entry.category.name} — already filled`
          : `${entry.category.name} — empty, click to write one`
      }
      // An empty slot is the one worth acting on, so it is the one that looks
      // clickable; a filled one is just a note that the slot is handled.
      className={`mt-1 rounded border border-dashed px-1.5 py-1 ${
        filled ? 'cursor-default opacity-55' : 'cursor-pointer hover:bg-surface-muted'
      }`}
      // The category's own colour, which is data.
      style={{ borderColor: entry.category.color || undefined }}
    >
      <div className="flex items-center gap-1">
        <span className="text-xs text-text-muted">
          {entry.when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
        </span>
        {!filled && <span className="text-xs font-bold text-brand">+</span>}
      </div>
      <span className="block truncate text-xs font-semibold text-text">
        {entry.category.name}
      </span>
    </div>
  );
}

/**
 * One connected account, on its own page.
 *
 * The sidebar opens a channel here rather than filtering a shared page: "the calendar,
 * but only Facebook" answers a different question from "how is this channel doing",
 * and the second is what someone clicking their own account is asking.
 */
/** Metric keys in the words the tiles use, for the summary note. */
const METRIC_NAMES: Record<string, string> = {
  impressions: 'impressions',
  reach: 'reach',
  engagement: 'engagement',
  engagementRate: 'engagement rate',
  likes: 'likes',
  comments: 'comments',
  shares: 'shares',
  saves: 'saves',
  clicks: 'clicks',
  videoViews: 'video views',
};

export default function AccountPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const accountId = params?.id as string;

  const [view, setView] = useState(searchParams?.get('view') || 'insights');
  /** The conversation shown beside the list. Null when the panel is closed. */
  const [openThread, setOpenThread] = useState<ThreadSummary | null>(null);
  /** The post being read in the dialog. Reading is not editing, so it opens here. */
  const [openPost, setOpenPost] = useState<PostRow | null>(null);
  const [period, setPeriod] = useState('30');
  const [appliedPeriod, setAppliedPeriod] = useState('30');
  const { limits: planLimits, isLoading: planLimitsLoading } = usePlanLimits();
  const analyticsDays = planLimits.analyticsDays ?? -1;

  useEffect(() => {
    // Keep the selection legal once the plan resolves: the default is 30 days, and
    // on a 7-day plan that window is not the customer's to read.
    const current = PERIODS.find((entry) => entry.key === period);
    if (current && !periodAllowed(current, analyticsDays)) {
      const widest = [...PERIODS]
        .filter((entry) => entry.key !== 'custom' && periodAllowed(entry, analyticsDays))
        .sort((a, b) => b.days - a.days)[0];
      if (widest) {
        setPeriod(widest.key);
        setAppliedPeriod(widest.key);
      }
    }
  }, [analyticsDays, period]);
  const [customRange, setCustomRange] = useState({ from: '', to: '' });
  const [appliedCustomRange, setAppliedCustomRange] = useState({ from: '', to: '' });
  const currentPeriodEntry = PERIODS.find((entry) => entry.key === appliedPeriod);
  const periodReady =
    !planLimitsLoading &&
    (!currentPeriodEntry || periodAllowed(currentPeriodEntry, analyticsDays));
  /** Which window the per-post table is showing. */
  const [postPeriod, setPostPeriod] = useState<'current' | 'previous'>('current');
  /** Narrows every list on the page to one kind of post. Empty means all of them. */
  const [typeFilter, setTypeFilter] = useState('');
  /** Which pair of series the Metrics section is drawing. */
  const [metricView, setMetricView] = useState<'posts' | 'impact' | 'audience' | 'visibility'>('audience');
  /** This period, the one before, or both laid over each other. */
  const [seriesMode, setSeriesMode] = useState<'current' | 'comparison' | 'both'>('current');
  /** Performance-per-post table: page, and which column it is ranked by. */
  const [postPage, setPostPage] = useState(0);
  const [postSort, setPostSort] = useState<'reach' | 'likes' | 'comments' | 'rate'>('reach');
  const [syncing, setSyncing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  const insightsRange = useMemo(
    () => resolveRange(appliedPeriod, appliedCustomRange),
    [appliedPeriod, appliedCustomRange],
  );
  const followerDays = useMemo(
    () =>
      Math.max(1, Math.ceil((insightsRange.end.getTime() - insightsRange.start.getTime()) / 86400000)),
    [insightsRange],
  );

  const {
    data: accountsList = [],
    isLoading: accountsLoading,
    isError: accountsError,
    refetch: refetchAccounts,
  } = useSocialAccounts();
  const account = useMemo(
    () => (accountsList as Account[]).find((row) => row.id === accountId) ?? null,
    [accountsList, accountId],
  );

  const {
    data: scheduledPosts = [],
    isLoading: scheduledLoading,
    refetch: refetchScheduled,
  } = useAccountPosts(accountId, 'scheduled');
  const {
    data: draftPosts = [],
    isLoading: draftsLoading,
    refetch: refetchDrafts,
  } = useAccountPosts(accountId, 'draft');
  const {
    data: published = [],
    isLoading: publishedLoading,
    refetch: refetchPublished,
  } = useAccountPosts(accountId, 'published');
  const queue = useMemo(() => [...scheduledPosts, ...draftPosts], [scheduledPosts, draftPosts]);

  const {
    data: analytics = null,
    isLoading: analyticsLoading,
    refetch: refetchAnalytics,
  } = useAnalytics(
    {
      socialAccountId: accountId,
      startDate: insightsRange.start.toISOString(),
      endDate: insightsRange.end.toISOString(),
    },
    { enabled: !!accountId && periodReady },
  );
  const {
    data: previousAnalytics = null,
    isLoading: previousAnalyticsLoading,
    refetch: refetchPreviousAnalytics,
  } = useAnalytics(
    {
      socialAccountId: accountId,
      startDate: insightsRange.previousStart.toISOString(),
      endDate: insightsRange.previousEnd.toISOString(),
    },
    { enabled: !!accountId && periodReady },
  );

  const { data: plans = [], isLoading: plansLoading } = useContentPlans(
    {},
    { enabled: view === 'publish' || view === 'calendar' },
  );
  const { data: categories = [], isLoading: categoriesLoading } = useContentCategories({
    enabled: view === 'calendar',
  });
  const { data: followers = null, refetch: refetchFollowers } = useAccountFollowers(
    accountId,
    followerDays,
    view === 'insights' && periodReady,
  );
  const { data: allThreads = [], refetch: refetchThreads } = useInboxThreads(
    50,
    view === 'inbox',
  );
  const threads = useMemo(
    () => allThreads.filter((thread: any) => thread.account?.id === accountId),
    [allThreads, accountId],
  );

  const loading =
    accountsLoading ||
    scheduledLoading ||
    draftsLoading ||
    publishedLoading ||
    (periodReady && (analyticsLoading || previousAnalyticsLoading)) ||
    ((view === 'publish' || view === 'calendar') && plansLoading) ||
    (view === 'calendar' && categoriesLoading);
  const error =
    syncError ??
    (!accountsLoading && (accountsError || !account) ? 'Could not load this channel' : null);
  const setError = setSyncError;

  const summary = analytics?.summary || {};

  /**
   * Planned slots this channel is committed to, over the next two months.
   *
   * A plan names platforms rather than accounts, so this is everything planned for
   * the platform this account publishes on — the closest a plan can be tied to one
   * channel without inventing a link that does not exist.
   */
  const upcomingPlans = useMemo(() => {
    if (!account?.platform) return [] as Array<{ plan: ContentPlan; when: Date }>;

    const relevant = plans.filter(
      (plan) => !plan.isFulfilled && (plan.platforms || []).includes(account.platform),
    );
    if (!relevant.length) return [];

    const slots: Array<{ plan: ContentPlan; when: Date }> = [];
    const cursor = new Date();
    cursor.setHours(0, 0, 0, 0);

    for (let offset = 0; offset < 60; offset += 1) {
      const day = new Date(cursor);
      day.setDate(cursor.getDate() + offset);

      for (const plan of relevant) {
        if (!planFallsOn(plan, day)) continue;
        const when = planAt(plan, day);
        if (when < new Date()) continue;
        slots.push({ plan, when });
      }
    }

    return slots.sort((a, b) => a.when.getTime() - b.when.getTime());
  }, [plans, account?.platform]);

  /**
   * Growth over the window: this half of the published posts against the previous half.
   *
   * Compared like for like — the same measure, the same number of posts — rather than
   * against a follower count the platforms report inconsistently.
   */
  const growth = useMemo(() => {
    const withReach = published
      .map((post) => ({
        post,
        at: dateOf(post) || (post.createdAt ? new Date(post.createdAt) : null),
      }))
      .filter((entry) => entry.at)
      .sort((a, b) => a.at!.getTime() - b.at!.getTime())
      .map((entry) => entry.post);

    if (withReach.length < 4) return null;

    const half = Math.floor(withReach.length / 2);
    const sum = (rows: PostRow[]) =>
      rows.reduce((total, post) => total + Number(post.analytics?.reach || post.analytics?.impressions || 0), 0);

    const earlier = sum(withReach.slice(0, half));
    const later = sum(withReach.slice(half));
    if (earlier <= 0) return null;

    return Math.round(((later - earlier) / earlier) * 100);
  }, [published]);

  /**
   * This channel's month, built from its own posts.
   *
   * Deliberately not the shared Content Calendar with a filter on it: that grid mixes
   * content plans and every account, and the question here is only "what does this
   * channel have coming up, and what has it already put out".
   */
  const [month, setMonth] = useState(() => new Date());
  /** Only the types this channel actually has posts in. */
  const availableTypes = useMemo(() => {
    const present = new Set(
      [...queue, ...published].map((post) => post.contentType).filter(Boolean) as string[],
    );
    return CONTENT_TYPES.filter((type) => present.has(type));
  }, [queue, published]);

  const matchesType = useCallback(
    (post: PostRow) => !typeFilter || post.contentType === typeFilter,
    [typeFilter],
  );

  const visibleQueue = useMemo(() => queue.filter(matchesType), [queue, matchesType]);
  const visiblePublished = useMemo(() => published.filter(matchesType), [published, matchesType]);

  /** Day, week or month — the same choice the main calendar offers. */
  const [calView, setCalView] = useState<'day' | 'week' | 'month'>('month');

  const monthGrid = useMemo(() => {
    const first = new Date(month.getFullYear(), month.getMonth(), 1);
    const daysInMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
    const byDay = new Map<number, PostRow[]>();

    for (const post of [...visibleQueue, ...visiblePublished]) {
      const date = dateOf(post);
      if (!date) continue;
      if (date.getMonth() !== month.getMonth() || date.getFullYear() !== month.getFullYear()) continue;
      const day = date.getDate();
      byDay.set(day, [...(byDay.get(day) || []), post]);
    }

    // Planned slots land on the grid too, drawn differently: they are an intention,
    // not something that will publish on its own.
    const plansByDay = new Map<number, Array<{ plan: ContentPlan; when: Date }>>();
    const relevant = account?.platform
      ? plans.filter((plan) => !plan.isFulfilled && (plan.platforms || []).includes(account.platform))
      : [];

    for (let day = 1; day <= daysInMonth; day += 1) {
      const date = new Date(month.getFullYear(), month.getMonth(), day);
      const slots = relevant
        .filter((plan) => planFallsOn(plan, date))
        .map((plan) => ({ plan, when: planAt(plan, date) }));
      if (slots.length) plansByDay.set(day, slots);
    }

    return { leading: first.getDay(), daysInMonth, byDay, plansByDay };
  }, [month, visibleQueue, visiblePublished, plans, account?.platform]);

  /**
   * Pull this channel's posts and their numbers from the platform now.
   *
   * The scheduled sweep is what keeps this current; the button is for when someone
   * is looking at the page and wants to know it is up to date. The window it asks
   * for follows the period being read.
   */
  const handleSync = async () => {
    setSyncing(true);
    setNotice(null);
    try {
      // Sync back to the start of the active period (7d / 30d / MTD / 90d / Custom),
      // bounded by the plan's analytics retention window when finite.
      const spanDays = Math.ceil((Date.now() - insightsRange.start.getTime()) / 86400000);
      const maxDays = analyticsDays !== -1 ? Math.max(analyticsDays, 1) : 3650;
      const days = Math.min(Math.max(spanDays, 1), maxDays);
      // Capture today's audience figures too. Followers are only recorded once a
      // day by the nightly job, so without this a channel connected today has one
      // point and the growth chart has nothing to draw.
      await api.captureAccountSnapshot(accountId).catch(() => undefined);

      const response = await api.syncPlatformPosts(accountId, { days });
      const synced =
        response.data?.postsFound ??
        response.data?.postsImported ??
        response.data?.synced ??
        response.data?.count;
      const creditsUsed = Number(response.data?.creditsUsed || 0);
      const baseNotice =
        synced != null ? `Synced ${synced} post${synced === 1 ? '' : 's'}` : 'Sync complete';
      setNotice(
        creditsUsed > 0
          ? `${baseNotice} (${creditsUsed} credit${creditsUsed === 1 ? '' : 's'} used)`
          : baseNotice,
      );
      if (creditsUsed > 0) {
        queryClient.invalidateQueries(queryKeys.credits);
      }

      queryClient.invalidateQueries(queryKeys.socialAccounts);
      await Promise.all([
        refetchAccounts(),
        refetchFollowers(),
        refetchScheduled(),
        refetchDrafts(),
        refetchPublished(),
        refetchAnalytics(),
        refetchPreviousAnalytics(),
      ]);
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Could not sync this channel');
    } finally {
      setSyncing(false);
    }
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      const response = await api.exportAnalyticsCsv({
        socialAccountId: accountId,
        startDate: insightsRange.start.toISOString(),
        endDate: insightsRange.end.toISOString(),
      });
      const url = window.URL.createObjectURL(new Blob([response.data], { type: 'text/csv' }));
      const link = document.createElement('a');
      link.href = url;
      const slug = (account?.platform || 'channel').toLowerCase();
      link.download = `soocify-${slug}-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Could not export this channel');
    } finally {
      setExporting(false);
    }
  };

  /**
   * Which metrics this platform does not report at all, and why.
   *
   * Fetched rather than hard-coded here: the answer depends on what the backend
   * adapters can actually populate, and a second copy in the frontend would be wrong
   * the first time one of them changed.
   */
  const { data: metricSupportTable = {} } = useMetricSupport(!!account?.platform);
  const unreported = useMemo<Record<string, string>>(
    () => (account?.platform ? metricSupportTable[account.platform as string] || {} : {}),
    [metricSupportTable, account?.platform],
  );

  /**
   * The summary tiles, each with its change against the previous window.
   *
   * A tile whose earlier value is zero reports "no earlier data" rather than a
   * percentage — dividing by nothing produces a number that looks meaningful and
   * is not.
   */
  const summaryTiles = useMemo(() => {
    const current = analytics?.summary || {};
    const previous = previousAnalytics?.summary || {};

    const change = (now: number, before: number): number | null => {
      if (!before) return null;
      return Math.round(((now - before) / before) * 100);
    };

    // A rate needs a denominator. Where the platform reports neither reach nor
    // impressions — Facebook retired both for organic Page posts — there is no
    // honest percentage to show, and 0.00% beside 1.6K engagement is a lie.
    const engagementRate = (data: any): number | null => {
      const reach = Number(data.reach || data.impressions || 0);
      if (reach <= 0) return null;
      return (Number(data.engagement || 0) / reach) * 100;
    };

    const tiles = [
      {
        label: 'Followers',
        now: Number(account?.followerCount || 0),
        before: 0,
        format: compact,
        hint: 'The account’s follower count as of the last sync.',
      },
      {
        label: 'Posts',
        now: Number(analytics?.totalPosts || 0),
        before: Number(previousAnalytics?.totalPosts || 0),
        format: compact,
        hint: 'Posts published on this channel in the window.',
      },
      {
        label: 'Impressions',
        metric: 'impressions',
        now: Number(current.impressions || 0),
        before: Number(previous.impressions || 0),
        format: compact,
        hint: 'How many times the posts were shown, including repeat views.',
      },
      {
        label: 'Reach',
        metric: 'reach',
        now: Number(current.reach || 0),
        before: Number(previous.reach || 0),
        format: compact,
        hint: 'How many distinct accounts saw the posts.',
      },
      {
        label: 'Engagement',
        metric: 'engagement',
        now: Number(current.engagement || 0),
        before: Number(previous.engagement || 0),
        format: compact,
        hint: 'Every interaction: likes, comments, shares and saves.',
      },
      {
        label: 'Eng. rate',
        metric: 'engagementRate',
        now: engagementRate(current),
        before: engagementRate(previous),
        format: (value: number | null) => (value == null ? '—' : `${value.toFixed(2)}%`),
        hint: 'Engagement divided by reach. Shown as — where the platform does not report reach.',
      },
      {
        label: 'Likes',
        metric: 'likes',
        now: Number(current.likes || 0),
        before: Number(previous.likes || 0),
        format: compact,
        hint: 'Likes or reactions, depending on the platform.',
      },
      {
        label: 'Comments',
        metric: 'comments',
        now: Number(current.comments || 0),
        before: Number(previous.comments || 0),
        format: compact,
        hint: 'Comments left on the posts.',
      },
      {
        label: 'Shares',
        metric: 'shares',
        now: Number(current.shares || 0),
        before: Number(previous.shares || 0),
        format: compact,
        hint: 'Times a post was shared or reposted.',
      },
      {
        label: 'Saves',
        metric: 'saves',
        now: Number(current.saves || 0),
        before: Number(previous.saves || 0),
        format: compact,
        hint: 'Times a post was saved. Not every platform reports this.',
      },
      {
        label: 'Clicks',
        metric: 'clicks',
        now: Number(current.clicks || 0),
        before: Number(previous.clicks || 0),
        format: compact,
        hint: 'Clicks on links or on the post itself.',
      },
      {
        label: 'Video views',
        metric: 'videoViews',
        now: Number(current.videoViews || 0),
        before: Number(previous.videoViews || 0),
        format: compact,
        hint: 'Views on video posts, as the platform counts them.',
      },
    ];

    return tiles.map((tile) => {
      // A metric the platform never measures is not zero. Showing 0 says the post
      // reached nobody; the truth is that nobody counted, and the two deserve
      // different marks on screen.
      const missing = (tile as any).metric ? unreported[(tile as any).metric] : undefined;

      if (missing) {
        return {
          label: tile.label,
          value: '—',
          change: null,
          hint: missing,
          unreported: true,
        };
      }

      return {
        label: tile.label,
        value: (tile.format as (value: any) => string)(tile.now),
        change:
          tile.now == null || tile.before == null
            ? null
            : change(Number(tile.now), Number(tile.before)),
        hint: tile.hint,
        unreported: false,
      };
    });
  }, [analytics, previousAnalytics, account?.followerCount, unreported]);

  /**
   * Published posts grouped by the day they went out, newest first.
   *
   * A date on every card repeats itself; a heading per day is how a feed is read.
   */
  const publishedByDay = useMemo(() => {
    const groups = new Map<string, { key: string; heading: string; subheading: string; posts: PostRow[] }>();

    const sorted = [...visiblePublished].sort((a, b) => {
      const at = dateOf(a) || (a.createdAt ? new Date(a.createdAt) : new Date(0));
      const bt = dateOf(b) || (b.createdAt ? new Date(b.createdAt) : new Date(0));
      return bt.getTime() - at.getTime();
    });

    const today = new Date().toDateString();
    const yesterday = new Date(Date.now() - 86400000).toDateString();

    for (const post of sorted) {
      const at = dateOf(post) || (post.createdAt ? new Date(post.createdAt) : null);
      if (!at) continue;

      const key = at.toDateString();
      if (!groups.has(key)) {
        const heading =
          key === today ? 'Today' : key === yesterday ? 'Yesterday' : at.toLocaleDateString([], { weekday: 'long' });
        groups.set(key, {
          key,
          heading,
          subheading: at.toLocaleDateString([], { month: 'long', day: 'numeric' }),
          posts: [],
        });
      }
      groups.get(key)!.posts.push(post);
    }

    return [...groups.values()];
  }, [visiblePublished]);

  /** Published posts inside whichever window the table is showing. */
  const postsInWindow = useMemo(() => {
    const from =
      postPeriod === 'current' ? insightsRange.start : insightsRange.previousStart;
    const to = postPeriod === 'current' ? insightsRange.end : insightsRange.previousEnd;

    return visiblePublished
      .filter((post) => {
        // Imported posts often carry only createdAt — filtering on publishedAt alone
        // hid every one of them and read as "nothing was published".
        const at = dateOf(post) || (post.createdAt ? new Date(post.createdAt) : null);
        return !!at && at >= from && at <= to;
      })
      .sort((a, b) => {
        const rank = (post: PostRow) => {
          const metrics = analyticsFor(post, accountId);
          const reach = Number(metrics.reach || metrics.impressions || 0);

          if (postSort === 'likes') return Number(metrics.likes || 0);
          if (postSort === 'comments') return Number(metrics.comments || 0);
          // A rate needs a denominator; without one the post sorts last rather than
          // to the top on a fabricated 0.
          if (postSort === 'rate') return reach > 0 ? Number(metrics.engagement || 0) / reach : -1;
          return reach;
        };

        const primary = rank(b) - rank(a);
        if (primary !== 0) return primary;

        // Break ties (e.g. Facebook where reach is 0) by engagement/likes/comments
        // so posts with activity appear first instead of 0-activity posts.
        const activity = (post: PostRow) => {
          const m = analyticsFor(post, accountId);
          return (
            Number(m.engagement || 0) +
            Number(m.likes || 0) +
            Number(m.comments || 0) +
            Number(m.shares || 0)
          );
        };
        return activity(b) - activity(a);
      });
  }, [visiblePublished, postPeriod, insightsRange, accountId, postSort]);

  const POSTS_PER_PAGE = 10;
  const postPageCount = Math.max(1, Math.ceil(postsInWindow.length / POSTS_PER_PAGE));
  const pagedPosts = useMemo(
    () => postsInWindow.slice(postPage * POSTS_PER_PAGE, (postPage + 1) * POSTS_PER_PAGE),
    [postsInWindow, postPage],
  );

  // A filter or a period change can leave the reader on a page that no longer exists.
  useEffect(() => {
    setPostPage(0);
  }, [typeFilter, postPeriod, period, postSort]);

  /**
   * The Metrics chart: two measures over the window, and the window before it.
   *
   * Deliberately two stacked panels rather than one chart with two y-axes. A dual
   * axis lets any two series be made to look correlated by choosing the scales, and
   * the shapes are what is being read here — so they share an x-axis and keep their
   * own.
   */
  const metricSeries = useMemo(() => {
    const pairs: Record<string, { keys: Array<'posts' | 'followers' | 'views' | 'likes'>; labels: string[] }> = {
      posts: { keys: ['posts', 'likes'], labels: ['Posts', 'Likes'] },
      impact: { keys: ['posts', 'followers'], labels: ['Posts', 'Followers'] },
      audience: { keys: ['followers', 'likes'], labels: ['Followers', 'Likes'] },
      visibility: { keys: ['views', 'followers'], labels: ['Views', 'Followers'] },
    };

    const chosen = pairs[metricView];
    if (!followers) return { chosen, data: [] as any[] };

    const length = Math.max(followers.current.length, followers.previous.length);
    const data = Array.from({ length }, (_, index) => {
      const now = followers.current[index];
      const before = followers.previous[index];

      return {
        label: now
          ? new Date(now.date).toLocaleDateString([], { month: 'short', day: 'numeric' })
          : `Day ${index + 1}`,
        comparisonLabel: before
          ? new Date(before.date).toLocaleDateString([], { month: 'short', day: 'numeric' })
          : '',
        aCurrent: now?.[chosen.keys[0]] ?? null,
        aPrevious: before?.[chosen.keys[0]] ?? null,
        bCurrent: now?.[chosen.keys[1]] ?? null,
        bPrevious: before?.[chosen.keys[1]] ?? null,
      };
    });

    return { chosen, data };
  }, [followers, metricView]);

  /** The one sentence worth saying about the series on screen. */
  const metricHeadline = useMemo(() => {
    const points = metricSeries.data.filter((point) => point.aCurrent != null);
    if (points.length < 2) return null;

    const peak = points.reduce((best, point) =>
      Number(point.aCurrent) > Number(best.aCurrent) ? point : best,
    );
    const first = Number(points[0].aCurrent);
    const last = Number(points[points.length - 1].aCurrent);

    if (first === last) {
      return `${metricSeries.chosen.labels[0]} did not move over this period.`;
    }

    const direction = last > first ? 'rose' : 'fell';
    return `${metricSeries.chosen.labels[0]} ${direction} from ${compact(first)} to ${compact(last)}, peaking at ${compact(Number(peak.aCurrent))} on ${peak.label}.`;
  }, [metricSeries]);

  /**
   * The two windows laid over one another, indexed by day rather than by date.
   *
   * Day 1 of this period sits above day 1 of the last one; plotting real dates would
   * put them side by side, which compares nothing.
   */
  const followerChartData = useMemo(() => {
    if (!followers) return [] as Array<{ label: string; current?: number; previous?: number }>;

    const length = Math.max(followers.current.length, followers.previous.length);
    return Array.from({ length }, (_, index) => ({
      label: followers.current[index]
        ? new Date(followers.current[index].date).toLocaleDateString([], {
            month: 'short',
            day: 'numeric',
          })
        : `Day ${index + 1}`,
      current: followers.current[index]?.followers,
      previous: followers.previous[index]?.followers,
    }));
  }, [followers]);

  /** The days the calendar is drawing, in whatever unit it is set to. */
  const calendarDays = useMemo(() => {
    if (calView === 'day') return [new Date(month)];
    if (calView === 'week') {
      const start = startOfWeek(month);
      return Array.from({ length: 7 }, (_, index) => {
        const day = new Date(start);
        day.setDate(start.getDate() + index);
        return day;
      });
    }
    return [];
  }, [calView, month]);

  /**
   * A category's recurring slots on one day.
   *
   * Unlike a plan, these have no end: a category posts every Tuesday at nine until
   * somebody turns it off. Shown as the rhythm they are, not as individual items.
   */
  const categorySlotsOn = (day: Date) => {
    const slots: Array<{ category: ContentCategory; slot: CategorySlot; when: Date }> = [];

    for (const category of categories) {
      if (category.isActive === false) continue;

      for (const slot of category.slots || []) {
        if (slot.isActive === false) continue;
        if (slot.dayOfWeek !== day.getDay()) continue;

        const [hours, minutes] = (slot.timeOfDay || '00:00').split(':').map(Number);
        const when = new Date(day);
        when.setHours(hours || 0, minutes || 0, 0, 0);
        slots.push({ category, slot, when });
      }
    }

    return slots.sort((a, b) => a.when.getTime() - b.when.getTime());
  };

  /**
   * Whether a queued post already occupies a slot.
   *
   * Matched on the minute the slot fires: that is what the queue writes when it
   * fills one, and it is the only link between the two that survives a post being
   * edited afterwards.
   */
  const slotIsFilled = useCallback(
    (when: Date) =>
      queue.some((post) => {
        const at = dateOf(post);
        return !!at && Math.abs(at.getTime() - when.getTime()) < 60_000;
      }),
    [queue],
  );

  /** Write a post straight into a slot, with its time and category carried over. */
  const composeInSlot = useCallback(
    (categoryId: string, when: Date) =>
      router.push(`/posts/create?at=${encodeURIComponent(when.toISOString())}&categoryId=${categoryId}`),
    [router],
  );

  /** A planned slot carries no category, only a time. */
  const composeInPlan = useCallback(
    (when: Date) => router.push(`/posts/create?at=${encodeURIComponent(when.toISOString())}`),
    [router],
  );

  /** Posts and planned slots landing in one hour of one day, in time order. */
  const entriesInHour = (day: Date, hour: number) => {
    const posts = [...visibleQueue, ...visiblePublished].filter((post) => {
      const at = dateOf(post);
      return (
        at &&
        at.getDate() === day.getDate() &&
        at.getMonth() === day.getMonth() &&
        at.getFullYear() === day.getFullYear() &&
        at.getHours() === hour
      );
    });

    const slots = account?.platform
      ? plans
          .filter((plan) => !plan.isFulfilled && (plan.platforms || []).includes(account.platform))
          .filter((plan) => planFallsOn(plan, day))
          .map((plan) => ({ plan, when: planAt(plan, day) }))
          .filter((entry) => entry.when.getHours() === hour)
      : [];

    const categorySlots = categorySlotsOn(day).filter((entry) => entry.when.getHours() === hour);

    return { posts, slots, categorySlots };
  };

  /** One step in whichever unit the calendar is counting. */
  const stepCalendar = (direction: -1 | 1) => {
    const next = new Date(month);
    if (calView === 'day') next.setDate(next.getDate() + direction);
    else if (calView === 'week') next.setDate(next.getDate() + 7 * direction);
    else next.setMonth(next.getMonth() + direction, 1);
    setMonth(next);
  };

  const calendarLabel = (() => {
    if (calView === 'day') {
      return month.toLocaleDateString('en-US', {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
        year: 'numeric',
      });
    }
    if (calView === 'week') {
      const start = startOfWeek(month);
      const end = new Date(start);
      end.setDate(start.getDate() + 6);
      return rangeLabel(start, end);
    }
    return month.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  })();

  const setViewAndUrl = (next: string) => {
    setView(next);
    router.replace(`/social-accounts/${accountId}?view=${next}`);
  };

  const renderPostList = (rows: PostRow[], emptyText: string) => {
    if (rows.length === 0) {
      return <p className="py-8 text-center text-sm text-text-muted">{emptyText}</p>;
    }

    return rows.map((post) => {
      const metrics = analyticsFor(post, accountId);

      return (
        <div
          key={post.id}
          onClick={() => setOpenPost(post)}
          className="flex cursor-pointer items-center gap-4 border-b border-border px-4 py-3.5 transition-colors hover:bg-surface-muted"
        >
          {post.mediaUrls?.[0] && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={post.mediaUrls[0]}
              alt=""
              className="size-12 shrink-0 rounded-lg object-cover"
            />
          )}
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-text">
              {post.title || post.content || 'Untitled post'}
            </p>
            <p className="text-xs text-text-muted">
              {whenOf(post)}
              {post.status ? ` · ${post.status.replace(/_/g, ' ')}` : ''}
            </p>
          </div>

          <div className="flex shrink-0 gap-6">
            {(
              [
                ['Reach', metrics.reach],
                ['Engagement', metrics.engagement],
                ['Likes', metrics.likes],
              ] as [string, number | undefined][]
            ).map(([label, value]) => (
              <div key={label} className="text-right">
                <p className="text-sm font-semibold text-text">{compact(Number(value || 0))}</p>
                <p className="text-xs text-text-muted">{label}</p>
              </div>
            ))}
          </div>
        </div>
      );
    });
  };

  /** One filter pill, used by the period, metric and series rows. */
  const pill = (active: boolean, disabled = false) =>
    `rounded-full border px-3 py-1 text-[13px] font-medium transition-colors ${
      disabled
        ? 'cursor-not-allowed border-border text-subtle'
        : active
          ? 'border-brand bg-brand text-white'
          : 'border-border text-text hover:bg-surface-muted'
    }`;

  return (
    <>
      <div>
        {error && (
          <Alert tone="danger" className="mb-6" onClose={() => setError(null)}>
            {error}
          </Alert>
        )}
        {notice && (
          <Alert tone="success" className="mb-6" onClose={() => setNotice(null)}>
            {notice}
          </Alert>
        )}

        {/* Who this page is about.
            Pinned: the channel's name, its headline numbers and the tabs are what a
            long feed is being read against, and losing them a screen down means
            scrolling back to remember whose posts these are. */}
        <div className="sticky top-0 z-20 bg-canvas pt-2">
          <div className="mb-6 flex flex-wrap items-center gap-4">
            <span className="relative inline-block size-14 shrink-0">
              <Avatar
                src={account?.profileImageUrl}
                name={account?.accountName || '?'}
                size={56}
              />
              <span className="absolute bottom-0 right-0 grid size-5 place-items-center rounded-full bg-surface">
                <PlatformIcon
                  platform={account?.platform}
                  sx={{ fontSize: 14, color: getPlatformColor(account?.platform) }}
                />
              </span>
            </span>

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <h1 className="truncate text-xl font-bold text-text">
                  {account?.accountName || 'Channel'}
                </h1>
                {account?.metadata?.isVerified && (
                  <Tooltip title="Verified account">
                    <VerifiedIcon
                      className="shrink-0 text-sky-500"
                      style={{ fontSize: 18 }}
                    />
                  </Tooltip>
                )}
                {account?.metadata?.username &&
                  account.metadata.username.toLowerCase() !==
                    (account.accountName || '').toLowerCase() && (
                    <span className="truncate text-sm text-text-muted">
                      @{account.metadata.username.replace(/^@/, '')}
                    </span>
                  )}
              </div>
              <p className="flex flex-wrap items-center gap-x-1.5 text-sm text-text-muted">
                <span>
                  {getPlatformName(account?.platform)}
                  {account?.followerCount != null
                    ? ` · ${compact(account.followerCount)} followers`
                    : ''}
                </span>
                {(account?.metadata?.profileWebLink || account?.metadata?.profileDeepLink) && (
                  <>
                    <span>·</span>
                    <a
                      href={account.metadata.profileWebLink || account.metadata.profileDeepLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-0.5 text-brand hover:underline"
                    >
                      View profile
                      <OpenInNewIcon style={{ fontSize: 13 }} />
                    </a>
                  </>
                )}
              </p>
              {(account?.metadata?.bioDescription || account?.metadata?.biography) && (
                <p className="mt-1 line-clamp-2 max-w-2xl text-xs text-text-muted">
                  {account.metadata.bioDescription || account.metadata.biography}
                </p>
              )}
            </div>

            {account?.platform === 'whatsapp' && (
              <Button variant="secondary" onClick={() => router.push(`/social-accounts/${accountId}/templates`)}>
                Message templates
              </Button>
            )}
            <Button icon={<RefreshIcon fontSize="small" />} loading={syncing} onClick={handleSync}>
              Sync
            </Button>

            <Button icon={<DownloadIcon fontSize="small" />} loading={exporting} onClick={handleExport}>
              Export
            </Button>

            <Button
              icon={<OpenInNewIcon fontSize="small" />}
              onClick={() => router.push('/social-accounts')}
            >
              Manage
            </Button>
            <Button
              variant="primary"
              icon={<AddIcon fontSize="small" />}
              onClick={() => router.push('/posts/create')}
            >
              New post
            </Button>
          </div>

          {/* What this channel is doing, before the lists that explain it */}
          <div className="mb-6 grid grid-cols-2 gap-4 md:grid-cols-4">
            {[
              { label: 'Queued', value: queue.length },
              { label: 'Published', value: published.length },
              { label: 'Reach', value: compact(Number(summary.reach || 0)) },
              { label: 'Engagement', value: compact(Number(summary.engagement || 0)) },
            ].map((stat) => (
              <Card key={stat.label}>
                <CardBody>
                  <p className="text-xl font-bold text-text">{stat.value}</p>
                  <p className="text-xs text-text-muted">{stat.label}</p>
                </CardBody>
              </Card>
            ))}
          </div>

          <div className="flex items-end gap-4 rounded-t-xl border border-b-0 border-border bg-surface pr-4">
            <Tabs
              className="flex-1 px-2"
              value={view}
              onChange={(id) => setViewAndUrl(id)}
              items={VIEWS.map((entry) => ({ id: entry.key, label: entry.label }))}
            />

            {/* Post type. Only the kinds this channel actually has, so choosing one
                never empties the list for no reason. */}
            {availableTypes.length > 1 && (
              <Select
                label="Post type"
                fieldClassName="w-[150px] pb-2"
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value)}
              >
                <option value="">All types</option>
                {availableTypes.map((type) => (
                  <option key={type} value={type}>
                    {TYPE_LABELS[type] || type}
                  </option>
                ))}
              </Select>
            )}
          </div>
        </div>

        <div className="rounded-b-xl border border-t-0 border-border bg-surface">
          {loading ? (
            <div className="p-12 text-center">
              <Loading />
            </div>
          ) : view === 'publish' ? (
            <div>
              {upcomingPlans.length > 0 && (
                <>
                  <div className="px-4 pb-2 pt-4">
                    <p className="text-sm font-bold text-text">Planned</p>
                    <p className="text-xs text-text-muted">
                      Slots this channel is committed to. Nothing is written yet.
                    </p>
                  </div>

                  {upcomingPlans.slice(0, 20).map(({ plan, when }) => (
                    <div
                      key={`${plan.id}-${when.toISOString()}`}
                      className="flex items-center gap-4 border-b border-border px-4 py-3"
                    >
                      <span className="w-1 self-stretch rounded bg-warning" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold text-text">
                          {plan.title || 'Planned content'}
                        </p>
                        <p className="text-xs text-text-muted">
                          {when.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}
                          {plan.frequency && plan.frequency !== 'once'
                            ? ` · ${plan.frequency}`
                            : ''}
                        </p>
                      </div>
                      <Button size="sm" onClick={() => composeInPlan(when)}>
                        Fill this slot
                      </Button>
                    </div>
                  ))}

                  <div className="px-4 pb-2 pt-4">
                    <p className="text-sm font-bold text-text">Waiting to go out</p>
                  </div>
                </>
              )}

              {renderPostList(visibleQueue, 'Nothing waiting to go out on this channel.')}
            </div>
          ) : view === 'calendar' ? (
            <div className="p-6">
              <div className="mb-4 flex flex-wrap items-end gap-2">
                <IconButton label="Previous" onClick={() => stepCalendar(-1)}>
                  <ChevronLeftIcon fontSize="small" />
                </IconButton>
                <IconButton label="Next" onClick={() => stepCalendar(1)}>
                  <ChevronRightIcon fontSize="small" />
                </IconButton>

                <p className="min-w-[190px] font-bold text-text">{calendarLabel}</p>

                <Button size="sm" onClick={() => setMonth(new Date())}>
                  Today
                </Button>

                <Select
                  fieldClassName="w-[120px]"
                  value={calView}
                  onChange={(e) => setCalView(e.target.value as 'day' | 'week' | 'month')}
                >
                  <option value="day">Day</option>
                  <option value="week">Week</option>
                  <option value="month">Month</option>
                </Select>

                <div className="flex-1" />

                {/* What the colours on the grid mean */}
                <div className="flex items-center gap-4">
                  {[
                    { label: 'Posts', className: 'border-brand bg-brand' },
                    { label: 'Planned', className: 'border-warning border-dashed' },
                    {
                      label: 'Empty slot — click to fill',
                      className: 'border-info border-dashed',
                    },
                  ].map((key) => (
                    <span key={key.label} className="flex items-center gap-1.5">
                      <span className={`size-3 rounded-sm border ${key.className}`} />
                      <span className="text-xs text-text-muted">{key.label}</span>
                    </span>
                  ))}
                </div>
              </div>

              {calView === 'month' ? (
                <div className="grid grid-cols-7 gap-2">
                  {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day) => (
                    <p key={day} className="text-center text-xs font-bold text-text-muted">
                      {day}
                    </p>
                  ))}

                  {Array.from({ length: monthGrid.leading }).map((_, index) => (
                    <div key={`lead-${index}`} />
                  ))}

                  {Array.from({ length: monthGrid.daysInMonth }).map((_, index) => {
                    const day = index + 1;
                    const date = new Date(month.getFullYear(), month.getMonth(), day);
                    const posts = monthGrid.byDay.get(day) || [];
                    const slots = monthGrid.plansByDay.get(day) || [];
                    const categorySlots = categorySlotsOn(date);
                    const today = new Date().toDateString() === date.toDateString();

                    return (
                      <div
                        key={day}
                        className={`min-h-[110px] rounded-lg border p-1.5 ${
                          today ? 'border-brand' : 'border-border'
                        }`}
                      >
                        <span
                          className={`text-xs ${today ? 'font-bold text-text' : 'text-text'}`}
                        >
                          {day}
                        </span>

                        {posts.slice(0, 2).map((post) => (
                          <div
                            key={post.id}
                            onClick={() => setOpenPost(post)}
                            className={`mt-1 cursor-pointer rounded px-1.5 py-1 ${
                              post.publishedAt ? 'bg-surface-sunken' : 'bg-surface-muted'
                            }`}
                          >
                            <span className="block truncate text-xs text-text-muted">
                              {dateOf(post)?.toLocaleTimeString([], {
                                hour: 'numeric',
                                minute: '2-digit',
                              })}
                            </span>
                            <span className="block truncate text-xs font-semibold text-text">
                              {post.title || post.content}
                            </span>
                          </div>
                        ))}

                        {slots.slice(0, 2).map(({ plan, when }) => (
                          <PlanChip
                            key={`${plan.id}-${when.toISOString()}`}
                            plan={plan}
                            when={when}
                            filled={plan.isFulfilled || slotIsFilled(when)}
                            onCompose={() => composeInPlan(when)}
                          />
                        ))}

                        {categorySlots.slice(0, 2).map((entry) => (
                          <CategoryChip
                            key={entry.slot.id}
                            entry={entry}
                            filled={slotIsFilled(entry.when)}
                            onCompose={() => composeInSlot(entry.category.id, entry.when)}
                          />
                        ))}

                        {posts.length + slots.length + categorySlots.length > 4 && (
                          <span className="text-xs text-text-muted">
                            +{posts.length + slots.length + categorySlots.length - 4} more
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="overflow-hidden rounded-lg border border-border">
                  {/* Day headings, frozen above the scrolling hours */}
                  <div className="flex border-b border-border">
                    <div className="w-16 shrink-0" />
                    {calendarDays.map((day) => {
                      const today = day.toDateString() === new Date().toDateString();

                      return (
                        <div
                          key={day.toISOString()}
                          className="flex-1 border-l border-border py-2.5 text-center"
                        >
                          <span
                            className={`text-sm font-semibold ${
                              today ? 'text-brand' : 'text-text-muted'
                            }`}
                          >
                            {day.toLocaleDateString('en-US', { weekday: 'short' })}{' '}
                            <span className="font-bold">{day.getDate()}</span>
                          </span>
                        </div>
                      );
                    })}
                  </div>

                  {/* Hours. Opens on the working day rather than at midnight. */}
                  <div
                    className="max-h-[560px] overflow-y-auto"
                    ref={(node: HTMLDivElement | null) => {
                      if (node && node.scrollTop === 0) node.scrollTop = 8 * HOUR_HEIGHT;
                    }}
                  >
                    {HOURS.map((hour) => (
                      <div key={hour} className="flex" style={{ minHeight: HOUR_HEIGHT }}>
                        <div className="w-16 shrink-0 pr-2 pt-1 text-right text-xs text-text-muted">
                          {hourLabel(hour)}
                        </div>

                        {calendarDays.map((day) => {
                          const { posts, slots, categorySlots } = entriesInHour(day, hour);

                          return (
                            <div
                              key={`${day.toISOString()}-${hour}`}
                              className="flex-1 border-l border-t border-border p-1"
                            >
                              {posts.map((post) => (
                                <div
                                  key={post.id}
                                  onClick={() => setOpenPost(post)}
                                  className="mb-1 cursor-pointer rounded border border-border bg-surface-muted px-1.5 py-1"
                                >
                                  <span className="block text-xs text-text-muted">
                                    {dateOf(post)?.toLocaleTimeString([], {
                                      hour: 'numeric',
                                      minute: '2-digit',
                                    })}
                                  </span>
                                  <span className="block truncate text-xs font-semibold text-text">
                                    {post.title || post.content}
                                  </span>
                                </div>
                              ))}

                              {slots.map(({ plan, when }) => (
                                <PlanChip
                                  key={`${plan.id}-${when.toISOString()}`}
                                  plan={plan}
                                  when={when}
                                  filled={plan.isFulfilled || slotIsFilled(when)}
                                  onCompose={() => composeInPlan(when)}
                                />
                              ))}

                              {categorySlots.map((entry) => (
                                <CategoryChip
                                  key={entry.slot.id}
                                  entry={entry}
                                  filled={slotIsFilled(entry.when)}
                                  onCompose={() => composeInSlot(entry.category.id, entry.when)}
                                />
                              ))}
                            </div>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : view === 'published' ? (
            <div className="p-4 md:p-6">
              {publishedByDay.length === 0 ? (
                <p className="py-8 text-center text-sm text-text-muted">
                  {published.length === 0
                    ? 'Nothing has gone out on this channel yet.'
                    : `No ${TYPE_LABELS[typeFilter]?.toLowerCase() || ''} posts on this channel.`}
                </p>
              ) : (
                publishedByDay.map((group) => (
                  <div key={group.key} className="mb-8">
                    {/* The day, said once, rather than a date on every card */}
                    <p className="mb-3 font-bold text-text">
                      {group.heading}
                      <span className="ml-2 font-normal text-text-muted">
                        {group.subheading}
                      </span>
                    </p>

                    {group.posts.map((post) => {
                      const metrics = analyticsFor(post, accountId);
                      const reach = Number(metrics.reach || metrics.impressions || 0);
                      const engagement = Number(metrics.engagement || 0);
                      const at = dateOf(post) || (post.createdAt ? new Date(post.createdAt) : null);

                      return (
                        <div key={post.id} className="mb-4 flex gap-4">
                          <div className="w-24 shrink-0 pt-4 text-right">
                            <p className="text-sm font-semibold text-text">
                              {at?.toLocaleTimeString([], {
                                hour: 'numeric',
                                minute: '2-digit',
                              })}
                            </p>
                          </div>

                          <div className="min-w-0 flex-1 rounded-xl border border-border bg-surface">
                            <div className="flex gap-4 p-4">
                              <div className="min-w-0 flex-1">
                                <div className="mb-2 flex items-center gap-2">
                                  <Avatar
                                    src={account?.profileImageUrl}
                                    name={account?.accountName || '?'}
                                    size={28}
                                  />
                                  <p className="text-sm font-bold text-text">
                                    {account?.accountName}
                                  </p>
                                </div>

                                <p className="line-clamp-4 whitespace-pre-wrap text-sm text-text">
                                  {post.content || post.title}
                                </p>
                              </div>

                              {(post.mediaUrls?.[0] || post.metadata?.thumbnailUrl) && (() => {
                                const thumb =
                                  (post.mediaUrls?.[0] && !isVideoUrl(post.mediaUrls[0])
                                    ? post.mediaUrls[0]
                                    : undefined) || post.metadata?.thumbnailUrl;
                                return (
                                  <div className="grid size-[132px] shrink-0 place-items-center overflow-hidden rounded-lg bg-surface-muted">
                                    {thumb ? (
                                      // eslint-disable-next-line @next/next/no-img-element
                                      <img
                                        src={thumb}
                                        alt=""
                                        onError={(event) => {
                                          event.currentTarget.style.display = 'none';
                                        }}
                                        className="size-full object-cover"
                                      />
                                    ) : (
                                      <PlatformIcon
                                        platform={account?.platform}
                                        sx={{
                                          fontSize: 28,
                                          color: getPlatformColor(account?.platform),
                                        }}
                                      />
                                    )}
                                  </div>
                                );
                              })()}
                            </div>

                            {/* The metrics strip: the same six for every post, so two
                                cards can be compared by looking down a column. */}
                            <hr className="border-border" />
                            <div className="flex flex-wrap items-center gap-6 px-4 py-3">
                              {[
                                {
                                  label: 'Reactions',
                                  icon: <ThumbUpIcon style={{ fontSize: 15 }} />,
                                  value: compact(Number(metrics.likes || 0)),
                                },
                                {
                                  label: 'Comments',
                                  icon: <CommentIcon style={{ fontSize: 15 }} />,
                                  value: compact(Number(metrics.comments || 0)),
                                },
                                {
                                  label: 'Eng. rate',
                                  icon: <TimelineIcon style={{ fontSize: 15 }} />,
                                  value:
                                    reach > 0
                                      ? `${((engagement / reach) * 100).toFixed(0)}%`
                                      : '—',
                                },
                                {
                                  label: 'Views',
                                  icon: <VisibilityIcon style={{ fontSize: 15 }} />,
                                  value: compact(
                                    Number(metrics.videoViews || metrics.impressions || 0),
                                  ),
                                },
                                {
                                  label: 'Shares',
                                  icon: <ShareIcon style={{ fontSize: 15 }} />,
                                  value: compact(Number(metrics.shares || 0)),
                                },
                                {
                                  label: 'Saves',
                                  icon: <BookmarkIcon style={{ fontSize: 15 }} />,
                                  value: compact(Number(metrics.saves || 0)),
                                },
                              ].map((metric) => (
                                <div key={metric.label}>
                                  <span className="flex items-center gap-1 text-xs text-text-muted">
                                    {metric.icon}
                                    {metric.label}
                                  </span>
                                  <p className="text-sm font-bold text-text">{metric.value}</p>
                                </div>
                              ))}

                              <div className="flex-1" />

                              <Tooltip title="Full metrics">
                                <IconButton
                                  label="Full metrics"
                                  onClick={() => setOpenPost(post)}
                                >
                                  <BarChartIcon fontSize="small" />
                                </IconButton>
                              </Tooltip>
                            </div>

                            <hr className="border-border" />
                            <div className="flex items-center px-4 py-2">
                              <span className="flex flex-1 items-center gap-1 text-xs text-text-muted">
                                Published via
                                <PlatformIcon
                                  platform={account?.platform}
                                  sx={{
                                    fontSize: 14,
                                    color: getPlatformColor(account?.platform),
                                  }}
                                />
                                {getPlatformName(account?.platform)}
                              </span>

                              {(() => {
                                const channelUrl = postUrlFor(post, accountId, account?.platform);
                                if (!channelUrl) return null;
                                return (
                                  <a
                                    href={channelUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 text-[13px] text-brand hover:underline"
                                  >
                                    <OpenInNewIcon fontSize="small" />
                                    Go to post
                                  </a>
                                );
                              })()}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ))
              )}
            </div>
          ) : view === 'insights' ? (
            <div className="p-6">
              {/* Which window, and what it is being read against */}
              <div className="mb-2 flex flex-wrap items-end gap-2">
                {PERIODS.map((entry) => {
                  const allowed = periodAllowed(entry, analyticsDays);

                  return (
                    <Tooltip
                      key={entry.key}
                      title={
                        allowed
                          ? ''
                          : `Your plan keeps ${analyticsDays} days of analytics. Upgrade to read further back.`
                      }
                    >
                      <button
                        type="button"
                        disabled={!allowed}
                        onClick={() => {
                          if (!allowed) return;
                          if (entry.key === 'custom') {
                            if (!customRange.from || !customRange.to) {
                              setCustomRange({
                                from: customRange.from || toDateInputValue(insightsRange.start),
                                to: customRange.to || toDateInputValue(insightsRange.end),
                              });
                            }
                            setPeriod('custom');
                            return;
                          }
                          setPeriod(entry.key);
                          setAppliedPeriod(entry.key);
                        }}
                        className={pill(period === entry.key, !allowed)}
                      >
                        {entry.label}
                      </button>
                    </Tooltip>
                  );
                })}

                {/* The reason, in the flow rather than in a tooltip.
                    A tooltip appears on hover or focus, and a disabled button
                    takes neither on a touch screen — so on a phone the greyed
                    windows read as simply broken. This line is what a phone
                    actually shows. */}
                {analyticsDays > 0 &&
                  (period === 'custom' ||
                    PERIODS.some((entry) => !periodAllowed(entry, analyticsDays))) && (
                  <p className="w-full text-[12px] text-muted">
                    Your plan keeps {analyticsDays} days of analytics.{' '}
                    <button
                      type="button"
                      onClick={() => router.push('/subscribe')}
                      className="font-medium text-brand underline underline-offset-2"
                    >
                      Upgrade
                    </button>{' '}
                    to read further back.
                  </p>
                )}

                {period === 'custom' && (() => {
                  const todayValue = toDateInputValue(new Date());
                  const minDateValue =
                    analyticsDays > 0
                      ? toDateInputValue(new Date(Date.now() - analyticsDays * 86400000))
                      : undefined;
                  return (
                    <>
                      <Input
                        type="date"
                        label="From"
                        fieldClassName="w-[165px]"
                        min={minDateValue}
                        max={customRange.to || todayValue}
                        value={customRange.from}
                        onChange={(e) => setCustomRange({ ...customRange, from: e.target.value })}
                      />
                      <Input
                        type="date"
                        label="To"
                        fieldClassName="w-[165px]"
                        min={customRange.from || minDateValue}
                        max={todayValue}
                        value={customRange.to}
                        onChange={(e) => setCustomRange({ ...customRange, to: e.target.value })}
                      />
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={
                          !customRange.from ||
                          !customRange.to ||
                          (appliedPeriod === 'custom' &&
                            appliedCustomRange.from === customRange.from &&
                            appliedCustomRange.to === customRange.to)
                        }
                        onClick={() => {
                          let from = customRange.from;
                          let to = customRange.to;
                          if (minDateValue && from < minDateValue) from = minDateValue;
                          if (to > todayValue) to = todayValue;
                          if (from > to) from = to;
                          const next = { from, to };
                          setCustomRange(next);
                          setAppliedCustomRange(next);
                          setAppliedPeriod('custom');
                        }}
                      >
                        Apply
                      </Button>
                    </>
                  );
                })()}
              </div>

              <p className="mb-6 text-xs text-text-muted">
                {rangeLabel(insightsRange.start, insightsRange.end)} · compared to{' '}
                {rangeLabel(insightsRange.previousStart, insightsRange.previousEnd)}
              </p>

              {/* Summary. Every tile carries its own change, because a number with
                  nothing to compare it to cannot be acted on. */}
              <div className="mb-8 grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
                {summaryTiles.map((tile) => (
                  <div
                    key={tile.label}
                    className="h-full rounded-xl border border-border bg-surface p-3.5"
                  >
                    <span className="flex items-center gap-1">
                      <span className="truncate text-xs text-text-muted">{tile.label}</span>
                      <Tooltip title={tile.hint}>
                        <InfoOutlinedIcon style={{ fontSize: 13 }} className="text-subtle" />
                      </Tooltip>
                    </span>

                    {/* Value and change on one line: the change is part of the
                        reading, not a footnote to it. */}
                    <span className="mt-1 flex items-baseline gap-2">
                      <span className="text-lg font-bold text-text">{tile.value}</span>
                      {tile.change == null ? (
                        <span className="text-xs text-subtle">—</span>
                      ) : (
                        <span
                          className={`flex items-center gap-0.5 text-xs ${
                            tile.change >= 0 ? 'text-success' : 'text-danger'
                          }`}
                        >
                          {tile.change >= 0 ? (
                            <TrendingUpIcon style={{ fontSize: 13 }} />
                          ) : (
                            <TrendingDownIcon style={{ fontSize: 13 }} />
                          )}
                          {tile.change >= 0 ? '+' : ''}
                          {tile.change}%
                        </span>
                      )}
                    </span>
                  </div>
                ))}
              </div>

              {/* Each unreported tile already shows a dash and says why on hover; this
                  gathers the reasons in one place, for the reader who wants to know
                  what this channel can and cannot tell them before reading any of it. */}
              {Object.keys(unreported).length > 0 && published.length > 0 && (
                <Alert tone="info" className="mb-6">
                  {getPlatformName(account?.platform)} does not report{' '}
                  {Object.keys(unreported)
                    .map((key) => METRIC_NAMES[key] || key)
                    .join(', ')}
                  , so those tiles show a dash rather than a zero. Everything else is real.
                </Alert>
              )}

              {/* Performance per post */}
              <div className="mb-3 flex flex-wrap items-center gap-4">
                <div className="flex-1">
                  <p className="font-bold text-text">Performance per post</p>
                  <p className="text-xs text-text-muted">
                    {postPeriod === 'current'
                      ? rangeLabel(insightsRange.start, insightsRange.end)
                      : rangeLabel(insightsRange.previousStart, insightsRange.previousEnd)}
                  </p>
                </div>

                <div className="flex gap-1">
                  {(['current', 'previous'] as const).map((key) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setPostPeriod(key)}
                      className={pill(postPeriod === key)}
                    >
                      {key === 'current' ? 'This period' : 'Previous period'}
                    </button>
                  ))}
                </div>
              </div>

              {postsInWindow.length === 0 ? (
                <p className="py-6 text-sm text-text-muted">
                  Nothing was published on this channel in that window.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <THead>
                      <TR>
                        <TH>Posts · {postsInWindow.length}</TH>
                        {(
                          [
                            ['reach', 'Reach'],
                            ['likes', 'Likes'],
                            ['comments', 'Comments'],
                            ['rate', 'Eng. rate'],
                          ] as const
                        ).map(([key, label]) => (
                          <TH
                            key={key}
                            className={`cursor-pointer select-none whitespace-nowrap text-right ${
                              postSort === key ? 'font-bold' : ''
                            }`}
                          >
                            <button type="button" onClick={() => setPostSort(key)}>
                              {label}
                              {postSort === key && ' ↓'}
                            </button>
                          </TH>
                        ))}
                      </TR>
                    </THead>
                    <TBody>
                      {pagedPosts.map((post, index) => {
                        const metrics = analyticsFor(post, accountId);
                        const reach = Number(metrics.reach || metrics.impressions || 0);
                        const engagement = Number(metrics.engagement || 0);

                        return (
                          <TR
                            key={post.id}
                            interactive
                            onClick={() => setOpenPost(post)}
                            className="cursor-pointer"
                          >
                            <TD>
                              <span className="flex items-center gap-3">
                                <span className="text-xs text-text-muted">
                                  #{postPage * POSTS_PER_PAGE + index + 1}
                                </span>

                                <span className="grid size-11 shrink-0 place-items-center overflow-hidden rounded bg-surface-muted">
                                  {(() => {
                                    const thumb =
                                      (post.mediaUrls?.[0] && !isVideoUrl(post.mediaUrls[0])
                                        ? post.mediaUrls[0]
                                        : undefined) || post.metadata?.thumbnailUrl;
                                    return thumb ? (
                                      // eslint-disable-next-line @next/next/no-img-element
                                      <img
                                        src={thumb}
                                        alt=""
                                        onError={(event) => {
                                          event.currentTarget.style.display = 'none';
                                        }}
                                        className="size-full object-cover"
                                      />
                                    ) : (
                                      <PlatformIcon
                                        platform={account?.platform}
                                        sx={{
                                          fontSize: 18,
                                          color: getPlatformColor(account?.platform),
                                        }}
                                      />
                                    );
                                  })()}
                                </span>

                                <span className="min-w-0">
                                  <span className="block max-w-[380px] truncate text-sm text-text">
                                    {post.title || post.content}
                                  </span>
                                  <span className="flex items-center gap-2">
                                    <span className="text-xs text-text-muted">
                                      {(
                                        dateOf(post) ||
                                        (post.createdAt ? new Date(post.createdAt) : null)
                                      )?.toLocaleDateString() || ''}
                                    </span>
                                    {post.contentType && post.contentType !== 'text' && (
                                      <Badge>
                                        {TYPE_LABELS[post.contentType] || post.contentType}
                                      </Badge>
                                    )}
                                  </span>
                                </span>
                              </span>
                            </TD>
                            <TD className="text-right">{compact(reach)}</TD>
                            <TD className="text-right">
                              {compact(Number(metrics.likes || 0))}
                            </TD>
                            <TD className="text-right">
                              {compact(Number(metrics.comments || 0))}
                            </TD>
                            <TD className="text-right">
                              {reach > 0 ? `${((engagement / reach) * 100).toFixed(2)}%` : '—'}
                            </TD>
                          </TR>
                        );
                      })}
                    </TBody>
                  </Table>
                </div>
              )}

              <Pagination
                className="mt-4"
                page={postPage}
                pageCount={postPageCount}
                onChange={setPostPage}
              />

              <hr className="my-6 border-border" />

              <p className="font-bold text-text">Metrics</p>
              <p className="mb-3 text-xs text-text-muted">
                {rangeLabel(insightsRange.start, insightsRange.end)} · compared to{' '}
                {rangeLabel(insightsRange.previousStart, insightsRange.previousEnd)}
              </p>

              <div className="mb-4 flex flex-wrap gap-2">
                {(
                  [
                    ['posts', 'Posts'],
                    ['impact', 'Content impact'],
                    ['audience', 'Audience growth'],
                    ['visibility', 'Visibility'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setMetricView(key)}
                    className={pill(metricView === key)}
                  >
                    {label}
                  </button>
                ))}

                <div className="flex-1" />

                {(
                  [
                    ['current', 'This period'],
                    ['comparison', 'Comparison'],
                    ['both', 'Both'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setSeriesMode(key)}
                    className={pill(seriesMode === key)}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {metricSeries.data.length < 2 ? (
                <div>
                  <p className="text-sm text-text-muted">
                    Not enough history yet. A chart needs two readings, and these figures are
                    recorded once a day — so it appears on the second day. Syncing records
                    today&apos;s straight away.
                  </p>
                  <Button
                    size="sm"
                    className="mt-3"
                    icon={<RefreshIcon fontSize="small" />}
                    onClick={handleSync}
                    loading={syncing}
                  >
                    Record today&apos;s figures
                  </Button>
                </div>
              ) : (
                <>
                  {metricHeadline && (
                    <Alert tone="info" className="mb-4">
                      {metricHeadline}
                    </Alert>
                  )}

                  {/* Two panels, one per measure, sharing an x-axis. Not a dual axis:
                      two scales on one chart can make any pair look correlated. */}
                  {metricSeries.chosen.keys.map((key, index) => {
                    const currentKey = index === 0 ? 'aCurrent' : 'bCurrent';
                    const previousKey = index === 0 ? 'aPrevious' : 'bPrevious';
                    // Recharts needs values, not classes; these resolve in both themes.
                    const colour = index === 0 ? 'var(--brand)' : 'var(--success)';

                    return (
                      <div key={key} className="mb-4">
                        <p className="text-xs text-text-muted">
                          {metricSeries.chosen.labels[index]}
                        </p>
                        <div className="h-[180px]">
                          <MetricLineChart
                            data={metricSeries.data}
                            currentKey={currentKey}
                            previousKey={previousKey}
                            colour={colour}
                            seriesMode={seriesMode}
                          />
                        </div>
                      </div>
                    );
                  })}
                </>
              )}
            </div>
          ) : (
            <div>
              {threads.length === 0 ? (
                <p className="py-8 text-center text-sm text-text-muted">
                  No comments or messages on this channel yet.
                </p>
              ) : (
                threads.map((thread) => (
                  <div
                    key={thread.id}
                    // Opens beside the list rather than navigating: replying is usually
                    // two sentences, and leaving costs the list, the scroll position and
                    // whatever was being worked through.
                    onClick={() => setOpenThread(thread)}
                    className="flex cursor-pointer items-center gap-3 border-b border-border px-4 py-3.5 transition-colors hover:bg-surface-muted"
                  >
                    <Avatar
                      src={thread.participantAvatarUrl || undefined}
                      name={thread.participantName || '?'}
                      size={36}
                    />

                    <div className="min-w-0 flex-1">
                      <p
                        className={`truncate text-sm text-text ${
                          thread.unreadCount ? 'font-bold' : 'font-semibold'
                        }`}
                      >
                        {thread.participantName || 'Unknown'}
                      </p>
                      <p className="truncate text-xs text-text-muted">
                        {thread.lastMessagePreview || thread.subject || '—'}
                      </p>
                      {thread.channel === 'comment' && (thread.post?.title || thread.subject) && (
                        <p className="mt-0.5 truncate text-[11px] text-text-subtle">
                          On: {thread.post?.title || thread.subject}
                        </p>
                      )}
                    </div>

                    <div className="shrink-0 text-right">
                      <span className="block text-xs text-text-muted">
                        {thread.lastMessageAt
                          ? new Date(thread.lastMessageAt).toLocaleDateString()
                          : ''}
                      </span>
                      <Badge className="mt-1 capitalize">
                        {thread.channel === 'dm' ? 'Message' : thread.channel}
                      </Badge>
                    </div>

                    {thread.unreadCount > 0 && (
                      <Badge tone="danger">{thread.unreadCount}</Badge>
                    )}
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        {/* One post, in full: what it said, and everything the platform reported back. */}
        <Modal
          open={!!openPost}
          onClose={() => setOpenPost(null)}
          size="md"
          title={
            openPost ? (
              <span className="flex items-center gap-3">
                <PlatformIcon
                  platform={account?.platform}
                  sx={{ fontSize: 20, color: getPlatformColor(account?.platform) }}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-bold">{account?.accountName}</span>
                  <span className="block text-xs font-normal text-text-muted">
                    {whenOf(openPost)}
                    {openPost.status ? ` · ${openPost.status.replace(/_/g, ' ')}` : ''}
                  </span>
                </span>
              </span>
            ) : undefined
          }
          footer={
            openPost ? (
              <>
                <Button onClick={() => setOpenPost(null)}>Close</Button>
                <Button variant="primary" onClick={() => router.push(`/posts/${openPost.id}`)}>
                  Open post
                </Button>
              </>
            ) : undefined
          }
        >
          {openPost && (
            <>
              {(() => {
                if (openPost.mediaUrls?.[0] && isVideoUrl(openPost.mediaUrls[0])) {
                  return (
                    <video
                      src={openPost.mediaUrls[0]}
                      poster={openPost.metadata?.thumbnailUrl}
                      controls
                      className="mb-4 block max-h-[420px] w-full rounded-xl bg-black"
                    />
                  );
                }

                const channelUrl = postUrlFor(openPost, accountId, account?.platform);
                const metaEmbed = openPost.metadata?.embedUrl;
                const matchingMetaEmbed =
                  metaEmbed && urlMatchesPlatform(metaEmbed, account?.platform)
                    ? metaEmbed
                    : undefined;

                const rawEmbedUrl =
                  matchingMetaEmbed ||
                  (account?.platform === 'tiktok'
                    ? (() => {
                        const match = channelUrl?.match(/\/video\/(\d+)/);
                        return match ? `https://www.tiktok.com/player/v1/${match[1]}` : undefined;
                      })()
                    : account?.platform === 'youtube'
                      ? (() => {
                          const match = channelUrl?.match(
                            /(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{6,})/,
                          );
                          return match ? `https://www.youtube.com/embed/${match[1]}` : undefined;
                        })()
                      : undefined);

                const normalizedEmbed = rawEmbedUrl
                  ? rawEmbedUrl.replace(
                      /tiktok\.com\/embed\/v2\/(\d+)/,
                      'tiktok.com/player/v1/$1',
                    )
                  : undefined;
                const embedUrl = safeEmbedUrl(normalizedEmbed);

                if (embedUrl) {
                  const isTikTokEmbed = embedUrl.includes('tiktok.com/player/v1/');
                  const playerSrc = isTikTokEmbed
                    ? `${embedUrl}?controls=1&progress_bar=1&play_button=1&volume_control=1&fullscreen_button=1`
                    : embedUrl;
                  return (
                    <iframe
                      src={playerSrc}
                      title={openPost.title || 'Video player'}
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media *; gyroscope; picture-in-picture; fullscreen"
                      allowFullScreen
                      className={`mb-4 block w-full rounded-xl border-0 bg-black ${
                        isTikTokEmbed ? 'h-[460px]' : 'aspect-video'
                      }`}
                    />
                  );
                }

                if (!openPost.mediaUrls?.[0]) return null;

                return (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={openPost.mediaUrls[0]}
                    alt=""
                    onError={(event) => {
                      event.currentTarget.style.display = 'none';
                    }}
                    className="mb-4 block max-h-[420px] w-full rounded-xl object-cover"
                  />
                );
              })()}

              <p className="mb-6 whitespace-pre-wrap text-sm text-text">
                {openPost.content || openPost.title}
              </p>

              <p className="mb-2 text-sm font-bold text-text">Performance</p>

              {/* Two up on a phone, three from small screens. Nine metrics at
                  three columns leaves about 100px a tile on a 390px screen,
                  which wraps the longer labels onto three lines. */}
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                {(() => {
                  const metrics = analyticsFor(openPost, accountId);

                  return [
                    ['Impressions', metrics.impressions],
                    ['Reach', metrics.reach],
                    ['Engagement', metrics.engagement],
                    ['Likes', metrics.likes],
                    ['Comments', metrics.comments],
                    ['Shares', metrics.shares],
                    ['Saves', metrics.saves],
                    ['Clicks', metrics.clicks],
                    ['Video views', metrics.videoViews],
                  ] as [string, number | undefined][];
                })()
                  // A measure the platform never reports is left out rather than
                  // shown as a confident zero.
                  .filter(([, value]) => value != null)
                  .map(([label, value]) => (
                    <div key={label}>
                      <p className="text-lg font-bold text-text">
                        {compact(Number(value || 0))}
                      </p>
                      <p className="text-xs text-text-muted">{label}</p>
                    </div>
                  ))}
              </div>
            </>
          )}
        </Modal>
      </div>

      <ThreadPanel
        thread={openThread}
        onClose={() => setOpenThread(null)}
        onReplied={() => {
          // The preview and unread count both change when a reply goes out.
          refetchThreads();
        }}
      />
    </>
  );
}
