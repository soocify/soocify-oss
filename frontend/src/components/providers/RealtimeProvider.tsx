'use client';

import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { clearPermissionsCache, readPermissionsCache } from '@/lib/permissionsCache';
import { connectSocket, disconnectSocket } from '@/services/socket';
import { useUser } from '@/hooks/useUser';
import { useCreditsRefreshListener } from '@/hooks/useAiCredits';
import { LIVE_RESOURCES, PLATFORM_RESOURCES, invalidateAllLive, refreshStaleLive, ORG_CHANGED_EVENT, type ChangeStamps } from '@/lib/liveQueries';
import {
  NOTIFICATIONS_KEY,
  applyIncomingNotification,
  applyNotificationsRead,
} from '@/hooks/useInAppNotifications';
import { permissionsKey, type PermissionsData } from '@/hooks/usePermissions';

/**
 * Opens the realtime socket once the user is logged in and invalidates cached
 * permissions/sidebar the moment the backend pushes `permissions:updated`.
 * React Query then refetches lazily for whichever components need it.
 *
 * This is what lets usePermissions cache for the whole session instead of refetching
 * on every page mount: access changes when an administrator changes it, and the server
 * says so. A reconnect counts as a signal too, since anything pushed while the socket
 * was down never arrived.
 */
export function RealtimeProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const { user } = useUser();
  // One listener for the whole app: `ai-credits-updated` → refetch shared credit queries.
  useCreditsRefreshListener();

  const userId = user?.id ?? null;

  // The backstop for a push this tab never got (it was closed when the change was
  // made): /auth/me reports the current permissions version, and if the cached
  // permissions were loaded under a different one, refetch them. Checked once per
  // version /auth/me reports, so a cache newer than /auth/me cannot loop.
  const serverVersion = user?.permissionsVersion;
  const organizationId = user?.organizationId;
  const checkedVersion = useRef<string | null>(null);
  useEffect(() => {
    if (!userId || !serverVersion) return;
    const key = permissionsKey(userId, organizationId);
    const checkKey = `${key}|${serverVersion}`;
    if (checkedVersion.current === checkKey) return;
    checkedVersion.current = checkKey;

    // In memory if the sidebar has mounted already, otherwise the stored copy it will seed from.
    const cached =
      queryClient.getQueryData<PermissionsData>(['permissions', key]) ??
      readPermissionsCache<PermissionsData>(key)?.data;
    if (cached && cached.permissionsVersion !== serverVersion) {
      // Refetched in the background: the saved menu stays on screen until the new
      // answer replaces it, instead of the page going back to "Checking access".
      queryClient.invalidateQueries(['permissions', key]);
    }
  }, [userId, organizationId, serverVersion, queryClient]);

  // Saved meters, accounts, plan and notifications were drawn at once. /auth/me says
  // when each last changed on the server; re-read only the ones saved before that.
  const changes = (user as any)?.changes as ChangeStamps | undefined;
  const changesKey = changes ? JSON.stringify(changes) : null;
  useEffect(() => {
    if (!userId || !changesKey) return;
    refreshStaleLive(JSON.parse(changesKey));
  }, [userId, changesKey]);

  useEffect(() => {
    if (!userId) {
      disconnectSocket();
      return;
    }

    const socket = connectSocket();
    if (!socket) return;

    const onPermissionsUpdated = () => {
      // Prefix match — invalidates ['permissions', <userId>] too.
      // The stored copy is now wrong too — clearing it stops the next reload
      // seeding from it and undoing this invalidation.
      clearPermissionsCache();
      queryClient.invalidateQueries(['permissions']);
    };

    // Only invalidate on an actual *reconnect* after a drop — not on the initial
    // connection, otherwise every page load wipes the valid localStorage cache.
    let wasDisconnected = false;
    const onDisconnect = () => {
      wasDisconnected = true;
    };
    const onConnect = () => {
      if (wasDisconnected) {
        wasDisconnected = false;
        onPermissionsUpdated();
        // Anything pushed while disconnected was missed.
        invalidateAllLive();
        // Post changes missed while disconnected.
        for (const key of LIVE_RESOURCES.posts) queryClient.invalidateQueries(key);
        // Everything else missed while disconnected: every shared screen re-reads once.
        for (const r of ['clients', 'categories', 'content-plans']) {
          for (const key of LIVE_RESOURCES[r]) queryClient.invalidateQueries(key);
        }
        window.dispatchEvent(
          new CustomEvent(ORG_CHANGED_EVENT, {
            detail: {
              resources: ['posts', 'members', 'roles', 'clients', 'categories', 'content-plans', 'briefs', 'competitors', 'advocacy', 'media', 'storage'],
            },
          }),
        );
        queryClient.invalidateQueries(NOTIFICATIONS_KEY);
        queryClient.invalidateQueries(['platform']);
      }
    };

    // Social accounts, storage or credits changed on the server (database triggers →
    // `org:changed`). Those are cached indefinitely, so this is how they refresh.
    const onOrgChanged = (payload: { resources?: string[] }) => {
      const resources = payload?.resources ?? [];
      for (const resource of resources) {
        for (const key of LIVE_RESOURCES[resource] ?? []) {
          queryClient.invalidateQueries(key);
        }
      }
      window.dispatchEvent(new CustomEvent(ORG_CHANGED_EVENT, { detail: { resources } }));
    };

    // Platform admins only (the server puts super_admins in that room): sign-ups,
    // approvals, users and posts changed platform-wide.
    const onPlatformChanged = (payload: { resources?: string[] }) => {
      for (const resource of payload?.resources ?? []) {
        for (const key of PLATFORM_RESOURCES[resource] ?? []) {
          queryClient.invalidateQueries(key);
        }
      }
    };

    socket.on('permissions:updated', onPermissionsUpdated);
    socket.on('org:changed', onOrgChanged);
    socket.on('platform:changed', onPlatformChanged);

    // The notification centre: new ones arrive here, never by polling.
    const onNotification = (n: any) => applyIncomingNotification(queryClient, n, organizationId);
    const onNotificationsRead = (p: any) => applyNotificationsRead(queryClient, p, organizationId);
    socket.on('notification:new', onNotification);
    socket.on('notifications:read', onNotificationsRead);
    socket.on('disconnect', onDisconnect);
    socket.on('connect', onConnect);

    return () => {
      socket.off('permissions:updated', onPermissionsUpdated);
      socket.off('org:changed', onOrgChanged);
      socket.off('platform:changed', onPlatformChanged);
      socket.off('notification:new', onNotification);
      socket.off('notifications:read', onNotificationsRead);
      socket.off('disconnect', onDisconnect);
      socket.off('connect', onConnect);
    };
  }, [userId, organizationId, queryClient]);

  return <>{children}</>;
}
