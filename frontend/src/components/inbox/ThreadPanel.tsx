'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import api from '@/services/api';
import { Alert, Avatar, Button, IconButton, Loading, Textarea } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { getPlatformName } from '@/config/platforms';

interface Message {
  id: string;
  direction: 'inbound' | 'outbound';
  text: string | null;
  sentAt: string;
  authorName?: string | null;
}

export interface LinkedPostSummary {
  id: string;
  title?: string | null;
  thumbnailUrl?: string | null;
  contentType?: string | null;
}

export interface ThreadSummary {
  id: string;
  platform?: string | null;
  participantName?: string | null;
  participantAvatarUrl?: string | null;
  channel?: string | null;
  lastMessagePreview?: string | null;
  subject?: string | null;
  permalinkUrl?: string | null;
  metadata?: {
    mediaUrl?: string;
    videoId?: string;
    postTitle?: string;
    [key: string]: unknown;
  } | null;
  post?: LinkedPostSummary | null;
}

/**
 * One conversation, in a panel beside the list it was opened from.
 *
 * Replying used to mean leaving for /inbox, which loses the list, the scroll position and
 * whatever was being worked through — for a task that is usually two sentences long.
 * Keeping it here means answering a message costs a click and closing costs a click.
 *
 * Slides in over the content on a phone, where there is no room to sit beside anything.
 */
