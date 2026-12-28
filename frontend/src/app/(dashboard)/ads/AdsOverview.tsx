'use client';

import React, { useCallback, useEffect, useState } from 'react';
import api from '@/services/api';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  Loading,
  ProgressBar,
  Select,
  StatGrid,
  StatTile,
  TBody,
  TD,
  TH,
  THead,
  TR,
  Table,
} from '@/components/ui';
import { RefreshIcon } from '@/components/icons/UiIcons';

interface Totals {
  currency: string;
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
  ctr: number | null;
  cpc: number | null;
  cpm: number | null;
  campaigns: number;
  activeCampaigns: number;
  runningDailyBudget: number;
}

interface PlatformRow {
  platform: string;
  name: string;
  status: 'connected' | 'not_connected' | 'unavailable' | 'error';
  error?: string;
  accounts: number;
  campaigns: number;
  activeCampaigns: number;
  totals: Totals[];
}

interface TopCampaign {
  platform: string;
  platformName: string;
  accountName: string;
  currency: string;
  id: string;
  name: string;
  status: string;
  dailyBudget: number | null;
  spend: number;
  impressions: number;
  clicks: number;
  ctr: number | null;
  cpc: number | null;
}

interface Overview {
  range: string;
  generatedAt: string;
  totals: Totals[];
  platforms: PlatformRow[];
  topCampaigns: TopCampaign[];
  limits: {
    currency: string | null;
    dailyLimit: number | null;
    monthlyLimit: number | null;
    maxCampaignDailyBudget: number | null;
    aiMayLaunch: boolean;
    committedDaily: number | null;
    monthToDateSpend: number | null;
    error: string | null;
  };
}

const RANGES = [
  { value: 'today', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: 'last_7d', label: 'Last 7 days' },
  { value: 'last_30d', label: 'Last 30 days' },
  { value: 'this_month', label: 'This month' },
  { value: 'last_month', label: 'Last month' },
];

/** Each platform's colour in the spend-share bar. */
const PLATFORM_COLORS: Record<string, string> = {
  meta: '#1877F2',
  google: '#34A853',
  tiktok: '#EE1D52',
  linkedin: '#0A66C2',
  pinterest: '#E60023',
  snapchat: '#E6C700',
};

const money = (value: number | null | undefined, currency: string) =>
  value === null || value === undefined
    ? '—'
    : new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: value < 100 ? 2 : 0 }).format(value);
const compact = (value: number) => new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value);
const percent = (value: number | null) => (value === null ? '—' : `${value.toFixed(2)}%`);

const STATUS_BADGE: Record<PlatformRow['status'], { tone: 'success' | 'neutral' | 'danger' | 'warning'; label: string }> = {
  connected: { tone: 'success', label: 'Connected' },
  not_connected: { tone: 'neutral', label: 'Not connected' },
  unavailable: { tone: 'warning', label: 'Needs setup' },
  error: { tone: 'danger', label: 'Error' },
};

/** Spend against a limit: a bar that turns amber near it and red over it. */
function LimitMeter({ label, used, limit, currency, caption }: { label: string; used: number | null; limit: number | null; currency: string; caption: string }) {
  const share = used !== null && limit ? (used / limit) * 100 : 0;
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between gap-3 text-sm">
        <span className="font-medium text-text">{label}</span>
        <span className="text-text-muted">
          {money(used, currency)} {limit !== null ? `of ${money(limit, currency)}` : '· no limit'}
        </span>
      </div>
      {limit !== null ? (
        <ProgressBar value={share} tone={share >= 100 ? 'danger' : share >= 80 ? 'warning' : 'success'} />
      ) : (
        <div className="h-2 rounded-full bg-surface-muted" />
      )}
      <p className="mt-1 text-xs text-text-subtle">{caption}</p>
    </div>
  );
}

