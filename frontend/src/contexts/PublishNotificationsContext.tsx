'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { useSnackbar } from 'notistack';
import api from '@/services/api';
import { connectSocket, getSocket } from '@/services/socket';
import { useUser } from '@/hooks/useUser';
import { getPlatformName } from '@/config/platforms';

export interface PublishChannelProgress {
  postPlatformId: string;
  platform: string;
  accountName?: string;
  status: 'publishing' | 'published' | 'failed';
  url?: string | null;
  error?: string | null;
  updatedAt: string;
}

export interface PublishJob {
  runId: string;
  postId: string;
  postTitle: string;
  status: 'publishing' | 'completed';
  startedAt: string;
  completedAt?: string;
  channels: PublishChannelProgress[];
}

export interface PublishNotificationItem {
  id: string;
  postId: string;
  postTitle?: string;
  postPlatformId?: string;
  platform?: string;
  accountName?: string;
  kind: 'success' | 'error' | 'info';
  title: string;
  detail?: string;
  url?: string | null;
  createdAt: string;
  read: boolean;
}

export interface PublishProgressSocketPayload {
  event: 'started' | 'channel' | 'completed';
  postId: string;
  postTitle?: string;
  postStatus?: string;
  postPlatformId?: string;
  platform?: string;
  accountName?: string;
  success?: boolean;
  url?: string;
  error?: string;
  completed?: number;
  total?: number;
  succeeded?: number;
  failed?: number;
  channels?: Array<{
    postPlatformId: string;
    platform: string;
    accountName?: string;
  }>;
  at?: string;
}

interface TrackPublishInput {
  postId: string;
  postTitle?: string;
  channels: Array<{
    postPlatformId: string;
    platform: string;
    accountName?: string;
  }>;
}

interface PublishNotificationsContextValue {
  jobs: PublishJob[];
  activeJobs: PublishJob[];
  notifications: PublishNotificationItem[];
  unreadCount: number;
  lastUpdate: { postId: string; at: number } | null;
  trackBackgroundPublish: (input: TrackPublishInput) => void;
  markAllRead: () => void;
  markRead: (id: string) => void;
  clearNotifications: () => void;
}

const STORAGE_KEY = 'soocify_publish_notifications_v1';
const MAX_NOTIFICATIONS = 40;
const MAX_JOBS = 10;
const JOB_TIMEOUT_MS = 10 * 60 * 1000;

const PublishNotificationsContext = createContext<PublishNotificationsContextValue | null>(null);

function loadStoredNotifications(): PublishNotificationItem[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, MAX_NOTIFICATIONS) : [];
  } catch {
    return [];
  }
}

