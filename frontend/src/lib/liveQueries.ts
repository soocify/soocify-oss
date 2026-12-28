import { queryClient } from '@/lib/queryClient';

/**
 * Data the dashboard shell shows on every page and that changes only when
 * something actually happens to it. Each is fetched once and kept until the
 * server pushes `org:changed` naming it (see RealtimeProvider), instead of on
 * every navigation.
 */
export const LIVE_KEYS = {
  socialAccounts: ['socialAccounts'] as const,
  storage: ['storage'] as const,
  aiCredits: ['ai-credits'] as const,
  creditBalance: ['credit-balance'] as const,
  /** Organizations awaiting platform approval (Platform Admin menu badge). */
  platformPendingCount: ['platform', 'pending-count'] as const,
};

/**
 * `platform:changed` resource names → cached Platform Admin queries they make stale.
 * Prefixes: ['platform', 'organizations'] covers every filtered org list.
 */
export const PLATFORM_RESOURCES: Record<string, ReadonlyArray<readonly string[]>> = {
  organizations: [['platform', 'overview'], ['platform', 'organizations'], LIVE_KEYS.platformPendingCount],
  users: [['platform', 'overview'], ['platform', 'users']],
  posts: [['platform', 'overview']],
};

/** `org:changed` resource names → the cached queries they make stale. */
export const LIVE_RESOURCES: Record<string, ReadonlyArray<readonly string[]>> = {
  'social-accounts': [LIVE_KEYS.socialAccounts],
  storage: [LIVE_KEYS.storage],
  // A subscription change is sent as 'credits,storage' (see AddOrgChangeNotifyTriggers);
  // the plan rides on it.
  credits: [LIVE_KEYS.aiCredits, LIVE_KEYS.creditBalance, ['myPlan']],
  // A post created, edited, scheduled, approved, published or deleted by anyone in
  // the workspace (see AddPostChangeNotifyTriggers).
  posts: [['posts'], ['post'], ['accountPosts'], ['scheduledPosts'], ['dashboard']],
  // AddSharedDataNotifyTriggers. Screens that fetch on their own use useOrgChanged.
  clients: [['clients'], ['client']],
  categories: [['contentCategories']],
  'content-plans': [['contentPlans']],
};

/**
 * Fired on window with the changed resources, for screens that load without React
 * Query (the calendar) and so cannot be invalidated.
 */
export const ORG_CHANGED_EVENT = 'soocify:org-changed';

/** Options for these queries: never stale on a timer, never garbage-collected. */
export const LIVE_QUERY_OPTIONS = {
  staleTime: Infinity,
  cacheTime: Infinity,
  refetchOnWindowFocus: false,
  refetchOnMount: false,
} as const;

/**
 * Serve an API call from the shared cache, fetching it only if nothing is cached
 * (or it was invalidated). Concurrent callers share one request. Returns an
 * axios-like `{ data }` so existing callers keep working.
 */
export async function cachedResponse<T>(
  key: readonly string[],
  fetcher: () => Promise<{ data: T }>,
): Promise<{ data: T }> {
  const data = await queryClient.fetchQuery(key, async () => (await fetcher()).data, LIVE_QUERY_OPTIONS);
  return { data };
}

/** Refetch every live resource: after the socket reconnects, events may have been missed. */
export function invalidateAllLive(): void {
  for (const key of Object.values(LIVE_KEYS)) queryClient.invalidateQueries(key);
}

// ── Saved copies across reloads ───────────────────────────────────────────────
//
// The queries above live in memory, so every reload paid for them again before the
// sidebar meters and the bell could draw. Their last answers are now kept per
// workspace: a reload draws them at once, and they are re-read once in the
// background only if the server says they changed (see refreshStaleLive), for anything that changed while no tab was
// open to hear the socket. Nothing here is a secret or grants anything.

const LIVE_STORE = 'soocify.live.v1';

function liveStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

function workspaceKey(key: readonly string[]): string | null {
  try {
    // The stored session (see services/auth), read here directly: auth imports this file.
    const raw =
      liveStorage()?.getItem('socify_user') ||
      (typeof window !== 'undefined' ? window.sessionStorage.getItem('socify_user') : null);
    const user = JSON.parse(raw || 'null');
    return user?.id ? `${user.id}:${user.organizationId ?? ''}:${key.join('/')}` : null;
  } catch {
    return null;
  }
}

function loadAll(): Record<string, { savedAt: number; data: unknown }> {
  try {
    return JSON.parse(liveStorage()?.getItem(LIVE_STORE) || '{}') || {};
  } catch {
    return {};
  }
}

/** Keys drawn from a saved copy this page load, with when that copy was saved. */
const seeded = new Map<string, number>();

/** The saved answer for this workspace, as a query's initialData. */
export function readLive<T>(key: readonly string[]): T | undefined {
  const k = workspaceKey(key);
  if (!k) return undefined;
  const hit = loadAll()[k];
  if (hit === undefined) return undefined;
  seeded.set(JSON.stringify(key), hit.savedAt);
  return hit.data as T;
}

/** The saved answer, without counting it as drawn from the cache. */
export function peekLive<T>(key: readonly string[]): T | undefined {
  const k = workspaceKey(key);
  if (!k) return undefined;
  const hit = loadAll()[k];
  return hit === undefined ? undefined : (hit.data as T);
}

export function writeLive(key: readonly string[], data: unknown): void {
  const k = workspaceKey(key);
  const store = liveStorage();
  if (!k || !store) return;
  try {
    const all = loadAll();
    all[k] = { savedAt: Date.now(), data };
    // Ten workspaces' worth of each key at most.
    const keys = Object.keys(all).sort((a, b) => all[b].savedAt - all[a].savedAt);
    for (const old of keys.slice(50)) delete all[old];
    store.setItem(LIVE_STORE, JSON.stringify(all));
  } catch {
    // Full storage: memory still works.
  }
}

/** Dropped on sign-out with the rest of the account's cached answers. */
export function clearLive(): void {
  seeded.clear();
  try {
    liveStorage()?.removeItem(LIVE_STORE);
  } catch {
    // Nothing to clear.
  }
}

/** Which server stamp (see /auth/me `changes`) each saved query follows. */
function resourceOf(key: readonly unknown[]): string | null {
  switch (key[0]) {
    case 'socialAccounts':
      return 'social-accounts';
    case 'storage':
      return 'storage';
    case 'ai-credits':
    case 'credit-balance':
    case 'myPlan':
      return 'credits';
    case 'in-app-notifications':
      return 'notifications';
    default:
      return null;
  }
}

export interface ChangeStamps {
  /** Server start: the stamp of any resource not listed. */
  since: number;
  resources: Record<string, number>;
}

/**
 * Re-read only the saved copies the server says are out of date: those saved before
 * their resource last changed. A reload with nothing changed makes no requests here.
 * Without stamps (an older server), every saved copy is re-read once.
 */
export function refreshStaleLive(changes?: ChangeStamps | null): void {
  for (const [raw, savedAt] of [...seeded]) {
    const key = JSON.parse(raw) as string[];
    const resource = resourceOf(key);
    const changedAt = !changes
      ? Infinity
      : resource === 'notifications'
        ? (changes.resources.notifications ?? 0)
        : (resource && changes.resources[resource]) || changes.since;
    if (changedAt > savedAt) queryClient.invalidateQueries(key);
    seeded.delete(raw);
  }
}
