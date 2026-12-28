/**
 * When each workspace's shared data last changed, by resource, as heard from the
 * database triggers (OrgChangesListener). /auth/me hands these to the browser, which
 * re-reads a saved copy only if it is older than its resource's stamp, so a reload
 * with nothing changed costs no requests for them.
 *
 * In memory: every instance LISTENs to the same database and so hears every change.
 * After a restart nothing is known, so every resource reports the boot time, and
 * copies saved before it are re-read once.
 */
const bootAt = Date.now();
const stamps = new Map<string, Record<string, number>>();

/** Workspaces remembered at once; the least recently changed is forgotten (and so reports boot time). */
const MAX_ORGS = 50_000;

export function recordChange(organizationId: string, resources: string[], at = Date.now()): void {
  const entry = stamps.get(organizationId) ?? {};
  for (const resource of resources) {
    const name = resource.trim();
    if (name) entry[name] = at;
  }
  stamps.delete(organizationId);
  stamps.set(organizationId, entry);
  if (stamps.size > MAX_ORGS) stamps.delete(stamps.keys().next().value as string);
}

/** Last change per resource for one workspace; `since` is the floor for any not listed. */
export function changeStamps(organizationId: string): { since: number; resources: Record<string, number> } {
  return { since: bootAt, resources: { ...(stamps.get(organizationId) ?? {}) } };
}
