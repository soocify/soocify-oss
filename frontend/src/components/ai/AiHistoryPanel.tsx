'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Close as CloseIcon,
  History as HistoryIcon,
  Search as SearchIcon,
  ContentCopy as CopyIcon,
  DeleteOutline as DeleteIcon,
} from '@/components/icons';
import { formatDistanceToNow } from 'date-fns';
import api from '@/services/api';
import { Button, EmptyState, IconButton, Loading, cn } from '@/components/ui';
import toast from '@/utils/toast';

export interface AiHistoryEntry {
  id: string;
  createdAt: string;
  prompt: string;
  mode: string;
  contentType: string | null;
  platform: string | null;
  caption: string;
  title: string | null;
  hashtags: string[];
  firstComment: string | null;
  mentions: string[];
  perAccountCaptions: Record<string, string>;
}

/** What to put back into the composer. */
export type AiHistoryPart = 'all' | 'caption' | 'title' | 'hashtags' | 'firstComment';

const MODE_LABEL: Record<string, string> = {
  generate: 'Generated',
  rephrase: 'Rephrased',
  improve: 'Improved',
  shorten: 'Shortened',
  elaborate: 'Elaborated',
  engaging: 'More engaging',
  professional: 'Professional',
  casual: 'Casual',
  hashtags: 'Hashtags',
};

const PAGE = 20;

/**
 * Everything the AI has written in the composer: captions, titles, hashtags and
 * first comments, kept so a good one can be found and used again later.
 */
