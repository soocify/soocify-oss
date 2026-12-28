'use client';

import React, { useState, useEffect } from 'react';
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
  Add as AddIcon,
  Sync as SyncIcon,
  Delete as DeleteIcon,
  Schedule as ScheduleIcon,
  History as HistoryIcon,
  TrendingUp,
  TrendingDown,
  InfoOutlined,
} from '@/components/icons';
import CompetitorPostsDialog from '@/components/competitors/CompetitorPostsDialog';
import ScheduleDialog from '@/components/competitors/ScheduleDialog';
import SyncHistoryDialog from '@/components/competitors/SyncHistoryDialog';
import api from '@/services/api';
import { HelpButton } from '@/components/help/HelpProvider';
import { useConfirm } from '@/hooks/useConfirm';
import { usePermissions } from '@/hooks/usePermissions';
import { PlatformIcon, getPlatformColor, getPlatformName } from '@/config/platforms';
import dynamic from 'next/dynamic';
import { useOrgChanged } from '@/hooks/useOrgChanged';

const EngagementTrendChart = dynamic(() => import('@/components/competitors/EngagementTrendChart'), {
  ssr: false,
  loading: () => <div className="h-64 animate-pulse rounded-xl bg-surface-muted" />,
});

interface Summary {
  postCount: number;
  totalEngagement: number;
  averageEngagement: number;
  engagementRate: number | null;
  postsPerWeek: number;
}

interface CompetitorRow extends Summary {
  id: string;
  handle: string;
  displayName: string | null;
  profileImageUrl: string | null;
  followers: number | null;
  lastSyncedAt: string | null;
  lastSyncError: string | null;
  autoSyncEnabled?: boolean;
  autoSyncAt?: string | null;
  autoSyncDays?: number;
  autoSyncIntervalDays?: number;
}

interface PlatformOption {
  platform: string;
  connected: boolean;
  trackable: boolean;
  /** 'api' where the platform publishes one, 'scraper' where we read public pages. */
  source: 'api' | 'scraper' | null;
  limitations: string | null;
}

interface PlatformComparison {
  platform: string;
  own: (Summary & { accountNames: string[]; followers: number }) | null;
  competitors: CompetitorRow[];
}

/** "Every 3 days" / "Weekly" — how a schedule reads in a sentence. */
function describeInterval(intervalDays?: number): string {
  const n = intervalDays ?? 1;
  if (n <= 1) return 'Refreshes daily';
  if (n === 7) return 'Refreshes weekly';
  return `Refreshes every ${n} days`;
}

/** The same thing short enough for a chip beside the time. */
function shortInterval(intervalDays?: number): string {
  const n = intervalDays ?? 1;
  if (n <= 1) return 'Daily';
  if (n === 7) return 'Weekly';
  return `${n}d ·`;
}

const PERIODS = [7, 30, 90, 180, 365, 1095, 1825];

/** Longer spans read better in months and years than in days. */
function periodLabel(days: number): string {
  if (days % 365 === 0) {
    const years = days / 365;
    return years === 1 ? 'Last year' : `Last ${years} years`;
  }
  if (days % 30 === 0 && days >= 180) return `Last ${days / 30} months`;
  return `Last ${days} days`;
}

