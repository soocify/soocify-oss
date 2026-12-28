/**
 * The permissions answer, kept across page loads.
 *
 * React Query already holds it for the life of a tab, so within a session it is
 * fetched once. But its cache is memory only: every reload started empty and
 * paid for both requests again — and on this backend that pair takes over three
 * seconds, in front of a sidebar that cannot render without it.
 *
 * What is stored is not a secret and grants nothing. The server checks
 * permissions on every request; this copy only decides which menu items are
 * drawn. That is what makes a short window of staleness acceptable here and
 * would not make it acceptable for anything else.
 *
 * Three things bound that staleness:
 *   - the realtime `permissions:updated` event, which clears this and refetches
 *     the moment an administrator changes anything;
 *   - a socket reconnect, which refetches in case an event was missed;
 *   - the user id and a version stamp, so switching accounts or shipping a new
 *     shape can never read someone else's answer or an older format.
 */

const KEY = 'soocify.permissions.v2';
/** The single-slot cache this replaced, removed on first write. */
const LEGACY_KEY = 'soocify.permissions.v1';

/** Raise when the cached shape changes, so old entries are ignored rather than parsed. */
const VERSION = 2;

/** Workspaces remembered at once; the least recently saved is dropped first. */
const MAX_ENTRIES = 10;

export interface CachedPermissions<T> {
  version: number;
  /** The session key: `${userId}:${organizationId}`. */
  userId: string;
  savedAt: number;
  data: T;
}

type Store = { version: number; entries: Record<string, CachedPermissions<unknown>> };

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

function load(store: Storage): Store {
  try {
    const parsed = JSON.parse(store.getItem(KEY) || 'null') as Store | null;
    if (parsed && parsed.version === VERSION && parsed.entries && typeof parsed.entries === 'object') return parsed;
  } catch {
    // Corrupt: start over.
  }
  return { version: VERSION, entries: {} };
}

/**
 * The saved answer for one user in one workspace. One entry per workspace, so
 * switching back to a workspace opens straight away instead of re-asking.
 */
export function readPermissionsCache<T>(key: string | undefined): CachedPermissions<T> | null {
  if (!key) return null;
  const store = storage();
  if (!store) return null;
  return (load(store).entries[key] as CachedPermissions<T> | undefined) ?? null;
}

export function writePermissionsCache<T>(key: string | undefined, data: T): void {
  if (!key) return;
  const store = storage();
  if (!store) return;
  try {
    const current = load(store);
    current.entries[key] = { version: VERSION, userId: key, savedAt: Date.now(), data };
    const keys = Object.keys(current.entries).sort(
      (a, b) => current.entries[b].savedAt - current.entries[a].savedAt,
    );
    for (const stale of keys.slice(MAX_ENTRIES)) delete current.entries[stale];
    store.setItem(KEY, JSON.stringify(current));
    store.removeItem(LEGACY_KEY);
  } catch {
    // Full or unavailable storage: the in-memory query still works.
  }
}

/**
 * Drop saved answers: one workspace's when a key is given, otherwise all of them
 * (on logout, and when the server says roles changed without saying whose).
 */
export function clearPermissionsCache(key?: string): void {
  const store = storage();
  if (!store) return;
  try {
    if (!key) {
      store.removeItem(KEY);
      store.removeItem(LEGACY_KEY);
      return;
    }
    const current = load(store);
    delete current.entries[key];
    store.setItem(KEY, JSON.stringify(current));
  } catch {
    // Nothing to clear.
  }
}
