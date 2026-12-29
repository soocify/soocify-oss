'use client';

import { usePermissions } from '@/hooks/usePermissions';
import React, { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Alert, Badge, Button, EmptyState, Modal, PageHeader, cn } from '@/components/ui';
import {
  Add as AddIcon,
  ArrowOutward as ArrowOutwardIcon,
  ChatBubbleOutline as CommentIcon,
  FavoriteBorder as LikeIcon,
  OpenInNew as OpenIcon,
  Repeat as ShareIcon,
} from '@/components/icons';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { getUser } from '@/services/auth';
import api from '@/services/api';
import { PlatformIcon, getPlatformColor, getPlatformName } from '@/config/platforms';
import { eeRoutes } from '@/ee-slots';

interface DashboardStats {
  totalPosts: number;
  totalPostsChange: number;
  scheduled: number;
  totalReach: number;
  totalReachChange: number;
  engagementRate: number;
}

interface PlatformBreakdown {
  platform: string;
  views: number;
  accountName: string | null;
  reach: number;
  engagement: number;
  likes: number;
  comments: number;
  shares: number;
}

interface RecentPost {
  id: string;
  title: string;
  status: string;
  createdAt: string;
  client: { id: string; name: string } | null;
  platforms: string[];
  reach: number;
  views: number;
  engagement: number;
  likes: number;
  comments: number;
  shares: number;
  platformBreakdown: PlatformBreakdown[];
}

interface UpcomingPost {
  id: string;
  postId: string;
  title: string;
  scheduledFor: string;
  client: { id: string; name: string } | null;
  platforms: string[];
}

interface AgencyClient {
  id: string;
  name: string;
  companyName?: string;
  logoUrl?: string | null;
  isActive?: boolean;
  socialAccounts?: Array<{
    id: string;
    platform: string;
    accountName: string;
    profileImageUrl?: string;
  }>;
}

interface DashboardData {
  stats: DashboardStats;
  recentPosts: RecentPost[];
  upcomingPosts: UpcomingPost[];
  /** What window the figures describe, and what the percentages compare against. */
  period?: {
    retentionDays: number;
    windowDays: number;
    from: string;
    to: string;
  };
}

/**
 * How the window reads on the tiles.
 *
 * The percentages compare the window against the one immediately before it, so
 * the wording has to follow the window rather than say "last month" whatever the
 * plan allows.
 */
const describeWindow = (days?: number): string => {
  if (!days || days < 0) return 'last 30 days';
  if (days === 1) return 'yesterday';
  if (days === 7) return 'last 7 days';
  if (days === 30) return 'last 30 days';
  return `last ${days} days`;
};

// Compact number formatter: 12500 -> "12.5K", 2_300_000 -> "2.3M"
const formatCompact = (value: number | null | undefined): string => {
  // A figure the server didn't send reads as 0, never the word "undefined".
  const n = value ?? 0;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return `${n}`;
};

const formatChange = (pct: number): string => `${pct >= 0 ? '+' : ''}${pct}%`;

const formatWhen = (iso: string): string => {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
};

const greeting = (): string => {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
};

/** Next's Link styled as a Button, so navigation stays a real link. */
const linkButton = (variant: 'primary' | 'secondary') =>
  cn(
    'inline-flex h-9 items-center gap-1.5 rounded-[10px] px-3.5 text-sm no-underline transition-colors',
    variant === 'primary'
      ? 'bg-accent font-semibold text-accent-text shadow-sm hover:bg-accent-hover'
      : 'border border-border bg-surface font-medium text-text hover:border-border-strong hover:bg-surface-muted',
  );

function SectionHeader({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-border px-5 py-4">
      <h2 className="text-[15px] font-semibold text-text">{title}</h2>
      {children}
    </div>
  );
}

function Metric({ label, value, className }: { label: string; value: number; className?: string }) {
  return (
    <div className={cn('min-w-[56px]', className)}>
      <p className="text-sm font-semibold text-text">{formatCompact(value)}</p>
      <p className="text-[11px] text-text-subtle">{label}</p>
    </div>
  );
}

