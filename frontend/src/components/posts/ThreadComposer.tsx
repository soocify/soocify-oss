'use client';

import React, { useEffect, useRef } from 'react';
import { Button, Switch, cn } from '@/components/ui';
import { PlatformIcon, getPlatformColor, getPlatformName } from '@/config/platforms';

/** Networks that publish a thread as a chain of replies. Mirrors the backend. */
export const THREAD_PLATFORMS = ['twitter', 'bluesky', 'mastodon', 'threads'] as const;
export const THREAD_PART_LIMITS: Record<string, number> = { twitter: 280, bluesky: 300, mastodon: 500, threads: 500 };
export const MAX_THREAD_PARTS = 25;

const length = (s: string) => [...s].length;

/**
 * Break long text into posts that each fit `limit`: on paragraph breaks first, then
 * sentences, then words, so no post ends mid-word.
 */
export function splitIntoThread(text: string, limit: number): string[] {
  const chunks: string[] = [];
  const pieces = text
    .split(/\n{2,}/)
    .flatMap((para) => para.match(/[^.!?…]+[.!?…]+["')\]]*\s*|[^.!?…]+$/g) || [para])
    .map((p) => p.trim())
    .filter(Boolean);

  let current = '';
  const push = () => {
    if (current.trim()) chunks.push(current.trim());
    current = '';
  };
  for (const piece of pieces) {
    if (length(piece) > limit) {
      push();
      let line = '';
      for (const word of piece.split(/\s+/)) {
        if (length(line ? `${line} ${word}` : word) > limit) {
          if (line) chunks.push(line);
          line = length(word) > limit ? [...word].slice(0, limit).join('') : word;
        } else line = line ? `${line} ${word}` : word;
      }
      current = line;
      continue;
    }
    const joined = current ? `${current} ${piece}` : piece;
    if (length(joined) > limit) {
      push();
      current = piece;
    } else current = joined;
  }
  push();
  return chunks.slice(0, MAX_THREAD_PARTS + 1);
}

interface ThreadAccount {
  platform: string;
  accountName: string;
}

/**
 * Turns the caption into the first post of a thread and lets the author add the
 * rest. Only shows when an account that supports threads is selected.
 */
export function ThreadComposer({
  accounts,
  caption,
  onCaptionChange,
  parts,
  onPartsChange,
  enabled,
  onEnabledChange,
  otherNetworks,
}: {
  /** Selected accounts on thread-capable networks. */
  accounts: ThreadAccount[];
  caption: string;
  onCaptionChange: (text: string) => void;
  parts: string[];
  onPartsChange: (parts: string[]) => void;
  enabled: boolean;
  onEnabledChange: (on: boolean) => void;
  /** Names of selected networks that will get only the first post. */
  otherNetworks: string[];
}) {
  const refs = useRef<(HTMLTextAreaElement | null)[]>([]);
  const focusNext = useRef<number | null>(null);

  useEffect(() => {
    if (focusNext.current !== null) {
      refs.current[focusNext.current]?.focus();
      focusNext.current = null;
    }
  }, [parts.length]);

  if (!accounts.length) return null;

  const platforms = Array.from(new Set(accounts.map((a) => a.platform)));
  const limit = Math.min(...platforms.map((p) => THREAD_PART_LIMITS[p] ?? 500));
  const tightest = platforms.find((p) => (THREAD_PART_LIMITS[p] ?? 500) === limit)!;
  const captionLen = length(caption);
  const captionTooLong = captionLen > limit;

  const split = () => {
    const all = splitIntoThread([caption, ...parts].filter((p) => p.trim()).join('\n\n'), limit);
    if (!all.length) return;
    onCaptionChange(all[0]);
    onPartsChange(all.slice(1).length ? all.slice(1) : ['']);
    onEnabledChange(true);
  };

  const addAt = (index: number) => {
    if (parts.length >= MAX_THREAD_PARTS) return;
    const next = [...parts];
    next.splice(index, 0, '');
    focusNext.current = index;
    onPartsChange(next);
  };

  const update = (i: number, text: string) => onPartsChange(parts.map((p, j) => (j === i ? text : p)));
  const remove = (i: number) => {
    const next = parts.filter((_, j) => j !== i);
    onPartsChange(next);
    if (!next.length) onEnabledChange(false);
  };
  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= parts.length) return;
    const next = [...parts];
    [next[i], next[j]] = [next[j], next[i]];
    onPartsChange(next);
  };

  // Off: a quiet prompt, which gets louder when the caption will not fit.
  if (!enabled) {
    return (
      <div
        className={cn(
          'mt-3 flex flex-wrap items-center gap-3 rounded-xl border px-3.5 py-2.5',
          captionTooLong ? 'border-warning/40 bg-warning-surface' : 'border-dashed border-border',
        )}
      >
        <span className="text-lg" aria-hidden>
          🧵
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-medium text-text">
            {captionTooLong ? `Too long for one ${getPlatformName(tightest)} post` : 'Make it a thread'}
          </p>
          <p className="text-[12px] text-text-muted">
            {captionTooLong
              ? `${captionLen} / ${limit} characters. Split it into a thread instead of having it cut off.`
              : `Add follow-up posts that publish as replies on ${platforms.map(getPlatformName).join(', ')}.`}
          </p>
        </div>
        {captionTooLong && (
          <Button size="sm" variant="primary" onClick={split}>
            Split into thread
          </Button>
        )}
        <Button
          size="sm"
          onClick={() => {
            onEnabledChange(true);
            if (!parts.length) addAt(0);
          }}
        >
          + Add a post
        </Button>
      </div>
    );
  }

  const total = parts.length + 1;

  return (
    <div className="mt-3 rounded-xl border border-border bg-surface">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3.5 py-2.5">
        <span aria-hidden>🧵</span>
        <p className="text-[13px] font-semibold text-text">Thread · {total} posts</p>
        <div className="flex items-center gap-1">
          {platforms.map((p) => (
            <PlatformIcon key={p} platform={p} sx={{ fontSize: 15, color: getPlatformColor(p) }} />
          ))}
        </div>
        <span className="text-[11px] text-text-muted">· {limit} characters per post</span>
        <div className="ml-auto flex items-center gap-2">
          <Button size="sm" variant="ghost" onClick={split} title="Re-flow all the text so every post fits">
            Re-split evenly
          </Button>
          <span className="flex items-center gap-1.5 text-[12px] text-text-muted">
            <Switch checked={enabled} onChange={onEnabledChange} label="Thread on" /> On
          </span>
        </div>
      </div>

      <ol className="relative px-3.5 py-3">
        {/* Post 1 is the caption itself. */}
        <ThreadRow index={0} total={total} last={false}>
          <p className={cn('line-clamp-2 text-[13px]', caption.trim() ? 'text-text' : 'italic text-text-subtle')}>
            {caption.trim() || 'Your caption above is the first post.'}
          </p>
          <Counter value={captionLen} limit={limit} />
        </ThreadRow>

        {parts.map((part, i) => (
          <ThreadRow key={i} index={i + 1} total={total} last={i === parts.length - 1}>
            <textarea
              ref={(el) => {
                refs.current[i] = el;
              }}
              rows={2}
              value={part}
              placeholder={i === 0 ? 'Keep going… (⌘/Ctrl + Enter adds the next post)' : 'Next post…'}
              onChange={(e) => update(i, e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault();
                  addAt(i + 1);
                } else if (e.key === 'Backspace' && !part && parts.length > 1) {
                  e.preventDefault();
                  remove(i);
                  focusNext.current = Math.max(0, i - 1);
                }
              }}
              onInput={(e) => {
                const el = e.currentTarget;
                el.style.height = 'auto';
                el.style.height = `${el.scrollHeight}px`;
              }}
              className={cn(
                'w-full resize-none rounded-lg border bg-surface px-2.5 py-1.5 text-[13px] text-text outline-none transition-colors focus:border-brand',
                length(part) > limit ? 'border-danger' : 'border-border',
              )}
            />
            <div className="mt-1 flex items-center gap-1">
              <Counter value={length(part)} limit={limit} />
              <div className="ml-auto flex items-center gap-0.5 opacity-60 transition-opacity group-hover:opacity-100">
                <RowButton label="Move up" onClick={() => move(i, -1)} disabled={i === 0}>
                  ↑
                </RowButton>
                <RowButton label="Move down" onClick={() => move(i, 1)} disabled={i === parts.length - 1}>
                  ↓
                </RowButton>
                <RowButton label="Insert a post below" onClick={() => addAt(i + 1)}>
                  ＋
                </RowButton>
                <RowButton label="Remove this post" onClick={() => remove(i)} danger>
                  ✕
                </RowButton>
              </div>
            </div>
          </ThreadRow>
        ))}

        {parts.length < MAX_THREAD_PARTS && (
          <li className="relative pl-10">
            <button
              type="button"
              onClick={() => addAt(parts.length)}
              className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[13px] font-medium text-brand hover:bg-brand/10"
            >
              + Add to thread
            </button>
          </li>
        )}
      </ol>

      {otherNetworks.length > 0 && (
        <p className="border-t border-border px-3.5 py-2 text-[11px] text-text-muted">
          {otherNetworks.join(', ')} {otherNetworks.length === 1 ? 'gets' : 'get'} only the first post.
        </p>
      )}
    </div>
  );
}

