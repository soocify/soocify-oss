'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  IconButton,
  Loading,
  Modal,
  PageHeader,
  Select,
  Tooltip,
} from '@/components/ui';
import {
  Add as AddIcon,
  Delete as DeleteIcon,
  Edit as EditIcon,
  People as PeopleIcon,
} from '@/components/icons';
import RoleEditorDialog, { EditableRole, levelOf } from '@/components/roles/RoleEditorDialog';
import api from '@/services/api';
import { useUser } from '@/hooks/useUser';
import { useOrgChanged } from '@/hooks/useOrgChanged';

interface Role {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  baseRole: string;
  isSystem: boolean;
  isDefault: boolean;
  memberCount: number;
}

/**
 * An organization's own roles.
 *
 * Built-in roles can be renamed and re-permissioned but not deleted or re-based: they are
 * what the seeded grants and the API guards are written against, and an organization that
 * deleted "Administrator" would have no way back.
 *
 * Laid out as cards, most powerful first, with the things worth scanning for (who it is
 * for, how much access it carries, how many people hold it) given their own place on each
 * card rather than one more column in a table.
 */
export default function RolesPage() {
  const { user } = useUser();
  const [roles, setRoles] = useState<Role[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [editing, setEditing] = useState<EditableRole | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);

  const [deleting, setDeleting] = useState<Role | null>(null);
  const [deletingRole, setDeletingRole] = useState(false);
  const [replacementId, setReplacementId] = useState('');

  // Another admin changed a role: refresh.
  useOrgChanged(['roles', 'members'], () => load(true));

  const load = async (quiet = false) => {
    if (!quiet) setLoading(true);

    try {
      const response = await api.getRoles();
      setRoles(response.data ?? []);
      setError(null);
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Could not load roles');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handleDelete = async () => {
    if (!deleting || deletingRole) return;

    setDeletingRole(true);
    try {
      const response = await api.deleteRole(deleting.id, replacementId || undefined);
      setNotice(response.data?.message || 'Role deleted');
      setDeleting(null);
      setReplacementId('');
      await load();
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Could not delete the role');
    } finally {
      setDeletingRole(false);
    }
  };

  /** Most access first, then alphabetical: the order a person looks for them in. */
  const sorted = useMemo(
    () =>
      [...roles].sort(
        (a, b) => levelOf(b.baseRole).rank - levelOf(a.baseRole).rank || a.name.localeCompare(b.name),
      ),
    [roles],
  );

  const totalMembers = roles.reduce((sum, role) => sum + role.memberCount, 0);
  const customCount = roles.filter((role) => !role.isSystem).length;

  const openEditor = (role: EditableRole | null) => {
    setEditing(role);
    setEditorOpen(true);
  };

  return (
    <>
      <div className="w-full">
        <div className="mb-3 flex flex-wrap items-start justify-between gap-4">
          <PageHeader
            className="mb-0"
            title="Roles"
            description="A role decides what a member can do and see. Give each person the one that fits their job."
          />
          <Button variant="primary" onClick={() => openEditor(null)}>
            <AddIcon fontSize="small" />
            New role
          </Button>
        </div>

        {notice && (
          <Alert tone="success" onClose={() => setNotice(null)} className="mb-4">
            {notice}
          </Alert>
        )}
        {error && (
          <Alert tone="danger" onClose={() => setError(null)} className="mb-4">
            {error}
          </Alert>
        )}

        {loading ? (
          <Card>
            <Loading label="Loading roles…" />
          </Card>
        ) : roles.length === 0 ? (
          <Card>
            <EmptyState
              title="No roles yet"
              description="Create one to decide what a kind of member can do."
              action={
                <Button variant="primary" onClick={() => openEditor(null)}>
                  <AddIcon fontSize="small" />
                  New role
                </Button>
              }
            />
          </Card>
        ) : (
          <>
            <p className="mb-3 text-sm text-text-muted">
              <strong className="font-semibold text-text">{roles.length}</strong> roles ·{' '}
              <strong className="font-semibold text-text">{totalMembers}</strong> people assigned ·{' '}
              <strong className="font-semibold text-text">{customCount}</strong> custom
            </p>

            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {sorted.map((role) => {
                const level = levelOf(role.baseRole);

                return (
                  <Card key={role.id} className="p-4 transition-colors hover:border-border-strong">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h2 className="truncate text-[15px] font-semibold text-text">{role.name}</h2>
                        <div className="mt-1 flex flex-wrap items-center gap-1">
                          <Tooltip title={level.hint}>
                            <Badge tone={level.tone}>{level.label}</Badge>
                          </Tooltip>
                          {role.isSystem && (
                            <Tooltip title="Built in. Can be renamed and re-permissioned, but not deleted.">
                              <Badge>Built-in</Badge>
                            </Tooltip>
                          )}
                          {role.isDefault && (
                            <Tooltip title="Given to new members when no role is chosen">
                              <Badge tone="success">Default</Badge>
                            </Tooltip>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center">
                        <Tooltip title="Edit this role">
                          <IconButton label={`Edit ${role.name}`} onClick={() => openEditor(role)}>
                            <EditIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                        <Tooltip
                          title={
                            role.isSystem ? 'Built-in roles cannot be deleted' : 'Delete this role'
                          }
                        >
                          <IconButton
                            label={`Delete ${role.name}`}
                            disabled={role.isSystem}
                            onClick={() => {
                              setDeleting(role);
                              setReplacementId('');
                            }}
                          >
                            <DeleteIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                      </div>
                    </div>

                    <p className="mt-2 line-clamp-1 text-[13px] text-text-muted">
                      {role.description || level.hint}
                    </p>

                    <p
                      className={`mt-2 inline-flex items-center gap-1.5 text-[13px] ${
                        role.memberCount > 0 ? 'font-semibold text-text' : 'text-text-muted'
                      }`}
                    >
                      <PeopleIcon style={{ fontSize: 16 }} className="text-text-subtle" />
                      {role.memberCount === 0
                        ? 'No one yet'
                        : `${role.memberCount} ${role.memberCount === 1 ? 'member' : 'members'}`}
                    </p>
                  </Card>
                );
              })}
            </div>
          </>
        )}
      </div>

      {editorOpen && (
        <RoleEditorDialog
          role={editing}
          actorBaseRole={(user as any)?.role || 'viewer'}
          accountType={(user as any)?.organization?.accountType}
          onClose={(changed) => {
            setEditorOpen(false);
            setEditing(null);
            if (changed) load();
          }}
        />
      )}

      <Modal
        open={Boolean(deleting)}
        onClose={() => {
          if (!deletingRole) setDeleting(null);
        }}
        size="sm"
        title={`Delete ${deleting?.name ?? 'role'}?`}
        footer={
          <>
            <Button variant="secondary" disabled={deletingRole} onClick={() => setDeleting(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={handleDelete}
              loading={deletingRole}
              disabled={deletingRole || Boolean(deleting && deleting.memberCount > 0 && !replacementId)}
            >
              Delete
            </Button>
          </>
        }
      >
        {deleting && deleting.memberCount > 0 ? (
          <>
            <p className="mb-4 text-sm text-text-muted">
              {deleting.memberCount}{' '}
              {deleting.memberCount === 1 ? 'person holds' : 'people hold'} this role. Choose the
              role they should move to.
            </p>
            <Select
              label="Move them to"
              value={replacementId}
              onChange={(e) => setReplacementId(e.target.value)}
            >
              <option value="">Choose a role</option>
              {roles
                .filter((r) => r.id !== deleting.id)
                .map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
            </Select>
          </>
        ) : (
          <p className="text-sm text-text-muted">
            Nobody holds this role, so nothing else changes.
          </p>
        )}
      </Modal>
    </>
  );
}