/** Channel logos, overlapped, so a post on four networks still takes one slot. */
function PlatformStack({ platforms }: { platforms: string[] }) {
  if (platforms.length === 0) return null;
  return (
    <div className="flex shrink-0 -space-x-1.5">
      {platforms.slice(0, 3).map((p) => (
        <span
          key={p}
          title={getPlatformName(p)}
          className="flex size-7 items-center justify-center rounded-full border-2 border-surface bg-surface-muted"
        >
          <PlatformIcon platform={p} sx={{ fontSize: 15, color: getPlatformColor(p) }} />
        </span>
      ))}
      {platforms.length > 3 && (
        <span className="flex size-7 items-center justify-center rounded-full border-2 border-surface bg-surface-sunken text-[10px] font-semibold text-text-muted">
          +{platforms.length - 3}
        </span>
      )}
    </div>
  );
}

function RowSkeletons() {
  return (
    <div className="divide-y divide-border">
      {Array.from({ length: 3 }).map((_, i) => (
        <div key={i} className="flex animate-pulse items-center gap-4 px-5 py-4">
          <div className="size-7 rounded-full bg-surface-sunken" />
          <div className="flex-1">
            <div className="h-3.5 w-2/3 rounded bg-surface-sunken" />
            <div className="mt-2 h-3 w-1/3 rounded bg-surface-sunken" />
          </div>
        </div>
      ))}
    </div>
  );
}

