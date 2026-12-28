'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import api from '@/services/api';
import { connectSocket } from '@/services/socket';
import { PlatformIcon, getPlatformColor, getPlatformName } from '@/config/platforms';
import { ComposeEmailModal } from './ComposeEmailModal';
import { PipelineSettingsModal } from './PipelineSettingsModal';
import { WorkflowBuilder } from './WorkflowBuilder';
import { DEFAULT_STAGES, type LeadStage, StageBadge, colorOf, setLeadSettings, stageOf, useLeadSettings } from './leadStages';
import { COUNTRY_CODES, guessCountry, joinPhone, splitPhone } from '@/config/countryCodes';
import {
  Dashboard as BoardIcon,
  FormatListBulleted as ListIcon,
  Email as EmailIcon,
  Phone as PhoneIcon,
  ChatBubbleOutline as ChatIcon,
  Tune as TuneIcon,
  AccountTree as FlowIcon,
} from '@/components/icons';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  Skeleton,
  Modal,
  Pagination,
  Select,
  Switch,
  Table,
  Tabs,
  TBody,
  TD,
  TH,
  THead,
  TR,
  Textarea,
} from '@/components/ui';

/** The key of a stage in the workspace's pipeline (see leadStages). */
export type LeadStatus = string;

export interface Lead {
  id: string;
  threadId: string | null;
  name: string;
  email: string | null;
  phone: string | null;
  company: string | null;
  jobTitle: string | null;
  linkedinUrl: string | null;
  website: string | null;
  platform: string | null;
  channel: string | null;
  avatarUrl: string | null;
  status: LeadStatus;
  source: 'manual' | 'auto';
  value: string | null;
  currency: string | null;
  notes: string | null;
  tags: string[];
  assignedToUserId: string | null;
  assignedTo?: { id: string; firstName?: string; lastName?: string; email?: string } | null;
  lastContactAt: string | null;
  createdAt: string;
}

type Counts = Record<string, number> & { all: number };

/** One conversation with a lead, as GET leads/:id/activity returns it. */
interface LeadThread {
  id: string;
  platform: string;
  channel: string;
  subject: string | null;
  participantName: string | null;
  status: string;
  lastMessageAt: string | null;
  messages: Array<{ id: string; direction: 'inbound' | 'outbound'; text: string | null; sentAt: string; authorName: string | null }>;
}

const PAGE_SIZE = 25;
/** Cards loaded per board column. */
const BOARD_LIMIT = 100;
const LAYOUT_KEY = 'soocify.leads.layout';
interface Member {
  id: string;
  name: string;
}

const personName = (p?: { firstName?: string; lastName?: string; email?: string } | null) =>
  p ? [p.firstName, p.lastName].filter(Boolean).join(' ') || p.email || '' : '';

const timeAgo = (iso: string | null) => {
  if (!iso) return '—';
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(iso).toLocaleDateString();
};

const formatValue = (lead: Lead) =>
  lead.value ? `${lead.currency ? `${lead.currency} ` : ''}${Number(lead.value).toLocaleString()}` : '—';

/**
 * The Leads tab of the inbox: potential customers found in conversations.
 *
 * Leads come from "Save as lead" on a conversation, from the Add lead button, and —
 * with auto-capture on — on their own when a customer shares an email address or
 * phone number. Each row links back to its conversation.
 */