export function AiHistoryPanel({
  open,
  onClose,
  onUse,
}: {
  open: boolean;
  onClose: () => void;
  onUse: (entry: AiHistoryEntry, part: AiHistoryPart) => void;
}) {
  const [entries, setEntries] = useState<AiHistoryEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);
  const requestId = useRef(0);

  const load = useCallback(async (q: string, offset: number) => {
    const id = ++requestId.current;
    setLoading(true);
    try {
      const response = await api.getAiComposeHistory({ limit: PAGE, q: q || undefined, offset });
      if (id !== requestId.current) return;
      const rows: AiHistoryEntry[] = response.data?.data ?? response.data ?? [];
      setEntries((prev) => (offset ? [...prev, ...rows] : rows));
      setHasMore(rows.length === PAGE);
    } catch {
      if (id === requestId.current) toast.error('Could not load the AI history.');
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, []);

  // Reload on open, and as the search changes (debounced).
  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => load(query.trim(), 0), query ? 300 : 0);
    return () => clearTimeout(timer);
  }, [open, query, load]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const remove = async (entry: AiHistoryEntry) => {
    setEntries((prev) => prev.filter((e) => e.id !== entry.id));
    try {
      await api.deleteAiComposeHistory(entry.id);
    } catch {
      toast.error('Could not remove it.');
      load(query.trim(), 0);
    }
  };

  const copy = async (entry: AiHistoryEntry) => {
    const text = [entry.title, entry.caption, entry.hashtags.map((h) => `#${h.replace(/^#/, '')}`).join(' ')]
      .filter(Boolean)
      .join('\n\n');
    try {
      await navigator.clipboard.writeText(text);
      toast.success('Copied');
    } catch {
      toast.error('Could not copy.');
    }
  };

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div className={cn('fixed inset-0 z-[1300]', open ? '' : 'pointer-events-none')} aria-hidden={!open}>
      <div
        className={cn('absolute inset-0 bg-black/30 transition-opacity', open ? 'opacity-100' : 'opacity-0')}
        onClick={onClose}
      />
      <aside
        role="dialog"
        aria-label="AI history"
        className={cn(
          'absolute right-0 top-0 flex h-full w-full max-w-[440px] flex-col border-l border-border bg-surface shadow-xl transition-transform duration-200',
          open ? 'translate-x-0' : 'translate-x-full',
        )}
      >
        <header className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
          <div className="flex items-center gap-2">
            <HistoryIcon fontSize="small" className="text-brand" />
            <h2 className="text-sm font-semibold text-text">AI history</h2>
          </div>
          <IconButton label="Close" onClick={onClose}>
            <CloseIcon fontSize="small" />
          </IconButton>
        </header>

        <div className="border-b border-border px-4 py-3">
          <div className="flex items-center gap-2 rounded-lg border border-border bg-surface px-2.5 py-1.5 focus-within:border-brand/50">
            <SearchIcon sx={{ fontSize: 16 }} className="text-text-muted" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search captions, titles, prompts…"
              className="w-full bg-transparent text-sm text-text outline-none placeholder:text-text-muted"
            />
          </div>
          <p className="mt-2 text-[11px] text-text-muted">Using something from here is free: no AI credits.</p>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-3">
          {!loading && entries.length === 0 ? (
            <EmptyState
              icon={<HistoryIcon />}
              title={query ? 'Nothing matches' : 'No AI history yet'}
              description={
                query
                  ? 'Try other words.'
                  : 'Captions, titles and hashtags you generate with AI Write are kept here to reuse.'
              }
            />
          ) : (
            <ul className="space-y-3">
              {entries.map((entry) => {
                const isOpen = expanded === entry.id;
                return (
                  <li key={entry.id} className="rounded-xl border border-border bg-surface p-3">
                    <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px] text-text-muted">
                      <span className="truncate">
                        <span className="font-medium text-brand">{MODE_LABEL[entry.mode] ?? 'Generated'}</span>
                        {entry.platform && entry.platform !== 'all' ? ` · ${entry.platform}` : ''}
                        {' · '}
                        {formatDistanceToNow(new Date(entry.createdAt), { addSuffix: true })}
                      </span>
                      <span className="flex shrink-0 items-center">
                        <IconButton label="Copy" onClick={() => copy(entry)}>
                          <CopyIcon sx={{ fontSize: 15 }} />
                        </IconButton>
                        <IconButton label="Remove from history" onClick={() => remove(entry)}>
                          <DeleteIcon sx={{ fontSize: 16 }} />
                        </IconButton>
                      </span>
                    </div>

                    {entry.title && <p className="mb-1 text-[13px] font-semibold text-text">{entry.title}</p>}
                    <button
                      type="button"
                      onClick={() => setExpanded(isOpen ? null : entry.id)}
                      className={cn(
                        'block w-full whitespace-pre-wrap text-left text-[13px] leading-relaxed text-text',
                        !isOpen && 'line-clamp-4',
                      )}
                      title={isOpen ? 'Show less' : 'Show all'}
                    >
                      {entry.caption || <span className="italic text-text-muted">No caption</span>}
                    </button>
                    {entry.hashtags.length > 0 && (
                      <p className="mt-1.5 text-[12px] text-brand">
                        {entry.hashtags.map((h) => `#${h.replace(/^#/, '')}`).join(' ')}
                      </p>
                    )}
                    {isOpen && entry.firstComment && (
                      <p className="mt-1.5 text-[12px] text-text-muted">
                        <span className="font-medium">First comment:</span> {entry.firstComment}
                      </p>
                    )}
                    {isOpen && entry.prompt && (
                      <p className="mt-1.5 text-[11px] text-text-muted">
                        <span className="font-medium">Prompt:</span> {entry.prompt}
                      </p>
                    )}

                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                      <Button size="sm" variant="primary" onClick={() => onUse(entry, 'all')}>
                        Use all
                      </Button>
                      {entry.caption && (
                        <Chip onClick={() => onUse(entry, 'caption')}>Caption</Chip>
                      )}
                      {entry.title && <Chip onClick={() => onUse(entry, 'title')}>Title</Chip>}
                      {entry.hashtags.length > 0 && (
                        <Chip onClick={() => onUse(entry, 'hashtags')}>Hashtags</Chip>
                      )}
                      {entry.firstComment && (
                        <Chip onClick={() => onUse(entry, 'firstComment')}>First comment</Chip>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {loading && <Loading variant="compact" label="Loading history…" className="px-2" />}
          {!loading && hasMore && (
            <div className="flex justify-center py-3">
              <Button size="sm" onClick={() => load(query.trim(), entries.length)}>
                Load more
              </Button>
            </div>
          )}
        </div>
      </aside>
    </div>,
    document.body,
  );
}

function Chip({ children, onClick }: { children: React.ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-full border border-border bg-surface px-2.5 py-0.5 text-[11.5px] font-medium text-text-muted transition-colors hover:border-brand/40 hover:bg-brand/5 hover:text-brand"
    >
      {children}
    </button>
  );
}
