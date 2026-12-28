'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Notifications as NotificationsIcon,
  CheckCircle as SuccessIcon,
  ErrorOutline as ErrorIcon,
  HowToReg as ApprovalIcon,
  Schedule as MissedIcon,
  AccountBalanceWallet as CreditsIcon,
  AutoAwesome as AiIcon,
} from '@/components/icons';
import { IconButton, Loading, Spinner, Tooltip } from '@/components/ui';
import { PlatformIcon, getPlatformColor, getPlatformName } from '@/config/platforms';
import { usePublishNotifications } from '@/contexts/PublishNotificationsContext';
import { useInAppNotifications, type InAppNotification } from '@/hooks/useInAppNotifications';

function iconFor(n: InAppNotification) {
  switch (n.type) {
    case 'post_published':
      return <SuccessIcon sx={{ fontSize: 15 }} className="text-success" />;
    case 'post_failed':
      return <ErrorIcon sx={{ fontSize: 15 }} className="text-danger" />;
    case 'post_missed':
      return <MissedIcon sx={{ fontSize: 15 }} className="text-warning" />;
    case 'approval_requested':
    case 'approval_decided':
      return <ApprovalIcon sx={{ fontSize: 15 }} className="text-accent" />;
    case 'credits_exhausted':
      return <CreditsIcon sx={{ fontSize: 15 }} className="text-warning" />;
    case 'ai_assistant_reply':
      return <AiIcon sx={{ fontSize: 15 }} className={n.data?.status === 'error' ? 'text-danger' : 'text-accent'} />;
    default:
      return <NotificationsIcon sx={{ fontSize: 15 }} className="text-muted" />;
  }
}

