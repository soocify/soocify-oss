import { useEffect, useMemo, useState } from 'react';
import { QueryClient, useQuery } from '@tanstack/react-query';
import { useUser } from './useUser';
import { getUser } from '@/services/auth';
import api from '@/services/api';
import {
  readPermissionsCache,
  writePermissionsCache,
} from '@/lib/permissionsCache';

interface Permission {
  resource: string;
  action: string;
  name: string;
  category: string;
  description?: string;
}

interface SidebarItem {
  id: string;
  label: string;
  path: string | null;
  iconName: string | null;
  sortOrder: number;
  isDivider: boolean;
  sectionLabel: string | null;
  /** Whether this role holds the permission the entry requires. */
  permitted?: boolean;
  requiredPermission?: string | null;
}

// Role-based fallback used only when the permissions request fails.
// `user` is loosely typed so we can defensively match both casings of role/accountType.
function computeFallbackMenuItems(user: any): string[] {
  const role = user?.role;
  const accountType = user?.organization?.accountType;
  const isAgency = accountType === 'agency' || accountType === 'AGENCY';

  if (role === 'super_admin' || role === 'admin' || role === 'ADMIN') {
    return isAgency
      ? ['dashboard', 'clients', 'posts', 'calendar', 'analytics', 'approvals', 'campaigns', 'team', 'admin', 'billing', 'settings']
      : ['dashboard', 'posts', 'calendar', 'analytics', 'social-accounts', 'users', 'billing', 'settings'];
  }
  if (role === 'manager' || role === 'MANAGER') {
    return isAgency
      ? ['dashboard', 'clients', 'posts', 'calendar', 'analytics', 'approvals', 'team']
      : ['dashboard', 'posts', 'calendar', 'analytics', 'users'];
  }
  if (role === 'content_creator' || role === 'CONTENT_CREATOR') return ['dashboard', 'posts', 'calendar', 'analytics'];
  // No Analytics tab for a Viewer (see DashboardLayout), even in this fallback.
  if (role === 'viewer' || role === 'VIEWER') return ['dashboard', 'posts', 'calendar'];
  if (role === 'client' || role === 'CLIENT') return ['dashboard', 'analytics', 'approvals'];
  return ['dashboard'];
}

/** One shared empty array, so a fallback never changes identity. */
const EMPTY_LIST: readonly never[] = Object.freeze([]);

/** What the query resolves to, and what is cached between loads. */
export interface PermissionsData {
  permissions: Permission[];
  sidebarItems: SidebarItem[];
  menuItems: string[];
  permittedItems: string[];
  /** The server's permissions version when this was fetched (see /auth/me). */
  permissionsVersion?: string;
}

/** The cache key for a session: permissions are per user and per workspace. */
export function permissionsKey(userId?: string, organizationId?: string): string | undefined {
  return userId ? `${userId}:${organizationId ?? ''}` : undefined;
}

/** Fetch permissions + sidebar, derive the menu lists, and persist for reloads. */
async function fetchPermissions(cacheKey: string | undefined): Promise<PermissionsData> {
  const [permissionsResponse, sidebarResponse] = await Promise.all([
    api.getUserPermissions(),
    api.getSidebarItems(),
  ]);

  const permissions: Permission[] = permissionsResponse.data || [];
  const sidebarItems: SidebarItem[] = sidebarResponse.data.sidebarItems || [];

  const keyOf = (item: SidebarItem) => item.path!.split('/').filter(Boolean)[0] || '';

  // Everything this account type has, shown whether or not it is reachable.
  const menuItems = sidebarItems
    .filter((item) => item.path && !item.isDivider && !item.sectionLabel)
    .map(keyOf)
    .filter(Boolean);

  // The subset the role may actually open. The menu renders the rest locked, so a
  // missing permission reads as "ask for access" rather than as a missing feature.
  const permittedItems = sidebarItems
    .filter((item) => item.path && !item.isDivider && !item.sectionLabel && item.permitted !== false)
    .map(keyOf)
    .filter(Boolean);

  const permissionsVersion: string | undefined = sidebarResponse.data.permissionsVersion;

  const resolved = { permissions, sidebarItems, menuItems, permittedItems, permissionsVersion };
  writePermissionsCache(cacheKey, resolved);
  return resolved;
}

/**
 * Load permissions + sidebar once, right after login, so the dashboard opens with
 * them in hand. After that they are only refetched when the server pushes
 * `permissions:updated` (or the socket reconnects).
 */
export function prefetchPermissions(
  queryClient: QueryClient,
  userId?: string,
  organizationId?: string,
): Promise<void> {
  const cacheKey = permissionsKey(userId, organizationId);
  if (!cacheKey) return Promise.resolve();
  return queryClient.prefetchQuery(['permissions', cacheKey], () => fetchPermissions(cacheKey), {
    staleTime: Infinity,
  });
}