export function PublishNotificationsProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { enqueueSnackbar, closeSnackbar } = useSnackbar();
  const { user } = useUser();
  const userId = user?.id ?? null;

  const [jobs, setJobs] = useState<PublishJob[]>([]);
  const [notifications, setNotifications] = useState<PublishNotificationItem[]>(() =>
    loadStoredNotifications(),
  );
  const [lastUpdate, setLastUpdate] = useState<{ postId: string; at: number } | null>(null);

  // Deduplicates channel alerts between Socket.IO and the polling fallback per job run.
  const announcedChannelsRef = useRef<Set<string>>(new Set());
  const jobsRef = useRef<PublishJob[]>(jobs);
  jobsRef.current = jobs;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.sessionStorage.setItem(
        STORAGE_KEY,
        JSON.stringify(notifications.slice(0, MAX_NOTIFICATIONS)),
      );
    } catch {
      // ignore storage quota errors
    }
  }, [notifications]);

  const invalidatePosts = useCallback(
    (postId: string) => {
      queryClient.invalidateQueries({ queryKey: ['posts'] });
      setLastUpdate({ postId, at: Date.now() });
    },
    [queryClient],
  );

  const showChannelToast = useCallback(
    (params: {
      postId: string;
      platform: string;
      accountName?: string;
      success: boolean;
      url?: string | null;
      error?: string | null;
    }) => {
      const platformLabel = getPlatformName(params.platform);
      const accountSuffix = params.accountName ? ` (${params.accountName})` : '';

      if (params.success) {
        enqueueSnackbar(`Published to ${platformLabel}${accountSuffix}`, {
          variant: 'success',
          autoHideDuration: 6000,
          action: (key) => (
            <button
              type="button"
              onClick={() => {
                closeSnackbar(key);
                if (params.url) {
                  window.open(params.url, '_blank', 'noopener,noreferrer');
                } else {
                  router.push(`/posts/${params.postId}`);
                }
              }}
              className="rounded px-2 py-1 text-xs font-semibold text-white underline-offset-2 hover:underline"
            >
              {params.url ? 'View ↗' : 'Details'}
            </button>
          ),
        });
      } else {
        const detail = params.error ? `: ${params.error}` : '';
        enqueueSnackbar(`${platformLabel}${accountSuffix} failed${detail}`, {
          variant: 'error',
          autoHideDuration: 8000,
          action: (key) => (
            <button
              type="button"
              onClick={() => {
                closeSnackbar(key);
                router.push(`/posts/${params.postId}`);
              }}
              className="rounded px-2 py-1 text-xs font-semibold text-white underline-offset-2 hover:underline"
            >
              View post
            </button>
          ),
        });
      }
    },
    [closeSnackbar, enqueueSnackbar, router],
  );

  const recordChannelResult = useCallback(
    (params: {
      runId?: string;
      postId: string;
      postTitle?: string;
      postPlatformId: string;
      platform: string;
      accountName?: string;
      success: boolean;
      url?: string | null;
      error?: string | null;
      at?: string;
    }) => {
      const existingJob = jobsRef.current.find((j) => j.postId === params.postId);
      const effectiveRunId = params.runId || existingJob?.runId || params.postId;
      const dedupeKey = `${effectiveRunId}:${params.postPlatformId}`;

      if (announcedChannelsRef.current.has(dedupeKey)) {
        return;
      }
      announcedChannelsRef.current.add(dedupeKey);

      const nowIso = params.at || new Date().toISOString();
      const status: 'published' | 'failed' = params.success ? 'published' : 'failed';

      setJobs((prev) => {
        const idx = prev.findIndex((j) => j.postId === params.postId);
        if (idx === -1) return prev;

        const target = prev[idx];
        const channelIdx = target.channels.findIndex(
          (c) => c.postPlatformId === params.postPlatformId,
        );
        const nextChannels = [...target.channels];
        const nextChannel: PublishChannelProgress = {
          postPlatformId: params.postPlatformId,
          platform: params.platform,
          accountName: params.accountName,
          status,
          url: params.url || null,
          error: params.error || null,
          updatedAt: nowIso,
        };

        if (channelIdx === -1) {
          nextChannels.push(nextChannel);
        } else {
          nextChannels[channelIdx] = {
            ...nextChannels[channelIdx],
            ...nextChannel,
            accountName: params.accountName || nextChannels[channelIdx].accountName,
          };
        }

        const allDone =
          nextChannels.length > 0 && nextChannels.every((c) => c.status !== 'publishing');

        const updatedJob: PublishJob = {
          ...target,
          channels: nextChannels,
          status: allDone ? 'completed' : target.status,
          completedAt: allDone ? nowIso : target.completedAt,
        };

        const copy = [...prev];
        copy[idx] = updatedJob;
        return copy;
      });

      const platformLabel = getPlatformName(params.platform);
      const accountSuffix = params.accountName ? ` · ${params.accountName}` : '';

      setNotifications((prev) => {
        const item: PublishNotificationItem = {
          id: `${dedupeKey}:${Date.now()}`,
          postId: params.postId,
          postTitle: params.postTitle || existingJob?.postTitle,
          postPlatformId: params.postPlatformId,
          platform: params.platform,
          accountName: params.accountName,
          kind: params.success ? 'success' : 'error',
          title: params.success
            ? `Published to ${platformLabel}${accountSuffix}`
            : `Failed on ${platformLabel}${accountSuffix}`,
          detail: params.success
            ? params.postTitle || existingJob?.postTitle || 'Live now'
            : params.error || 'Publishing failed',
          url: params.url || null,
          createdAt: nowIso,
          read: false,
        };
        return [item, ...prev].slice(0, MAX_NOTIFICATIONS);
      });

      showChannelToast({
        postId: params.postId,
        platform: params.platform,
        accountName: params.accountName,
        success: params.success,
        url: params.url,
        error: params.error,
      });

      invalidatePosts(params.postId);
    },
    [invalidatePosts, showChannelToast],
  );

  const registerJob = useCallback(
    (input: TrackPublishInput, showStartToast: boolean) => {
      const nowIso = new Date().toISOString();
      const runId = `${input.postId}:${Date.now()}`;
      const label = input.postTitle?.trim() || 'Post';

      setJobs((prev) => {
        // If an identical active job was just registered milliseconds ago (e.g. local call +
        // socket 'started' event), keep the same runId so dedupe keys stay aligned.
        const existing = prev.find(
          (j) =>
            j.postId === input.postId &&
            j.status === 'publishing' &&
            Date.now() - new Date(j.startedAt).getTime() < 5000,
        );
        if (existing) {
          return prev;
        }

        const job: PublishJob = {
          runId,
          postId: input.postId,
          postTitle: label,
          status: 'publishing',
          startedAt: nowIso,
          channels: input.channels.map((ch) => ({
            postPlatformId: ch.postPlatformId,
            platform: ch.platform,
            accountName: ch.accountName,
            status: 'publishing',
            updatedAt: nowIso,
          })),
        };

        return [job, ...prev.filter((j) => j.postId !== input.postId)].slice(0, MAX_JOBS);
      });

      if (showStartToast) {
        const count = input.channels.length;
        const text =
          count === 1
            ? `Publishing to ${getPlatformName(input.channels[0].platform)} in the background…`
            : `Publishing to ${count} channels in the background…`;
        enqueueSnackbar(text, {
          variant: 'info',
          autoHideDuration: 4000,
        });
      }
    },
    [enqueueSnackbar],
  );

  const trackBackgroundPublish = useCallback(
    (input: TrackPublishInput) => {
      registerJob(input, true);
    },
    [registerJob],
  );

  // Listen for realtime backend publish events on the shared Socket.IO connection.
  useEffect(() => {
    if (!userId) return;
    const socket = connectSocket();
    if (!socket) return;

    const handleProgress = (payload: PublishProgressSocketPayload) => {
      if (!payload?.postId) return;

      if (payload.event === 'started' && Array.isArray(payload.channels)) {
        registerJob(
          {
            postId: payload.postId,
            postTitle: payload.postTitle,
            channels: payload.channels,
          },
          false,
        );
        invalidatePosts(payload.postId);
        return;
      }

      if (payload.event === 'channel' && payload.postPlatformId && payload.platform) {
        recordChannelResult({
          postId: payload.postId,
          postTitle: payload.postTitle,
          postPlatformId: payload.postPlatformId,
          platform: payload.platform,
          accountName: payload.accountName,
          success: Boolean(payload.success),
          url: payload.url,
          error: payload.error,
          at: payload.at,
        });
        return;
      }

      if (payload.event === 'completed') {
        const nowIso = payload.at || new Date().toISOString();
        setJobs((prev) =>
          prev.map((job) =>
            job.postId === payload.postId
              ? { ...job, status: 'completed', completedAt: nowIso }
              : job,
          ),
        );
        invalidatePosts(payload.postId);
      }
    };

    socket.on('post:publish-progress', handleProgress);
    return () => {
      socket.off('post:publish-progress', handleProgress);
    };
  }, [userId, registerJob, recordChannelResult, invalidatePosts]);

  // No polling: progress arrives over the socket. The only time this tab can have
  // missed some is while the socket was down or the tab was asleep, so it re-reads
  // the posts it is tracking then — on reconnect and on becoming visible — and once
  // at the deadline, so a job whose events never came does not spin forever.
  const hasActiveJobs = useMemo(
    () => jobs.some((job) => job.status === 'publishing'),
    [jobs],
  );

  useEffect(() => {
    if (!hasActiveJobs) return;

    let cancelled = false;

    const pollOnce = async () => {
      const active = jobsRef.current.filter((j) => j.status === 'publishing');
      for (const job of active) {
        if (cancelled) return;

        // Give up polling after the server lock timeout so stalled rows never spin forever.
        if (Date.now() - new Date(job.startedAt).getTime() > JOB_TIMEOUT_MS) {
          setJobs((prev) =>
            prev.map((j) =>
              j.runId === job.runId
                ? { ...j, status: 'completed', completedAt: new Date().toISOString() }
                : j,
            ),
          );
          continue;
        }

        try {
          const res = await api.getPost(job.postId);
          if (cancelled) return;
          const post = res.data;
          const platforms: any[] = post?.platforms || [];

          let stillPublishing = false;
          for (const ch of job.channels) {
            const row = platforms.find((p) => p.id === ch.postPlatformId);
            if (!row) continue;

            if (row.publishStatus === 'published' || row.publishStatus === 'failed') {
              recordChannelResult({
                runId: job.runId,
                postId: job.postId,
                postTitle: job.postTitle,
                postPlatformId: row.id,
                platform: row.socialAccount?.platform || ch.platform,
                accountName: row.socialAccount?.accountName || ch.accountName,
                success: row.publishStatus === 'published',
                url: row.publishedUrl,
                error: row.errorMessage,
              });
            } else {
              stillPublishing = true;
            }
          }

          if (!stillPublishing) {
            setJobs((prev) =>
              prev.map((j) =>
                j.runId === job.runId
                  ? { ...j, status: 'completed', completedAt: new Date().toISOString() }
                  : j,
              ),
            );
            invalidatePosts(job.postId);
          }
        } catch {
          // Ignore a failed read; the next reconnect, wake-up or deadline tries again.
        }
      }
    };

    const socket = getSocket();
    const onReconnect = () => void pollOnce();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void pollOnce();
    };
    socket?.on('connect', onReconnect);
    document.addEventListener('visibilitychange', onVisible);
    // Started while the socket was down: nothing will push, so read once now.
    if (!socket?.connected) void pollOnce();
    // One check at the deadline (plus a little), not a loop.
    const deadline = window.setTimeout(() => void pollOnce(), JOB_TIMEOUT_MS + 5000);

    return () => {
      cancelled = true;
      socket?.off('connect', onReconnect);
      document.removeEventListener('visibilitychange', onVisible);
      window.clearTimeout(deadline);
    };
  }, [hasActiveJobs, recordChannelResult, invalidatePosts]);

  const markAllRead = useCallback(() => {
    setNotifications((prev) => prev.map((n) => (n.read ? n : { ...n, read: true })));
  }, []);

  const markRead = useCallback((id: string) => {
    setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, read: true } : n)));
  }, []);

  const clearNotifications = useCallback(() => {
    setNotifications([]);
    setJobs((prev) => prev.filter((j) => j.status === 'publishing'));
  }, []);

  const activeJobs = useMemo(
    () => jobs.filter((job) => job.status === 'publishing'),
    [jobs],
  );

  const unreadCount = useMemo(
    () => notifications.filter((n) => !n.read).length,
    [notifications],
  );

  const value = useMemo<PublishNotificationsContextValue>(
    () => ({
      jobs,
      activeJobs,
      notifications,
      unreadCount,
      lastUpdate,
      trackBackgroundPublish,
      markAllRead,
      markRead,
      clearNotifications,
    }),
    [
      jobs,
      activeJobs,
      notifications,
      unreadCount,
      lastUpdate,
      trackBackgroundPublish,
      markAllRead,
      markRead,
      clearNotifications,
    ],
  );

  return (
    <PublishNotificationsContext.Provider value={value}>
      {children}
    </PublishNotificationsContext.Provider>
  );
}

export function usePublishNotifications() {
  const ctx = useContext(PublishNotificationsContext);
  if (!ctx) {
    throw new Error('usePublishNotifications must be used within PublishNotificationsProvider');
  }
  return ctx;
}
