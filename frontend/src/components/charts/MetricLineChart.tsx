'use client';

import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

/** One metric over time, this period against the previous one. Loaded on demand with recharts. */
export default function MetricLineChart({
  data,
  currentKey,
  previousKey,
  colour,
  seriesMode,
}: {
  data: Record<string, unknown>[];
  currentKey: string;
  previousKey: string;
  colour: string;
  seriesMode: string;
}) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={data}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
        <XAxis dataKey="label" tick={{ fontSize: 11 }} stroke="var(--text-muted)" />
        <YAxis tick={{ fontSize: 11 }} stroke="var(--text-muted)" width={52} />
        <Tooltip
          contentStyle={{
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            borderRadius: 8,
          }}
        />
        {seriesMode !== 'comparison' && (
          <Line
            type="monotone"
            dataKey={currentKey}
            name="This period"
            stroke={colour}
            strokeWidth={2}
            dot={false}
            connectNulls
          />
        )}
        {seriesMode !== 'current' && (
          <Line
            type="monotone"
            dataKey={previousKey}
            name="Previous period"
            stroke="var(--text-muted)"
            strokeWidth={2}
            strokeDasharray="5 4"
            dot={false}
            connectNulls
          />
        )}
        <Legend />
      </LineChart>
    </ResponsiveContainer>
  );
}