export default function DashboardPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { canAccessPage, can } = usePermissions();
  // A Viewer only reads: no create buttons for a role the server would refuse.
  const canCreatePosts = can('posts', 'write');
  const user = getUser();
  const isAgency = user?.organization?.accountType?.toLowerCase() === 'agency';
  const urlClientId = searchParams?.get('clientId') || 'all';
  const [selectedClientId, setSelectedClientId] = useState<string>(urlClientId);
  const [clients, setClients] = useState<AgencyClient[]>([]);
  const [clientsLoading, setClientsLoading] = useState<boolean>(isAgency);
  // The post whose details are open. A row carries only the headline figures —
  // the full breakdown lives in the dialog, so the list stays readable at any width
  // instead of pushing columns off the edge.
  const [openPost, setOpenPost] = useState<RecentPost | null>(null);

  useEffect(() => {
    setSelectedClientId(urlClientId);
  }, [urlClientId]);

  const handleClientFilterChange = (nextClientId: string) => {
    setSelectedClientId(nextClientId);
    router.replace(
      nextClientId === 'all' ? '/dashboard' : `/dashboard?clientId=${encodeURIComponent(nextClientId)}`,
      { scroll: false },
    );
  };

  // Load agency clients for filtering and the agency overview.
  useEffect(() => {
    if (!isAgency) return;
    let active = true;
    (async () => {
      try {
        setClientsLoading(true);
        const response = await api.getClients();
        if (active) setClients(response.data || []);
      } catch (err) {
        console.error('Error loading agency clients:', err);
      } finally {
        if (active) setClientsLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [isAgency]);

  // Redirect platform owners to platform admin dashboard
  useEffect(() => {
    if (user) {
      const isPlatformOwner =
        user.organization?.slug === 'platform' ||
        user.organization?.name === 'Platform Administration' ||
        String(user.role) === 'super_admin';

      const hasPlatformAdminRoute = eeRoutes.some((r) => r.path === '/platform-admin');
      if (isPlatformOwner && hasPlatformAdminRoute) {
        router.push('/platform-admin');
      }
    }
  }, [user, router]);

  const clientFilter =
    isAgency && selectedClientId && selectedClientId !== 'all' ? selectedClientId : undefined;
  // One cached request per filter: no duplicate on mount, and coming back to the
  // dashboard shows the last answer at once while it refreshes in the background.
  const dashboardQuery = useQuery(
    ['dashboard', clientFilter ?? 'all'],
    async (): Promise<DashboardData> => (await api.getDashboard(clientFilter)).data,
    { staleTime: 30_000, refetchOnWindowFocus: false },
  );
  const data: DashboardData | null = dashboardQuery.data ?? null;
  const isLoading = dashboardQuery.isLoading;
  const error: string | null = dashboardQuery.error
    ? (dashboardQuery.error as any)?.response?.data?.message || 'Failed to load dashboard'
    : null;

  const selectedClient =
    isAgency && selectedClientId !== 'all'
      ? clients.find((c) => c.id === selectedClientId) || null
      : null;

  const stats = data?.stats;
  const windowDays = data?.period?.windowDays;
  const windowLabel = describeWindow(windowDays);
  const statsCards: Array<{ title: string; value: string; change: number | null; color: string }> = stats
    ? [
        { title: 'Posts', value: `${stats.totalPosts}`, change: stats.totalPostsChange, color: 'text-brand' },
        { title: 'Scheduled', value: `${stats.scheduled}`, change: null, color: 'text-info' },
        { title: 'Reach', value: formatCompact(stats.totalReach), change: stats.totalReachChange, color: 'text-success' },
        { title: 'Engagement rate', value: `${stats.engagementRate}%`, change: null, color: 'text-warning' },
      ]
    : [];

  return (
    <>
      <PageHeader
        title={`${greeting()}${user?.firstName ? `, ${user.firstName}` : ''}`}
        description={
          selectedClient
            ? `Showing performance for ${selectedClient.name} in the ${windowLabel}${
                data?.period?.retentionDays !== undefined && data.period.retentionDays !== -1
                  ? ', the window your plan covers'
                  : ''
              }.`
            : isAgency
              ? `Agency overview across ${clients.length} client${clients.length === 1 ? '' : 's'} in the ${windowLabel}${
                  data?.period?.retentionDays !== undefined && data.period.retentionDays !== -1
                    ? ', the window your plan covers'
                    : ''
                }.`
              : `Here's how your channels did in the ${windowLabel}${
                  data?.period?.retentionDays !== undefined && data.period.retentionDays !== -1
                    ? ', the window your plan covers'
                    : ''
                }.`
        }
        action={
          <div className="flex flex-wrap items-center gap-2">
            {isAgency && (
              <div className="flex items-center gap-1.5">
                <label htmlFor="dashboard-client-filter" className="sr-only">
                  Filter by client
                </label>
                <select
                  id="dashboard-client-filter"
                  value={selectedClientId}
                  onChange={(e) => handleClientFilterChange(e.target.value)}
                  disabled={clientsLoading}
                  className="h-9 rounded-[10px] border border-border bg-surface px-3 text-sm font-medium text-text transition-colors hover:border-border-strong focus:border-brand focus:outline-none"
                >
                  <option value="all">All clients ({clients.length})</option>
                  {clients.map((client) => (
                    <option key={client.id} value={client.id}>
                      {client.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <Link href="/calendar" className={linkButton('secondary')}>
              Calendar
            </Link>
            {canCreatePosts && (
              <Link
                href={selectedClient ? `/clients/${selectedClient.id}/create-post` : '/posts/create'}
                className={linkButton('primary')}
              >
                <AddIcon sx={{ fontSize: 18 }} />
                Create post
              </Link>
            )}
          </div>
        }
      />

      {isAgency && selectedClient && (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface px-4 py-3">
          <div className="flex min-w-0 items-center gap-3">
            {selectedClient.logoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={selectedClient.logoUrl}
                alt={selectedClient.name}
                className="size-9 shrink-0 rounded-lg object-cover ring-1 ring-border"
              />
            ) : (
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-brand/15 text-sm font-bold text-brand">
                {selectedClient.name.charAt(0).toUpperCase()}
              </span>
            )}
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <p className="truncate text-sm font-semibold text-text">{selectedClient.name}</p>
                <Badge tone={selectedClient.isActive === false ? 'neutral' : 'success'}>
                  {selectedClient.isActive === false ? 'Inactive' : 'Active'}
                </Badge>
              </div>
              <p className="text-xs text-text-subtle">
                {(selectedClient.socialAccounts || []).length} connected channel
                {(selectedClient.socialAccounts || []).length === 1 ? '' : 's'}
              </p>
            </div>
            {(selectedClient.socialAccounts || []).length > 0 && (
              <PlatformStack
                platforms={Array.from(
                  new Set((selectedClient.socialAccounts || []).map((a) => a.platform)),
                )}
              />
            )}
          </div>
          <div className="flex items-center gap-2">
            <Link href={`/clients/${selectedClient.id}`} className={linkButton('secondary')}>
              Client workspace
            </Link>
            <Button onClick={() => handleClientFilterChange('all')}>All clients</Button>
          </div>
        </div>
      )}

      {error && (
        <Alert tone="danger" className="mb-6">
          {error}
        </Alert>
      )}

      {/* Same cards as the engagements page: one bordered card each, an uppercase label
          over a bold figure. The change line stays, as it is the point of the comparison. */}
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {(isLoading ? Array.from({ length: 4 }, () => null) : statsCards).map((stat, index) => (
          <div key={index} className="min-w-0 rounded-xl border border-border bg-surface p-4">
            {stat ? (
              <>
                <p className={cn('mb-1 truncate text-xs font-semibold uppercase tracking-wide', stat.color)}>
                  {stat.title}
                </p>
                {/* The number and its comparison share a line, wrapping only when the card is too narrow. */}
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <p className="text-xl font-bold tabular-nums text-text">{stat.value}</p>
                  {stat.change !== null && (
                    <span className="flex items-center gap-1.5 text-xs text-text-subtle">
                      <Badge tone={stat.change < 0 ? 'danger' : 'success'}>{formatChange(stat.change)}</Badge>
                      vs previous {windowDays ?? 30} days
                    </span>
                  )}
                </div>
              </>
            ) : (
              <div className="animate-pulse">
                <div className="h-3 w-20 rounded bg-surface-sunken" />
                <div className="mt-2 h-6 w-32 rounded bg-surface-sunken" />
              </div>
            )}
          </div>
        ))}
      </div>

      {/* Agency Clients Overview when viewing all clients */}
      {isAgency && selectedClientId === 'all' && (
        <section className="mb-6 overflow-hidden rounded-2xl border border-border bg-surface">
          <SectionHeader title="Clients overview">
            <Link href="/clients" className="text-sm font-medium text-brand no-underline hover:underline">
              Manage clients
            </Link>
          </SectionHeader>
          {clientsLoading ? (
            <RowSkeletons />
          ) : clients.length === 0 ? (
            <EmptyState
              title="No clients yet"
              description="Add a client to manage their social channels and filter dashboard performance."
              action={
                <Link href="/clients" className={linkButton('primary')}>
                  Add client
                </Link>
              }
            />
          ) : (
            <div className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-3">
              {clients.map((client) => {
                const channels = client.socialAccounts || [];
                const platforms = Array.from(new Set(channels.map((a) => a.platform)));
                return (
                  <div
                    key={client.id}
                    className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-surface-muted/40 p-4 transition-colors hover:border-border-strong"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-3">
                        {client.logoUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={client.logoUrl}
                            alt={client.name}
                            className="size-10 shrink-0 rounded-lg object-cover ring-1 ring-border"
                          />
                        ) : (
                          <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-brand/15 text-sm font-bold text-brand">
                            {client.name.charAt(0).toUpperCase()}
                          </span>
                        )}
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-text">{client.name}</p>
                          <p className="truncate text-xs text-text-subtle">
                            {channels.length} channel{channels.length === 1 ? '' : 's'}
                          </p>
                        </div>
                      </div>
                      <Badge tone={client.isActive === false ? 'neutral' : 'success'}>
                        {client.isActive === false ? 'Inactive' : 'Active'}
                      </Badge>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-1">
                      <PlatformStack platforms={platforms} />
                      <div className="ml-auto flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleClientFilterChange(client.id)}
                          className="rounded-lg border border-border bg-surface px-2.5 py-1 text-xs font-medium text-text transition-colors hover:border-border-strong hover:bg-surface-muted"
                        >
                          Filter
                        </button>
                        <Link
                          href={`/clients/${client.id}`}
                          className="rounded-lg bg-accent/10 px-2.5 py-1 text-xs font-semibold text-brand no-underline transition-colors hover:bg-accent hover:text-accent-text"
                        >
                          Open
                        </Link>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <section className="overflow-hidden rounded-2xl border border-border bg-surface lg:col-span-2">
          <SectionHeader title="Recent posts performance">
            {canAccessPage('analytics') && (
              <Link href="/analytics" className="text-sm font-medium text-brand no-underline hover:underline">
                View analytics
              </Link>
            )}
          </SectionHeader>
          {isLoading ? (
            <RowSkeletons />
          ) : data && data.recentPosts.length > 0 ? (
            <div className="divide-y divide-border">
              {data.recentPosts.map((post) => (
                // Two separate controls side by side (a button can't hold another link): the
                // row opens the quick figures, "Open" goes to the post itself.
                <div key={post.id} className="flex items-center transition-colors hover:bg-surface-muted">
                <button
                  type="button"
                  onClick={() => setOpenPost(post)}
                  className="flex min-w-0 flex-1 items-center gap-4 py-3.5 pl-5 text-left"
                >
                  <PlatformStack platforms={post.platforms} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-text">{post.title}</p>
                    <p className="mt-0.5 truncate text-xs text-text-subtle">
                      {formatWhen(post.createdAt)}
                      {post.client ? ` · ${post.client.name}` : ''}
                    </p>
                  </div>

                  {/* Reach is the figure worth scanning down the column; the rest
                      join it only when there is room, and all of them are in the
                      dialog either way. */}
                  <div className="flex shrink-0 items-center gap-5 text-right tabular-nums">
                    <Metric label="Reach" value={post.reach} />
                    {/* Wide when the card is full width (below lg), tight beside Coming up at lg,
                        wide again from xl. */}
                    <Metric label="Views" value={post.views} className="hidden sm:block lg:hidden xl:block" />
                    <Metric label="Engagement" value={post.engagement} className="hidden sm:block" />
                    <Metric label="Likes" value={post.likes} className="hidden xl:block" />
                    <Metric label="Comments" value={post.comments} className="hidden xl:block" />
                  </div>
                </button>
                <Link
                  href={`/posts/${post.id}`}
                  aria-label={`Open post: ${post.title}`}
                  className="group mx-4 inline-flex shrink-0 items-center gap-1 rounded-lg bg-accent/10 px-3 py-1.5 text-xs font-semibold text-brand no-underline transition-colors hover:bg-accent hover:text-accent-text"
                >
                  Open
                  {/* The arrow leans toward the corner on hover, to say "goes somewhere". */}
                  <ArrowOutwardIcon
                    sx={{ fontSize: 14 }}
                    className="transition-transform group-hover:-translate-y-px group-hover:translate-x-px"
                  />
                </Link>
                </div>
              ))}
            </div>
          ) : (
            <EmptyState
              title="No published posts yet"
              description="Once a post goes out, its reach and engagement show up here."
              action={
                canCreatePosts ? (
                  <Link href="/posts/create" className={linkButton('secondary')}>
                    Create your first post
                  </Link>
                ) : undefined
              }
            />
          )}
        </section>

        <section className="overflow-hidden rounded-2xl border border-border bg-surface">
          <SectionHeader title="Coming up">
            {data && data.upcomingPosts && data.upcomingPosts.length > 0 ? (
              <Link href="/posts/scheduled" className="text-sm font-medium text-brand no-underline hover:underline">
              See all
            </Link>): ""}
            
          </SectionHeader>
          {isLoading ? (
            <RowSkeletons />
          ) : data && data.upcomingPosts.length > 0 ? (
            <div className="divide-y divide-border">
              {data?.upcomingPosts?.map((post) => {
                const when = new Date(post.scheduledFor);
                const valid = !isNaN(when.getTime());
                return (
                  <div key={post.id} className="flex items-center gap-3.5 px-5 py-3.5">
                    {/* A calendar leaf: the day is what people scan for. */}
                    <div className="flex w-11 shrink-0 flex-col items-center rounded-lg border border-border py-1 leading-none">
                      <span className="text-[10px] font-semibold uppercase text-brand">
                        {valid ? when.toLocaleDateString(undefined, { month: 'short' }) : '—'}
                      </span>
                      <span className="mt-0.5 text-base font-semibold text-text">
                        {valid ? when.getDate() : ''}
                      </span>
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-text">{post.title}</p>
                      <p className="mt-0.5 text-xs text-text-subtle">
                        {valid
                          ? when.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
                          : '—'}
                        {post.client ? ` · ${post.client.name}` : ''}
                      </p>
                    </div>
                    <PlatformStack platforms={post.platforms} />
                  </div>
                );
              })}
            </div>
          ) : (
            <EmptyState
              title="Nothing scheduled"
              description="Plan a few posts ahead and they'll line up here."
              action={
                <Link href="/calendar" className={linkButton('secondary')}>
                  Open calendar
                </Link>
              }
            />
          )}
        </section>
      </div>

      {/* Everything the row could not hold: every measure, and which channel each
          figure came from. */}
      <Modal
        open={!!openPost}
        onClose={() => setOpenPost(null)}
        size="md"
        title={openPost?.title}
        footer={
          openPost ? (
            <>
              <Button onClick={() => setOpenPost(null)}>Close</Button>
              <Button
                variant="primary"
                icon={<OpenIcon sx={{ fontSize: 16 }} />}
                onClick={() => router.push(`/posts/${openPost.id}`)}
              >
                Open post
              </Button>
            </>
          ) : undefined
        }
      >
        {openPost && (() => {
          // With several channels the tiles are combined and each channel keeps its own split; with
          // one channel the two would be the same figures, so only the tiles show.
          const multi = openPost.platformBreakdown.length > 1;
          // Each channel's reach against the best one.
          const maxReach = Math.max(1, ...openPost.platformBreakdown.map((pb) => pb.reach));
          return (
            <div className="flex flex-col gap-5">
              <p className="text-xs text-text-muted">
                Published {formatWhen(openPost.createdAt)}
                {openPost.client ? ` · ${openPost.client.name}` : ''}
              </p>

              {/* How people reacted */}
              <div>
              {multi && (
                <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-text-subtle">
                  Total across channels
                </p>
              )}
              <div className="grid grid-cols-3 gap-3">
                {(
                  [
                    ['Likes', openPost.likes, <LikeIcon key="l" sx={{ fontSize: 16 }} />],
                    ['Comments', openPost.comments, <CommentIcon key="c" sx={{ fontSize: 16 }} />],
                    ['Shares', openPost.shares, <ShareIcon key="s" sx={{ fontSize: 16 }} />],
                  ] as [string, number, React.ReactNode][]
                ).map(([label, value, icon]) => (
                  <div key={label} className="flex items-center gap-2.5 rounded-[10px] border border-border px-3 py-2.5">
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent/10 text-brand">
                      {icon}
                    </span>
                    <div>
                      <p className="text-base font-semibold tabular-nums text-text">{formatCompact(value)}</p>
                      <p className="text-[11px] text-text-subtle">{label}</p>
                    </div>
                  </div>
                ))}
              </div>
              </div>

              {/* Which channel the figures came from */}
              {openPost.platformBreakdown.length > 0 && (
                <div>
                  <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-text-subtle">By channel</p>
                  <div className="flex flex-col gap-2">
                    {openPost.platformBreakdown.map((pb, idx) => (
                      <div key={`${pb.platform}-${idx}`} className="rounded-[10px] border border-border p-3">
                        <div className="flex items-center gap-3">
                          <span
                            className="flex size-8 shrink-0 items-center justify-center rounded-full text-white"
                            style={{ background: getPlatformColor(pb.platform) }}
                          >
                            <PlatformIcon platform={pb.platform} sx={{ fontSize: 16 }} />
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium text-text">{getPlatformName(pb.platform)}</p>
                            {pb.accountName && (
                              <p className="truncate text-xs text-text-subtle">{pb.accountName}</p>
                            )}
                          </div>
                          <div className="flex shrink-0 gap-4 text-right tabular-nums">
                            {(
                              [
                                ['Reach', pb.reach],
                                ['Engagement', pb.engagement],
                                ['Views', pb.views],
                              ] as [string, number][]
                            ).map(([label, value]) => (
                              <div key={label} className="min-w-[44px]">
                                <p className="text-sm font-semibold text-text">{formatCompact(value)}</p>
                                <p className="text-[10px] text-text-subtle">{label}</p>
                              </div>
                            ))}
                          </div>
                        </div>
                        {/* This channel's share of the totals above */}
                        {multi && (
                          <div className="mt-2.5 flex gap-4 border-t border-border pt-2.5 text-xs tabular-nums text-text-muted">
                            <span className="inline-flex items-center gap-1" title="Likes">
                              <LikeIcon sx={{ fontSize: 14 }} /> {formatCompact(pb.likes)}
                            </span>
                            <span className="inline-flex items-center gap-1" title="Comments">
                              <CommentIcon sx={{ fontSize: 14 }} /> {formatCompact(pb.comments)}
                            </span>
                            <span className="inline-flex items-center gap-1" title="Shares">
                              <ShareIcon sx={{ fontSize: 14 }} /> {formatCompact(pb.shares)}
                            </span>
                          </div>
                        )}
                        {/* Reach against the best channel; one channel has nothing to compare with. */}
                        {multi && (
                          <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-surface-sunken">
                            <div
                              className="h-full rounded-full"
                              style={{
                                width: `${Math.round((pb.reach / maxReach) * 100)}%`,
                                background: getPlatformColor(pb.platform),
                              }}
                            />
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          );
        })()}
      </Modal>
    </>
  );
}
