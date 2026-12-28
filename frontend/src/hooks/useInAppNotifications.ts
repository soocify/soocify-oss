'use client';

import { useCallback } from 'react';
import { InfiniteData, useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import api from '@/services/api';
import { getSession } from '@/services/auth';
import { queryClient as sharedQueryClient } from '@/lib/queryClient';
import { LIVE_QUERY_OPTIONS, readLive, writeLive } from '@/lib/liveQueries';
import { toast } from '@/utils/toast';

export interface InAppNotification {
  id: string;
  organizationId: string;
  type:
    | 'post_published'
    | 'post_failed'
    | 'post_missed'
    | 'approval_requested'
    | 'approval_decided'
    | 'credits_exhausted'
    | 'ai_assistant_reply'
    | string;
  title: string;
  body: string | null;
  link: string | null;
  data: Record<string, unknown>;
  readAt: string | null;
  createdAt: string;
}

interface Page {
  items: InAppNotification[];
  nextCursor: string | null;
  unreadCount: number;
}

export const NOTIFICATIONS_KEY = ['in-app-notifications'] as const;

/**
 * The notification centre's list and unread count.
 *
 * Loaded once, then kept current by the socket alone (see applyIncomingNotification
 * and applyNotificationsRead, wired in RealtimeProvider). Nothing here polls.
 */
export function useInAppNotifications() {
  const queryClient = useQueryClient();

  const query = useInfiniteQuery(
    NOTIFICATIONS_KEY,
    async ({ pageParam }): Promise<Page> =>
      (await api.getNotifications({ limit: 20, before: pageParam ?? undefined })).data,
    {
      ...LIVE_QUERY_OPTIONS,
      enabled: typeof window !== 'undefined' && !!getSession(),
      getNextPageParam: (last) => last.nextCursor ?? undefined,
      retry: false,
      // The first page is saved, so the bell and its count draw at once on a reload.
      initialData: () => {
        const first = readLive<Page>(NOTIFICATIONS_KEY);
        return first ? { pages: [first], pageParams: [undefined] } : undefined;
      },
      onSuccess: (data) => {
        if (data.pages[0]) writeLive(NOTIFICATIONS_KEY, data.pages[0]);
      },
    },
  );

  const pages = query.data?.pages ?? [];
  const items = pages.flatMap((p) => p.items);
  const unreadCount = pages[0]?.unreadCount ?? 0;

  const markRead = useCallback(
    async (id: string) => {
      // Optimistic: the badge drops immediately; the server's count then confirms it.
      queryClient.setQueryData<InfiniteData<Page>>(NOTIFICATIONS_KEY, (old) =>
        old ? markInPages(old, (n) => n.id === id) : old,
      );
      try {
        const res = await api.markNotificationRead(id);
        setUnread(queryClient, res.data?.unreadCount);
      } catch {
        queryClient.invalidateQueries(NOTIFICATIONS_KEY);
      }
    },
    [queryClient],
  );

  const markAllRead = useCallback(async () => {
    queryClient.setQueryData<InfiniteData<Page>>(NOTIFICATIONS_KEY, (old) =>
      old ? markInPages(old, () => true) : old,
    );
    try {
      const res = await api.markAllNotificationsRead();
      setUnread(queryClient, res.data?.unreadCount ?? 0);
    } catch {
      queryClient.invalidateQueries(NOTIFICATIONS_KEY);
    }
  }, [queryClient]);

  return {
    items,
    unreadCount,
    loading: query.isLoading,
    hasMore: !!query.hasNextPage,
    loadMore: () => query.fetchNextPage(),
    loadingMore: query.isFetchingNextPage,
    markRead,
    markAllRead,
  };
}

function markInPages(data: InfiniteData<Page>, match: (n: InAppNotification) => boolean): InfiniteData<Page> {
  const now = new Date().toISOString();
  let cleared = 0;
  const pages = data.pages.map((page) => ({
    ...page,
    items: page.items.map((n) => {
      if (n.readAt || !match(n)) return n;
      cleared += 1;
      return { ...n, readAt: now };
    }),
  }));
  if (pages[0]) pages[0] = { ...pages[0], unreadCount: Math.max(0, pages[0].unreadCount - cleared) };
  return { ...data, pages };
}

function setUnread(queryClient: typeof sharedQueryClient, unreadCount: number | undefined) {
  if (typeof unreadCount !== 'number') return;
  queryClient.setQueryData<InfiniteData<Page>>(NOTIFICATIONS_KEY, (old) => {
    if (!old?.pages[0]) return old;
    const pages = [...old.pages];
    pages[0] = { ...pages[0], unreadCount };
    return { ...old, pages };
  });
}

/** Types worth a toast as well as a badge: they ask the person to do something. */
const TOAST_TYPES = new Set(['approval_requested', 'approval_decided', 'post_missed', 'credits_exhausted']);

/** `notification:new` from the socket: prepend it and bump the badge (current workspace only). */
export function applyIncomingNotification(
  queryClient: typeof sharedQueryClient,
  notification: InAppNotification,
  currentOrganizationId: string | undefined,
) {
  if (!notification?.id) return;
  if (currentOrganizationId && notification.organizationId !== currentOrganizationId) return;

  const existing = queryClient.getQueryData<InfiniteData<Page>>(NOTIFICATIONS_KEY);
  if (!existing?.pages[0]) {
    // Not loaded yet: the first load will include it.
    queryClient.invalidateQueries(NOTIFICATIONS_KEY);
  } else if (!existing.pages.some((p) => p.items.some((n) => n.id === notification.id))) {
    const pages = [...existing.pages];
    pages[0] = {
      ...pages[0],
      items: [notification, ...pages[0].items],
      unreadCount: pages[0].unreadCount + (notification.readAt ? 0 : 1),
    };
    queryClient.setQueryData<InfiniteData<Page>>(NOTIFICATIONS_KEY, { ...existing, pages });
  }

  if (TOAST_TYPES.has(notification.type)) {
    const show = notification.type === 'credits_exhausted' || notification.type === 'post_missed' ? toast.warning : toast.info;
    show(notification.title);
  }
}

/** `notifications:read` from the socket: another tab marked some read. */
export function applyNotificationsRead(
  queryClient: typeof sharedQueryClient,
  payload: { organizationId: string; unreadCount: number },
  currentOrganizationId: string | undefined,
) {
  if (currentOrganizationId && payload?.organizationId !== currentOrganizationId) return;
  if (payload.unreadCount === 0) {
    queryClient.setQueryData<InfiniteData<Page>>(NOTIFICATIONS_KEY, (old) =>
      old ? markInPages(old, () => true) : old,
    );
  }
  setUnread(queryClient, payload.unreadCount);
}