function formatRelativeTime(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 10) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${Math.floor(diffHr / 24)}d ago`;
}

export function NotificationBell() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  // Live progress of publishes running right now (socket, this tab).
  const { activeJobs } = usePublishNotifications();
  // The stored notification centre (server, kept current over the socket).
  const {
    items: notifications,
    unreadCount,
    markAllRead,
    markRead,
    hasMore,
    loadMore,
    loadingMore,
    loading,
  } = useInAppNotifications();

  const openItem = (item: InAppNotification) => {
    if (!item.readAt) void markRead(item.id);
    setOpen(false);
    if (item.link) router.push(item.link);
  };

  const isPublishing = activeJobs.length > 0;
  const publishingChannelCount = activeJobs.reduce(
    (sum, job) => sum + job.channels.filter((c) => c.status === 'publishing').length,
    0,
  );

  // Opening the panel no longer marks everything read: each item clears when
  // opened, or all at once with "Mark all read".
  const toggle = () => setOpen((value) => !value);

  return (
    <div className="relative flex items-center gap-1">
      {isPublishing && (
        <button
          type="button"
          onClick={toggle}
          className="hidden items-center gap-1.5 rounded-full border border-accent/30 bg-accent-soft px-2.5 py-1 text-[11px] font-medium text-accent transition-colors hover:bg-accent/15 sm:inline-flex"
        >
          <Spinner className="size-3" />
          <span>
            Publishing {publishingChannelCount > 0 ? `(${publishingChannelCount} left)` : '…'}
          </span>
        </button>
      )}

      <Tooltip title="Notifications" side="bottom">
        <div className="relative">
          <IconButton label="Notifications" onClick={toggle}>
            <NotificationsIcon fontSize="small" />
          </IconButton>

          {unreadCount > 0 ? (
            <span className="pointer-events-none absolute -right-0.5 -top-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-accent px-1 text-[10px] font-semibold leading-none text-accent-text">
              {unreadCount > 9 ? '9+' : unreadCount}
            </span>
          ) : isPublishing ? (
            <span className="pointer-events-none absolute right-1 top-1 size-2 animate-pulse rounded-full bg-accent" />
          ) : null}
        </div>
      </Tooltip>

      {open && (
        <>
          <button
            type="button"
            aria-label="Close notifications"
            className="fixed inset-0 z-40 cursor-default"
            onClick={() => setOpen(false)}
          />
          <div className="absolute right-0 top-full z-50 mt-2 w-[360px] max-w-[calc(100vw-24px)] overflow-hidden rounded-xl border border-border bg-surface shadow-lg">
            <div className="flex items-center justify-between border-b border-border px-4 py-3">
              <span className="text-[13px] font-semibold text-text">Notifications</span>
              <div className="flex items-center gap-3">
                {unreadCount > 0 && (
                  <button
                    type="button"
                    onClick={() => void markAllRead()}
                    className="text-[11px] font-medium text-muted hover:text-text"
                  >
                    Mark all read
                  </button>
                )}
              </div>
            </div>

            <div className="max-h-[420px] overflow-y-auto">
              {activeJobs.length > 0 && (
                <div className="border-b border-border bg-surface-muted/40 px-4 py-3">
                  <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-subtle">
                    Publishing in background
                  </p>
                  <div className="space-y-2.5">
                    {activeJobs.map((job) => {
                      const doneCount = job.channels.filter((c) => c.status !== 'publishing').length;
                      return (
                        <div
                          key={job.runId}
                          className="rounded-lg border border-border bg-surface p-2.5"
                        >
                          <div className="mb-2 flex items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setOpen(false);
                                router.push(`/posts/${job.postId}`);
                              }}
                              className="truncate text-left text-xs font-semibold text-text hover:underline"
                            >
                              {job.postTitle}
                            </button>
                            <span className="shrink-0 text-[11px] text-muted tabular-nums">
                              {doneCount}/{job.channels.length}
                            </span>
                          </div>
                          <ul className="space-y-1.5">
                            {job.channels.map((ch) => (
                              <li
                                key={ch.postPlatformId}
                                className="flex items-center justify-between gap-2 text-xs"
                              >
                                <span className="flex min-w-0 items-center gap-1.5">
                                  <PlatformIcon
                                    platform={ch.platform}
                                    sx={{ fontSize: 14, color: getPlatformColor(ch.platform) }}
                                  />
                                  <span className="truncate text-text">
                                    {getPlatformName(ch.platform)}
                                  </span>
                                </span>
                                <span className="flex shrink-0 items-center gap-1 text-[11px]">
                                  {ch.status === 'publishing' && (
                                    <span className="inline-flex items-center gap-1 text-muted">
                                      <Spinner className="size-3" />
                                      Publishing
                                    </span>
                                  )}
                                  {ch.status === 'published' && (
                                    <span className="inline-flex items-center gap-1 text-success">
                                      <SuccessIcon sx={{ fontSize: 13 }} />
                                      Posted
                                    </span>
                                  )}
                                  {ch.status === 'failed' && (
                                    <span className="inline-flex items-center gap-1 text-danger">
                                      <ErrorIcon sx={{ fontSize: 13 }} />
                                      Failed
                                    </span>
                                  )}
                                </span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {loading ? (
                <div className="px-4 py-2">
                  <Loading variant="compact" label="Loading notifications…" />
                </div>
              ) : notifications.length === 0 && activeJobs.length === 0 ? (
                <div className="px-4 py-8 text-center text-xs text-muted">
                  No notifications yet. Publishes, approvals and anything that needs you will show up here.
                </div>
              ) : (
                <>
                  <ul className="divide-y divide-border">
                    {notifications.map((item) => (
                      <li key={item.id}>
                        <button
                          type="button"
                          onClick={() => openItem(item)}
                          className={`flex w-full items-start gap-2.5 px-4 py-3 text-left transition-colors hover:bg-surface-muted/60 ${
                            !item.readAt ? 'bg-accent-soft/30' : ''
                          }`}
                        >
                          <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-surface-muted">
                            {iconFor(item)}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="flex items-start justify-between gap-2">
                              <span className="text-xs font-medium text-text">{item.title}</span>
                              <span className="shrink-0 text-[10px] text-subtle">
                                {formatRelativeTime(item.createdAt)}
                              </span>
                            </span>
                            {item.body && (
                              <span
                                className={`mt-0.5 line-clamp-2 block break-words text-[11px] ${
                                  item.type === 'post_failed' ? 'text-danger' : 'text-muted'
                                }`}
                              >
                                {item.body}
                              </span>
                            )}
                          </span>
                          {!item.readAt && (
                            <span className="mt-1.5 size-2 shrink-0 rounded-full bg-accent" aria-label="Unread" />
                          )}
                        </button>
                      </li>
                    ))}
                  </ul>
                  {hasMore && (
                    <div className="border-t border-border px-4 py-2 text-center">
                      <button
                        type="button"
                        onClick={() => void loadMore()}
                        disabled={loadingMore}
                        className="text-[11px] font-medium text-muted hover:text-text disabled:opacity-50"
                      >
                        {loadingMore ? 'Loading…' : 'Show older'}
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
