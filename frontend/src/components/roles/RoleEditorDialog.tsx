'use client';

import { useEffect, useMemo, useState } from 'react';
import { Alert, Badge, Button, Input, Loading, Modal, OptionCard } from '@/components/ui';
import {
  Check as CheckIcon,
  Search as SearchIcon,
} from '@/components/icons';
import api from '@/services/api';

interface Permission {
  id: string;
  resource: string;
  action: string;
  description?: string;
}

export interface EditableRole {
  id?: string;
  name?: string;
  description?: string | null;
  baseRole?: string;
  isSystem?: boolean;
  permissionIds?: string[];
}

interface Props {
  role: EditableRole | null;
  /** The signed-in user's own role — nobody may grant more than they hold. */
  actorBaseRole: string;
  /** 'company' or 'agency'. Decides whether client-facing roles are offered at all. */
  accountType?: string;
  onClose: (changed: boolean) => void;
}

type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';

/**
 * What a base role means, in the customer's terms rather than the enum's.
 *
 * Ordered most to least access; the list is trimmed to the actor's own level, because the
 * API refuses anything above it and offering the option would only produce a 403.
 */
const BASE_ROLES: {
  value: string;
  label: string;
  hint: string;
  rank: number;
  tone: Tone;
  agencyOnly?: boolean;
}[] = [
  { value: 'super_admin', label: 'Owner', hint: 'Everything, including billing', rank: 5, tone: 'danger' },
  { value: 'admin', label: 'Administrator', hint: 'Manages people and billing', rank: 4, tone: 'warning' },
  { value: 'manager', label: 'Manager', hint: 'Runs the day-to-day work', rank: 3, tone: 'info' },
  { value: 'content_creator', label: 'Content Creator', hint: 'Creates and schedules posts', rank: 2, tone: 'success' },
  // Only an agency has clients to give limited sight of their own work.
  { value: 'client', label: 'Client', hint: 'External: sees only their own work', rank: 1, tone: 'neutral', agencyOnly: true },
  { value: 'viewer', label: 'Viewer', hint: 'Read only', rank: 0, tone: 'neutral' },
];

const rankOf = (value: string) => BASE_ROLES.find((r) => r.value === value)?.rank ?? 0;

/** How a base role is shown elsewhere (the roles list): its name, tone and meaning. */
export function levelOf(value: string): { label: string; hint: string; rank: number; tone: Tone } {
  const found = BASE_ROLES.find((r) => r.value === value);
  return found
    ? { label: found.label, hint: found.hint, rank: found.rank, tone: found.tone }
    : { label: value.replace(/_/g, ' '), hint: '', rank: 0, tone: 'neutral' };
}

const titleCase = (value: string) =>
  value.replace(/_/g, ' ').replace(/^\w/, (character) => character.toUpperCase());

/** A numbered heading, so the form reads as three short steps instead of one long list. */
function Step({
  number,
  title,
  hint,
  children,
}: {
  number: number;
  title: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <section>
      <div className="mb-3 flex items-start gap-3">
        <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full bg-brand/10 text-[12px] font-bold text-brand">
          {number}
        </span>
        <div>
          <h3 className="text-sm font-semibold text-text">{title}</h3>
          {hint && <p className="mt-0.5 text-xs text-text-muted">{hint}</p>}
        </div>
      </div>
      {children}
    </section>
  );
}

