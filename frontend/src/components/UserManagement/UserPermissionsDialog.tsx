'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import NextLink from 'next/link';
import {
  Alert,
  Badge,
  Button,
  Input,
  Loading,
  Modal,
  Switch,
  Tooltip,
} from '@/components/ui';
import { Search as SearchIcon } from '@/components/icons';
import { RestartAlt as RestartAltIcon } from '@/components/icons';
import api from '@/services/api';

/** One permission as it applies to this person, and where that answer came from. */
interface EffectivePermission {
  id: string;
  resource: string;
  action: string;
  name: string;
  description: string | null;
  category: string;
  fromRole: boolean;
  override: 'granted' | 'revoked' | null;
  allowed: boolean;
}

interface Access {
  user: { id: string; firstName: string; lastName: string; email: string };
  role: { id: string | null; name: string; description: string | null } | null;
  permissions: EffectivePermission[];
}

interface UserPermissionsDialogProps {
  open: boolean;
  onClose: () => void;
  user: {
    id: string;
    firstName: string;
    lastName: string;
    email: string;
    role: string;
  } | null;
}

/** "Social Accounts" from "social_accounts". */
const titleCase = (value: string) =>
  value
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (character) => character.toUpperCase());

type Filter = 'all' | 'allowed' | 'changed';

/**
 * What one person may do, and how to change it for them alone.
 *
 * Modelled on how Google Cloud and Cloudflare present access: the role is stated first
 * and does the work, and each permission says plainly whether it arrives through that
 * role or through an exception made for this person. The previous version was a wall of
 * bare checkboxes labelled "read"/"write" with nothing to say which were already in
 * effect — and nothing behind Save, which discarded every tick.
 *
 * Editing here never touches the role. Everyone else holding it is unaffected, and any
 * permission left following the role keeps following it when the role later changes.
 */
