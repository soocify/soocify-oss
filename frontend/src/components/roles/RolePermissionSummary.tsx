'use client';

import { useEffect, useState } from 'react';
import api from '@/services/api';
import { Bar } from '@/components/LoadingStates';

interface Permission {
  id: string;
  resource: string;
  action: string;
}

// Kept for the life of the page: the catalogue is the same for every role, and picking the
// same role twice in a form should not fetch it twice.
let catalogue: Promise<Permission[]> | null = null;
const grantsByRole = new Map<string, Promise<string[]>>();

const loadCatalogue = () =>
  (catalogue ??= api
    .getRoleCatalogue()
    .then((response) => (response.data?.permissions ?? []) as Permission[])
    .catch((error) => {
      catalogue = null;
      throw error;
    }));

const loadGrants = (roleId: string) => {
  let grants = grantsByRole.get(roleId);
  if (!grants) {
    grants = api
      .getRole(roleId)
      .then((response) => (response.data?.permissionIds ?? []) as string[])
      .catch((error) => {
        grantsByRole.delete(roleId);
        throw error;
      });
    grantsByRole.set(roleId, grants);
  }
  return grants;
};

const titleCase = (value: string) =>
  value.replace(/_/g, ' ').replace(/^\w/, (character) => character.toUpperCase());

/**
 * What a role lets someone do, shown where the role is being chosen.
 *
 * Picking "Content Creator" from a dropdown says very little; this lists the areas it
 * reaches and, on request, the exact actions in each. Read only: to change what a role
 * grants, edit the role on the Roles page.
 */
export default function RolePermissionSummary({ roleId }: { roleId: string }) {
  const [groups, setGroups] = useState<[string, string[]][] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!roleId) {
      setGroups(null);
      return;
    }

    let cancelled = false;
    setGroups(null);
    setFailed(false);

    Promise.all([loadCatalogue(), loadGrants(roleId)])
      .then(([permissions, granted]) => {
        if (cancelled) return;
        const on = new Set(granted);
        const byResource = new Map<string, string[]>();
        for (const permission of permissions) {
          if (!on.has(permission.id)) continue;
          const actions = byResource.get(permission.resource) ?? [];
          actions.push(permission.action);
          byResource.set(permission.resource, actions);
        }
        setGroups([...byResource.entries()].sort((a, b) => a[0].localeCompare(b[0])));
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });

    return () => {
      cancelled = true;
    };
  }, [roleId]);

  if (!roleId || failed) return null; // a convenience; the role is still chosen without it

  if (!groups) {
    return (
      <div className="rounded-xl border border-border p-3" role="status" aria-label="Loading permissions">
        <Bar className="h-3 w-40" />
        <div className="mt-3 flex gap-2">
          <Bar className="h-6 w-16 rounded-full" />
          <Bar className="h-6 w-20 rounded-full" />
          <Bar className="h-6 w-14 rounded-full" />
        </div>
      </div>
    );
  }

  const total = groups.reduce((sum, [, actions]) => sum + actions.length, 0);

  return (
    <div className="rounded-xl border border-border bg-surface-muted/40 p-3">
      <p className="text-xs font-semibold uppercase tracking-wide text-text-subtle">
        What this role can do
      </p>

      {groups.length === 0 ? (
        <p className="mt-1.5 text-sm text-text-muted">Nothing is granted to this role yet.</p>
      ) : (
        <>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {groups.map(([resource, actions]) => (
              <span
                key={resource}
                title={actions.map(titleCase).join(', ')}
                className="rounded-full border border-border bg-surface px-2.5 py-0.5 text-[12px] font-medium text-text"
              >
                {titleCase(resource)}
              </span>
            ))}
          </div>

          <details className="mt-2">
            <summary className="cursor-pointer text-xs font-medium text-brand">
              {total} permissions across {groups.length} areas: see exactly what
            </summary>
            <ul className="mt-2 space-y-1">
              {groups.map(([resource, actions]) => (
                <li key={resource} className="text-[13px] text-text-muted">
                  <span className="font-medium text-text">{titleCase(resource)}</span>
                  {': '}
                  {actions.map(titleCase).join(', ')}
                </li>
              ))}
            </ul>
          </details>
        </>
      )}
    </div>
  );
}