/** Every ad platform at once: what was spent, what it bought, and what's running. */
export function AdsOverview({ onOpenPlatform }: { onOpenPlatform: (platform: string) => void }) {
  const [range, setRange] = useState('last_30d');
  const [data, setData] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    api
      .getAdsOverview(range)
      .then((response) => setData(response.data as Overview))
      .catch((err) => setError(err?.response?.data?.message || 'Could not load the ads overview.'))
      .finally(() => setLoading(false));
  }, [range]);

  useEffect(load, [load]);

  const connected = data?.platforms.filter((p) => p.status === 'connected') ?? [];
  const main = data?.totals[0];
  const otherCurrencies = data?.totals.slice(1) ?? [];

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-end gap-3">
        <Select label="Period" value={range} onChange={(event) => setRange(event.target.value)} fieldClassName="w-[170px]">
          {RANGES.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
        <Button icon={<RefreshIcon />} onClick={load} loading={loading}>
          Refresh
        </Button>
        {data && (
          <span className="ml-auto text-xs text-text-subtle">
            {connected.length} of {data.platforms.length} platforms connected · updated{' '}
            {new Date(data.generatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </span>
        )}
      </div>

      {error && (
        <Alert tone="danger" className="mb-6" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      {loading && !data ? (
        <Loading label="Reading every connected ad platform…" />
      ) : !data ? null : connected.length === 0 ? (
        <Card className="mb-6">
          <EmptyState
            title="No ad platforms connected yet"
            description="Connect Meta, Google, TikTok, LinkedIn, Pinterest or Snapchat from their tabs above. Their spend and results come together here."
          />
        </Card>
      ) : (
        <>
          {/* Headline numbers, in the currency that spent most. */}
          <StatGrid className="mb-3">
            <StatTile label="Spend" value={main ? money(main.spend, main.currency) : '—'} caption={RANGES.find((r) => r.value === range)?.label} tone="brand" />
            <StatTile label="Impressions" value={main ? compact(main.impressions) : '0'} caption={main?.cpm !== null && main ? `${money(main.cpm, main.currency)} per 1,000` : undefined} />
            <StatTile label="Clicks" value={main ? compact(main.clicks) : '0'} caption={main ? `${percent(main.ctr)} click-through` : undefined} />
            <StatTile
              label="Active campaigns"
              value={main ? `${data.totals.reduce((t, x) => t + x.activeCampaigns, 0)}` : '0'}
              caption={main ? `${money(main.runningDailyBudget, main.currency)} a day budgeted` : undefined}
              tone="success"
            />
          </StatGrid>
          <p className="mb-6 text-xs text-text-subtle">
            {main ? `Cost per click ${money(main.cpc, main.currency)}${main.conversions ? ` · ${compact(main.conversions)} conversions` : ''}. ` : ''}
            {otherCurrencies.length > 0 &&
              `Also spent: ${otherCurrencies.map((t) => money(t.spend, t.currency)).join(', ')} — amounts in different currencies are kept apart.`}
          </p>

          <div className="mb-6 grid gap-6 lg:grid-cols-5">
            {/* Where the money went. */}
            <Card className="lg:col-span-3">
              <CardHeader title="Spend by platform" description={main ? `In ${main.currency}` : undefined} />
              <div className="p-5 pt-0">
                {main && main.spend > 0 && (
                  <div className="mb-5 flex h-3 overflow-hidden rounded-full bg-surface-muted">
                    {data.platforms.map((p) => {
                      const spend = p.totals.find((t) => t.currency === main.currency)?.spend ?? 0;
                      return spend > 0 ? (
                        <div
                          key={p.platform}
                          title={`${p.name}: ${money(spend, main.currency)}`}
                          style={{ width: `${(spend / main.spend) * 100}%`, background: PLATFORM_COLORS[p.platform] }}
                        />
                      ) : null;
                    })}
                  </div>
                )}
                <ul className="divide-y divide-border">
                  {data.platforms.map((p) => {
                    const t = main ? p.totals.find((x) => x.currency === main.currency) : undefined;
                    const badge = STATUS_BADGE[p.status];
                    return (
                      <li key={p.platform} className="flex items-center gap-3 py-3">
                        <span className="size-2.5 shrink-0 rounded-full" style={{ background: PLATFORM_COLORS[p.platform] }} />
                        <button type="button" className="min-w-0 flex-1 text-left" onClick={() => onOpenPlatform(p.platform)}>
                          <span className="block font-medium text-text hover:underline">{p.name}</span>
                          <span className="block truncate text-xs text-text-muted">
                            {p.status === 'connected'
                              ? `${p.accounts} account${p.accounts === 1 ? '' : 's'} · ${p.activeCampaigns} of ${p.campaigns} campaigns running`
                              : p.status === 'error'
                                ? p.error
                                : p.status === 'unavailable'
                                  ? 'Needs a developer app on the server'
                                  : 'Connect it from its tab'}
                          </span>
                        </button>
                        {p.status === 'connected' ? (
                          <span className="text-right">
                            <span className="block font-semibold text-text">{main ? money(t?.spend ?? 0, main.currency) : '—'}</span>
                            <span className="block text-xs text-text-muted">
                              {compact(t?.clicks ?? 0)} clicks · {percent(t?.ctr ?? null)}
                            </span>
                          </span>
                        ) : (
                          <Badge tone={badge.tone}>{badge.label}</Badge>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            </Card>

            {/* The guard rails. */}
            <Card className="lg:col-span-2">
              <CardHeader
                title="Spend limits"
                description={data.limits.aiMayLaunch ? 'AI assistants may launch within these.' : 'AI assistants may build, not launch.'}
              />
              <div className="grid gap-5 p-5 pt-0">
                {!data.limits.currency ? (
                  <p className="text-sm text-text-muted">No limits set yet. Set them under any platform tab.</p>
                ) : (
                  <>
                    <LimitMeter
                      label="Running per day"
                      used={data.limits.committedDaily}
                      limit={data.limits.dailyLimit}
                      currency={data.limits.currency}
                      caption="What every running campaign is set to spend daily, across all platforms."
                    />
                    <LimitMeter
                      label="This month"
                      used={data.limits.monthToDateSpend}
                      limit={data.limits.monthlyLimit}
                      currency={data.limits.currency}
                      caption="Spent so far this calendar month, across all platforms."
                    />
                    {data.limits.maxCampaignDailyBudget !== null && (
                      <p className="text-xs text-text-muted">
                        No single campaign may spend more than {money(data.limits.maxCampaignDailyBudget, data.limits.currency)} a day.
                      </p>
                    )}
                    {data.limits.error && <p className="text-xs text-danger">{data.limits.error}</p>}
                  </>
                )}
              </div>
            </Card>
          </div>

          <Card className="mb-6">
            <CardHeader title="Top campaigns" description="Across every platform, by spend in this period." />
            {data.topCampaigns.length === 0 ? (
              <EmptyState title="No campaigns in this period" description="Try a wider period, or build one from a platform's tab." />
            ) : (
              <Table>
                <THead>
                  <TR>
                    <TH>Campaign</TH>
                    <TH>Platform</TH>
                    <TH>Status</TH>
                    <TH>Daily budget</TH>
                    <TH>Spend</TH>
                    <TH>Impressions</TH>
                    <TH>Clicks</TH>
                    <TH>CTR</TH>
                    <TH>CPC</TH>
                  </TR>
                </THead>
                <TBody>
                  {data.topCampaigns.map((c) => (
                    <TR key={`${c.platform}-${c.id}`}>
                      <TD>
                        <div className="font-medium">{c.name}</div>
                        <div className="text-xs text-text-muted">{c.accountName}</div>
                      </TD>
                      <TD>
                        <span className="inline-flex items-center gap-1.5">
                          <span className="size-2 rounded-full" style={{ background: PLATFORM_COLORS[c.platform] }} />
                          {c.platformName}
                        </span>
                      </TD>
                      <TD>
                        <Badge tone={c.status === 'ACTIVE' ? 'success' : 'neutral'}>{c.status.toLowerCase()}</Badge>
                      </TD>
                      <TD>{money(c.dailyBudget, c.currency)}</TD>
                      <TD className="font-semibold">{money(c.spend, c.currency)}</TD>
                      <TD>{compact(c.impressions)}</TD>
                      <TD>{compact(c.clicks)}</TD>
                      <TD>{percent(c.ctr)}</TD>
                      <TD>{money(c.cpc, c.currency)}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