export function usePermissions() {
  const { user } = useUser();

  // Who and where, known from the stored session before /auth/me returns: on a
  // reload `user` is null for a few seconds, so the cache could not be read and
  // the sidebar drew everything, then removed what the role cannot open. The
  // organization is part of it because permissions are per workspace — keyed by
  // user alone, an admin switching into a workspace where they are a content
  // creator was served their admin answer.
  // Read after mount: the server has no stored session, and reading it during
  // render would make the first client render differ from the server's.
  const [stored, setStored] = useState<ReturnType<typeof getUser>>(null);
  // Separate from `stored`, which is null both before reading and for no session.
  const [storedRead, setStoredRead] = useState(false);
  useEffect(() => {
    setStored(getUser());
    setStoredRead(true);
  }, []);
  const userId = user?.id ?? stored?.id;
  const organizationId = user?.organizationId ?? stored?.organizationId;
  const cacheKey = permissionsKey(userId, organizationId);

  // Read once per key rather than inside the query, so the seed and its age
  // are the same on every call of this hook.
  const cached = useMemo(
    () => readPermissionsCache<PermissionsData>(cacheKey),
    [cacheKey],
  );

  // One cached, deduped fetch shared across every component that calls this hook.
  // The realtime `permissions:updated` event invalidates ['permissions'] to refresh.
  const { data, isLoading, isError } = useQuery(
    ['permissions', cacheKey],
    () => fetchPermissions(cacheKey),
    {
      enabled: !!cacheKey, // Enable when we have a valid cacheKey (userId + organizationId)
      // Seeded from the stored answer, so a reload costs no requests.
      initialData: () => cached?.data,
      initialDataUpdatedAt: cached?.savedAt,
      // Loaded once (at login, or from the stored copy) and never refetched on a
      // timer. Every write path on the server emits `permissions:updated`, which
      // RealtimeProvider turns into an invalidation; a socket reconnect does too.
      staleTime: Infinity,
      cacheTime: Infinity,
      refetchOnMount: false,
      refetchOnWindowFocus: false,
      // A tab that slept through the socket dropping would otherwise keep a stale answer
      // indefinitely. Reconnecting is exactly when to re-read.
      refetchOnReconnect: true,
    },
  );

  // `?? []` would hand out a new array on every render while the query is in
  // flight. Consumers use these in dependency arrays, so a fresh identity each
  // render rebuilds their memos, remounts the sidebar links, and makes Next
  // re-prefetch every route continuously.
  const EMPTY: never[] = EMPTY_LIST as never[];

  const permissions: Permission[] = data?.permissions ?? EMPTY;
  const permittedItems: string[] = data?.permittedItems ?? EMPTY;
  const sidebarItems: SidebarItem[] = data?.sidebarItems ?? EMPTY;
  const menuItems: string[] = useMemo(
    () => data?.menuItems ?? (isError ? computeFallbackMenuItems(user) : EMPTY),
    [data?.menuItems, isError, user],
  );
  // Loading until there is an answer for this session. It used to wait for `user`,
  // which takes a few seconds after a reload: in that window `loading` was false
  // with no permissions yet, so every screen briefly treated an admin as allowed
  // nothing ("you can see these accounts but not add one", a half-empty Settings
  // menu). The key is known from the stored session at mount, so key on that.
  const loading = isLoading && (!!cacheKey || !storedRead);

  const hasPermission = (resource: string, action: string): boolean => {
    // Check against actual permissions
    const permissionKey = `${resource}:${action}`;
    return permissions.some(p => `${p.resource}:${p.action}` === permissionKey);
  };

  /**
   * Whether this role may open a page.
   *
   * Checks what the role is permitted, not what the menu lists. Those became different
   * lists when the sidebar started showing locked entries: menuItems is now everything
   * the account type has, so guarding on it would let anyone through.
   */
  const canAccessPage = (page: string): boolean => {
    // Before the permissions land, assume yes — a slow request should not flash an
    // access-denied screen at someone who does have access.
    if (permittedItems.length === 0) return true;
    return permittedItems.includes(page);
  };

  const checkPermission = async (resource: string, action: string): Promise<boolean> => {
    try {
      const response = await api.checkPermission(resource, action);
      return response.data.hasPermission || false;
    } catch (error) {
      console.error('Failed to check permission:', error);
      return false;
    }
  };

  return {
    permissions,
    permittedItems,
    canOpenPage: (key: string) => permittedItems.includes(key),
    menuItems,
    sidebarItems,
    loading,
    /** Whether an answer (live or cached) is in hand. */
    resolved: !!data,
    /**
     * Whether to offer an action: only once this session's permissions are known and
     * allow it. Showing buttons while loading and then removing them is what made New
     * and Create post flash up for a Viewer on every reload. If the request failed they
     * are offered, since the server still refuses what the role may not do.
     */
    can: (resource: string, action: string) =>
      isError || (!!data && hasPermission(resource, action)),
    /** The request failed; callers fall back rather than hide everything. */
    failed: isError,
    hasPermission,
    canAccessPage,
    checkPermission,
  };
}