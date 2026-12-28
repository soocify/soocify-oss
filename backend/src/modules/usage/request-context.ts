import { AsyncLocalStorage } from 'async_hooks';
import { createHash } from 'crypto';

/**
 * Which organization the current work is for, without passing it everywhere.
 *
 * Set for each signed-in request (ApiUsageInterceptor) and readable anywhere
 * below it, including outbound calls to other services. Background jobs have
 * no request; for them, outbound calls are attributed by the access token they
 * carry instead (see tokenOwners).
 */
const storage = new AsyncLocalStorage<{ organizationId: string }>();

export const requestContext = {
  /** From here on in this async flow, work is for this organization. */
  enter(organizationId: string) {
    storage.enterWith({ organizationId });
  },
  run<T>(organizationId: string, fn: () => T): T {
    return storage.run({ organizationId }, fn);
  },
  organizationId(): string | null {
    return storage.getStore()?.organizationId ?? null;
  },
};

const MAX_TOKENS = 20_000;
const owners = new Map<string, string>();
const hash = (token: string) => createHash('sha256').update(token).digest('base64url');

/**
 * Which organization a social account's access token belongs to.
 *
 * Kept as a hash of the token, never the token itself. Filled as accounts are
 * loaded and saved, so any call made with a token can be traced to its
 * organization, from a request or a nightly job alike.
 */
export const tokenOwners = {
  remember(token: string | null | undefined, organizationId: string | null | undefined) {
    if (!token || !organizationId) return;
    const key = hash(token);
    owners.delete(key); // re-insert as most recent
    owners.set(key, organizationId);
    if (owners.size > MAX_TOKENS) owners.delete(owners.keys().next().value as string);
  },
  find(token: string | null | undefined): string | null {
    return token ? owners.get(hash(token)) ?? null : null;
  },
};