export function LeadsPanel({
  canEdit,
  canManage,
  onOpenConversation,
  onCountsChange,
  onManageMailboxes,
}: {
  /** inbox:reply — change status, edit, add, delete. */
  canEdit: boolean;
  /** inbox:manage — turn auto-capture on or off. */
  canManage: boolean;
  onOpenConversation: (threadId: string) => void;
  onCountsChange?: (counts: Counts) => void;
  /** Opens Inbox → Email (mailbox settings). */
  onManageMailboxes?: () => void;
}) {
  const [leads, setLeads] = useState<Lead[]>([]);
  const [counts, setCounts] = useState<Counts | null>(null);
  const [total, setTotal] = useState(0);
  const [status, setStatus] = useState<LeadStatus | ''>('');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Partial<Lead> | null>(null);
  // The phone field edits country and local number apart; they are joined on save.
  const [phoneCountry, setPhoneCountry] = useState('NP');
  const [phoneLocal, setPhoneLocal] = useState('');
  const [deleting, setDeleting] = useState<Lead | null>(null);
  const [saving, setSaving] = useState(false);
  const [members, setMembers] = useState<Member[]>([]);
  const [ignoreOpen, setIgnoreOpen] = useState(false);
  const [ignoreText, setIgnoreText] = useState('');
  const [ignoreError, setIgnoreError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [emailing, setEmailing] = useState<Lead | null>(null);
  const [activity, setActivity] = useState<LeadThread[] | null>(null);
  const [leadTab, setLeadTab] = useState<'details' | 'conversation'>('details');
  // Board (drag between status columns) or list (table). Remembered per browser.
  const [layout, setLayout] = useState<'board' | 'list'>('board');
  const [board, setBoard] = useState<Record<string, Lead[]>>({});
  const [pipelineOpen, setPipelineOpen] = useState(false);
  const [automationsOpen, setAutomationsOpen] = useState(false);
  const leadSettings = useLeadSettings();
  const stages = leadSettings?.stages ?? DEFAULT_STAGES;
  const stageKeys = stages.map((s) => s.key).join('|');
  const autoCapture = leadSettings && !leadSettings.loadFailed ? leadSettings.autoCapture : null;
  const ignored = leadSettings?.ignored ?? [];
  const [dragging, setDragging] = useState<Lead | null>(null);
  const [dropTarget, setDropTarget] = useState<LeadStatus | null>(null);
  const onCountsChangeRef = useRef(onCountsChange);
  onCountsChangeRef.current = onCountsChange;
  const loadSeqRef = useRef(0);

  useEffect(() => {
    const saved = window.localStorage.getItem(LAYOUT_KEY);
    if (saved === 'list' || saved === 'board') setLayout(saved);
  }, []);
  const chooseLayout = (next: 'board' | 'list') => {
    setLayout(next);
    window.localStorage.setItem(LAYOUT_KEY, next);
  };

  // Debounce the search box.
  useEffect(() => {
    const id = setTimeout(() => {
      setQuery(search.trim());
      setPage(0);
    }, 300);
    return () => clearTimeout(id);
  }, [search]);

  const load = useCallback(
    async (opts: { silent?: boolean } = {}) => {
      // Wait for the pipeline: the board has a column per stage.
      if (!leadSettings) return;
      const keys = stageKeys.split('|');
      const seq = ++loadSeqRef.current;
      if (!opts.silent) setLoading(true);
      try {
        if (layout === 'board') {
          // One request per column, so each shows its own newest leads.
          const results = await Promise.all(
            keys.map((s) => api.getInboxLeads({ status: s, search: query || undefined, limit: BOARD_LIMIT })),
          );
          if (seq !== loadSeqRef.current) return;
          const next: Record<string, Lead[]> = {};
          keys.forEach((s, i) => {
            next[s] = results[i].data?.data || [];
          });
          setBoard(next);
          const latest = results[0].data?.counts;
          if (latest) {
            setCounts(latest);
            onCountsChangeRef.current?.(latest);
          }
          setTotal(latest?.all ?? 0);
        } else {
          const { data } = await api.getInboxLeads({
            status: status || undefined,
            search: query || undefined,
            page: page + 1,
            limit: PAGE_SIZE,
          });
          if (seq !== loadSeqRef.current) return;
          setLeads(data?.data || []);
          setTotal(data?.total || 0);
          if (data?.counts) {
            setCounts(data.counts);
            onCountsChangeRef.current?.(data.counts);
          }
        }
        setError(null);
      } catch (err: any) {
        if (seq !== loadSeqRef.current) return;
        setError(err?.response?.data?.message || 'Could not load leads');
      } finally {
        if (seq === loadSeqRef.current) setLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [layout, status, query, page, stageKeys, Boolean(leadSettings)],
  );

  useEffect(() => {
    load();
  }, [load]);

  // Stay current: a lead captured from a new message, or changed by a teammate.
  useEffect(() => {
    const socket = connectSocket();
    if (!socket) return;
    const onChanged = (payload: { resources?: string[] }) => {
      if (payload?.resources?.includes('inbox-leads')) load({ silent: true });
    };
    socket.on('org:changed', onChanged);
    return () => {
      socket.off('org:changed', onChanged);
    };
  }, [load]);

  useEffect(() => {
    api
      .getUsers()
      .then(({ data }) => {
        const list: any[] = Array.isArray(data) ? data : data?.data || data?.users || [];
        setMembers(list.map((u) => ({ id: u.id, name: personName(u) || 'Member' })));
      })
      .catch(() => setMembers([]));
  }, []);

  const toggleAutoCapture = async (on: boolean) => {
    if (!leadSettings) return;
    const before = leadSettings;
    setLeadSettings({ ...before, autoCapture: on });
    try {
      const { data } = await api.updateInboxLeadSettings({ autoCapture: on });
      setLeadSettings(data);
    } catch (err: any) {
      setLeadSettings(before);
      setError(err?.response?.data?.message || 'Could not change the setting');
    }
  };

  const openIgnoreList = () => {
    setIgnoreText(ignored.join('\n'));
    setIgnoreError(null);
    setIgnoreOpen(true);
  };

  const saveIgnoreList = async () => {
    setSaving(true);
    setIgnoreError(null);
    try {
      const entries = ignoreText
        .split(/[\n,;]+/)
        .map((v) => v.trim())
        .filter(Boolean);
      const { data } = await api.updateInboxLeadSettings({ ignored: entries });
      setLeadSettings(data);
      setIgnoreOpen(false);
    } catch (err: any) {
      const message = err?.response?.data?.message;
      setIgnoreError(Array.isArray(message) ? message.join(', ') : message || 'Could not save the ignore list');
    } finally {
      setSaving(false);
    }
  };

  const changeStatus = async (lead: Lead, next: LeadStatus) => {
    if (lead.status === next) return;
    setLeads((current) => current.map((l) => (l.id === lead.id ? { ...l, status: next } : l)));
    // Move the card right away; the server confirms, or the reload puts it back.
    setBoard((current) => ({
      ...current,
      [lead.status]: (current[lead.status] ?? []).filter((l) => l.id !== lead.id),
      [next]: [{ ...lead, status: next, lastContactAt: new Date().toISOString() }, ...(current[next] ?? [])],
    }));
    setCounts((current) =>
      current
        ? { ...current, [lead.status]: Math.max(0, (current[lead.status] ?? 0) - 1), [next]: (current[next] ?? 0) + 1 }
        : current,
    );
    try {
      await api.updateInboxLead(lead.id, { status: next });
      load({ silent: true });
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Could not change the status');
      load({ silent: true });
    }
  };

  // Opening a lead loads everything said with it; it opens on the conversation when there is one.
  const editingId = editing?.id;
  useEffect(() => {
    setActivity(null);
    if (!editingId) return;
    let cancelled = false;
    api
      .getLeadActivity(editingId)
      .then(({ data }) => {
        if (cancelled) return;
        const threads: LeadThread[] = data?.threads || [];
        setActivity(threads);
        if (threads.some((t) => t.messages.length)) setLeadTab('conversation');
      })
      .catch(() => !cancelled && setActivity([]));
    return () => {
      cancelled = true;
    };
  }, [editingId]);

  const startEditing = (lead: Partial<Lead>) => {
    const { iso, local } = splitPhone(lead.phone, guessCountry());
    setPhoneCountry(iso);
    setPhoneLocal(local);
    setLeadTab('details');
    setEditing(lead);
  };

  const save = async () => {
    if (!editing) return;
    const body = {
      name: editing.name?.trim(),
      email: editing.email ?? '',
      phone: joinPhone(phoneCountry, phoneLocal),
      company: editing.company ?? '',
      jobTitle: editing.jobTitle ?? '',
      linkedinUrl: editing.linkedinUrl ?? '',
      website: editing.website ?? '',
      status: editing.status ?? 'new',
      value: editing.value === '' || editing.value == null ? null : Number(editing.value),
      currency: editing.currency ?? '',
      notes: editing.notes ?? '',
      tags: editing.tags ?? [],
      assignedToUserId: editing.assignedToUserId || null,
    };
    if (!body.name) {
      setError('Give the lead a name');
      return;
    }
    setSaving(true);
    try {
      if (editing.id) await api.updateInboxLead(editing.id, body);
      else await api.createInboxLead(body);
      setEditing(null);
      load({ silent: true });
    } catch (err: any) {
      const message = err?.response?.data?.message;
      setError(Array.isArray(message) ? message.join(', ') : message || 'Could not save the lead');
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!deleting) return;
    setSaving(true);
    try {
      await api.deleteInboxLead(deleting.id);
      setDeleting(null);
      load({ silent: true });
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Could not delete the lead');
    } finally {
      setSaving(false);
    }
  };

  const exportCsv = async () => {
    setExporting(true);
    try {
      const response = await api.exportInboxLeads(status || undefined);
      const url = URL.createObjectURL(response.data as Blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `leads${status ? `-${status}` : ''}.csv`;
      link.click();
      URL.revokeObjectURL(url);
    } catch {
      setError('Could not download the leads');
    } finally {
      setExporting(false);
    }
  };

  const visibleLeads = useMemo(
    () => (layout === 'board' ? stages.flatMap((s) => board[s.key] ?? []) : leads),
    [layout, board, leads, stages],
  );

  // Open pipeline: leads still in progress (not in a won or lost stage).
  const pipelineValue = useMemo(
    () => sumValues(visibleLeads.filter((l) => stageOf(stages, l.status).kind === 'open')),
    [visibleLeads, stages],
  );

  const chips: Array<{ id: LeadStatus | ''; label: string; count?: number }> = [
    { id: '', label: 'All', count: counts?.all },
    ...stages.map((s) => ({ id: s.key, label: s.label, count: counts?.[s.key] })),
  ];

  const onDrop = (target: LeadStatus) => {
    const lead = dragging;
    setDragging(null);
    setDropTarget(null);
    if (lead && canEdit) changeStatus(lead, target);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      {error && (
        <Alert tone="danger" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div role="group" aria-label="Layout" className="inline-flex rounded-lg border border-border bg-surface p-0.5">
            {(
              [
                { id: 'board', label: 'Board', icon: <BoardIcon fontSize="small" /> },
                { id: 'list', label: 'List', icon: <ListIcon fontSize="small" /> },
              ] as const
            ).map((option) => (
              <button
                key={option.id}
                type="button"
                aria-pressed={layout === option.id}
                onClick={() => chooseLayout(option.id)}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[13px] font-medium transition-colors ${
                  layout === option.id ? 'bg-surface-muted text-text' : 'text-muted hover:text-text'
                }`}
              >
                {option.icon}
                {option.label}
              </button>
            ))}
          </div>

          {layout === 'list' && (
            <div className="flex flex-wrap gap-2">
              {chips.map((chip) => (
                <button
                  key={chip.id || 'all'}
                  type="button"
                  onClick={() => {
                    setStatus(chip.id);
                    setPage(0);
                  }}
                  className={`rounded-full border px-3 py-1 text-[13px] transition-colors ${
                    status === chip.id
                      ? 'border-brand bg-brand text-white'
                      : 'border-border text-text hover:bg-surface-muted'
                  }`}
                >
                  {chip.label}
                  {typeof chip.count === 'number' && (
                    <span className={`ml-1.5 ${status === chip.id ? 'text-white/80' : 'text-muted'}`}>{chip.count}</span>
                  )}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            placeholder="Search name, email, phone"
            fieldClassName="w-[240px]"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Button onClick={() => setPipelineOpen(true)} title="Pipeline stages">
            <TuneIcon fontSize="small" /> Stages
          </Button>
          <Button onClick={() => setAutomationsOpen(true)} title="Workflows that move, assign and tag leads">
            <FlowIcon fontSize="small" /> Automations
            {leadSettings && leadSettings.flows.some((f) => f.enabled) && (
              <span className="rounded-full bg-success/15 px-1.5 text-[11px] font-medium text-success">
                {leadSettings.flows.filter((f) => f.enabled).length}
              </span>
            )}
          </Button>
          <Button onClick={exportCsv} loading={exporting} disabled={!total}>
            Export CSV
          </Button>
          {canEdit && (
            <Button variant="primary" onClick={() => startEditing({ status: stages[0]?.key, tags: [] })}>
              Add lead
            </Button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 text-[13px] text-muted">
        <span className="mr-auto">
          {pipelineValue && <>Open pipeline: <span className="font-medium text-text">{pipelineValue}</span></>}
          {layout === 'board' && canEdit && total > 0 && (
            <span className="ml-3 hidden sm:inline">Drag a card to another column to change its status.</span>
          )}
        </span>
        {autoCapture !== null && (
          <label className="flex items-center gap-2">
            <Switch
              checked={autoCapture}
              onChange={toggleAutoCapture}
              label="Capture leads automatically"
              disabled={!canManage}
            />
            <span>Save a lead when a customer shares an email or phone number</span>
          </label>
        )}
        {autoCapture !== null && (
          <Button size="sm" variant="ghost" onClick={openIgnoreList}>
            Ignore list{ignored.length ? ` (${ignored.length})` : ''}
          </Button>
        )}
      </div>

      {layout === 'board' ? (
        loading ? (
          <BoardSkeleton stages={stages} />
        ) : (
          <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto pb-2">
            {stages.map((stage) => {
              const column = stage.key;
              const accent = colorOf(stages, column).text;
              const cards = board[column] ?? [];
              const count = counts?.[column] ?? cards.length;
              const columnValue = sumValues(cards);
              const isTarget = dropTarget === column && dragging?.status !== column;
              return (
                <section
                  key={column}
                  aria-label={`${stage.label} leads`}
                  onDragOver={(e) => {
                    if (!dragging || !canEdit) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    if (dropTarget !== column) setDropTarget(column);
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropTarget(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    onDrop(column);
                  }}
                  className={`flex w-[280px] min-w-[280px] flex-1 flex-col rounded-xl border bg-surface-muted/40 transition-colors ${
                    isTarget ? 'border-brand bg-brand/5' : 'border-border'
                  }`}
                >
                  <header className={`border-t-2 border-current rounded-t-xl px-3 pb-2 pt-3 ${accent}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-2 text-[13px] font-semibold text-text">
                        <span className={`h-2 w-2 rounded-full bg-current ${accent}`} aria-hidden />
                        {stage.label}
                        <span className="rounded-full bg-surface px-1.5 text-[12px] font-medium text-muted">{count}</span>
                      </span>
                      {columnValue && <span className="text-[12px] text-muted">{columnValue}</span>}
                    </div>
                  </header>

                  <div className="flex min-h-[120px] flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2">
                    {cards.map((lead) => (
                      <LeadCard
                        key={lead.id}
                        lead={lead}
                        draggable={canEdit}
                        dragging={dragging?.id === lead.id}
                        onDragStart={(e) => {
                          e.dataTransfer.effectAllowed = 'move';
                          e.dataTransfer.setData('text/plain', lead.id);
                          setDragging(lead);
                        }}
                        onDragEnd={() => {
                          setDragging(null);
                          setDropTarget(null);
                        }}
                        onOpen={() => (canEdit ? startEditing({ ...lead }) : undefined)}
                        onOpenConversation={lead.threadId ? () => onOpenConversation(lead.threadId!) : undefined}
                        onEmail={canEdit && lead.email ? () => setEmailing(lead) : undefined}
                      />
                    ))}
                    {cards.length === 0 && (
                      <div
                        className={`flex flex-1 items-center justify-center rounded-lg border border-dashed px-3 py-6 text-center text-[12px] ${
                          isTarget ? 'border-brand text-brand' : 'border-border text-subtle'
                        }`}
                      >
                        {dragging ? 'Drop here' : query ? 'No matches' : 'No leads'}
                      </div>
                    )}
                    {count > cards.length && (
                      <button
                        type="button"
                        onClick={() => {
                          chooseLayout('list');
                          setStatus(column);
                          setPage(0);
                        }}
                        className="rounded-md py-1.5 text-[12px] text-muted hover:bg-surface hover:text-text"
                      >
                        +{count - cards.length} more — see all in list
                      </button>
                    )}
                  </div>
                </section>
              );
            })}
          </div>
        )
      ) : (
      <>
      <Card className="min-h-0 flex-1 overflow-auto p-0">
        {loading ? (
          <ListSkeleton />
        ) : leads.length === 0 ? (
          <EmptyState
            title={query || status ? 'No leads match' : 'No leads yet'}
            description={
              query || status
                ? 'Try another status or search.'
                : 'Open a conversation and choose "Save as lead", or add one by hand. With automatic capture on, customers who share an email or phone number show up here on their own.'
            }
            action={
              canEdit && !query && !status ? (
                <Button variant="primary" onClick={() => startEditing({ status: stages[0]?.key, tags: [] })}>
                  Add lead
                </Button>
              ) : undefined
            }
          />
        ) : (
          <Table>
            <THead>
              <TR>
                <TH>Lead</TH>
                <TH>Contact</TH>
                <TH>Status</TH>
                <TH align="right">Value</TH>
                <TH>Owner</TH>
                <TH>Last contact</TH>
                <TH align="right">
                  <span className="sr-only">Actions</span>
                </TH>
              </TR>
            </THead>
            <TBody>
              {leads.map((lead) => (
                <TR key={lead.id}>
                  <TD>
                    <div className="flex items-center gap-3">
                      <span className="relative inline-block shrink-0">
                        <Avatar src={lead.avatarUrl || undefined} name={lead.name} size={34} />
                        {lead.platform && (
                          <span className="absolute -bottom-1 -right-1 rounded-full bg-surface p-[1px]">
                            <PlatformIcon
                              platform={lead.platform}
                              sx={{ fontSize: 13, color: getPlatformColor(lead.platform) }}
                            />
                          </span>
                        )}
                      </span>
                      <div className="min-w-0">
                        <div className="truncate font-medium text-text">{lead.name}</div>
                        <div className="truncate text-[12px] text-muted">
                          {[lead.company, lead.platform ? getPlatformName(lead.platform) : 'Added by hand']
                            .filter(Boolean)
                            .join(' · ')}
                          {lead.source === 'auto' && ' · captured automatically'}
                        </div>
                      </div>
                    </div>
                  </TD>
                  <TD>
                    <div className="text-[13px]">
                      {lead.email ? (
                        <a className="text-brand hover:underline" href={`mailto:${lead.email}`}>
                          {lead.email}
                        </a>
                      ) : (
                        <span className="text-muted">No email</span>
                      )}
                    </div>
                    <div className="text-[13px]">
                      {lead.phone ? (
                        <a className="text-brand hover:underline" href={`tel:${lead.phone}`}>
                          {lead.phone}
                        </a>
                      ) : (
                        <span className="text-muted">No phone</span>
                      )}
                    </div>
                  </TD>
                  <TD>
                    {canEdit ? (
                      <Select
                        aria-label={`Status of ${lead.name}`}
                        fieldClassName="w-[130px]"
                        value={lead.status}
                        onChange={(e) => changeStatus(lead, e.target.value as LeadStatus)}
                      >
                        {stages.map((s) => (
                          <option key={s.key} value={s.key}>
                            {s.label}
                          </option>
                        ))}
                      </Select>
                    ) : (
                      <StageBadge stages={stages} status={lead.status} />
                    )}
                  </TD>
                  <TD align="right">{formatValue(lead)}</TD>
                  <TD>{personName(lead.assignedTo) || <span className="text-muted">—</span>}</TD>
                  <TD>
                    <span className="text-[13px] text-muted">{timeAgo(lead.lastContactAt)}</span>
                  </TD>
                  <TD align="right">
                    <div className="flex justify-end gap-1">
                      {lead.threadId && (
                        <Button size="sm" variant="ghost" onClick={() => onOpenConversation(lead.threadId!)}>
                          Open chat
                        </Button>
                      )}
                      {canEdit && lead.email && (
                        <Button size="sm" variant="ghost" onClick={() => setEmailing(lead)}>
                          Email
                        </Button>
                      )}
                      {canEdit && (
                        <>
                          <Button size="sm" variant="ghost" onClick={() => startEditing({ ...lead })}>
                            Edit
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => setDeleting(lead)}>
                            Delete
                          </Button>
                        </>
                      )}
                    </div>
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>

      <Pagination page={page} pageCount={Math.ceil(total / PAGE_SIZE)} onChange={setPage} />
      </>
      )}

      {/* Add / edit */}
      <Modal
        open={Boolean(editing)}
        onClose={() => !saving && setEditing(null)}
        title={editing?.id ? editing.name || 'Lead' : 'Add a lead'}
        size={editing?.id ? 'lg' : 'md'}
        footer={
          <>
            <Button onClick={() => setEditing(null)} disabled={saving}>
              Cancel
            </Button>
            <Button variant="primary" onClick={save} loading={saving}>
              {editing?.id ? 'Save' : 'Add lead'}
            </Button>
          </>
        }
      >
        {editing?.id && (
          <Tabs
            className="mb-4"
            items={[
              { id: 'conversation', label: 'Conversation', count: activity ? activity.reduce((n, t) => n + t.messages.length, 0) : undefined },
              { id: 'details', label: 'Details' },
            ]}
            value={leadTab}
            onChange={(id) => setLeadTab(id as 'details' | 'conversation')}
          />
        )}
        {editing?.id && leadTab === 'conversation' && (
          <LeadConversation
            threads={activity}
            onOpen={(threadId) => {
              setEditing(null);
              onOpenConversation(threadId);
            }}
          />
        )}
        {editing && (!editing.id || leadTab === 'details') && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              label="Name"
              value={editing.name ?? ''}
              onChange={(e) => setEditing({ ...editing, name: e.target.value })}
              fieldClassName="sm:col-span-2"
            />
            <Input
              label="Email"
              type="email"
              value={editing.email ?? ''}
              onChange={(e) => setEditing({ ...editing, email: e.target.value })}
            />
            <div role="group" aria-labelledby="lead-phone-label" className="flex flex-col gap-1.5">
              <span id="lead-phone-label" className="text-[13px] font-medium text-text">
                Phone
              </span>
              <div className="flex gap-2">
                <Select
                  aria-label="Country code"
                  fieldClassName="w-[120px] shrink-0"
                  value={phoneCountry}
                  onChange={(e) => setPhoneCountry(e.target.value)}
                >
                  {COUNTRY_CODES.map((c) => (
                    <option key={c.iso} value={c.iso} title={c.name}>
                      {c.iso} +{c.dial}
                    </option>
                  ))}
                </Select>
                <Input
                  aria-label="Phone number"
                  type="tel"
                  inputMode="tel"
                  placeholder="9801234567"
                  fieldClassName="min-w-0 flex-1"
                  value={phoneLocal}
                  onChange={(e) => setPhoneLocal(e.target.value)}
                />
              </div>
            </div>
            <Input
              label="Company"
              value={editing.company ?? ''}
              onChange={(e) => setEditing({ ...editing, company: e.target.value })}
            />
            <Input
              label="Job title"
              placeholder="Events Manager"
              value={editing.jobTitle ?? ''}
              onChange={(e) => setEditing({ ...editing, jobTitle: e.target.value })}
            />
            <Input
              label="LinkedIn profile"
              placeholder="linkedin.com/in/name"
              value={editing.linkedinUrl ?? ''}
              onChange={(e) => setEditing({ ...editing, linkedinUrl: e.target.value })}
            />
            <Input
              label="Website"
              placeholder="company.com"
              value={editing.website ?? ''}
              onChange={(e) => setEditing({ ...editing, website: e.target.value })}
            />
            <Select
              label="Status"
              value={editing.status ?? stages[0]?.key}
              onChange={(e) => setEditing({ ...editing, status: e.target.value as LeadStatus })}
            >
              {stages.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </Select>
            <Input
              label="Deal value"
              type="number"
              min={0}
              value={editing.value ?? ''}
              onChange={(e) => setEditing({ ...editing, value: e.target.value })}
            />
            <Input
              label="Currency"
              placeholder="NPR"
              maxLength={3}
              value={editing.currency ?? ''}
              onChange={(e) => setEditing({ ...editing, currency: e.target.value.toUpperCase() })}
            />
            <Select
              label="Owner"
              value={editing.assignedToUserId ?? ''}
              onChange={(e) => setEditing({ ...editing, assignedToUserId: e.target.value || null })}
              fieldClassName="sm:col-span-2"
            >
              <option value="">Nobody</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </Select>
            <Input
              label="Tags (comma separated)"
              value={(editing.tags ?? []).join(', ')}
              onChange={(e) =>
                setEditing({
                  ...editing,
                  tags: e.target.value
                    .split(',')
                    .map((t) => t.trim())
                    .filter(Boolean),
                })
              }
              fieldClassName="sm:col-span-2"
            />
            <Textarea
              label="Notes"
              rows={4}
              maxLength={5000}
              value={editing.notes ?? ''}
              onChange={(e) => setEditing({ ...editing, notes: e.target.value })}
              fieldClassName="sm:col-span-2"
            />
          </div>
        )}
      </Modal>

      {/* Ignore list */}
      <Modal
        open={ignoreOpen}
        onClose={() => !saving && setIgnoreOpen(false)}
        title="Never treat as a lead"
        footer={
          canManage ? (
            <>
              <Button onClick={() => setIgnoreOpen(false)} disabled={saving}>
                Cancel
              </Button>
              <Button variant="primary" onClick={saveIgnoreList} loading={saving}>
                Save
              </Button>
            </>
          ) : (
            <Button onClick={() => setIgnoreOpen(false)}>Close</Button>
          )
        }
      >
        <div className="space-y-3">
          <p className="text-[13px] leading-relaxed text-muted">
            Your own numbers, staff, suppliers or delivery partners. Messages from these never create a lead, and
            when a customer writes one of them (say, your shop number), it isn&apos;t taken as the customer&apos;s.
            Leads you save by hand are not affected.
          </p>
          {ignoreError && <Alert tone="danger">{ignoreError}</Alert>}
          <Textarea
            label="One per line"
            rows={8}
            placeholder={'+977 9801234567\nstaff@myhotel.com\n@myhotel.com  (every address at this domain)'}
            value={ignoreText}
            onChange={(e) => setIgnoreText(e.target.value)}
            disabled={!canManage}
          />
          <p className="text-[12px] text-subtle">
            Phone numbers match with or without the country code. Only workspace managers can change this list.
          </p>
        </div>
      </Modal>

      {leadSettings && (
        <WorkflowBuilder
          open={automationsOpen}
          onClose={() => setAutomationsOpen(false)}
          flows={leadSettings.flows}
          stages={leadSettings.stages}
          members={members}
          canManage={canManage}
        />
      )}
      {leadSettings && (
        <PipelineSettingsModal
          open={pipelineOpen}
          onClose={() => setPipelineOpen(false)}
          settings={leadSettings}
          counts={counts}
          canManage={canManage}
        />
      )}
      <ComposeEmailModal
        open={Boolean(emailing)}
        lead={emailing ? { id: emailing.id, name: emailing.name, email: emailing.email } : null}
        onClose={() => setEmailing(null)}
        onManageMailboxes={onManageMailboxes ? () => { setEmailing(null); onManageMailboxes(); } : undefined}
        onSent={() => load({ silent: true })}
      />

      {/* Delete */}
      <Modal
        open={Boolean(deleting)}
        onClose={() => !saving && setDeleting(null)}
        size="sm"
        title="Delete this lead?"
        footer={
          <>
            <Button onClick={() => setDeleting(null)} disabled={saving}>
              Cancel
            </Button>
            <Button variant="danger" onClick={remove} loading={saving}>
              Delete
            </Button>
          </>
        }
      >
        <p className="text-text">
          <strong>{deleting?.name}</strong> will be removed from your leads. The conversation stays in the inbox.
        </p>
      </Modal>
    </div>
  );
}

/** Total deal value of some leads, per currency: "NPR 150,000 · USD 900", or '' when none. */
function sumValues(leads: Lead[]): string {
  const sums = leads.reduce<Record<string, number>>((acc, l) => {
    if (!l.value) return acc;
    const key = l.currency || '';
    acc[key] = (acc[key] || 0) + Number(l.value);
    return acc;
  }, {});
  return Object.entries(sums)
    .map(([cur, sum]) => `${cur ? `${cur} ` : ''}${sum.toLocaleString()}`)
    .join(' · ');
}

/** One lead on the board. Drag it to another column; click to edit. */
function LeadCard({
  lead,
  draggable,
  dragging,
  onDragStart,
  onDragEnd,
  onOpen,
  onOpenConversation,
  onEmail,
}: {
  lead: Lead;
  draggable: boolean;
  dragging: boolean;
  onDragStart: (e: React.DragEvent) => void;
  onDragEnd: () => void;
  onOpen: () => void;
  onOpenConversation?: () => void;
  onEmail?: () => void;
}) {
  const owner = personName(lead.assignedTo);
  return (
    <article
      draggable={draggable}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onOpen();
      }}
      tabIndex={0}
      aria-label={lead.name}
      className={`group rounded-lg border border-border bg-surface p-3 shadow-sm transition focus:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
        draggable ? 'cursor-grab active:cursor-grabbing hover:border-border-strong hover:shadow' : ''
      } ${dragging ? 'opacity-40' : ''}`}
    >
      <div className="flex items-start gap-2.5">
        <span className="relative inline-block shrink-0">
          <Avatar src={lead.avatarUrl || undefined} name={lead.name} size={32} />
          {lead.platform && (
            <span className="absolute -bottom-1 -right-1 rounded-full bg-surface p-[1px]">
              <PlatformIcon platform={lead.platform} sx={{ fontSize: 12, color: getPlatformColor(lead.platform) }} />
            </span>
          )}
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[14px] font-medium text-text">{lead.name}</div>
          <div className="truncate text-[12px] text-muted">
            {[lead.jobTitle, lead.company].filter(Boolean).join(' · ') || (lead.platform ? getPlatformName(lead.platform) : 'Added by hand')}
            {lead.source === 'auto' && ' · auto'}
          </div>
        </div>
        {lead.value && (
          <span className="shrink-0 rounded-md bg-surface-muted px-1.5 py-0.5 text-[12px] font-medium text-text">
            {formatValue(lead)}
          </span>
        )}
      </div>

      {(lead.email || lead.phone) && (
        <div className="mt-2.5 space-y-1 text-[12px]">
          {lead.email && (
            <a
              href={`mailto:${lead.email}`}
              onClick={(e) => e.stopPropagation()}
              className="flex items-center gap-1.5 truncate text-muted hover:text-brand"
            >
              <EmailIcon sx={{ fontSize: 14 }} /> <span className="truncate">{lead.email}</span>
            </a>
          )}
          {lead.phone && (
            <a
              href={`tel:${lead.phone}`}
              onClick={(e) => e.stopPropagation()}
              className="flex items-center gap-1.5 text-muted hover:text-brand"
            >
              <PhoneIcon sx={{ fontSize: 14 }} /> {lead.phone}
            </a>
          )}
        </div>
      )}

      {lead.tags?.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {lead.tags.slice(0, 3).map((tag) => (
            <span key={tag} className="rounded bg-surface-muted px-1.5 py-0.5 text-[11px] text-muted">
              {tag}
            </span>
          ))}
        </div>
      )}

      <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-border pt-2 text-[11px] text-subtle">
        <span className="truncate">
          {timeAgo(lead.lastContactAt)}
          {owner && ` · ${owner}`}
        </span>
        <span className="flex shrink-0 items-center gap-0.5">
          {lead.linkedinUrl && (
            <a
              href={lead.linkedinUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              aria-label={`${lead.name} on LinkedIn`}
              className="flex items-center rounded px-1 py-0.5 hover:bg-surface-muted"
            >
              <PlatformIcon platform="linkedin" sx={{ fontSize: 13, color: getPlatformColor('linkedin') }} />
            </a>
          )}
          {onEmail && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onEmail();
              }}
              className="flex items-center gap-1 rounded px-1.5 py-0.5 text-muted hover:bg-surface-muted hover:text-brand"
            >
              <EmailIcon sx={{ fontSize: 13 }} /> Email
            </button>
          )}
          {onOpenConversation && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenConversation();
              }}
              className="flex items-center gap-1 rounded px-1.5 py-0.5 text-muted hover:bg-surface-muted hover:text-brand"
            >
              <ChatIcon sx={{ fontSize: 13 }} /> Chat
            </button>
          )}
        </span>
      </div>
    </article>
  );
}

