'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { Card, CardBody, Input, Select } from '@/components/ui';
import { useTheme } from '@/contexts/ThemeContext';
import { usePlanLimits } from '@/hooks/usePlanLimits';
import {
  LineChart,
  Line,
  BarChart,
  Bar,
  LabelList,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from 'recharts';
import {
  format,
  startOfDay,
  startOfWeek,
  startOfMonth,
  startOfYear,
  subDays,
  subMonths,
  subYears,
} from 'date-fns';
import { getPlatformName } from '@/config/platforms';

export type Granularity = 'daily' | 'weekly' | 'monthly' | 'yearly';

type RangeKey = '7d' | '1m' | '3m' | '6m' | '1y' | '3y' | '5y' | 'all' | 'custom';

/**
 * How far back each preset reaches from today. `null` means no lower bound.
 *
 * `days` is what the plan's retention is compared against — a preset reaching
 * further back than the plan keeps is offered but disabled, so people can see
 * what the plan would give them rather than wondering where the option went.
 * -1 means the preset has no bound and needs unlimited retention.
 */
const RANGES: {
  key: RangeKey;
  label: string;
  days: number;
  from: (now: Date) => Date | null;
}[] = [
  { key: '7d', label: 'Last 7 days', days: 7, from: (now) => subDays(now, 7) },
  { key: '1m', label: 'Last month', days: 30, from: (now) => subMonths(now, 1) },
  { key: '3m', label: 'Last 3 months', days: 90, from: (now) => subMonths(now, 3) },
  { key: '6m', label: 'Last 6 months', days: 180, from: (now) => subMonths(now, 6) },
  { key: '1y', label: 'Last year', days: 365, from: (now) => subYears(now, 1) },
  { key: '3y', label: 'Last 3 years', days: 1095, from: (now) => subYears(now, 3) },
  { key: '5y', label: 'Last 5 years', days: 1825, from: (now) => subYears(now, 5) },
  { key: 'all', label: 'All time', days: -1, from: () => null },
  { key: 'custom', label: 'Custom range…', days: -1, from: () => null },
];

/**
 * Whether the plan's retention covers a preset. -1 retention covers everything.
 *
 * "Custom range…" is always offered: it has no fixed depth, and the server clamps
 * the dates to the plan's window regardless. "All time" stays blocked on a
 * limited plan, because that is a request for history the plan does not keep.
 */
function rangeAllowed(range: { key: string; days: number }, analyticsDays: number): boolean {
  if (analyticsDays === -1) return true;
  if (range.key === 'custom') return true;
  if (range.days === -1) return false;
  return range.days <= analyticsDays;
}

type MetricKey = 'impressions' | 'reach' | 'engagement' | 'likes' | 'comments' | 'shares' | 'videoViews';

const METRICS: { key: MetricKey; label: string }[] = [
  { key: 'impressions', label: 'Impressions' },
  { key: 'engagement', label: 'Engagement' },
  { key: 'reach', label: 'Reach' },
  { key: 'likes', label: 'Likes' },
  { key: 'comments', label: 'Comments' },
  { key: 'shares', label: 'Shares' },
  { key: 'videoViews', label: 'Video views' },
];

/**
 * Categorical series colours, in fixed slot order.
 *
 * Platform brand colours are deliberately not used for the lines: three of the
 * channels are near-identical blues and TikTok's black disappears on a dark
 * surface. These are the validated categorical steps for each mode — assigned to
 * a platform by its position in the catalogue, so a platform keeps its colour
 * when the filter changes the series count.
 */
const SERIES_LIGHT = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#4a3aa7', '#e34948'];
const SERIES_DARK = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#008300', '#9085e9', '#e66767'];

interface TrendPost {
  publishedAt?: string;
  createdAt?: string;
  platforms?: Array<{
    platform?: string;
    publishedAt?: string;
    analytics?: Record<string, number>;
  }>;
}

interface PerformanceTrendChartProps {
  posts: TrendPost[];
  title?: string;
}

/** The bucket a date falls in, plus a label and a sort key. */
function bucketFor(date: Date, granularity: Granularity) {
  switch (granularity) {
    case 'weekly': {
      const start = startOfWeek(date, { weekStartsOn: 1 });
      return { key: start.toISOString(), label: `w/c ${format(start, 'MMM d')}`, sort: start.getTime() };
    }
    case 'monthly': {
      const start = startOfMonth(date);
      return { key: start.toISOString(), label: format(start, 'MMM yyyy'), sort: start.getTime() };
    }
    case 'yearly': {
      const start = startOfYear(date);
      return { key: start.toISOString(), label: format(start, 'yyyy'), sort: start.getTime() };
    }
    default: {
      const start = startOfDay(date);
      return { key: start.toISOString(), label: format(start, 'MMM d'), sort: start.getTime() };
    }
  }
}

const formatNumber = (value: number) =>
  value >= 1_000_000
    ? `${(value / 1_000_000).toFixed(1)}M`
    : value >= 1000
      ? `${(value / 1000).toFixed(1)}K`
      : `${value}`;

export default function PerformanceTrendChart({
  posts,
  title = 'Performance over time',
}: PerformanceTrendChartProps) {
  const { mode } = useTheme();
  const { limits } = usePlanLimits();
  const analyticsDays = limits.analyticsDays ?? -1;

  const [granularity, setGranularity] = useState<Granularity>('daily');
  const [metric, setMetric] = useState<MetricKey>('impressions');
  const [view, setView] = useState<'line' | 'bar'>('line');
  // Start on the widest preset the plan actually covers, so the chart never opens
  // on a range the server is going to clamp anyway.
  const [range, setRange] = useState<RangeKey>('3m');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');

  useEffect(() => {
    const current = RANGES.find((r) => r.key === range);
    if (current && !rangeAllowed(current, analyticsDays)) {
      // Fall back to the widest preset the plan covers rather than to a fixed one:
      // on a 7-day plan that is "Last 7 days", on a 90-day plan "Last 3 months".
      const widest = [...RANGES]
        .filter((r) => r.key !== 'custom' && rangeAllowed(r, analyticsDays))
        .sort((a, b) => b.days - a.days)[0];
      if (widest) setRange(widest.key);
    }
  }, [analyticsDays, range]);

  const palette = mode === 'dark' ? SERIES_DARK : SERIES_LIGHT;

  // The window the chart covers. A custom range only applies once both ends are
  // set, so a half-filled form does not blank the chart.
  const { from, to } = useMemo(() => {
    const now = new Date();
    if (range === 'custom') {
      const start = customFrom ? startOfDay(new Date(customFrom)) : null;
      const end = customTo ? new Date(new Date(customTo).setHours(23, 59, 59, 999)) : null;
      return { from: start, to: end };
    }
    const preset = RANGES.find((r) => r.key === range);
    return { from: preset ? preset.from(now) : null, to: null as Date | null };
  }, [range, customFrom, customTo]);

  const { rows, platforms } = useMemo(() => {
    const buckets = new Map<string, { label: string; sort: number; totals: Record<string, number> }>();
    const seen: string[] = [];

    for (const post of posts || []) {
      for (const platformEntry of post.platforms || []) {
        const platform = platformEntry.platform;
        if (!platform) continue;

        // Prefer when this platform actually published; fall back to the post's own dates.
        const raw = platformEntry.publishedAt || post.publishedAt || post.createdAt;
        if (!raw) continue;
        const date = new Date(raw);
        if (Number.isNaN(date.getTime())) continue;
        if (from && date < from) continue;
        if (to && date > to) continue;

        if (!seen.includes(platform)) seen.push(platform);

        const { key, label, sort } = bucketFor(date, granularity);
        const bucket = buckets.get(key) || { label, sort, totals: {} };
        bucket.totals[platform] = (bucket.totals[platform] || 0) + (platformEntry.analytics?.[metric] || 0);
        buckets.set(key, bucket);
      }
    }

    const ordered = Array.from(buckets.values()).sort((a, b) => a.sort - b.sort);

    // Every series needs a value at every bucket, or the line breaks where a
    // platform simply did not post that day.
    const rows = ordered.map((bucket) => {
      const row: Record<string, any> = { label: bucket.label };
      for (const platform of seen) {
        row[platform] = bucket.totals[platform] || 0;
      }
      return row;
    });

    return { rows, platforms: seen.sort() };
  }, [posts, granularity, metric, from, to]);

  const metricLabel = METRICS.find((m) => m.key === metric)?.label || '';
  const hasData = rows.length > 0 && platforms.length > 0;
  // A number on every bar stops being readable once the chart is busy.
  const showBarLabels = rows.length * platforms.length <= 24;

  /** One segmented control's buttons, so the two below stay identical. */
  const segment = (active: boolean) =>
    `rounded-lg px-3 py-1.5 text-[13px] font-medium transition-colors ${
      active ? 'bg-surface-sunken text-text' : 'text-muted hover:text-text'
    }`;

  // Recharts needs values, not classes. These resolve against whichever theme is
  // applied, so one set covers both.
  const axisText = { fill: 'var(--text-muted)', fontSize: 12 };
  const tooltipStyle = {
    backgroundColor: 'var(--surface)',
    border: '1px solid var(--border)',
    borderRadius: 8,
    color: 'var(--text)',
  };

  return (
    <Card className="mb-6">
      <CardBody>
        <div className="mb-6 flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <h3 className="text-lg font-semibold text-text">{title}</h3>

          {/* Filters sit in one row above the plot. */}
          <div className="flex flex-wrap items-end gap-3">
            <Select
              label="Time frame"
              fieldClassName="min-w-[160px]"
              value={range}
              onChange={(e) => setRange(e.target.value as RangeKey)}
            >
              {RANGES.map((r) => {
                const allowed = rangeAllowed(r, analyticsDays);
                return (
                  <option key={r.key} value={r.key} disabled={!allowed}>
                    {allowed ? r.label : `${r.label} — upgrade`}
                  </option>
                );
              })}
            </Select>

            {range === 'custom' && (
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

            <Select
              label="Metric"
              fieldClassName="min-w-[150px]"
              value={metric}
              onChange={(e) => setMetric(e.target.value as MetricKey)}
            >
              {METRICS.map((m) => (
                <option key={m.key} value={m.key}>
                  {m.label}
                </option>
              ))}
            </Select>

            <div className="inline-flex rounded-[10px] border border-border p-0.5">
              {(['daily', 'weekly', 'monthly', 'yearly'] as Granularity[]).map((value) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setGranularity(value)}
                  className={`${segment(granularity === value)} capitalize`}
                >
                  {value}
                </button>
              ))}
            </div>

            <div className="inline-flex rounded-[10px] border border-border p-0.5">
              {(['line', 'bar'] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setView(value)}
                  className={`${segment(view === value)} capitalize`}
                >
                  {value}
                </button>
              ))}
            </div>
          </div>
        </div>

        {!hasData ? (
          <p className="py-12 text-center text-text-muted">
            No published posts with analytics yet. Sync your accounts to populate this chart.
          </p>
        ) : view === 'line' ? (
          <ResponsiveContainer width="100%" height={340}>
            <LineChart data={rows} margin={{ top: 8, right: 16, bottom: 8, left: 0 }}>
              {/* Recessive grid: horizontal only, so it reads as a reference not a cage. */}
              <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 3" />
              <XAxis
                dataKey="label"
                tick={axisText}
                tickLine={false}
                axisLine={{ stroke: 'var(--border)' }}
              />
              <YAxis
                tick={axisText}
                tickLine={false}
                axisLine={false}
                tickFormatter={formatNumber}
                width={56}
              />
              <Tooltip
                cursor={{ stroke: 'var(--text-muted)', strokeWidth: 1 }}
                contentStyle={tooltipStyle}
                labelStyle={{ color: 'var(--text-muted)' }}
                formatter={(value: any, name: any) => [
                  Number(value).toLocaleString(),
                  getPlatformName(name) || name,
                ]}
              />
              <Legend
                formatter={(value) => (
                  <span style={{ color: 'var(--text-muted)' }}>
                    {getPlatformName(value) || value}
                  </span>
                )}
              />
              {platforms.map((platform, index) => (
                <Line
                  key={platform}
                  type="monotone"
                  dataKey={platform}
                  name={platform}
                  stroke={palette[index % palette.length]}
                  strokeWidth={2}
                  dot={false}
                  activeDot={{ r: 5, strokeWidth: 2, stroke: 'var(--surface)' }}
                />
              ))}
            </LineChart>
          </ResponsiveContainer>
        ) : (
          <ResponsiveContainer width="100%" height={340}>
            <BarChart data={rows} margin={{ top: 16, right: 16, bottom: 8, left: 0 }} barGap={2}>
              <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 3" />
              <XAxis
                dataKey="label"
                tick={axisText}
                tickLine={false}
                axisLine={{ stroke: 'var(--border)' }}
              />
              <YAxis
                tick={axisText}
                tickLine={false}
                axisLine={false}
                tickFormatter={formatNumber}
                width={56}
              />
              <Tooltip
                cursor={{ fill: 'var(--surface-muted)' }}
                contentStyle={tooltipStyle}
                labelStyle={{ color: 'var(--text-muted)' }}
                formatter={(value: any, name: any) => [
                  Number(value).toLocaleString(),
                  getPlatformName(name) || name,
                ]}
              />
              <Legend
                formatter={(value) => (
                  <span style={{ color: 'var(--text-muted)' }}>
                    {getPlatformName(value) || value}
                  </span>
                )}
              />
              {platforms.map((platform, index) => (
                <Bar
                  key={platform}
                  dataKey={platform}
                  name={platform}
                  fill={palette[index % palette.length]}
                  // Rounded data-end, anchored to the baseline.
                  radius={[4, 4, 0, 0]}
                  maxBarSize={28}
                >
                  {/* Direct labels while the chart is sparse enough to read them —
                      this is also the relief for the light-mode contrast warning. */}
                  {showBarLabels && (
                    <LabelList
                      dataKey={platform}
                      position="top"
                      formatter={(value: any) =>
                        Number(value) > 0 ? formatNumber(Number(value)) : ''
                      }
                      style={{ fill: 'var(--text-muted)', fontSize: 11 }}
                    />
                  )}
                </Bar>
              ))}
            </BarChart>
          </ResponsiveContainer>
        )}

        <p className="mt-3 text-xs text-text-muted">
          {metricLabel} per platform, grouped {granularity}
          {from || to
            ? ` · ${from ? format(from, 'MMM d, yyyy') : 'the beginning'} to ${to ? format(to, 'MMM d, yyyy') : 'today'}`
            : ' · all time'}
          .{' '}
          {rows.length > 0 && `${rows.length} ${rows.length === 1 ? 'period' : 'periods'}.`}
        </p>
      </CardBody>
    </Card>
  );
}
