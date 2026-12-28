'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  CardBody,
  EmptyState,
  IconButton,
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
  Tooltip,
} from '@/components/ui';
import {
  TrendingUp,
  Visibility,
  ThumbUp,
  Comment,
  Share,
  Bookmark,
  Link as LinkIcon,
  PlayArrow,
  Sync as SyncIcon,
  Refresh as RefreshIcon,
  Download as DownloadIcon,
  Percent as PercentIcon,
  ArrowUpward as ArrowUpIcon,
  ArrowDownward as ArrowDownIcon,
} from '@/components/icons';
import api from '@/services/api';
import { usePlanLimits } from '@/hooks/usePlanLimits';
import { managesClients } from '@/utils/accountType';
import { HelpButton } from '@/components/help/HelpProvider';
import { getUser } from '@/services/auth';
import { useSearchParams } from 'next/navigation';
import { PLATFORMS, PlatformIcon, getPlatformColor, getPlatformName } from '@/config/platforms';
import dynamic from 'next/dynamic';

const PerformanceTrendChart = dynamic(() => import('@/components/charts/PerformanceTrendChart'), {
  ssr: false,
  loading: () => <div className="h-64 animate-pulse rounded-xl bg-surface-muted" />,
});

/** A URL that is an image, so it can be shown as a thumbnail (a video cannot). */
const IMAGE_URL = /\.(jpe?g|png|gif|webp|avif)(\?|$)/i;

interface SocialAccount {
  id: string;
  platform: string;
  accountName: string;
  accountId: string;
  profileImageUrl?: string;
  followerCount?: number;
  isActive: boolean;
  /** Connected, but beyond what the current plan covers. Set by the server. */
  isOverPlanLimit?: boolean;
}

interface PostAnalytics {
  impressions: number;
  reach: number;
  engagement: number;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
  clicks: number;
  videoViews?: number;
}

interface PostWithAnalytics {
  id: string;
  title?: string;
  content?: string;
  contentType: string;
  mediaUrls?: string[];
  createdAt?: string;
  publishedAt?: string;
  client?: {
    id: string;
    name: string;
    companyName?: string;
  };
  platforms?: Array<{
    id: string;
    platform: string;
    accountName: string;
    platformPostId?: string;
    publishedAt?: string;
    analytics: any;
  }>;
  analytics: PostAnalytics;
}

interface AnalyticsData {
  summary: PostAnalytics;
  posts: PostWithAnalytics[];
  totalPosts: number;
}

// Derived from the shared channel catalogue so a newly supported channel shows up in
// analytics with the right colour and glyph without another map to update here.
const platformColors: Record<string, string> = Object.fromEntries(
  PLATFORMS.map(platform => [platform.id, platform.color]),
);

const platformIcons: Record<string, string> = Object.fromEntries(
  PLATFORMS.map(platform => [platform.id, platform.emoji]),
);

