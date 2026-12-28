'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import api from '@/services/api';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  Loading,
  PageHeader,
  Pagination,
  Select,
} from '@/components/ui';
import { Download } from '@/components/icons';
import { formatDateTime } from '@/utils/formatters';

type Category = 'security' | 'posts' | 'accounts' | 'media' | 'billing' | 'workspace' | 'other';

interface Entry {
  id: string;
  title: string;
  category: Category;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
  user: { id: string; name: string; email: string | null; avatarUrl: string | null };
}

interface Person {
  id: string;
  name: string;
  email: string;
}

const CATEGORY_LABELS: Record<Category, string> = {
  security: 'Sign-ins & security',
  posts: 'Posts',
  accounts: 'Social accounts',
  media: 'Media',
  billing: 'Billing',
  workspace: 'Workspace',
  other: 'Other',
};

const CATEGORY_TONES: Record<Category, 'neutral' | 'info' | 'success' | 'warning'> = {
  security: 'warning',
  posts: 'info',
  accounts: 'info',
  media: 'neutral',
  billing: 'success',
  workspace: 'neutral',
  other: 'neutral',
};

const PAGE_SIZE = 50;

/** "Chrome on macOS" from a user agent, which is all anyone wants from it. */
function device(userAgent: string | null): string {
  if (!userAgent) return '';
  const browser =
    /Edg\//.test(userAgent) ? 'Edge'
    : /OPR\//.test(userAgent) ? 'Opera'
    : /Chrome\//.test(userAgent) ? 'Chrome'
    : /Firefox\//.test(userAgent) ? 'Firefox'
    : /Safari\//.test(userAgent) ? 'Safari'
    : 'Browser';
  const os =
    /iPhone|iPad/.test(userAgent) ? 'iOS'
    : /Android/.test(userAgent) ? 'Android'
    : /Mac OS X/.test(userAgent) ? 'macOS'
    : /Windows/.test(userAgent) ? 'Windows'
    : /Linux/.test(userAgent) ? 'Linux'
    : '';
  return os ? `${browser} on ${os}` : browser;
}

function dayLabel(iso: string): string {
  const date = new Date(iso);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return 'Today';
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return date.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}