function ThreadRow({ index, total, last, children }: { index: number; total: number; last: boolean; children: React.ReactNode }) {
  return (
    <li className="group relative pb-3 pl-10">
      {/* The line joining the posts, like the thread view on every network. */}
      {!last && <span className="absolute bottom-0 left-[13px] top-7 w-0.5 rounded bg-border" aria-hidden />}
      {last && <span className="absolute left-[13px] top-7 h-4 w-0.5 rounded bg-border" aria-hidden />}
      <span className="absolute left-0 top-0.5 flex size-7 items-center justify-center rounded-full bg-surface-sunken text-[11px] font-semibold text-text-muted ring-2 ring-surface">
        {index + 1}
      </span>
      <span className="sr-only">
        Post {index + 1} of {total}
      </span>
      {children}
    </li>
  );
}

function Counter({ value, limit }: { value: number; limit: number }) {
  const left = limit - value;
  const pct = Math.min(1, value / limit);
  const r = 7;
  const c = 2 * Math.PI * r;
  return (
    <span className={cn('inline-flex items-center gap-1 text-[11px] tabular-nums', left < 0 ? 'text-danger' : left < 20 ? 'text-warning' : 'text-text-subtle')}>
      <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden>
        <circle cx="9" cy="9" r={r} fill="none" stroke="currentColor" strokeOpacity={0.2} strokeWidth="2" />
        <circle
          cx="9"
          cy="9"
          r={r}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeDasharray={`${pct * c} ${c}`}
          transform="rotate(-90 9 9)"
          strokeLinecap="round"
        />
      </svg>
      {left < 0 ? `${-left} over` : left < 50 ? left : ''}
    </span>
  );
}

function RowButton({
  label,
  onClick,
  children,
  disabled,
  danger,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'flex size-6 items-center justify-center rounded text-[12px] text-text-muted hover:bg-surface-sunken disabled:opacity-30',
        danger ? 'hover:text-danger' : 'hover:text-text',
      )}
    >
      {children}
    </button>
  );
}