export default function RoleEditorDialog({ role, actorBaseRole, accountType, onClose }: Props) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [baseRole, setBaseRole] = useState('viewer');
  const [permissionIds, setPermissionIds] = useState<string[]>([]);
  const [filter, setFilter] = useState('');

  const [permissions, setPermissions] = useState<Permission[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isEditing = Boolean(role?.id);

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      try {
        const catalogue = await api.getRoleCatalogue();
        if (cancelled) return;

        // Scoped to this organization's account type: a company is not offered Clients
        // or the platform's own Admin permissions, because ticking them grants nothing.
        setPermissions(catalogue.data?.permissions ?? []);

        if (role?.id) {
          const full = await api.getRole(role.id);
          if (cancelled) return;

          setName(full.data?.name ?? '');
          setDescription(full.data?.description ?? '');
          setBaseRole(full.data?.baseRole ?? 'viewer');
          setPermissionIds(full.data?.permissionIds ?? []);
        } else {
          setName('');
          setDescription('');
          setBaseRole('viewer');
          setPermissionIds([]);
        }
      } catch (err: any) {
        if (!cancelled) setError(err?.response?.data?.message || 'Could not load the role');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    load();

    return () => {
      cancelled = true;
    };
  }, [role]);

  /** Permissions read far better grouped by what they act on than as 70 flat rows. */
  const grouped = useMemo(() => {
    const byResource = new Map<string, Permission[]>();

    for (const permission of permissions) {
      const list = byResource.get(permission.resource) ?? [];
      list.push(permission);
      byResource.set(permission.resource, list);
    }

    return [...byResource.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [permissions]);

  const shown = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return grouped;
    return grouped.filter(([resource]) => resource.replace(/_/g, ' ').toLowerCase().includes(needle));
  }, [grouped, filter]);

  const selectedSet = useMemo(() => new Set(permissionIds), [permissionIds]);

  const toggle = (id: string) =>
    setPermissionIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  /** Turn every permission of one resource on, or (when they all are) off. */
  const toggleGroup = (items: Permission[]) =>
    setPermissionIds((prev) => {
      const ids = items.map((item) => item.id);
      const allOn = ids.every((id) => prev.includes(id));
      return allOn
        ? prev.filter((id) => !ids.includes(id))
        : [...new Set([...prev, ...ids])];
    });

  const handleSave = async () => {
    setSaving(true);
    setError(null);

    try {
      const payload = {
        name,
        description,
        baseRole,
        permissionIds,
      };

      if (role?.id) await api.updateRole(role.id, payload);
      else await api.createRole(payload);

      onClose(true);
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Could not save the role');
      setSaving(false);
    }
  };

  const available = BASE_ROLES.filter(
    (option) =>
      option.rank <= rankOf(actorBaseRole) &&
      (!option.agencyOnly || accountType === 'agency'),
  );

  return (
    <Modal
      open
      onClose={() => onClose(false)}
      size="lg"
      title={
        <span className="flex items-center gap-2">
          {isEditing ? `Edit ${role?.name}` : 'New role'}
          {role?.isSystem && <Badge>Built-in</Badge>}
        </span>
      }
      description={
        isEditing
          ? undefined
          : 'Name it, choose how much access it can reach, then tick what it may do.'
      }
      footer={
        <>
          <span className="mr-auto self-center text-xs text-text-muted">
            {permissionIds.length} of {permissions.length} permissions
          </span>
          <Button variant="secondary" onClick={() => onClose(false)} disabled={saving}>
            Cancel
          </Button>
          <Button variant="primary" onClick={handleSave} disabled={saving || !name.trim()}>
            {saving ? 'Saving…' : isEditing ? 'Save changes' : 'Create role'}
          </Button>
        </>
      }
    >
      {loading ? (
        <Loading label="Loading permissions…" />
      ) : (
        <div className="space-y-7">
          <Step number={1} title="Name">
            <div className="grid gap-3 sm:grid-cols-2">
              <Input
                label="Role name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Social Editor"
              />
              <Input
                label="Description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="What this role is for"
              />
            </div>
          </Step>

          <Step
            number={2}
            title="How much access?"
            hint={
              role?.isSystem
                ? 'This is a built-in role: you can change what it grants, but not what it is based on.'
                : 'This is the ceiling. The permissions below can narrow it, never widen it, and you can’t give more access than you have.'
            }
          >
            <div className="grid gap-2 sm:grid-cols-2">
              {available.map((option) => (
                <OptionCard
                  key={option.value}
                  name="base-role"
                  selected={baseRole === option.value}
                  disabled={role?.isSystem}
                  onSelect={() => setBaseRole(option.value)}
                  title={option.label}
                  description={option.hint}
                  className="p-3"
                />
              ))}
            </div>
          </Step>

          <Step number={3} title="What can it do?">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <div className="min-w-[200px] flex-1">
                <Input
                  placeholder="Find an area, e.g. posts"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  icon={<SearchIcon fontSize="small" />}
                />
              </div>
              <Button size="sm" onClick={() => setPermissionIds(permissions.map((p) => p.id))}>
                Select all
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setPermissionIds([])}>
                Clear
              </Button>
            </div>

            {shown.length === 0 ? (
              <p className="py-6 text-center text-sm text-text-muted">No area matches “{filter}”.</p>
            ) : (
              <div className="grid gap-2">
                {shown.map(([resource, items]) => {
                  const selected = items.filter((i) => selectedSet.has(i.id)).length;
                  const all = selected === items.length;

                  return (
                    <div
                      key={resource}
                      className={`rounded-xl border px-4 py-3 transition-colors ${
                        selected > 0 ? 'border-brand/40 bg-brand/[0.04]' : 'border-border bg-surface'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-3">
                        <p className="text-sm font-semibold text-text">
                          {titleCase(resource)}
                          <span
                            className={`ml-2 text-xs font-medium ${
                              selected > 0 ? 'text-brand' : 'text-text-subtle'
                            }`}
                          >
                            {selected}/{items.length}
                          </span>
                        </p>
                        <button
                          type="button"
                          onClick={() => toggleGroup(items)}
                          className="text-xs font-medium text-brand hover:underline"
                        >
                          {all ? 'Clear' : 'Select all'}
                        </button>
                      </div>

                      <div className="mt-2.5 flex flex-wrap gap-1.5">
                        {items.map((permission) => {
                          const on = selectedSet.has(permission.id);
                          return (
                            <button
                              key={permission.id}
                              type="button"
                              role="checkbox"
                              aria-checked={on}
                              title={permission.description || undefined}
                              onClick={() => toggle(permission.id)}
                              className={`inline-flex items-center gap-1 rounded-full border px-3 py-1 text-[13px] font-medium transition-colors ${
                                on
                                  ? 'border-brand bg-brand text-white'
                                  : 'border-border text-text-muted hover:border-border-strong hover:text-text'
                              }`}
                            >
                              {on && <CheckIcon style={{ fontSize: 14 }} />}
                              {titleCase(permission.action)}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Step>

          {error && <Alert tone="danger">{error}</Alert>}
        </div>
      )}
    </Modal>
  );
}