export default function UserPermissionsDialog({ open, onClose, user }: UserPermissionsDialogProps) {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [access, setAccess] = useState<Access | null>(null);
  const [allowed, setAllowed] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');

  const load = useCallback(async () => {
    if (!user?.id) return;

    try {
      setLoading(true);
      setError(null);

      const { data } = await api.getUserAccess(user.id);

      setAccess(data);
      setAllowed(
        new Set(
          (data.permissions as EffectivePermission[])
            .filter((permission) => permission.allowed)
            .map((permission) => permission.id),
        ),
      );
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Could not load this person’s access');
    } finally {
      setLoading(false);
    }
  }, [user?.id]);

  useEffect(() => {
    if (open && user?.id) load();
    if (!open) {
      setSearch('');
      setFilter('all');
    }
  }, [open, user?.id, load]);

  const toggle = (permissionId: string) => {
    setAllowed((previous) => {
      const next = new Set(previous);
      next.has(permissionId) ? next.delete(permissionId) : next.add(permissionId);
      return next;
    });
  };

  /** How each permission now stands, against what the role says. */
  const decorated = useMemo(() => {
    if (!access) return [];

    return access.permissions.map((permission) => {
      const on = allowed.has(permission.id);

      return {
        ...permission,
        on,
        // The exception this would be saved as. Recomputed from the role rather than
        // read back from the server, so the labels move as the switches are flipped.
        change: on === permission.fromRole ? null : on ? 'granted' : ('revoked' as const),
      };
    });
  }, [access, allowed]);

  const changes = decorated.filter((permission) => permission.change);

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();

    return decorated.filter((permission) => {
      if (filter === 'allowed' && !permission.on) return false;
      if (filter === 'changed' && !permission.change) return false;
      if (!needle) return true;

      return (
        permission.name.toLowerCase().includes(needle) ||
        permission.resource.toLowerCase().includes(needle) ||
        permission.action.toLowerCase().includes(needle) ||
        `${permission.resource}:${permission.action}`.includes(needle)
      );
    });
  }, [decorated, filter, search]);

  /** Grouped by the thing being acted on, the way a cloud console groups by service. */
  const groups = useMemo(() => {
    const byResource = new Map<string, typeof visible>();

    visible.forEach((permission) => {
      const existing = byResource.get(permission.resource);
      if (existing) existing.push(permission);
      else byResource.set(permission.resource, [permission]);
    });

    return Array.from(byResource.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [visible]);

  const handleSave = async () => {
    if (!user) return;

    try {
      setSaving(true);
      setError(null);

      await api.setUserAccess(user.id, Array.from(allowed));
      onClose();
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Could not save these permissions');
      setSaving(false);
    }
  };

  const handleFollowRole = () => {
    if (!access) return;
    setAllowed(
      new Set(access.permissions.filter((p) => p.fromRole).map((p) => p.id)),
    );
  };

  const fullName = access
    ? `${access.user.firstName} ${access.user.lastName}`.trim() || access.user.email
    : user
      ? `${user.firstName} ${user.lastName}`.trim() || user.email
      : '';

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={`Access for ${fullName}`}
      description={access?.user.email ?? user?.email}
      footer={
        <>
          <span className="mr-auto text-xs text-text-muted">
            {changes.length === 0
              ? 'Following the role exactly'
              : `${changes.filter((c) => c.change === 'granted').length} added, ${
                  changes.filter((c) => c.change === 'revoked').length
                } removed for this person`}
          </span>
          <Button onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button variant="primary" onClick={handleSave} loading={saving} disabled={loading}>
            {saving ? 'Saving…' : 'Save'}
          </Button>
        </>
      }
    >
      {loading ? (
        <div className="flex justify-center py-16">
          <Loading />
        </div>
      ) : (
        <>
          {/* The role first: it is where access normally comes from, and where a
              change meant for everyone in this job belongs. */}
          <div className="-mx-6 -mt-2 mb-4 border-b border-border bg-surface-muted px-6 py-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="text-[11px] uppercase tracking-wide text-text-muted">Role</p>
                <div className="flex items-center gap-2">
                  <p className="font-semibold text-text">{access?.role?.name ?? '—'}</p>
                  <Badge>{decorated.filter((p) => p.fromRole).length} permissions</Badge>
                </div>
                <p className="text-xs text-text-muted">
                  Changing anything below affects {fullName || 'this person'} only. To
                  change it for everyone with this role, edit the role in{' '}
                  <NextLink href="/roles" className="text-brand hover:underline">
                    Roles
                  </NextLink>
                  .
                </p>
              </div>

              {changes.length > 0 && (
                <Button
                  size="sm"
                  icon={<RestartAltIcon fontSize="small" />}
                  onClick={handleFollowRole}
                >
                  Follow the role
                </Button>
              )}
            </div>
          </div>

          <div className="sticky top-0 z-10 mb-4 flex flex-wrap items-center gap-3 bg-surface">
            <Input
              fieldClassName="min-w-[220px] flex-1"
              placeholder="Filter permissions"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              icon={<SearchIcon fontSize="small" />}
            />

            <div className="inline-flex rounded-[10px] border border-border p-0.5">
              {(
                [
                  ['all', 'All'],
                  ['allowed', 'Allowed'],
                  ['changed', `Changed${changes.length ? ` (${changes.length})` : ''}`],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setFilter(id as Filter)}
                  className={`rounded-lg px-3 py-1.5 text-[13px] font-medium transition-colors ${
                    filter === id ? 'bg-surface-sunken text-text' : 'text-muted hover:text-text'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {error && (
            <Alert tone="danger" className="mb-4" onClose={() => setError(null)}>
              {error}
            </Alert>
          )}

          {groups.length === 0 ? (
            <p className="py-12 text-center text-text-muted">
              {filter === 'changed'
                ? 'No exceptions. This person follows their role exactly.'
                : 'Nothing matches that filter.'}
            </p>
          ) : (
            <div>
              {groups.map(([resource, permissions]) => (
                <div key={resource} className="mb-6">
                  <p className="mb-1 text-sm font-semibold text-text-muted">
                    {titleCase(resource)}
                  </p>

                  <div className="divide-y divide-border rounded-lg border border-border">
                    {permissions.map((permission) => (
                      <div key={permission.id} className="flex items-center gap-4 px-4 py-2.5">
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium text-text">
                            {permission.name || titleCase(permission.action)}
                          </p>
                          <p className="font-mono text-xs text-text-muted">
                            {permission.resource}:{permission.action}
                          </p>
                        </div>

                        {/* Where the current answer comes from. This is the part the old
                            dialog could not say, and the reason a tick meant nothing. */}
                        {permission.change === 'granted' && (
                          <Badge tone="success">Added for this person</Badge>
                        )}
                        {permission.change === 'revoked' && (
                          <Badge tone="warning">Removed for this person</Badge>
                        )}
                        {!permission.change && permission.on && <Badge>From role</Badge>}

                        <Tooltip
                          title={
                            permission.fromRole
                              ? 'Their role allows this. Turning it off removes it for this person only.'
                              : 'Their role does not include this. Turning it on adds it for this person only.'
                          }
                        >
                          <Switch
                            label={permission.name || titleCase(permission.action)}
                            checked={permission.on}
                            onChange={() => toggle(permission.id)}
                          />
                        </Tooltip>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </Modal>
  );
}
