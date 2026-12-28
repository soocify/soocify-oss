'use client';

import React from 'react';
import { EmptyState } from '@/components/ui';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { getPlatformColor } from '@/config/platforms';

interface Bucket {
  date: string;
  posts: number;
  likes: number;
  comments: number;
  shares: number;
  views: number;
  engagement: number;
}

interface Series {
  id: string;
  label: string;
  followers: number | null;
  buckets: Bucket[];
}

interface Props {
  platform: string;
  own: Series | null;
  competitors: Series[];
  interval: 'day' | 'week';
  metric: 'engagement' | 'posts' | 'rate';
}

/** Distinct enough to tell four or five lines apart without relying on colour alone. */
const SERIES_COLOURS = ['#4dabf7', '#f783ac', '#ffd43b', '#69db7c', '#b197fc', '#ff922b'];

export default function EngagementTrendChart({
  platform,
  own,
  competitors,
  interval,
  metric,
}: Props) {
  const series = [...(own ? [own] : []), ...competitors];

  /**
   * Merge every series onto one date axis.
   *
   * Each series only has buckets for dates it actually posted on, so plotting them
   * independently would misalign the x-axis. Missing dates are left undefined rather than
   * zeroed — recharts then breaks the line, which reads as "no data" instead of implying
   * a drop to zero engagement.
   */
  const dates = [...new Set(series.flatMap(s => s.buckets.map(b => b.date)))].sort();

  const valueOf = (bucket: Bucket | undefined, followers: number | null): number | undefined => {
    if (!bucket) return undefined;

    if (metric === 'posts') return bucket.posts;
    if (metric === 'rate') {
      if (!followers || bucket.posts === 0) return undefined;
      return Number(((bucket.engagement / bucket.posts / followers) * 100).toFixed(4));
    }
    return bucket.engagement;
  };

  const data = dates.map(date => {
    const row: Record<string, any> = { date };

    for (const entry of series) {
      row[entry.label] = valueOf(
        entry.buckets.find(bucket => bucket.date === date),
        entry.followers,
      );
    }

    return row;
  });

  if (data.length === 0) {
    return (
      <EmptyState
        title="Nothing captured yet"
        description="No posts in this period. Run a sync, or widen the period."
      />
    );
  }

  const label =
    metric === 'posts'
      ? 'Posts published'
      : metric === 'rate'
        ? 'Engagement rate per post (%)'
        : 'Total engagement';

  return (
    <div>
      <p className="mb-2 text-sm text-text-muted">
        {label} · by {interval}
      </p>

      <ResponsiveContainer width="100%" height={320}>
        <LineChart data={data} margin={{ top: 8, right: 16, bottom: 8, left: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
          <XAxis
            dataKey="date"
            stroke="var(--text-muted)"
            tick={{ fontSize: 12 }}
            tickFormatter={(value: string) =>
              new Date(value).toLocaleDateString([], { day: 'numeric', month: 'short' })
            }
          />
          <YAxis stroke="var(--text-muted)" tick={{ fontSize: 12 }} />
          <Tooltip
            contentStyle={{
              background: 'var(--surface)',
              border: '1px solid var(--border)',
              color: 'var(--text)',
              borderRadius: 8,
            }}
            labelFormatter={(value: string) => new Date(value).toLocaleDateString()}
          />
          <Legend />

          {series.map((entry, index) => (
            <Line
              key={entry.id}
              type="monotone"
              dataKey={entry.label}
              // Your own line takes the platform's colour; competitors get the palette,
              // so "us versus them" reads at a glance.
              stroke={entry.id === 'own' ? getPlatformColor(platform) : SERIES_COLOURS[index % SERIES_COLOURS.length]}
              strokeWidth={entry.id === 'own' ? 3 : 2}
              dot={{ r: 3 }}
              // Gaps stay gaps: a day with no post is not a day with zero engagement.
              connectNulls={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
