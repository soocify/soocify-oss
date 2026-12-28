import api from '@/services/api';

/**
 * Who is signed in, and which organization they are in.
 *
 * Both answers are needed by the shell, the user context and half a dozen
 * screens, and every one of them used to ask the API itself: a single page load
 * fetched `/users/me` three times and `/organizations/current` four. React's
 * StrictMode doubled each of those again in development.
 *
 * So the request is cached here rather than at each call site. Callers that
 * arrive while one is in flight await the same promise, and callers that arrive
 * afterwards get the answer without a round trip until it goes stale. Anything
 * that changes the answer — signing in or out, switching organization, editing
 * the profile — calls `invalidateIdentity()`.
 */

/** How long an answer is reused before the next caller refetches it. */
const TTL_MS = 5 * 60 * 1000;

interface Cached<T> {
  /** In flight, or settled. Shared so concurrent callers make one request. */
  promise: Promise<T>;
  /** When the value landed. Absent while still in flight. */
  at?: number;
}

let me: Cached<any> | null = null;
let organization: Cached<any> | null = null;

function isFresh(entry: Cached<any> | null): boolean {
  if (!entry) return false;
  // Still in flight: join it rather than starting a second request.
  if (entry.at === undefined) return true;
  return Date.now() - entry.at < TTL_MS;
}

function load<T>(fetcher: () => Promise<T>, set: (entry: Cached<T> | null) => void): Cached<T> {
  const entry: Cached<T> = {
    promise: fetcher().then(
      (value) => {
        entry.at = Date.now();
        return value;
      },
      (error) => {
        // A failure must not be cached, or one 401 during a token refresh would
        // stick for the whole TTL and log the user out of every screen at once.
        set(null);
        throw error;
      },
    ),
  };
  set(entry);
  return entry;
}

/** The signed-in user. Shared across every caller for the TTL. */
export function fetchMe(): Promise<any> {
  if (!isFresh(me)) load(async () => (await api.getMe()).data, (entry) => { me = entry; });
  return me!.promise;
}

/** The organization the signed-in user is working in. */
export function fetchOrganization(): Promise<any> {
  if (!isFresh(organization)) {
    load(async () => (await api.getOrganization()).data, (entry) => { organization = entry; });
  }
  return organization!.promise;
}

/**
 * Drops both answers, so the next caller fetches again. Call after anything
 * that changes them: sign-in, sign-out, switching organization, a profile or
 * plan change.
 */
export function invalidateIdentity() {
  me = null;
  organization = null;
}
