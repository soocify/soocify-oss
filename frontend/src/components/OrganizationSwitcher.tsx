'use client';

import React, { useState } from 'react';
import { Alert, Dropdown, Spinner } from '@/components/ui';
import { Check as CheckIcon, ExpandMore as ExpandMoreIcon } from '@/components/icons';
import api from '@/services/api';
import { saveOrganizations, saveSession } from '@/services/auth';
import { useMyOrganizations } from '@/hooks/useQueries';
import { OrganizationMembership } from '@/types/auth';
import SwitchingOverlay from '@/components/SwitchingOverlay';

/** What a role is called to a person, not as the stored value (content_creator). */
const ROLE_LABELS: Record<string, string> = {
  super_admin: 'Owner',
  admin: 'Administrator',
  manager: 'Manager',
  content_creator: 'Content Creator',
  client: 'Client',
  viewer: 'Viewer',
};
const roleLabel = (role: string) =>
  ROLE_LABELS[role] ?? role.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

/** A workspace's first letter, tinted by its name so two workspaces rarely look alike. */
const TINTS = [
  'bg-brand/10 text-brand',
  'bg-info-surface text-info',
  'bg-success-surface text-success',
  'bg-warning-surface text-warning',
];
function WorkspaceAvatar({ name }: { name: string }) {
  const tint = TINTS[[...name].reduce((sum, character) => sum + character.charCodeAt(0), 0) % TINTS.length];
  return (
    <span
      aria-hidden
      className={`grid size-9 shrink-0 place-items-center rounded-lg text-sm font-bold ${tint}`}
    >
      {(name || '?').trim().charAt(0).toUpperCase()}
    </span>
  );
}

/**
 * Switches which organization the session is working in.
 *
 * One account can belong to several organizations with a different role in each,
 * so switching is a server-side operation: the API re-checks membership and issues
 * tokens naming the new organization. The browser then moves to that
 * organization's subdomain carrying the new tokens, the same way sign-in does.
 */