export default function AnalyticsPage() {
  const searchParams = useSearchParams();
  const [user, setUser] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [socialAccounts, setSocialAccounts] = useState<SocialAccount[]>([]);
  // The sidebar opens a channel's Insights by naming it here, so the page arrives
  // already narrowed to that account rather than to "all".
  const [selectedAccount, setSelectedAccount] = useState<string>(
    searchParams?.get('account') || 'all',
  );
  const [syncDays, setSyncDays] = useState(30);
  const { limits: planLimits, isActual: planKnown } = usePlanLimits();
  const analyticsDays = planLimits.analyticsDays ?? -1;
  // Absent means included, matching the server's rule: only an explicit false
  // withholds. The export route asserts this capability, so without the gate
  // the button was live and failed with a 403 after the click.
  const canExport = !planKnown || planLimits.hasAdvancedAnalytics !== false;

  /**
   * What is left of today's refresh allowance.
   *
   * The scheduled runs and these buttons draw on the same allowance, so this is
   * read rather than assumed: without it the button stayed live and answered
   * 403 once the schedule had already used today's run.
   */
  const [syncQuota, setSyncQuota] = useState<{
    max: number;
    used: number;
    remaining: number;
    unlimited: boolean;
  } | null>(null);
  const syncExhausted = Boolean(syncQuota) && !syncQuota!.unlimited && syncQuota!.remaining <= 0;
  const [analyticsData, setAnalyticsData] = useState<AnalyticsData | null>(null);
  // True on every fetch, not only the first: switching channel used to leave the
  // previous channel's numbers on screen, with no sign anything was happening.
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const [clients, setClients] = useState<any[]>([]);
  const [selectedClient, setSelectedClient] = useState<string>('');
  const [loadingAccounts, setLoadingAccounts] = useState(false);
  const [syncingAccount, setSyncingAccount] = useState<string | null>(null);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  // Post Performance pagination — the table can run to hundreds of rows.
  const [postsPage, setPostsPage] = useState(0);
  const [postsPerPage, setPostsPerPage] = useState(10);
  // The all-posts table sorts on any number; best first by default.
  const [sortKey, setSortKey] = useState<'engagement' | 'impressions' | 'reach' | 'rate' | 'date'>('engagement');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  const router = useRouter();

  /**
   * The row that has been opened. Held here rather than routed to, so reading a
   * post's detail does not cost the table its filters, its page, and the scroll
   * position that took a moment to find.
   */
  const [openedPost, setOpenedPost] = useState<PostWithAnalytics | null>(null);

  useEffect(() => {
    loadInitialData();
  }, []);

  useEffect(() => {
    if (selectedClient) {
      loadClientSocialAccounts();
    } else {
      setSocialAccounts([]);
      setSelectedAccount('all');
      setAnalyticsData(null);
    }
  }, [selectedClient]);

  useEffect(() => {
    // Only load analytics if we have a client selected and social accounts loaded
    if (selectedClient && socialAccounts.length >= 0) {
      loadAnalytics();
    }
  }, [selectedAccount, selectedClient, socialAccounts]);

  const loadInitialData = async () => {
    try {
      setLoading(true);
      setError(null);

      // Get user from localStorage
      const storedUser = getUser();
      setUser(storedUser);

      // Whether this account manages clients comes from its account type, which
      // the platform owner controls — so a type added later (creator, and
      // whatever follows) behaves like a single-brand workspace by default
      // instead of falling through both branches and loading nothing.
      if (managesClients(storedUser)) {
        const clientsResponse = await api.getClients();
        setClients(clientsResponse.data);
      } else {
        const accountsResponse = await api.getSocialAccounts();
        const accounts = accountsResponse.data.filter((acc: SocialAccount) => acc.isActive);
        setSocialAccounts(accounts);
        // A single-brand workspace has one set of accounts: load them straight away.
        setSelectedClient('self');
      }
    } catch (err: any) {
      console.error('Error loading initial data:', err);
      setError(err.response?.data?.message || 'Failed to load data');
    } finally {
      setLoading(false);
    }
  };

  const loadClientSocialAccounts = async () => {
    try {
      setLoadingAccounts(true);
      setError(null);
      setSelectedAccount('all');

      if (selectedClient === 'self') {
        // Load organization's own social accounts
        const accountsResponse = await api.getSocialAccounts();
        const accounts = accountsResponse.data.filter((acc: SocialAccount) => acc.isActive);
        setSocialAccounts(accounts);
      } else {
        // Load client's social accounts
        const accountsResponse = await api.getSocialAccountsByClient(selectedClient);
        const accounts = accountsResponse.data.filter((acc: SocialAccount) => acc.isActive);
        setSocialAccounts(accounts);
      }
    } catch (err: any) {
      console.error('Error loading social accounts:', err);
      setError(err.response?.data?.message || 'Failed to load social accounts');
      setSocialAccounts([]);
    } finally {
      setLoadingAccounts(false);
    }
  };

  // A new filter can leave you on a page that no longer exists.
  useEffect(() => {
    setPostsPage(0);
  }, [analyticsData, selectedAccount, selectedClient]);

  /** `quiet` reloads in place, behind a refresh the person already sees running. */
  const loadAnalytics = async (quiet = false) => {
    try {
      setError(null);

      // Don't load if no client selected
      if (!selectedClient) {
        return;
      }

      const params: any = {};

      if (selectedAccount !== 'all') {
        params.socialAccountId = selectedAccount;
      }

      if (selectedClient && selectedClient !== 'self' && selectedClient !== '') {
        params.clientId = selectedClient;
      }

      if (!quiet) setAnalyticsLoading(true);
      const response = await api.getAnalytics(params);
      setAnalyticsData(response.data);

      // Best effort: the page still works without it, the buttons just cannot
      // say why they are unavailable.
      api
        .getSyncQuota()
        .then((quota) => setSyncQuota(quota.data ?? null))
        .catch(() => setSyncQuota(null));
    } catch (err: any) {
      console.error('Error loading analytics:', err);
      setError(err.response?.data?.message || 'Failed to load analytics');
    } finally {
      setAnalyticsLoading(false);
    }
  };

  const handleAccountChange = (event: React.ChangeEvent<HTMLSelectElement>) => {
    setSelectedAccount(event.target.value);
  };

  const handleClientChange = (event: React.ChangeEvent<HTMLSelectElement>) => {
    setSelectedClient(event.target.value);
  };

  const formatNumber = (num: number) => {
    if (num >= 1000000) {
      return `${(num / 1000000).toFixed(1)}M`;
    }
    if (num >= 1000) {
      return `${(num / 1000).toFixed(1)}K`;
    }
    return num.toString();
  };

  const calculateEngagementRate = (analytics: PostAnalytics) => {
    // Reach is the better denominator, but platforms that do not report it
    // (TikTok) still give impressions — otherwise every one of their posts
    // reads as 0% however well it did.
    const audience = analytics.reach || analytics.impressions || 0;
    if (audience === 0) return '0';
    return ((analytics.engagement / audience) * 100).toFixed(2);
  };

  // How far back a sync reaches. The platforms are queried per request, so this is a
  // deliberate choice rather than a fixed window: a wider range costs more API calls.
  useEffect(() => {
    // 30 days is the default, and on a 7-day plan that window is not the
    // customer's to import. Fall back to the widest one the plan covers.
    if (analyticsDays !== -1 && syncDays > analyticsDays) {
      setSyncDays(analyticsDays);
    }
  }, [analyticsDays, syncDays]);

  // The fixed windows, plus the plan's own retention where that is narrower than
  // any of them. A plan that keeps 7 days had no option it was allowed to pick,
  // so the select sat on a value it did not offer and rendered blank.
  const SYNC_WINDOWS = useMemo(() => {
    const windows = [
      { days: 30, label: 'Last 30 days' },
      { days: 90, label: 'Last 3 months' },
      { days: 180, label: 'Last 6 months' },
      { days: 365, label: 'Last year' },
    ];

    if (analyticsDays > 0 && !windows.some((window) => window.days === analyticsDays)) {
      windows.unshift({ days: analyticsDays, label: `Last ${analyticsDays} days` });
    }

    return windows.sort((a, b) => a.days - b.days);
  }, [analyticsDays]);

  const handleSyncPosts = async (accountId: string) => {
    try {
      setSyncingAccount(accountId);
      setSyncMessage(null);
      setError(null);

      const response = await api.syncPlatformPosts(accountId, { days: syncDays });

      setSyncMessage(`Successfully synced ${response.data.postsImported} posts (${response.data.postsFound} found)`);

      // Reload analytics after sync
      await loadAnalytics(true);

      // Clear success message after 5 seconds
      setTimeout(() => setSyncMessage(null), 5000);
    } catch (err: any) {
      console.error('Error syncing posts:', err);
      setError(err.response?.data?.message || 'Failed to sync posts');
    } finally {
      setSyncingAccount(null);
    }
  };

  const handleSyncAllAccounts = async () => {
    try {
      setError(null);
      setSyncMessage(null);

      let totalSynced = 0;
      let totalFound = 0;

      // Channels the plan no longer covers are skipped rather than attempted:
      // the server refuses them, so asking anyway just spends a round trip per
      // channel to be told no.
      const syncable = socialAccounts.filter((account) => !account.isOverPlanLimit);
      const skipped = socialAccounts.length - syncable.length;

      for (const account of syncable) {
        setSyncingAccount(account.id);
        try {
          const response = await api.syncPlatformPosts(account.id, { days: syncDays });
          totalSynced += response.data.postsImported;
          totalFound += response.data.postsFound;
        } catch (err) {
          console.error(`Failed to sync account ${account.accountName}:`, err);
        }
      }

      // Say what was skipped, or the counts look wrong to somebody who can see
      // four channels and knows only two were touched.
      setSyncMessage(
        `Synced ${totalSynced} posts across ${syncable.length} ` +
          `${syncable.length === 1 ? 'channel' : 'channels'} (${totalFound} found)` +
          (skipped > 0
            ? ` · ${skipped} skipped — not covered by your plan`
            : ''),
      );

      // Reload analytics after sync
      await loadAnalytics(true);

      // Clear success message after 5 seconds
      setTimeout(() => setSyncMessage(null), 5000);
    } catch (err: any) {
      console.error('Error syncing all accounts:', err);
      setError(err.response?.data?.message || 'Failed to sync all accounts');
    } finally {
      setSyncingAccount(null);
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <Loading />
      </div>
    );
  }

  /**
   * Download the numbers as a spreadsheet. The response is a file rather than
   * JSON, so it is fetched as a blob and handed to the browser through a
   * throwaway object URL — revoked straight after, or the blob leaks for the life
   * of the page.
   */
  const exportCsv = async () => {
    setExporting(true);
    try {
      const response = await api.exportAnalyticsCsv({
        clientId: selectedClient && selectedClient !== 'self' ? selectedClient : undefined,
        socialAccountId: selectedAccount && selectedAccount !== 'all' ? selectedAccount : undefined,
      });

      const url = window.URL.createObjectURL(new Blob([response.data], { type: 'text/csv' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `soocify-analytics-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not export the analytics');
    } finally {
      setExporting(false);
    }
  };

  const summary = analyticsData?.summary;
  const posts = analyticsData?.posts ?? [];

  /** The headline numbers, in the order people read them. */
  const headline = summary
    ? [
        { label: 'Impressions', value: formatNumber(summary.impressions), Icon: Visibility },
        { label: 'Reach', value: formatNumber(summary.reach), Icon: TrendingUp },
        { label: 'Engagement', value: formatNumber(summary.engagement), Icon: ThumbUp },
        { label: 'Engagement rate', value: `${calculateEngagementRate(summary)}%`, Icon: PercentIcon },
      ]
    : [];

  /** How the engagement splits, largest first, as a share of the biggest. */
  const breakdown = summary
    ? [
        { label: 'Likes', value: summary.likes || 0, Icon: ThumbUp },
        { label: 'Comments', value: summary.comments || 0, Icon: Comment },
        { label: 'Shares', value: summary.shares || 0, Icon: Share },
        { label: 'Saves', value: summary.saves || 0, Icon: Bookmark },
        { label: 'Clicks', value: summary.clicks || 0, Icon: LinkIcon },
        { label: 'Video views', value: summary.videoViews || 0, Icon: PlayArrow },
      ].sort((a, b) => b.value - a.value)
    : [];
  const breakdownMax = Math.max(1, ...breakdown.map((item) => item.value));

  const rateOf = (post: PostWithAnalytics) => parseFloat(calculateEngagementRate(post.analytics));
  /** The posts worth looking at first: the most engaged-with, if any were. */
  const topPosts = [...posts]
    .filter((post) => (post.analytics?.engagement || 0) > 0)
    .sort((a, b) => b.analytics.engagement - a.analytics.engagement)
    .slice(0, 5);

  const sortValue = (post: PostWithAnalytics): number =>
    sortKey === 'rate'
      ? rateOf(post)
      : sortKey === 'date'
        ? new Date(post.publishedAt || post.createdAt || 0).getTime()
        : Number(post.analytics?.[sortKey] || 0);
  const sortedPosts = [...posts].sort((a, b) =>
    sortDir === 'desc' ? sortValue(b) - sortValue(a) : sortValue(a) - sortValue(b),
  );
  const pagePosts = sortedPosts.slice(postsPage * postsPerPage, postsPage * postsPerPage + postsPerPage);

  const sortBy = (key: typeof sortKey) => {
    if (key === sortKey) setSortDir(sortDir === 'desc' ? 'asc' : 'desc');
    else {
      setSortKey(key);
      setSortDir('desc');
    }
    setPostsPage(0);
  };

  /** A header that sorts the table, saying which way it currently does. */
  const SortHeader = ({ label, field }: { label: string; field: typeof sortKey }) => (
    <TH className="text-right">
      <button
        type="button"
        onClick={() => sortBy(field)}
        className="inline-flex items-center gap-1 font-inherit text-inherit hover:text-text"
        aria-sort={sortKey === field ? (sortDir === 'desc' ? 'descending' : 'ascending') : 'none'}
      >
        {label}
        {sortKey === field &&
          (sortDir === 'desc' ? (
            <ArrowDownIcon style={{ fontSize: 14 }} />
          ) : (
            <ArrowUpIcon style={{ fontSize: 14 }} />
          ))}
      </button>
    </TH>
  );

  /** A post's first image, or its channel's logo where it has none to show. */
  const Thumb = ({ post, size = 40 }: { post: PostWithAnalytics; size?: number }) => {
    const image = post.mediaUrls?.find((url) => IMAGE_URL.test(url));
    const platform = post.platforms?.[0]?.platform;
    return image ? (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={image}
        alt=""
        className="shrink-0 rounded-lg border border-border object-cover"
        style={{ width: size, height: size }}
      />
    ) : (
      <span
        className="grid shrink-0 place-items-center rounded-lg border border-border bg-surface-muted"
        style={{ width: size, height: size }}
      >
        <PlatformIcon platform={platform} sx={{ fontSize: size * 0.45, color: getPlatformColor(platform) }} />
      </span>
    );
  };

  const ChannelLogos = ({ post }: { post: PostWithAnalytics }) => (
    <span className="flex -space-x-1">
      {(post.platforms || []).map((platform) => (
        <span
          key={platform.id}
          title={`${getPlatformName(platform.platform)} · ${platform.accountName}`}
          className="grid size-6 place-items-center rounded-full border-2 border-surface bg-surface-muted"
        >
          <PlatformIcon
            platform={platform.platform}
            sx={{ fontSize: 13, color: getPlatformColor(platform.platform) }}
          />
        </span>
      ))}
    </span>
  );

  const canRefresh = selectedClient && socialAccounts.length > 0;
  const refreshTitle = syncExhausted
    ? 'Your plan’s refreshes for today have been used. Upgrade to refresh more often.'
    : syncQuota && !syncQuota.unlimited
      ? `${syncQuota.remaining} of ${syncQuota.max} refresh${syncQuota.max === 1 ? '' : 'es'} left today`
      : 'Fetch the latest numbers from every channel';

  return (
    <>
      <div className="w-full">
        {/* Header: what this is, what it covers, and the two things you can do. */}
        <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="text-[22px] font-semibold tracking-tight text-text">Analytics</h1>
              <HelpButton topic="analytics" />
            </div>
            <p className="mt-1 text-sm text-text-muted">
              {analyticsData
                ? `How your posts are doing${
                    analyticsDays > 0 ? ` over the last ${analyticsDays} days` : ''
                  }, across ${analyticsData.totalPosts} published post${analyticsData.totalPosts === 1 ? '' : 's'}.`
                : managesClients(user)
                  ? 'Choose a client to see how their posts are doing.'
                  : 'How your posts are doing.'}
            </p>
          </div>

          <div className="flex flex-wrap items-end gap-2">
            {managesClients(user) && (
              <Select
                aria-label="Client"
                fieldClassName="min-w-[180px]"
                value={selectedClient}
                onChange={handleClientChange}
              >
                <option value="" disabled>
                  Choose a client
                </option>
                {clients.map((client) => (
                  <option key={client.id} value={client.id}>
                    {client.name}
                  </option>
                ))}
              </Select>
            )}
            <Select
              aria-label="Channel"
              fieldClassName="min-w-[200px]"
              value={selectedAccount}
              onChange={handleAccountChange}
              disabled={!selectedClient || loadingAccounts}
            >
              <option value="all">All channels</option>
              {socialAccounts.map((account) => {
                // Selectable but empty is the worst of both: the server leaves an
                // over-limit channel's readings out, so say why instead.
                const overLimit = Boolean(account.isOverPlanLimit);
                return (
                  <option key={account.id} value={account.id} disabled={overLimit}>
                    {account.accountName} · {getPlatformName(account.platform)}
                    {overLimit ? ' (over plan limit)' : ''}
                  </option>
                );
              })}
            </Select>
            {canRefresh && (
              <Tooltip title={refreshTitle}>
                <Button
                  icon={<SyncIcon fontSize="small" />}
                  onClick={handleSyncAllAccounts}
                  loading={!!syncingAccount}
                  disabled={syncExhausted}
                >
                  Refresh data
                </Button>
              </Tooltip>
            )}
            <Tooltip title={canExport ? 'Download every post’s numbers as a spreadsheet' : 'CSV export is not included in your plan'}>
              <Button
                icon={<DownloadIcon fontSize="small" />}
                onClick={exportCsv}
                loading={exporting}
                disabled={!canExport || !analyticsData}
              >
                Export
              </Button>
            </Tooltip>
          </div>
        </div>

        {error && (
          <Alert tone="danger" className="mb-6" onClose={() => setError(null)}>
            {error}
          </Alert>
        )}
        {syncMessage && (
          <Alert tone="success" className="mb-6" onClose={() => setSyncMessage(null)}>
            {syncMessage}
          </Alert>
        )}

        {managesClients(user) && !selectedClient && (
          <Card>
            <EmptyState
              title="Choose a client"
              description="Pick a client above to see how their channels and posts are doing."
            />
          </Card>
        )}

        {selectedClient && socialAccounts.length === 0 && !loadingAccounts && (
          <Card>
            <EmptyState
              title="No channels connected yet"
              description="Analytics come from connected channels. Connect one and publish a post to see numbers here."
              action={
                <Button variant="primary" onClick={() => router.push('/social-accounts')}>
                  Connect a channel
                </Button>
              }
            />
          </Card>
        )}

        {/* Placeholders in the shape of what is coming, so nothing below jumps when the
            numbers arrive. Data sources waits too: shown alone it sat at the top and
            was then shoved down the page. */}
        {canRefresh && (analyticsLoading || (!analyticsData && !error)) && (
          <div aria-busy="true" aria-label="Loading analytics" className="animate-pulse">
            <div className="mb-6 grid grid-cols-2 overflow-hidden rounded-2xl border border-border bg-surface lg:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <div
                  key={i}
                  className={`border-border p-5 ${i % 2 ? 'border-l' : ''} ${i > 1 ? 'border-t lg:border-t-0' : ''} ${
                    i === 2 ? 'lg:border-l' : ''
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <div className="h-3.5 w-20 rounded bg-surface-sunken" />
                    <div className="size-8 rounded-lg bg-surface-sunken" />
                  </div>
                  <div className="mt-2 h-7 w-16 rounded bg-surface-sunken" />
                </div>
              ))}
            </div>
            <div className="mb-6 grid gap-6 lg:grid-cols-3">
              <div className="rounded-2xl border border-border bg-surface lg:col-span-2">
                <div className="border-b border-border px-5 py-4">
                  <div className="h-4 w-24 rounded bg-surface-sunken" />
                </div>
                {[0, 1, 2, 3, 4].map((i) => (
                  <div key={i} className="flex items-center gap-4 border-b border-border px-5 py-3 last:border-0">
                    <div className="size-10 rounded-lg bg-surface-sunken" />
                    <div className="flex-1">
                      <div className="h-3.5 w-2/3 rounded bg-surface-sunken" />
                      <div className="mt-2 h-3 w-1/4 rounded bg-surface-sunken" />
                    </div>
                    <div className="h-4 w-10 rounded bg-surface-sunken" />
                  </div>
                ))}
              </div>
              <div className="rounded-2xl border border-border bg-surface">
                <div className="border-b border-border px-5 py-4">
                  <div className="h-4 w-36 rounded bg-surface-sunken" />
                </div>
                <div className="space-y-4 px-5 py-4">
                  {[0, 1, 2, 3, 4, 5].map((i) => (
                    <div key={i}>
                      <div className="mb-2 flex justify-between">
                        <div className="h-3 w-20 rounded bg-surface-sunken" />
                        <div className="h-3 w-8 rounded bg-surface-sunken" />
                      </div>
                      <div className="h-1.5 rounded-full bg-surface-sunken" />
                    </div>
                  ))}
                </div>
              </div>
            </div>
            <div className="mb-6 h-[420px] rounded-2xl border border-border bg-surface" />
          </div>
        )}

        {analyticsData && !analyticsLoading && (
          <>
            {/* 1. The headline: four numbers read together, in one strip. */}
            <div className="mb-6 grid grid-cols-2 overflow-hidden rounded-2xl border border-border bg-surface lg:grid-cols-4">
              {headline.map(({ label, value, Icon }, index) => (
                <div
                  key={label}
                  className={`border-border p-5 ${index % 2 ? 'border-l' : ''} ${
                    index > 1 ? 'border-t lg:border-t-0' : ''
                  } ${index === 2 ? 'lg:border-l' : ''}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[13px] font-medium text-text-muted">{label}</p>
                    <span className="grid size-8 place-items-center rounded-lg bg-accent/10 text-brand">
                      <Icon style={{ fontSize: 18 }} />
                    </span>
                  </div>
                  <p className="mt-1 text-[28px] font-semibold leading-none tracking-tight tabular-nums text-text">
                    {value}
                  </p>
                </div>
              ))}
            </div>

            {/* 2. What worked, and what kind of engagement it was. */}
            <div className="mb-6 grid gap-6 lg:grid-cols-3">
              <Card className="lg:col-span-1">
                <div className="flex items-center justify-between border-b border-border px-5 py-4">
                  <h2 className="text-[15px] font-semibold text-text">Top posts</h2>
                  <span className="text-xs text-text-subtle">By engagement</span>
                </div>
                {topPosts.length === 0 ? (
                  <EmptyState
                    title="No engagement yet"
                    description="Once your published posts get likes, comments or shares, the best ones show up here."
                  />
                ) : (
                  <ol className="divide-y divide-border">
                    {topPosts.map((post, index) => (
                      <li key={post.id}>
                        <button
                          type="button"
                          onClick={() => setOpenedPost(post)}
                          className="flex w-full items-center gap-4 px-5 py-3 text-left transition-colors hover:bg-surface-muted"
                        >
                          <span className="w-4 shrink-0 text-sm font-semibold text-text-subtle tabular-nums">
                            {index + 1}
                          </span>
                          <Thumb post={post} />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium text-text">
                              {post.title && post.title !== 'Untitled Post'
                                ? post.title
                                : post.content?.slice(0, 80) || 'Untitled post'}
                            </p>
                            <div className="mt-1 flex items-center gap-2 text-xs text-text-subtle">
                              <ChannelLogos post={post} />
                              {(post.publishedAt || post.createdAt) &&
                                new Date(post.publishedAt || post.createdAt!).toLocaleDateString(undefined, {
                                  month: 'short',
                                  day: 'numeric',
                                })}
                            </div>
                          </div>
                          <div className="shrink-0 text-right tabular-nums">
                            <p className="text-sm font-semibold text-text">
                              {formatNumber(post.analytics.engagement)}
                            </p>
                            <p className="text-[11px] text-text-subtle">{rateOf(post)}% rate</p>
                          </div>
                        </button>
                      </li>
                    ))}
                  </ol>
                )}
              </Card>

              <Card>
                <div className="border-b border-border px-5 py-4">
                  <h2 className="text-[15px] font-semibold text-text">Engagement breakdown</h2>
                </div>
                <ul className="space-y-3.5 px-5 py-4">
                  {breakdown.map(({ label, value, Icon }) => (
                    <li key={label}>
                      <div className="mb-1.5 flex items-center justify-between gap-2 text-sm">
                        <span className="flex items-center gap-2 text-text-muted">
                          <Icon style={{ fontSize: 16 }} />
                          {label}
                        </span>
                        <span className="font-semibold tabular-nums text-text">{formatNumber(value)}</span>
                      </div>
                      <div className="h-1.5 overflow-hidden rounded-full bg-surface-muted">
                        <div
                          className="h-full rounded-full bg-accent"
                          style={{ width: `${(value / breakdownMax) * 100}%` }}
                        />
                      </div>
                    </li>
                  ))}
                </ul>
              </Card>
               {/* 5. Where the numbers come from, and refreshing them one by one. Last:
            it is upkeep, not the answer anyone opened this page for. */}
        {canRefresh && !analyticsLoading && (analyticsData || error) && (
          <Card>
            <div className="flex flex-wrap items-end justify-between gap-4 border-b border-border px-5 py-4">
              <div>
                <h2 className="text-[15px] font-semibold text-text">Data sources</h2>
                <p className="mt-0.5 text-xs text-text-muted">
                  Numbers update automatically every night. Refresh a channel to fetch them now.
                  {syncQuota && !syncQuota.unlimited && (
                    <>
                      {' '}
                      {syncQuota.remaining > 0
                        ? `${syncQuota.remaining} of ${syncQuota.max} refresh${syncQuota.max === 1 ? '' : 'es'} left today.`
                        : 'Today’s refreshes are used; they reset at midnight.'}
                    </>
                  )}
                </p>
              </div>
              <Select
                label="Import posts from"
                fieldClassName="min-w-[170px]"
                value={syncDays}
                onChange={(e) => setSyncDays(Number(e.target.value))}
                disabled={!!syncingAccount}
              >
                {SYNC_WINDOWS.map((window) => {
                  // Importing further back than the plan keeps would fetch history
                  // the customer cannot then read, and cost the API calls to do it.
                  const allowed = analyticsDays === -1 || window.days <= analyticsDays;
                  return (
                    <option key={window.days} value={window.days} disabled={!allowed}>
                      {allowed ? window.label : `${window.label} (upgrade)`}
                    </option>
                  );
                })}
              </Select>
            </div>
            <ul className="divide-y divide-border">
              {socialAccounts.map((account) => {
                const overLimit = Boolean(account.isOverPlanLimit);
                return (
                  <li key={account.id} className={`flex items-center gap-3 px-5 py-3 ${overLimit ? 'opacity-55' : ''}`}>
                    <span className="relative shrink-0">
                      <Avatar src={account.profileImageUrl} name={account.accountName} size={36} />
                      <span className="absolute -bottom-0.5 -right-0.5 grid size-4 place-items-center rounded-full border-2 border-surface bg-surface">
                        <PlatformIcon
                          platform={account.platform}
                          sx={{ fontSize: 10, color: getPlatformColor(account.platform) }}
                        />
                      </span>
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-text">{account.accountName}</p>
                      <p className={`text-xs ${overLimit ? 'text-warning' : 'text-text-subtle'}`}>
                        {overLimit
                          ? 'Over plan limit'
                          : `${getPlatformName(account.platform)}${
                              account.followerCount !== undefined
                                ? ` · ${account.followerCount.toLocaleString()} followers`
                                : ''
                            }`}
                      </p>
                    </div>
                    <Tooltip
                      title={
                        overLimit
                          ? 'Not covered by your plan; upgrade to refresh this channel'
                          : syncExhausted
                            ? 'Your plan’s refreshes for today have been used'
                            : `Refresh ${account.accountName}`
                      }
                    >
                      <IconButton
                        label={`Refresh ${account.accountName}`}
                        onClick={() => handleSyncPosts(account.id)}
                        disabled={!!syncingAccount || overLimit || syncExhausted}
                        className={syncingAccount === account.id ? 'animate-spin' : undefined}
                      >
                        <RefreshIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  </li>
                );
              })}
            </ul>
          </Card>
        )}
            </div>

            {/* 3. Over time. */}
            <PerformanceTrendChart posts={posts} />

            {/* 4. Every post, sortable. */}
            <Card className="mb-6">
              {/* Paging sits with the count in the header, where the eye already is, rather
                  than below a table that can run past the fold. */}
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border px-5 py-3">
                <div className="flex items-baseline gap-2">
                  <h2 className="text-[15px] font-semibold text-text">All posts</h2>
                  <span className="text-xs text-text-subtle tabular-nums">
                    {posts.length > postsPerPage
                      ? `${postsPage * postsPerPage + 1}–${Math.min(
                          (postsPage + 1) * postsPerPage,
                          posts.length,
                        )} of ${analyticsData.totalPosts} published`
                      : `${analyticsData.totalPosts} published`}
                  </span>
                </div>
                <Pagination
                  page={postsPage}
                  pageCount={Math.max(1, Math.ceil(posts.length / postsPerPage))}
                  onChange={setPostsPage}
                />
              </div>
              <div className="overflow-x-auto">
                <Table>
                  <THead>
                    <TR>
                      <TH>Post</TH>
                      <SortHeader label="Published" field="date" />
                      <SortHeader label="Impressions" field="impressions" />
                      <SortHeader label="Reach" field="reach" />
                      <SortHeader label="Engagement" field="engagement" />
                      <SortHeader label="Rate" field="rate" />
                    </TR>
                  </THead>
                  <TBody>
                    {posts.length === 0 ? (
                      <TR>
                        <TD colSpan={6} className="py-10 text-center text-text-muted">
                          No published posts yet. Numbers appear here once posts go out.
                        </TD>
                      </TR>
                    ) : (
                      pagePosts.map((post) => (
                        <TR
                          key={post.id}
                          interactive
                          className="group"
                          role="link"
                          tabIndex={0}
                          aria-label={`Open details for ${post.title || 'untitled post'}`}
                          onClick={() => setOpenedPost(post)}
                          // Rows are reachable by keyboard too.
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' || event.key === ' ') {
                              event.preventDefault();
                              setOpenedPost(post);
                            }
                          }}
                        >
                          <TD>
                            <div className="flex min-w-[260px] items-center gap-3">
                              <Thumb post={post} size={36} />
                              <div className="min-w-0">
                                <p className="max-w-[320px] truncate text-sm font-medium text-text group-hover:underline">
                                  {post.title && post.title !== 'Untitled Post'
                                    ? post.title
                                    : post.content?.slice(0, 60) || 'Untitled post'}
                                </p>
                                <div className="mt-0.5 flex items-center gap-2">
                                  <ChannelLogos post={post} />
                                  {post.client && <Badge>{post.client.name}</Badge>}
                                </div>
                              </div>
                            </div>
                          </TD>
                          <TD className="whitespace-nowrap text-right text-text-muted">
                            {(post.publishedAt || post.createdAt) &&
                              new Date(post.publishedAt || post.createdAt!).toLocaleDateString(undefined, {
                                month: 'short',
                                day: 'numeric',
                              })}
                          </TD>
                          <TD className="text-right tabular-nums">{formatNumber(post.analytics.impressions)}</TD>
                          <TD className="text-right tabular-nums">{formatNumber(post.analytics.reach)}</TD>
                          <TD className="text-right font-semibold tabular-nums">
                            {formatNumber(post.analytics.engagement)}
                          </TD>
                          <TD className="text-right tabular-nums">
                            <span className={rateOf(post) > 5 ? 'font-semibold text-success' : 'text-text-muted'}>
                              {calculateEngagementRate(post.analytics)}%
                            </span>
                          </TD>
                        </TR>
                      ))
                    )}
                  </TBody>
                </Table>
              </div>
            </Card>
          </>
        )}

       
      </div>

      {/* Post detail. A dialog rather than a route: the table keeps its filters,
          its page and its scroll position while a row is read. */}
      <Modal
        open={!!openedPost}
        onClose={() => setOpenedPost(null)}
        size="lg"
        title={openedPost?.title || 'Untitled post'}
        description={
          openedPost
            ? [
                openedPost.client?.name,
                openedPost.createdAt
                  ? `Created ${new Date(openedPost.createdAt).toLocaleDateString()}`
                  : null,
              ]
                .filter(Boolean)
                .join(' · ')
            : undefined
        }
        footer={
          <>
            <Button onClick={() => setOpenedPost(null)}>Close</Button>
            <Button
              variant="primary"
              onClick={() => openedPost && router.push(`/posts/${openedPost.id}`)}
            >
              Open the full post
            </Button>
          </>
        }
      >
        {openedPost && (
          <div className="flex flex-col gap-6">
            <div>
              <h3 className="mb-2 text-sm font-semibold text-text">Content</h3>
              <p className="whitespace-pre-wrap text-sm leading-relaxed text-text-muted">
                {openedPost.content || 'This post has no caption.'}
              </p>
            </div>

            {!!openedPost.mediaUrls?.length && (
              <div>
                <h3 className="mb-2 text-sm font-semibold text-text">Media</h3>
                <div className="flex flex-wrap gap-2">
                  {openedPost.mediaUrls.map((url) => (
                    <img
                      key={url}
                      src={url}
                      alt=""
                      className="size-24 rounded-lg border border-border object-cover"
                    />
                  ))}
                </div>
              </div>
            )}

            <div>
              <h3 className="mb-2 text-sm font-semibold text-text">Totals</h3>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {[
                  { label: 'Impressions', value: openedPost.analytics.impressions },
                  { label: 'Reach', value: openedPost.analytics.reach },
                  { label: 'Engagement', value: openedPost.analytics.engagement },
                  { label: 'Likes', value: openedPost.analytics.likes },
                  { label: 'Comments', value: openedPost.analytics.comments },
                  { label: 'Shares', value: openedPost.analytics.shares },
                  { label: 'Saves', value: openedPost.analytics.saves },
                  { label: 'Clicks', value: openedPost.analytics.clicks },
                ].map((metric) => (
                  <div
                    key={metric.label}
                    className="rounded-lg border border-border bg-surface-muted p-3"
                  >
                    <p className="text-lg font-bold text-text">
                      {formatNumber(metric.value || 0)}
                    </p>
                    <p className="text-xs text-text-muted">{metric.label}</p>
                  </div>
                ))}
              </div>
              <p className="mt-2 text-xs text-text-muted">
                Engagement rate {calculateEngagementRate(openedPost.analytics)}%
              </p>
            </div>

            {!!openedPost.platforms?.length && (
              <div>
                <h3 className="mb-2 text-sm font-semibold text-text">Per channel</h3>
                <div className="overflow-x-auto rounded-lg border border-border">
                  <Table>
                    <THead>
                      <TR>
                        <TH>Channel</TH>
                        <TH>Published</TH>
                        <TH className="text-right">Impressions</TH>
                        <TH className="text-right">Reach</TH>
                        <TH className="text-right">Engagement</TH>
                      </TR>
                    </THead>
                    <TBody>
                      {openedPost.platforms.map((platform) => (
                        <TR key={platform.id}>
                          <TD>
                            <span className="flex items-center gap-2">
                              <span>{platformIcons[platform.platform] || ''}</span>
                              <span>
                                <span className="block font-semibold text-text">
                                  {platform.platform}
                                </span>
                                <span className="block text-xs text-text-muted">
                                  {platform.accountName}
                                </span>
                              </span>
                            </span>
                          </TD>
                          <TD className="text-text-muted">
                            {platform.publishedAt
                              ? new Date(platform.publishedAt).toLocaleString()
                              : 'Not published'}
                          </TD>
                          <TD className="text-right">
                            {formatNumber(platform.analytics?.impressions || 0)}
                          </TD>
                          <TD className="text-right">
                            {formatNumber(platform.analytics?.reach || 0)}
                          </TD>
                          <TD className="text-right">
                            {formatNumber(platform.analytics?.engagement || 0)}
                          </TD>
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                </div>
              </div>
            )}
          </div>
        )}
      </Modal>
    </>
  );
}