export function ThreadPanel({
  thread,
  onClose,
  onReplied,
}: {
  thread: ThreadSummary | null;
  onClose: () => void;
  /** So the list can refresh its unread count and preview. */
  onReplied?: () => void;
}) {
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [detail, setDetail] = useState<ThreadSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);

  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!thread) return;

    setMessages(null);
    setDetail(thread);
    setError(null);
    setDraft('');

    api
      .getInboxThread(thread.id)
      .then(({ data }) => {
        setMessages(data?.messages || []);
        if (data) {
          setDetail((prev) => ({ ...(prev || thread), ...data }));
        }
      })
      .catch((err: any) =>
        setError(err.response?.data?.message || 'Could not open this conversation'),
      );

    // Opening it is reading it; leaving the badge up afterwards is just wrong.
    api.markInboxThreadRead(thread.id).catch(() => undefined);
  }, [thread]);

  // The newest message is the one being replied to, so that is where to land.
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [messages]);

  const send = async () => {
    const text = draft.trim();
    if (!thread || !text) return;

    try {
      setSending(true);
      setError(null);

      await api.replyToInboxThread(thread.id, text);

      // Shown immediately rather than waiting for a refetch: a reply that takes a second
      // to appear reads as one that did not send, and gets sent twice.
      setMessages(current => [
        ...(current || []),
        {
          id: `pending-${Date.now()}`,
          direction: 'outbound',
          text,
          sentAt: new Date().toISOString(),
        },
      ]);
      setDraft('');
      onReplied?.();
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not send that reply');
    } finally {
      setSending(false);
    }
  };

  if (!thread) return null;

  const active = detail || thread;
  const postTitle = active.post?.title || active.subject || null;
  const postThumbnail =
    active.post?.thumbnailUrl ||
    (typeof active.metadata?.mediaUrl === 'string' ? active.metadata.mediaUrl : null);
  const showPostContext =
    active.channel === 'comment' &&
    Boolean(active.post || postTitle || postThumbnail || active.permalinkUrl);

  return (
    <>
      {/* Dims the page behind on small screens, where the panel covers the list. On a
          wide screen the list stays visible beside it, so dimming would only be in the
          way of the thing being replied about. */}
      <div
        className="fixed inset-0 z-40 bg-black/30 lg:bg-transparent lg:pointer-events-none"
        onClick={onClose}
        aria-hidden="true"
      />

      <aside
        // Pinned to the right edge at every size rather than laid out in the flow: the
        // pages that open this are ordinary stacked documents, and a panel placed in that
        // flow lands underneath the content instead of beside it.
        className={cn(
          'fixed inset-y-0 right-0 z-50 flex w-full flex-col border-l border-border bg-surface',
          'shadow-[var(--shadow-pop)] sm:max-w-[420px]',
        )}
        aria-label={`Conversation with ${thread.participantName || 'this person'}`}
      >
        <header className="flex items-center gap-3 border-b border-border px-4 py-3">
          <Avatar src={thread.participantAvatarUrl} name={thread.participantName} size={36} />

          <div className="min-w-0 flex-1">
            <p className="truncate text-[14px] font-semibold text-text">
              {thread.participantName || 'Unknown'}
            </p>
            {thread.channel && (
              <p className="truncate text-[12px] capitalize text-muted">
                {thread.channel === 'dm' ? 'Message' : thread.channel}
              </p>
            )}
          </div>

          <IconButton label="Close conversation" onClick={onClose}>
            <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4" aria-hidden="true">
              <path d="m6 6 8 8M14 6l-8 8" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
            </svg>
          </IconButton>
        </header>

        {showPostContext && (
          <div className="flex items-center gap-3 border-b border-border bg-surface-muted/40 px-4 py-2.5">
            {postThumbnail && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={postThumbnail}
                alt={postTitle || 'Post thumbnail'}
                onError={(event) => {
                  event.currentTarget.style.display = 'none';
                }}
                className="h-11 w-11 shrink-0 rounded-md object-cover bg-surface-muted"
              />
            )}
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-medium uppercase tracking-wide text-subtle">
                Comment on post
              </p>
              {postTitle && (
                <p className="truncate text-[13px] font-medium text-text">{postTitle}</p>
              )}
              <div className="mt-0.5 flex flex-wrap items-center gap-3 text-[12px]">
                {active.post?.id && (
                  <Link
                    href={`/posts/${active.post.id}`}
                    className="font-medium text-brand no-underline hover:underline"
                  >
                    Open post
                  </Link>
                )}
                {active.permalinkUrl && (
                  <a
                    href={active.permalinkUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-medium text-muted no-underline hover:text-text hover:underline"
                  >
                    View on {active.platform ? getPlatformName(active.platform) : 'platform'} ↗
                  </a>
                )}
              </div>
            </div>
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          {messages === null && !error ? (
            <Loading label="Opening…" />
          ) : messages && messages.length === 0 ? (
            <p className="py-10 text-center text-[13px] text-muted">
              Nothing in this conversation yet.
            </p>
          ) : (
            <div className="flex flex-col gap-2.5">
              {(messages || []).map(message => {
                const outbound = message.direction === 'outbound';

                return (
                  <div
                    key={message.id}
                    className={cn('flex', outbound ? 'justify-end' : 'justify-start')}
                  >
                    <div
                      className={cn(
                        'max-w-[85%] rounded-[12px] px-3 py-2 text-[13px] leading-relaxed',
                        outbound
                          ? 'bg-brand text-white'
                          : 'bg-surface-muted text-text',
                      )}
                    >
                      <p className="whitespace-pre-wrap break-words">{message.text || '—'}</p>
                      <p
                        className={cn(
                          'mt-1 text-[11px]',
                          outbound ? 'text-white/70' : 'text-subtle',
                        )}
                      >
                        {new Date(message.sentAt).toLocaleString([], {
                          day: 'numeric',
                          month: 'short',
                          hour: 'numeric',
                          minute: '2-digit',
                        })}
                      </p>
                    </div>
                  </div>
                );
              })}
              <div ref={endRef} />
            </div>
          )}
        </div>

        <div className="border-t border-border p-3">
          {error && (
            <Alert tone="danger" className="mb-2" onClose={() => setError(null)}>
              {error}
            </Alert>
          )}

          <Textarea
            rows={3}
            value={draft}
            onChange={event => setDraft(event.target.value)}
            placeholder="Write a reply…"
            onKeyDown={event => {
              // Enter sends, Shift+Enter breaks the line — what every messaging app does,
              // and what fingers already expect here.
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                send();
              }
            }}
          />

          <div className="mt-2 flex items-center justify-between">
            <span className="text-[11px] text-subtle">Enter to send · Shift+Enter for a new line</span>
            <Button variant="primary" size="sm" onClick={send} loading={sending} disabled={!draft.trim()}>
              Reply
            </Button>
          </div>
        </div>
      </aside>
    </>
  );
}