export default function TeamActivityPage() {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [total, setTotal] = useState(0);
  const [people, setPeople] = useState<Person[]>([]);
  const [page, setPage] = useState(0);
  const [userId, setUserId] = useState('');
  const [category, setCategory] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const filters = useMemo(
    () => ({
      ...(userId ? { userId } : {}),
      ...(category ? { category } : {}),
      ...(from ? { from: new Date(`${from}T00:00:00`).toISOString() } : {}),
      ...(to ? { to: new Date(`${to}T23:59:59.999`).toISOString() } : {}),
    }),
    [userId, category, from, to],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await api.getTeamActivity({ ...filters, page: page + 1, limit: PAGE_SIZE });
      // The list and its meta, whether or not the response wrapper is still on.
      const raw: any = response.data;
      const body = Array.isArray(raw?.data) ? raw : raw?.data;
      setEntries(body?.data ?? []);
      setTotal(body?.meta?.total ?? 0);
    } catch (err: any) {
      setError(
        err?.response?.status === 403
          ? 'Only workspace admins can see team activity.'
          : err?.response?.data?.message || 'Could not load team activity.',
      );
      setEntries([]);
    } finally {
      setLoading(false);
    }
  }, [filters, page]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    api
      .getTeamActivityPeople()
      .then((response) => {
        const raw: any = response.data;
        setPeople(Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : []);
      })
      .catch(() => undefined);
  }, []);

  // A new filter starts from the first page.
  useEffect(() => setPage(0), [userId, category, from, to]);

  const download = async () => {
    setExporting(true);
    try {
      const response = await api.exportTeamActivity(filters);
      const url = URL.createObjectURL(new Blob([response.data], { type: 'text/csv' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `team-activity-${new Date().toISOString().slice(0, 10)}.csv`;
      link.click();
      URL.revokeObjectURL(url);
    } catch {
      setError('Could not download the activity.');
    } finally {
      setExporting(false);
    }
  };

  const groups = useMemo(() => {
    const byDay: { day: string; items: Entry[] }[] = [];
    for (const entry of entries) {
      const day = dayLabel(entry.createdAt);
      const last = byDay[byDay.length - 1];
      if (last && last.day === day) last.items.push(entry);
      else byDay.push({ day, items: [entry] });
    }
    return byDay;
  }, [entries]);

  const filtered = Boolean(userId || category || from || to);

  return (
    <div className="w-full">
      <PageHeader
        title="Team activity"
        description="What everyone has done in this workspace: posts, accounts, media, settings and sign-ins. Personal security changes such as passwords and 2FA stay private to each person. Kept for 90 days."
        action={
          <Button variant="secondary" onClick={download} loading={exporting} disabled={!total}>
            <Download fontSize="small" /> Export CSV
          </Button>
        }
      />

      {error && (
        <Alert tone="danger" className="mb-4" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      <Card className="mb-4 p-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Select label="Person" value={userId} onChange={(e) => setUserId(e.target.value)}>
            <option value="">Everyone</option>
            {people.map((person) => (
              <option key={person.id} value={person.id}>
                {person.name || person.email}
              </option>
            ))}
          </Select>
          <Select label="Type" value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">All activity</option>
            {(Object.keys(CATEGORY_LABELS) as Category[]).map((key) => (
              <option key={key} value={key}>
                {CATEGORY_LABELS[key]}
              </option>
            ))}
          </Select>
          <Input label="From" type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
          <Input label="To" type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
        </div>
        {filtered && (
          <button
            type="button"
            className="mt-3 text-xs font-medium text-brand hover:underline"
            onClick={() => {
              setUserId('');
              setCategory('');
              setFrom('');
              setTo('');
            }}
          >
            Clear filters
          </button>
        )}
      </Card>

      <Card>
        {loading ? (
          <div className="flex justify-center py-12">
            <Loading />
          </div>
        ) : entries.length === 0 ? (
          <EmptyState
            title={filtered ? 'Nothing matches these filters' : 'No activity recorded yet'}
            description={
              filtered
                ? 'Try another person, type or date range.'
                : 'Changes made in this workspace from now on will appear here.'
            }
          />
        ) : (
          <div>
            {groups.map((group) => (
              <section key={group.day}>
                <h3 className="border-b border-border bg-surface-muted px-4 py-2 text-xs font-semibold uppercase tracking-wide text-text-muted">
                  {group.day}
                </h3>
                <ul className="divide-y divide-border">
                  {group.items.map((entry) => (
                    <li key={entry.id} className="flex items-start gap-3 px-4 py-3">
                      <Avatar src={entry.user.avatarUrl} name={entry.user.name} size={32} />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm text-text">
                          <span className="font-medium">{entry.user.name}</span>{' '}
                          <span className="text-text-muted">·</span> {entry.title}
                        </p>
                        <p className="mt-0.5 text-xs text-text-muted">
                          {formatDateTime(entry.createdAt)}
                          {entry.ipAddress ? ` · ${entry.ipAddress}` : ''}
                          {entry.userAgent ? ` · ${device(entry.userAgent)}` : ''}
                        </p>
                      </div>
                      <Badge tone={CATEGORY_TONES[entry.category] ?? 'neutral'} className="shrink-0">
                        {CATEGORY_LABELS[entry.category] ?? 'Other'}
                      </Badge>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            {total > PAGE_SIZE && (
              <div className="flex items-center justify-between border-t border-border px-4 py-3 text-xs text-text-muted">
                <span>
                  {page * PAGE_SIZE + 1}–{Math.min(total, (page + 1) * PAGE_SIZE)} of {total}
                </span>
                <Pagination page={page} pageCount={Math.ceil(total / PAGE_SIZE)} onChange={setPage} />
              </div>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}
