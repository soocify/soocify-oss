'use client';

import { Area, AreaChart, Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

const tooltipStyle = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 12 };
const shortDate = (iso: string) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/** New workspaces and users per week. */
export function SignupsChart({ data }: { data: { week: string; organizations: number; users: number }[] }) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
        <XAxis dataKey="week" tickFormatter={shortDate} tick={{ fontSize: 11 }} stroke="var(--text-muted)" />
        <YAxis allowDecimals={false} tick={{ fontSize: 11 }} stroke="var(--text-muted)" width={32} />
        <Tooltip contentStyle={tooltipStyle} labelFormatter={(v) => `Week of ${shortDate(String(v))}`} />
        <Legend wrapperStyle={{ fontSize: 12 }} />
        <Bar dataKey="organizations" name="New workspaces" fill="var(--brand)" radius={[4, 4, 0, 0]} />
        <Bar dataKey="users" name="New users" fill="var(--text-muted)" radius={[4, 4, 0, 0]} />
      </BarChart>
    </ResponsiveContainer>
  );
}

/** People active each day over the last 30 days. */
export function DailyActiveChart({ data }: { data: { day: string; users: number }[] }) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <AreaChart data={data}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
        <XAxis dataKey="day" tickFormatter={shortDate} tick={{ fontSize: 11 }} stroke="var(--text-muted)" minTickGap={24} />
        <YAxis allowDecimals={false} tick={{ fontSize: 11 }} stroke="var(--text-muted)" width={32} />
        <Tooltip contentStyle={tooltipStyle} labelFormatter={(v) => shortDate(String(v))} />
        <Area type="monotone" dataKey="users" name="Active users" stroke="var(--brand)" fill="var(--brand)" fillOpacity={0.15} strokeWidth={2} />
      </AreaChart>
    </ResponsiveContainer>
  );
}