export default function OrganizationSwitcher({ currentName }: { currentName?: string }) {
  const { data: organizations = [] } = useMyOrganizations();
  const [anchorEl, setAnchorEl] = useState<null | HTMLElement>(null);
  const [switching, setSwitching] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleSwitch = async (organization: OrganizationMembership) => {
    setSwitching(organization.organizationId);
    setError(null);
    try {
      const response = await api.switchOrganization(organization.organizationId);
      const { user, organization: org, organizations: list, accessToken, refreshToken } = response.data;

      const userWithOrg = { ...user, organization: org };
      saveSession({ accessToken, refreshToken }, userWithOrg);
      if (list) saveOrganizations(list);
      if (typeof window !== 'undefined') {
        sessionStorage.removeItem('soocify_publish_notifications_v1');
        if ('caches' in window) {
          await caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k)))).catch(() => undefined);
        }
      }

      // A full load rather than a client navigation: the new token means different
      // permissions, a different menu and different data everywhere, and starting clean
      // is more trustworthy than invalidating every cache that might hold the old
      // organization's answers.
      //
      // This used to cross to org.slug's own subdomain carrying the access and refresh
      // tokens in the query string, because the session could not follow any other way.
      // Same origin now, so the tokens saved above are already in effect.
      window.location.href = '/dashboard';
    } catch (err: any) {
      // Silently resetting looked exactly like a freeze: the spinner stopped and
      // nothing else happened. Say what went wrong instead.
      setError(
        err?.response?.data?.message ||
          err?.message ||
          'Could not switch organization. Please try again.',
      );
      setSwitching(null);
      setAnchorEl(null);
    }
  };

  // Nothing to switch between: keep the plain organization name.
  if (organizations.length < 2) {
    return currentName ? (
      <span className="hidden text-sm text-text-muted md:block">{currentName}</span>
    ) : null;
  }

  const current = organizations.find((o) => o.name === currentName);

  return (
    <div className="relative">
      <SwitchingOverlay
        name={organizations.find((o) => o.organizationId === switching)?.name ?? null}
      />
      <Dropdown
        align="left"
        className="w-[330px] max-w-[92vw] !py-0"
        trigger={({ toggle }) => (
          <button
            type="button"
            onClick={toggle}
            className="flex h-9 items-center gap-2 rounded-lg border border-border bg-surface px-2 text-left transition-colors hover:bg-surface-muted"
          >
            {/* The organization's initial, so it reads as a place before it is read as text. */}
            <span
              aria-hidden
              className="grid size-6 shrink-0 place-items-center rounded-md bg-brand/10 text-[12px] font-bold text-brand"
            >
              {(currentName || 'O').trim().charAt(0).toUpperCase()}
            </span>
            <span className="flex min-w-0 flex-col">
              <span className="text-[9px] font-medium uppercase leading-none tracking-wider text-text-subtle">
                Logged in at
              </span>
              <span className="mt-0.5 max-w-[160px] truncate text-[13px] font-semibold leading-none text-text">
                {currentName || 'Organization'}
              </span>
            </span>
            <ExpandMoreIcon style={{ fontSize: 16 }} className="shrink-0 text-text-muted" />
          </button>
        )}
      >
        {(close) => {
          const others = organizations.filter(
            (organization) => organization.organizationId !== current?.organizationId,
          );

          return (
            <div>
              <div className="border-b border-border px-4 py-3">
                <p className="text-sm font-semibold text-text">Switch workspace</p>
                <p className="mt-0.5 text-xs text-text-muted">
                  You belong to {organizations.length} workspaces, with a role in each.
                </p>
              </div>

              {current && (
                <div className="px-3 pt-3">
                  <p className="px-1 pb-1.5 text-[11px] font-semibold uppercase tracking-wide text-text-subtle">
                    You are in
                  </p>
                  <div className="flex items-center gap-3 rounded-xl border-2 border-brand/50 bg-brand/[0.06] px-3 py-2.5">
                    <WorkspaceAvatar name={current.name} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold text-text">
                        {current.name}
                      </span>
                      <span className="mt-0.5 block text-xs text-text-muted">
                        {roleLabel(current.role)}
                      </span>
                    </span>
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-brand px-2 py-0.5 text-[11px] font-semibold text-white">
                      <CheckIcon style={{ fontSize: 13 }} />
                      Here
                    </span>
                  </div>
                </div>
              )}

              {others.length > 0 && (
                <div className="px-3 pb-3 pt-3">
                  <p className="px-1 pb-1.5 text-[11px] font-semibold uppercase tracking-wide text-text-subtle">
                    Switch to
                  </p>
                  <ul className="flex flex-col gap-1.5">
                    {others.map((organization) => (
                      <li key={organization.organizationId}>
                        <button
                          type="button"
                          disabled={Boolean(switching)}
                          onClick={() => {
                            close();
                            handleSwitch(organization);
                          }}
                          className="group flex w-full items-center gap-3 rounded-xl border border-border px-3 py-2.5 text-left transition-colors hover:border-border-strong hover:bg-surface-muted disabled:opacity-60"
                        >
                          <WorkspaceAvatar name={organization.name} />
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center gap-1.5">
                              <span className="truncate text-sm font-semibold text-text">
                                {organization.name}
                              </span>
                              {organization.isHome && (
                                <span className="shrink-0 rounded-full bg-surface-muted px-1.5 py-0.5 text-[10px] font-medium text-text-muted">
                                  Your own
                                </span>
                              )}
                            </span>
                            <span className="mt-0.5 block text-xs text-text-muted">
                              {roleLabel(organization.role)}
                            </span>
                          </span>
                          {switching === organization.organizationId ? (
                            <Spinner className="size-4 shrink-0" />
                          ) : (
                            <span className="shrink-0 text-xs font-medium text-brand opacity-0 transition-opacity group-hover:opacity-100">
                              Switch
                            </span>
                          )}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <p className="border-t border-border bg-surface-muted/50 px-4 py-2.5 text-[11px] leading-relaxed text-text-muted">
                Switching reloads the app in that workspace. Your menu and what you can do change
                with your role there.
              </p>
            </div>
          );
        }}
      </Dropdown>

      {/* Was a Snackbar. A switch that fails leaves you in the wrong
          organization, so the message stays until it is dismissed rather than
          disappearing after six seconds. */}
      {error && (
        <div className="fixed inset-x-0 bottom-4 z-50 mx-auto w-full max-w-md px-4">
          <Alert tone="danger" onClose={() => setError(null)}>
            {error}
          </Alert>
        </div>
      )}
    </div>
  );
}