/** Placeholder board while leads load: the same columns and card shapes, shimmering. */
function BoardSkeleton({ stages }: { stages: LeadStage[] }) {
  const cards = [3, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1];
  return (
    <div role="status" aria-label="Loading leads" className="flex min-h-0 flex-1 gap-3 overflow-x-auto pb-2">
      {stages.map(({ key: column, label }, i) => (
        <div
          key={column}
          className="flex w-[280px] min-w-[280px] flex-1 flex-col rounded-xl border border-border bg-surface-muted/40"
        >
          <div className={`rounded-t-xl border-t-2 border-current px-3 pb-2 pt-3 ${colorOf(stages, column).text}`}>
            <div className="flex items-center gap-2">
              <span className={`h-2 w-2 rounded-full bg-current ${colorOf(stages, column).text}`} aria-hidden />
              <span className="text-[13px] font-semibold text-text">{label}</span>
              <Skeleton className="h-4 w-6" rounded="full" />
            </div>
          </div>
          <div className="flex flex-col gap-2 px-2 pb-2">
            {Array.from({ length: cards[i] }).map((_, n) => (
              <div key={n} className="rounded-lg border border-border bg-surface p-3">
                <div className="flex items-start gap-2.5">
                  <Skeleton className="h-8 w-8 shrink-0" rounded="full" />
                  <div className="flex-1 space-y-1.5 pt-0.5">
                    <Skeleton className="h-3.5 w-3/4" />
                    <Skeleton className="h-3 w-1/2" />
                  </div>
                </div>
                <div className="mt-3 space-y-1.5">
                  <Skeleton className="h-3 w-5/6" />
                  <Skeleton className="h-3 w-2/5" />
                </div>
                <div className="mt-3 flex justify-between border-t border-border pt-2">
                  <Skeleton className="h-3 w-16" />
                  <Skeleton className="h-3 w-10" />
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
      <span className="sr-only">Loading leads…</span>
    </div>
  );
}

/** Placeholder rows for the list view. */
function ListSkeleton() {
  return (
    <div role="status" aria-label="Loading leads" className="divide-y divide-border">
      {Array.from({ length: 6 }).map((_, n) => (
        <div key={n} className="flex items-center gap-4 px-4 py-3.5">
          <Skeleton className="h-8 w-8 shrink-0" rounded="full" />
          <div className="w-1/4 space-y-1.5">
            <Skeleton className="h-3.5 w-3/4" />
            <Skeleton className="h-3 w-1/2" />
          </div>
          <div className="w-1/4 space-y-1.5">
            <Skeleton className="h-3 w-5/6" />
            <Skeleton className="h-3 w-1/2" />
          </div>
          <Skeleton className="h-8 w-28" rounded="lg" />
          <Skeleton className="ml-auto h-3 w-16" />
        </div>
      ))}
      <span className="sr-only">Loading leads…</span>
    </div>
  );
}

/** Everything said with a lead, as chat bubbles per conversation. */
function LeadConversation({ threads, onOpen }: { threads: LeadThread[] | null; onOpen: (threadId: string) => void }) {
  if (threads === null) {
    return (
      <div className="space-y-3" aria-label="Loading conversation">
        <Skeleton className="h-10 w-2/3" />
        <Skeleton className="ml-auto h-10 w-1/2" />
        <Skeleton className="h-10 w-3/5" />
      </div>
    );
  }
  if (!threads.length) {
    return (
      <EmptyState
        title="No conversation yet"
        description="Messages show here once this lead writes in, or when you email them from Soocify. Imported emails with their address show here too."
      />
    );
  }
  return (
    <div className="max-h-[60vh] space-y-5 overflow-y-auto pr-1">
      {threads.map((t) => (
        <section key={t.id} className="rounded-xl border border-border">
          <header className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
            <span className="flex min-w-0 items-center gap-2">
              <PlatformIcon platform={t.platform} fontSize="small" />
              <span className="truncate text-[13px] font-medium text-text">
                {t.subject || (t.channel === 'comment' ? 'Comment thread' : `${getPlatformName(t.platform)} chat`)}
              </span>
            </span>
            <Button size="sm" variant="ghost" onClick={() => onOpen(t.id)}>
              Open in inbox
            </Button>
          </header>
          <div className="flex flex-col gap-2 p-3">
            {t.messages.length === 0 && <p className="text-[12px] text-muted">No messages stored.</p>}
            {t.messages.map((m) => {
              const mine = m.direction === 'outbound';
              return (
                <div key={m.id} className={`flex flex-col ${mine ? 'items-end' : 'items-start'}`}>
                  <div
                    className={`max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-3 py-2 text-[13px] ${
                      mine ? 'rounded-br-sm bg-brand/15 text-text' : 'rounded-bl-sm bg-surface-muted text-text'
                    }`}
                  >
                    {m.text || <span className="italic text-muted">(no text)</span>}
                  </div>
                  <span className="mt-0.5 px-1 text-[11px] text-muted">
                    {mine ? 'You' : m.authorName || 'They'} · {new Date(m.sentAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                  </span>
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