export default function CompetitorsPage() {
  const confirm = useConfirm();
  // What this role may do here: shown once permissions are known. A Viewer only reads.
  const { can: may } = usePermissions();
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  // Which single competitor is refreshing. A scrape through a residential proxy takes
  // 30-60s, so the row has to show it is working rather than appearing to do nothing.
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [viewingPostsFor, setViewingPostsFor] = useState<string | null>(null);
  const [schedulingFor, setSchedulingFor] = useState<CompetitorRow | null>(null);
  const [historyFor, setHistoryFor] = useState<CompetitorRow | null>(null);
  // What competitor refreshes have cost recently. Shown next to the period selector so
  // the number is visible where the runs are triggered, not only on the billing page.
  const [usage, setUsage] = useState<{ creditsSpent: number; runs: number; balance: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [days, setDays] = useState(30);
  // A custom window is expressed as explicit dates; `days` still drives the presets.
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const isCustom = days === -1;
  const customReady = isCustom && !!customFrom && !!customTo;

  /**
   * The trend endpoint and the scrapers take a day count, not a range. For a
   * custom window that is how far back its start reaches — so a range ending in
   * the past still fetches far enough to cover it.
   */
  const effectiveDays = customReady
    ? Math.max(
        1,
        Math.ceil((Date.now() - new Date(customFrom).getTime()) / (1000 * 60 * 60 * 24)),
      )
    : days > 0
      ? days
      : 30;
  const [comparison, setComparison] = useState<PlatformComparison[]>([]);
  // Every platform worth listing, each flagged with whether it is connected and whether
  // competitor data can be read for it at all.
  const [platformOptions, setPlatformOptions] = useState<PlatformOption[]>([]);

  // One chart per platform, loaded lazily — the series query is heavier than the
  // summary and most people look at one channel at a time.
  const [openChart, setOpenChart] = useState<string | null>(null);
  const [chartData, setChartData] = useState<Record<string, any>>({});
  const [chartMetric, setChartMetric] = useState<'engagement' | 'posts' | 'rate'>('engagement');
  const [chartInterval, setChartInterval] = useState<'day' | 'week'>('day');

  const [addOpen, setAddOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [form, setForm] = useState({ platform: '', handle: '' });

  useEffect(() => {
    loadPlatforms();
  }, []);

  useEffect(() => {
    loadComparison();
    loadUsage();
  }, [days, customFrom, customTo]);

  const loadUsage = async () => {
    try {
      const response = await api.getCompetitorUsage(effectiveDays);
      setUsage(response.data ?? null);
    } catch {
      // Usage is informational; a failure here must not blank the comparison.
      setUsage(null);
    }
  };

  const loadPlatforms = async () => {
    try {
      const response = await api.getCompetitorPlatforms();
      setPlatformOptions(response.data?.platforms || []);
    } catch (err) {
      console.error('Failed to load supported platforms:', err);
    }
  };

  // Your channels come first — that is what someone is looking for — with trackable ones
  // above the rest so the usable options are not buried.
  const connectedOptions = platformOptions
    .filter((option) => option.connected)
    .sort((a, b) => Number(b.trackable) - Number(a.trackable));
  const suggestions = platformOptions.filter(
    (option) => !option.connected && option.trackable,
  );
  const selectable = connectedOptions.filter((option) => option.trackable);

  // A teammate added or removed a competitor.
  useOrgChanged(['competitors'], () => loadComparison(true));

  const loadComparison = async (quiet = false) => {
    try {
      if (!quiet) setLoading(true);
      const response = await api.getCompetitorComparison(
        customReady ? { from: customFrom, to: customTo } : { days },
      );
      setComparison(response.data?.platforms || []);
      setError(null);
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Failed to load competitor data');
    } finally {
      setLoading(false);
    }
  };

  const handleAdd = async () => {
    if (!form.platform || !form.handle.trim()) return;

    setAdding(true);
    setAddError(null);
    try {
      await api.addCompetitor({ platform: form.platform, handle: form.handle.trim() });
      setAddOpen(false);
      setForm({ platform: '', handle: '' });
      await loadComparison();
    } catch (err: any) {
      // The handle is resolved against the platform on add, so a typo or a private
      // account fails here with the platform's own reason.
      setAddError(err?.response?.data?.message || 'Could not find that account');
    } finally {
      setAdding(false);
    }
  };

  /** Fetch a platform's series. Separate from the toggle so a filter change can
   *  refetch the open chart without closing it. */
  const fetchSeries = async (platform: string) => {
    try {
      const response = await api.getCompetitorTimeSeries({
        platform,
        days: effectiveDays,
        interval: chartInterval,
      });
      setChartData((prev) => ({ ...prev, [platform]: response.data }));
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Could not load the trend');
    }
  };

  const loadChart = async (platform: string) => {
    if (openChart === platform) {
      setOpenChart(null);
      return;
    }

    setOpenChart(platform);
    await fetchSeries(platform);
  };

  // Changing period or interval invalidates every loaded series. Refetch the open
  // one directly — going through loadChart would read it as a toggle and close it.
  useEffect(() => {
    setChartData({});
    if (openChart) {
      fetchSeries(openChart);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [days, chartInterval, customFrom, customTo]);

  const handleSyncAll = async () => {
    setSyncing(true);
    try {
      await api.syncAllCompetitors(effectiveDays);
      await loadComparison();
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Sync failed');
    } finally {
      setSyncing(false);
    }
  };

  const handleSyncOne = async (competitor: CompetitorRow) => {
    setSyncingId(competitor.id);
    setError(null);

    try {
      await api.syncCompetitor(competitor.id, effectiveDays);
      await loadComparison();
      // A refreshed competitor invalidates any chart drawn from the old series.
      setChartData({});
    } catch (err: any) {
      // The platform's own reason is stored on the row and shown as "Not updating";
      // surfacing it here as well makes the cause obvious right after clicking.
      setError(
        err?.response?.data?.message ||
          `Could not refresh ${competitor.displayName || competitor.handle}`,
      );
    } finally {
      setSyncingId(null);
    }
  };

  const handleRemove = async (competitor: CompetitorRow) => {
    if (!(await confirm({
      title: `Stop tracking ${competitor.displayName || competitor.handle}?`,
      message: 'The history already collected is removed with them.',
      confirmLabel: 'Stop tracking',
      destructive: true,
    }))) return;

    try {
      await api.removeCompetitor(competitor.id);
      await loadComparison();
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Could not remove competitor');
    }
  };

  const rate = (value: number | null) => (value === null ? '—' : `${value.toFixed(3)}%`);

  /**
   * Whether a row's engagement figures mean anything.
   *
   * A competitor with posts but zero total engagement is almost always a source that did
   * not report it — signed-out Facebook withholds per-post counts — rather than a Page
   * nobody interacts with. Showing 0.000% there states something false about a real
   * business, so those cells read "—" and the comparison arrow is suppressed.
   */
  const hasEngagementData = (row: { postCount: number; totalEngagement: number }) =>
    row.postCount > 0 && row.totalEngagement > 0;

  const totalCompetitors = comparison.reduce((sum, p) => sum + p.competitors.length, 0);

  /** One segmented-control button, shared by the two chart toggles. */
  const segment = (active: boolean) =>
    `rounded-md px-3 py-1 text-[13px] font-medium transition-colors ${
      active ? 'bg-surface-sunken text-text' : 'text-muted hover:text-text'
    }`;

  return (
    <>
      <div className="w-full">
        <div className="mb-2 flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-[22px] font-semibold tracking-[-0.01em] text-text">Competitor Analysis</h1>
              <HelpButton topic="competitors" />
            </div>
            <p className="text-sm text-text-muted">
              Benchmark your engagement against public accounts you choose to track.
            </p>
          </div>
          <div className="flex flex-wrap items-end gap-4">
            <Select
              label="Period"
              fieldClassName="min-w-[130px]"
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
            >
              {PERIODS.map((d) => (
                <option key={d} value={d}>
                  {periodLabel(d)}
                </option>
              ))}
              <option value={-1}>Custom range…</option>
            </Select>
            {isCustom && (
              <>
                <Input
                  type="date"
                  label="From"
                  fieldClassName="min-w-[150px]"
                  value={customFrom}
                  onChange={(e) => setCustomFrom(e.target.value)}
                />
                <Input
                  type="date"
                  label="To"
                  fieldClassName="min-w-[150px]"
                  value={customTo}
                  onChange={(e) => setCustomTo(e.target.value)}
                />
              </>
            )}
            {usage && (
              // Next to the button that spends it, rather than only on the billing page.
              <Tooltip
                title={`${usage.runs} refresh${usage.runs === 1 ? '' : 'es'} in this period. Balance $${usage.balance?.toFixed(2) ?? '0.00'}.`}
              >
                <span className="mr-2 flex flex-col justify-center">
                  <span className="text-xs leading-tight text-text-muted">Spent on refreshes</span>
                  <span className="text-sm font-semibold leading-tight text-text">
                    ${usage.creditsSpent?.toFixed(2) ?? '0.00'}
                  </span>
                </span>
              </Tooltip>
            )}
            {may('competitors', 'update') && (
              <Button
                icon={<SyncIcon fontSize="small" />}
                loading={syncing}
                onClick={handleSyncAll}
                disabled={totalCompetitors === 0}
              >
                {syncing ? 'Syncing…' : 'Sync'}
              </Button>
            )}
            {may('competitors', 'write') && (
              <Button
                variant="primary"
                icon={<AddIcon fontSize="small" />}
                onClick={() => setAddOpen(true)}
              >
                Add competitor
              </Button>
            )}
          </div>
        </div>

        {/* The single most important thing to understand about this page. */}
        <Alert tone="info" className="mb-6">
          Comparison uses <strong>engagement rate</strong> — engagement per post as a share of
          followers. Impressions and reach are private to whoever owns an account, so no
          platform publishes them for competitors and they cannot be compared.
        </Alert>

        {error && (
          <Alert tone="danger" className="mb-6" onClose={() => setError(null)}>
            {error}
          </Alert>
        )}

        {loading ? (
          <div className="flex justify-center py-16">
            <Loading />
          </div>
        ) : comparison.length === 0 ? (
          <div className="rounded-xl border border-border bg-surface p-12 text-center">
            <p className="mb-2 text-lg font-semibold text-text">No competitors tracked yet</p>
            <p className="mb-6 text-text-muted">
              Add a public account to see how your engagement compares.
            </p>
            {may('competitors', 'write') && (
              <Button
                variant="primary"
                icon={<AddIcon fontSize="small" />}
                onClick={() => setAddOpen(true)}
              >
                Add competitor
              </Button>
            )}
          </div>
        ) : (
          comparison.map((platform) => (
            <Card key={platform.platform} className="mb-6">
              <CardBody>
                <div className="mb-4 flex items-center gap-2">
                  <PlatformIcon
                    platform={platform.platform}
                    sx={{ color: getPlatformColor(platform.platform) }}
                  />
                  <h2 className="text-lg font-semibold text-text">
                    {getPlatformName(platform.platform)}
                  </h2>
                </div>

                <div className="overflow-x-auto">
                  <Table>
                    <THead>
                      <TR>
                        <TH>Account</TH>
                        <TH className="text-right">Followers</TH>
                        <TH className="text-right">Posts</TH>
                        <TH className="text-right">Per week</TH>
                        <TH className="text-right">Avg engagement</TH>
                        <TH className="text-right">Engagement rate</TH>
                        <TH className="text-right">Actions</TH>
                      </TR>
                    </THead>
                    <TBody>
                      {platform.own && (
                        <TR className="bg-surface-muted">
                          <TD>
                            <p className="font-semibold text-text">You</p>
                            <p className="text-xs text-text-muted">
                              {platform.own.accountNames.join(', ')}
                            </p>
                          </TD>
                          <TD className="text-right">
                            {platform.own.followers?.toLocaleString() ?? '—'}
                          </TD>
                          <TD className="text-right">{platform.own.postCount}</TD>
                          <TD className="text-right">{platform.own.postsPerWeek}</TD>
                          <TD className="text-right">
                            {platform.own.averageEngagement.toLocaleString()}
                          </TD>
                          <TD className="text-right">
                            <strong>{rate(platform.own.engagementRate)}</strong>
                          </TD>
                          <TD />
                        </TR>
                      )}

                      {platform.competitors.map((competitor) => {
                        // Only meaningful when both sides have a rate.
                        const reported = hasEngagementData(competitor);

                        const ahead =
                          reported &&
                          platform.own?.engagementRate != null &&
                          competitor.engagementRate != null
                            ? competitor.engagementRate > platform.own.engagementRate
                            : null;

                        return (
                          <TR key={competitor.id}>
                            <TD>
                              <span className="flex flex-wrap items-center gap-2">
                                <Avatar
                                  src={competitor.profileImageUrl || undefined}
                                  name={competitor.displayName || competitor.handle}
                                  className="size-7"
                                />
                                <button
                                  type="button"
                                  onClick={() => setViewingPostsFor(competitor.id)}
                                  className="text-left"
                                >
                                  <span className="block text-sm text-text hover:underline">
                                    {competitor.displayName || competitor.handle}
                                  </span>
                                  <span className="block text-xs text-text-muted">
                                    @{competitor.handle}
                                  </span>
                                </button>
                                {!competitor.lastSyncedAt && !competitor.lastSyncError && (
                                  <Tooltip title="Being fetched now — this runs in the background and can take a minute">
                                    <Badge>Fetching…</Badge>
                                  </Tooltip>
                                )}
                                {competitor.autoSyncEnabled && competitor.autoSyncAt && (
                                  // Time and window together: the window is what decides
                                  // how many posts a run reads, so it is what the run
                                  // costs — worth seeing without opening the dialog.
                                  <Tooltip
                                    title={`${describeInterval(competitor.autoSyncIntervalDays)} at ${competitor.autoSyncAt}, reading the last ${competitor.autoSyncDays ?? 30} days`}
                                  >
                                    <Badge>
                                      <ScheduleIcon style={{ fontSize: 13 }} />
                                      {shortInterval(competitor.autoSyncIntervalDays)}{' '}
                                      {competitor.autoSyncAt} · {competitor.autoSyncDays ?? 30}d
                                    </Badge>
                                  </Tooltip>
                                )}
                                {competitor.lastSyncError && (
                                  // Where an unreliable source actually matters: on the
                                  // row whose numbers are stale, with the real reason,
                                  // rather than as a standing warning on every option.
                                  <Tooltip title={competitor.lastSyncError}>
                                    <Badge tone="warning">Not updating</Badge>
                                  </Tooltip>
                                )}
                              </span>
                            </TD>
                            <TD className="text-right">
                              {competitor.followers?.toLocaleString() ?? '—'}
                            </TD>
                            <TD className="text-right">
                              {competitor.postCount > 0 ? (
                                competitor.postCount
                              ) : (
                                <Tooltip title="No posts were readable for this account — the platform did not return them to a signed-out request">
                                  <span>—</span>
                                </Tooltip>
                              )}
                            </TD>
                            <TD className="text-right">
                              {competitor.postCount > 0 ? competitor.postsPerWeek : '—'}
                            </TD>
                            <TD className="text-right">
                              {reported ? (
                                competitor.averageEngagement.toLocaleString()
                              ) : (
                                <Tooltip title="This platform does not publish per-post engagement to signed-out visitors">
                                  <span>—</span>
                                </Tooltip>
                              )}
                            </TD>
                            <TD className="text-right">
                              <span className="flex items-center justify-end gap-1">
                                {ahead === true && (
                                  <TrendingUp fontSize="small" className="text-danger" />
                                )}
                                {ahead === false && (
                                  <TrendingDown fontSize="small" className="text-success" />
                                )}
                                {reported ? (
                                  rate(competitor.engagementRate)
                                ) : (
                                  <Tooltip title="Not reported by the platform — followers and posting frequency above are still accurate">
                                    <span>—</span>
                                  </Tooltip>
                                )}
                              </span>
                            </TD>
                            <TD>
                              <span className="flex justify-end">
                                {may('competitors', 'update') && (
                                <Tooltip
                                  title={
                                    competitor.autoSyncEnabled && competitor.autoSyncAt
                                      ? `Refreshes daily at ${competitor.autoSyncAt}`
                                      : 'Set up a daily refresh'
                                  }
                                >
                                  <IconButton
                                    label={`Schedule refresh for ${competitor.handle}`}
                                    className={competitor.autoSyncEnabled ? 'text-brand' : undefined}
                                    onClick={() => setSchedulingFor(competitor)}
                                  >
                                    <ScheduleIcon fontSize="small" />
                                  </IconButton>
                                </Tooltip>
                                )}
                                <Tooltip title="Refresh history: what each run fetched and cost">
                                  <IconButton
                                    label={`Refresh history for ${competitor.handle}`}
                                    onClick={() => setHistoryFor(competitor)}
                                  >
                                    <HistoryIcon fontSize="small" />
                                  </IconButton>
                                </Tooltip>
                                {may('competitors', 'update') && (
                                  <Tooltip title="Refresh this competitor">
                                    <IconButton
                                      label={`Refresh ${competitor.handle}`}
                                      onClick={() => handleSyncOne(competitor)}
                                      disabled={syncingId === competitor.id || syncing}
                                    >
                                      <SyncIcon fontSize="small" />
                                    </IconButton>
                                  </Tooltip>
                                )}
                                {may('competitors', 'delete') && (
                                  <IconButton
                                    label={`Remove ${competitor.handle}`}
                                    onClick={() => handleRemove(competitor)}
                                    disabled={syncingId === competitor.id}
                                  >
                                    <DeleteIcon fontSize="small" />
                                  </IconButton>
                                )}
                              </span>
                            </TD>
                          </TR>
                        );
                      })}
                    </TBody>
                  </Table>
                </div>

                {!platform.own && (
                  <p className="mt-2 text-xs text-text-muted">
                    Connect a {getPlatformName(platform.platform)} account to compare against
                    these.
                  </p>
                )}

                <div className="mt-4 flex flex-wrap items-center gap-4">
                  <Button size="sm" onClick={() => loadChart(platform.platform)}>
                    {openChart === platform.platform ? 'Hide trend' : 'Show trend'}
                  </Button>

                  {openChart === platform.platform && (
                    <>
                      <div className="inline-flex rounded-[10px] border border-border p-0.5">
                        {(
                          [
                            ['engagement', 'Engagement'],
                            ['rate', 'Rate'],
                            ['posts', 'Posts'],
                          ] as const
                        ).map(([value, label]) => (
                          <button
                            key={value}
                            type="button"
                            onClick={() => setChartMetric(value)}
                            className={segment(chartMetric === value)}
                          >
                            {label}
                          </button>
                        ))}
                      </div>

                      <div className="inline-flex rounded-[10px] border border-border p-0.5">
                        {(
                          [
                            ['day', 'Daily'],
                            ['week', 'Weekly'],
                          ] as const
                        ).map(([value, label]) => (
                          <button
                            key={value}
                            type="button"
                            onClick={() => setChartInterval(value)}
                            className={segment(chartInterval === value)}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>

                {openChart === platform.platform && chartData[platform.platform] && (
                  <div className="mt-4">
                    <EngagementTrendChart
                      platform={platform.platform}
                      own={chartData[platform.platform].own}
                      competitors={chartData[platform.platform].competitors || []}
                      interval={chartInterval}
                      metric={chartMetric}
                    />
                  </div>
                )}
              </CardBody>
            </Card>
          ))
        )}

        <CompetitorPostsDialog
          competitorId={viewingPostsFor}
          days={effectiveDays}
          onClose={() => setViewingPostsFor(null)}
        />

        <SyncHistoryDialog competitor={historyFor} onClose={() => setHistoryFor(null)} />

        {schedulingFor && (
          <ScheduleDialog
            competitor={schedulingFor}
            onClose={(changed) => {
              setSchedulingFor(null);
              if (changed) loadComparison();
            }}
          />
        )}

        <Modal
          open={addOpen}
          onClose={() => setAddOpen(false)}
          size="md"
          title="Add a competitor"
          footer={
            <>
              <Button onClick={() => setAddOpen(false)}>Cancel</Button>
              <Button
                variant="primary"
                onClick={handleAdd}
                loading={adding}
                disabled={!form.platform || !form.handle.trim()}
              >
                Add
              </Button>
            </>
          }
        >
          {addError && (
            <Alert tone="danger" className="mb-4">
              {addError}
            </Alert>
          )}

          {selectable.length === 0 && (
            <Alert tone="warning" className="mb-4">
              None of your connected channels publish data about accounts you do not own.
              {suggestions.length > 0 && (
                <>
                  {' '}Connect{' '}
                  <strong>{suggestions.map((o) => getPlatformName(o.platform)).join(', ')}</strong>{' '}
                  to use this.
                </>
              )}
            </Alert>
          )}

          <Select
            label="Platform"
            fieldClassName="mb-4"
            value={form.platform}
            onChange={(e) => setForm({ ...form, platform: e.target.value })}
            disabled={selectable.length === 0}
            hint={
              selectable.length === 0
                ? 'None of your connected channels publish competitor data.'
                : 'Competitors are compared against your own account on the same channel.'
            }
          >
            <option value="">Choose a platform…</option>
            {/* Every connected channel is listed. The ones that publish nothing about
                accounts you do not own stay visible but disabled, so the absence
                reads as a platform limit rather than a missing feature. */}
            {connectedOptions.map((option) => (
              <option
                key={option.platform}
                value={option.platform}
                disabled={!option.trackable}
              >
                {getPlatformName(option.platform)} —{' '}
                {/* "may break" is true but reads as a defect in our product rather than
                    a constraint of the platform. The distinction still matters, so it
                    stays — as a description of the source, not a warning. */}
                {!option.trackable
                  ? 'No competitor data available'
                  : option.source === 'scraper'
                    ? 'Public profile data'
                    : 'Official API'}
              </option>
            ))}

            {suggestions.map((option) => (
              <option key={option.platform} value={option.platform} disabled>
                {getPlatformName(option.platform)} — Connect this channel to track competitors
                on it
              </option>
            ))}
          </Select>

          <Input
            label="Handle"
            value={form.handle}
            onChange={(e) => setForm({ ...form, handle: e.target.value })}
            placeholder={
              form.platform === 'mastodon'
                ? 'name@instance.social'
                : form.platform === 'youtube'
                  ? '@channelhandle'
                  : 'name.bsky.social'
            }
            hint="Checked against the platform when you add it, so a typo fails here rather than silently."
          />
        </Modal>
      </div>
    </>
  );
}
