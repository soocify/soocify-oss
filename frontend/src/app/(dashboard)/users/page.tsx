'use client';

import React, { useState, useEffect } from 'react';
import { useTourAction } from '@/hooks/useTourAction';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  CardBody,
  Dropdown,
  IconButton,
  Input,
  Loading,
  MenuItem,
  Modal,
  Select,
  TBody,
  TD,
  TH,
  THead,
  TR,
  Table,
  Tooltip,
} from '@/components/ui';
import {
  Add as AddIcon,
  Edit as EditIcon,
  Delete as DeleteIcon,
  MoreVert as MoreVertIcon,
  PersonAdd as PersonAddIcon,
  Security as SecurityIcon,
  Menu as MenuIcon,
  VpnKey as VpnKeyIcon,
  Send as SendIcon,
} from '@/components/icons';
import api from '@/services/api';
import RolePermissionSummary from '@/components/roles/RolePermissionSummary';
import { HelpButton } from '@/components/help/HelpProvider';
import { useConfirm } from '@/hooks/useConfirm';
import { getUser } from '@/services/auth';
import UserPermissionsDialog from '@/components/UserManagement/UserPermissionsDialog';
import { useUser } from '@/hooks/useUser';
import { useOrgChanged } from '@/hooks/useOrgChanged';

interface User {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  role: string;
  isActive: boolean;
  createdAt: string;
  /** Set while the user still holds the temporary password from their invitation. */
  mustChangePassword?: boolean;
  /** The organization's own name for their role — "Owner", not "admin". */
  roleName?: string | null;
  /** Where this person's membership stands: pending, accepted, rejected. */
  status?: string;
  /** No account behind this row yet — an invitation waiting on an answer. */
  isPendingInvite?: boolean;
  /** The membership row itself, which is what invitation actions address. */
  membershipId?: string;
  /** When the invitation was sent, for rows that have not been answered. */
  invitedAt?: string | null;
  /**
   * When the invitation link stops working.
   *
   * Serves both kinds: the membership's own expiry for an unanswered invitation, and
   * the temporary-password window for an account created by an older invite. Null on
   * invitations that predate expiry entirely.
   */
  invitationExpiresAt?: string | null;
  /** When they joined this organization, once they have. */
  joinedAt?: string | null;
}

interface Role {
  id: string;
  name: string;
  description: string;
  /** The enum value this role stands for; what the user API still expects. */
  baseRole?: string;
  slug?: string;
}

export default function UsersPage() {
  const confirm = useConfirm();
  const [users, setUsers] = useState<User[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [openDialog, setOpenDialog] = useState(false);
  // Sending an invitation takes a moment (an account lookup, a row, an email),
  // and the button stayed live throughout — every extra click sent another one.
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [selectedUser, setSelectedUser] = useState<User | null>(null);
  // Whose session this is, so the row for that person can be guarded in the UI too.
  const { user: currentUser } = useUser();

  // Mirrors the API: nobody changes their own role or permissions, and admins are
  // equals — only a super admin can edit another admin.
  const isAdminRole = (role?: string) => role === 'admin' || role === 'super_admin';
  const isProtectedAdmin = (user: User) =>
    user.id !== currentUser?.id && isAdminRole(user.role) && currentUser?.role !== 'super_admin';
  const [openPermissionsDialog, setOpenPermissionsDialog] = useState(false);

  // Form state
  const [formData, setFormData] = useState({
    email: '',
    firstName: '',
    lastName: '',
    // The Select is keyed by role id; roles have not loaded yet, so start empty
    // rather than with a slug that matches none of the options.
    role: '',
    password: '',
  });

  useEffect(() => {
    loadUsers();
    loadRoles();
  }, []);

  // A teammate invited, removed or changed someone's role: refresh the list.
  useOrgChanged(['members', 'roles'], () => {
    loadUsers(true);
    loadRoles();
  });

  const loadUsers = async (quiet = false) => {
    try {
      if (!quiet) setLoading(true);
      setError(null);
      const response = await api.getUsers();
      // Backend returns a paginated object: { data: [...], meta: {...} }.
      const payload = response.data;
      setUsers(Array.isArray(payload) ? payload : payload?.data ?? []);
    } catch (err: any) {
      console.error('Error loading users:', err);
      setError(err.response?.data?.message || 'Failed to load users');
    } finally {
      setLoading(false);
    }
  };

  // In a creator workspace the creator is the only admin: people they add are Content
  // Creators or Viewers (the server refuses anything else). An existing admin being
  // edited keeps their own role in the list, so the field is not left blank.
  const isCreatorWorkspace =
    String(currentUser?.organization?.accountType || '').toLowerCase() === 'creator';
  const editingRoleId = editingUser
    ? roles.find((r) => r.slug === editingUser.role || r.baseRole === editingUser.role)?.id
    : undefined;
  const assignableRoles = isCreatorWorkspace
    ? roles.filter(
        (r) => ['content_creator', 'viewer'].includes(r.slug ?? '') || r.id === editingRoleId,
      )
    : roles;

  const loadRoles = async () => {
    try {
      // The organization's own roles, including any it has defined. The list here used to
      // be hardcoded and did not even match the real ones — it offered "Editor", which
      // has never existed.
      const response = await api.getRoles();
      setRoles(response.data ?? []);
    } catch (err: any) {
      console.error('Error loading roles:', err);
      setRoles([]);
    }
  };

  const handleOpenDialog = (user?: User) => {
    if (user) {
      setEditingUser(user);
      setFormData({
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        // Roles are rows now, so the select is keyed by id. An existing member may
        // predate that, in which case match their enum to the role standing for it.
        role:
          (user as any).roleId ||
          roles.find((r) => r.slug === user.role || r.baseRole === user.role)?.id ||
          '',
        password: '',
      });
    } else {
      setEditingUser(null);
      setFormData({
        email: '',
        firstName: '',
        lastName: '',
        role: roles.find((r) => r.slug === 'viewer')?.id || '',
        password: '',
      });
    }
    setOpenDialog(true);
  };

  const handleCloseDialog = () => {
    setOpenDialog(false);
    setEditingUser(null);
    setFormData({
      email: '',
      firstName: '',
      lastName: '',
      role: roles.find((r) => r.slug === 'viewer')?.id || '',
      password: '',
    });
  };

  const handleSubmit = async () => {
    if (submitting) return;
    setSubmitting(true);

    try {
      setError(null);

      // The form carries the role's id, but the user API is still written against the
      // enum. Send the enum it stands for alongside the id, so a custom role survives
      // rather than collapsing into the built-in one it is based on.
      const selectedRole = roles.find((r) => r.id === formData.role);
      const role = selectedRole?.baseRole || selectedRole?.slug || 'viewer';

      if (editingUser) {
        await api.updateUser(editingUser.id, {
          firstName: formData.firstName,
          lastName: formData.lastName,
          role,
        });

        if (selectedRole && editingUser.id !== currentUser?.id) {
          await api.assignRole(selectedRole.id, editingUser.id).catch(() => undefined);
        }

        setSuccess('User updated successfully');
      } else {
        // An invitation, not an account: no name and no password are sent, because the
        // invitee supplies both when they accept. There is no id to assign a role to
        // afterwards either — the role travels with the invitation.
        const { data } = await api.inviteUser({
          email: formData.email,
          role,
          roleId: selectedRole?.id,
        });

        setSuccess(data?.message || `Invitation sent to ${formData.email}.`);
      }

      handleCloseDialog();
      await loadUsers();

      // Clear success message after 3 seconds
      setTimeout(() => setSuccess(null), 3000);
    } catch (err: any) {
      console.error('Error saving user:', err);
      setError(err.response?.data?.message || 'Failed to save user');
    } finally {
      setSubmitting(false);
    }
  };

  /**
   * Removing someone takes them off this organization's team. Their account and
   * any other organizations they belong to are left alone.
   */
  const handleRemoveUser = async (user: User) => {
    // An unanswered invitation is withdrawn rather than removed, and has no name to
    // put in the question — only the address it was sent to.
    const question = user.isPendingInvite
      ? `Cancel the invitation sent to ${user.email}?`
      : `Remove ${user.firstName} ${user.lastName} from this organization?`;

    // A hired creator still mid-engagement loses access either way, so whoever
    // removes them should know that beforehand — not discover it as a deal that
    // silently stopped moving.
    let activeEngagements = 0;
    if (!user.isPendingInvite) {
      try {
        const impact = await api.getUserRemovalImpact(user.id);
        activeEngagements = impact.data?.activeEngagements || 0;
      } catch {
        // Not knowing is not a reason to block the removal; it just means the
        // warning stays generic instead of naming a number.
      }
    }

    const confirmed = await confirm({
      title: question,
      message: user.isPendingInvite
        ? 'They will not be able to join with the link they were sent.'
        : activeEngagements > 0
          ? `They have ${activeEngagements} active ${activeEngagements === 1 ? 'engagement' : 'engagements'} with this organization. Removing them cancels ${activeEngagements === 1 ? 'it' : 'those'} too — they keep their account, but lose access to this organization and the work in progress.`
          : 'They keep their account; they lose access to this organization.',
      confirmLabel: user.isPendingInvite ? 'Cancel invitation' : 'Remove',
      destructive: true,
    });

    if (!confirmed) {
      return;
    }

    try {
      setError(null);

      // A pending invitation has no account, so it is withdrawn by its membership id
      // rather than removed by a user id that does not exist yet.
      const response = user.isPendingInvite
        ? await api.cancelInvitation(user.membershipId || user.id)
        : await api.deleteUser(user.id);

      setSuccess(response.data?.message || 'User removed from this organization');
      await loadUsers();

      // Clear success message after 3 seconds
      setTimeout(() => setSuccess(null), 3000);
    } catch (err: any) {
      console.error('Error removing user:', err);
      setError(err.response?.data?.message || 'Failed to remove user');
    }
  };

  // The tour's "open the invite form" step.
  useTourAction('invite', () => handleOpenDialog());

  /**
   * How long is left, in the largest unit that still says something useful.
   *
   * "13 days" rather than "13 days 4 hours": the point is whether there is time to act,
   * and on the last day hours are what matter instead.
   */
  const timeUntil = (date: Date): string => {
    const ms = date.getTime() - Date.now();
    if (ms <= 0) return 'expired';

    const minutes = Math.floor(ms / 60000);
    const hours = Math.floor(minutes / 60);
    const days = Math.floor(hours / 24);

    if (days >= 1) return `${days} day${days === 1 ? '' : 's'}`;
    if (hours >= 1) return `${hours} hour${hours === 1 ? '' : 's'}`;
    return `${Math.max(minutes, 1)} min`;
  };

  /**
   * An invited user is not "Active" until they have signed in and set their own
   * password — showing them as such hides the ones whose invitation is running out
   * or has already lapsed.
   */
  type Tone = 'success' | 'neutral' | 'warning' | 'danger';

  const getStatus = (user: User): { label: string; color: Tone; title?: string } => {
    // Whether they have answered comes before anything about the account, because an
    // invitation to somebody who already has one would otherwise read as "Active" here
    // while they have not in fact joined.
    if (user.status === 'rejected') {
      return { label: 'Declined', color: 'danger', title: 'They declined this invitation' };
    }

    if (user.isPendingInvite || user.status === 'pending') {
      const expiresAt = user.invitationExpiresAt ? new Date(user.invitationExpiresAt) : null;
      const invited = user.invitedAt
        ? `Invited ${new Date(user.invitedAt).toLocaleDateString()}`
        : 'Invited';

      // A link that has lapsed is not "pending" in any useful sense — nobody can act on
      // it any more, and the only way forward is to send a new one.
      if (expiresAt && expiresAt.getTime() < Date.now()) {
        return {
          label: 'Invite expired',
          color: 'danger',
          title: `${invited} — the link expired ${expiresAt.toLocaleDateString()}. Re-send to issue a new one.`,
        };
      }

      const remaining = expiresAt ? timeUntil(expiresAt) : null;

      return {
        label: remaining ? `Pending · ${remaining} left` : 'Pending',
        color: 'warning',
        title: expiresAt
          ? `${invited} — the link expires ${expiresAt.toLocaleString()}`
          : `${invited} — waiting for them to accept`,
      };
    }

    if (!user.isActive) return { label: 'Inactive', color: 'neutral' };
    if (user.mustChangePassword) {
      const expiresAt = user.invitationExpiresAt ? new Date(user.invitationExpiresAt) : null;
      if (expiresAt && expiresAt < new Date()) {
        return { label: 'Invite expired', color: 'danger', title: `Expired ${expiresAt.toLocaleDateString()}` };
      }
      return {
        label: 'Invited',
        color: 'warning',
        title: expiresAt ? `Invitation expires ${expiresAt.toLocaleDateString()}` : undefined,
      };
    }
    return { label: 'Active', color: 'success' };
  };

  const handleResendInvitation = async (user: User) => {
    if (resending) return;

    try {
      setResending(true);

      // An unanswered invitation usually has no account behind it, so it is
      // re-sent by its membership id. Addressing it by user id is what made this
      // answer "User not found".
      const response = user.isPendingInvite
        ? await api.resendPendingInvitation(user.membershipId || user.id)
        : await api.resendInvitation(user.id);
      setError(null);
      setSuccess(response.data?.message || `Invitation re-sent to ${user.email}`);
      await loadUsers();
      setTimeout(() => setSuccess(null), 3000);
    } catch (err: any) {
      setSuccess(null);
      setError(err.response?.data?.message || 'Failed to re-send the invitation');
    } finally {
      setResending(false);
    }
  };

  const getRoleTone = (role: string): Tone | 'info' => {
    switch (role.toLowerCase()) {
      case 'admin':
        return 'danger';
      case 'manager':
        return 'warning';
      case 'editor':
        return 'info';
      default:
        return 'neutral';
    }
  };

  return (
    <>
      <div className="w-full">
        <div className="mb-8 flex items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-[22px] font-semibold tracking-[-0.01em] text-text">Users &amp; Permissions</h1>
              <HelpButton topic="team-roles" />
            </div>
            <p className="text-sm text-text-muted">
              Manage users and their roles within your organization
            </p>
          </div>
          <Button
            variant="primary"
            icon={<PersonAddIcon fontSize="small" />}
            onClick={() => handleOpenDialog()}
          >
            Invite User
          </Button>
        </div>

        {error && (
          <Alert tone="danger" className="mb-6" onClose={() => setError(null)}>
            {error}
          </Alert>
        )}

        {success && (
          <Alert tone="success" className="mb-6" onClose={() => setSuccess(null)}>
            {success}
          </Alert>
        )}

        <Card>
          <CardBody>
            <h2 className="mb-6 text-lg font-semibold text-text">Team Members</h2>

            {loading ? (
              <div className="flex justify-center py-8">
                <Loading />
              </div>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-border">
                <Table>
                  <THead>
                    <TR>
                      <TH>User</TH>
                      <TH>Email</TH>
                      <TH>Role</TH>
                      <TH>Status</TH>
                      <TH>Joined</TH>
                      <TH className="text-right">Actions</TH>
                    </TR>
                  </THead>
                  <TBody>
                    {users.length === 0 ? (
                      <TR>
                        <TD colSpan={6} className="py-8 text-center text-text-muted">
                          No users found. Invite team members to get started.
                        </TD>
                      </TR>
                    ) : (
                      users.map((user) => {
                        const status = getStatus(user);

                        return (
                          <TR key={user.id}>
                            <TD>
                              <span className="flex items-center gap-3">
                                <Avatar
                                  name={
                                    user.isPendingInvite
                                      ? user.email
                                      : `${user.firstName ?? ''} ${user.lastName ?? ''}`
                                  }
                                />
                                {/* Nobody has typed a name yet: the invitee gives their
                                    own when they accept, so the address is who they are
                                    until then. */}
                                <span
                                  className={`font-semibold ${
                                    user.isPendingInvite ? 'text-text-muted' : 'text-text'
                                  }`}
                                >
                                  {user.isPendingInvite
                                    ? 'Invitation sent'
                                    : `${user.firstName} ${user.lastName}`}
                                </span>
                              </span>
                            </TD>
                            <TD>{user.email}</TD>
                            <TD>
                              <Badge tone={getRoleTone(user.role)}>
                                {user.roleName || user.role}
                              </Badge>
                            </TD>
                            <TD>
                              <span title={status.title}>
                                <Badge tone={status.color}>{status.label}</Badge>
                              </span>
                            </TD>
                            <TD className="text-text-muted">
                              {user.isPendingInvite || !user.joinedAt
                                ? '—'
                                : new Date(user.joinedAt).toLocaleDateString()}
                            </TD>
                            <TD className="text-right">
                              <Dropdown
                                trigger={({ toggle }) => (
                                  <IconButton
                                    label={`Actions for ${user.email}`}
                                    onClick={() => {
                                      setSelectedUser(user);
                                      toggle();
                                    }}
                                  >
                                    <MoreVertIcon fontSize="small" />
                                  </IconButton>
                                )}
                              >
                                {(close) => (
                                  <>
                                    {/* Both of these act on an account. An invitation
                                        that has not been answered has none yet — there
                                        is nobody to edit or to make an exception for —
                                        so they are withheld until it is accepted. */}
                                    {!user.isPendingInvite && (
                                      <Tooltip
                                        title={
                                          isProtectedAdmin(user)
                                            ? 'Admins can’t edit other admins. Contact Soocify support to change an admin.'
                                            : ''
                                        }
                                      >
                                        <MenuItem
                                          icon={<EditIcon fontSize="small" />}
                                          disabled={isProtectedAdmin(user)}
                                          onClick={() => {
                                            close();
                                            handleOpenDialog(user);
                                          }}
                                        >
                                          Edit
                                        </MenuItem>
                                      </Tooltip>
                                    )}
                                    {/* Sidebar access used to be set per person here.
                                        The menu is derived from the role's permissions
                                        now, so there is one place to change it. */}
                                    {!user.isPendingInvite && (
                                      <Tooltip
                                        title={
                                          user.id === currentUser?.id
                                            ? 'You can’t change your own permissions. Ask another admin.'
                                            : isProtectedAdmin(user)
                                              ? 'Admins can’t change other admins’ permissions. Contact Soocify support.'
                                              : ''
                                        }
                                      >
                                        <MenuItem
                                          icon={<VpnKeyIcon fontSize="small" />}
                                          disabled={user.id === currentUser?.id || isProtectedAdmin(user)}
                                          onClick={() => {
                                            close();
                                            setOpenPermissionsDialog(true);
                                          }}
                                        >
                                          Manage Permissions
                                        </MenuItem>
                                      </Tooltip>
                                    )}
                                    {(user.isPendingInvite || user.mustChangePassword) && (
                                      <MenuItem
                                        icon={<SendIcon fontSize="small" />}
                                        onClick={() => {
                                          close();
                                          handleResendInvitation(user);
                                        }}
                                      >
                                        Re-send Invitation
                                      </MenuItem>
                                    )}
                                    {/* Removing yourself is refused by the API, so
                                        offering it only produces a 403. Shown as
                                        disabled rather than hidden, so it is clear the
                                        action exists and why it is unavailable here. */}
                                    <Tooltip
                                      title={
                                        user.id === currentUser?.id
                                          ? 'You cannot remove yourself from the organization'
                                          : ''
                                      }
                                    >
                                      <MenuItem
                                        icon={<DeleteIcon fontSize="small" />}
                                        disabled={user.id === currentUser?.id}
                                        onClick={() => {
                                          close();
                                          handleRemoveUser(user);
                                        }}
                                      >
                                        {user.isPendingInvite
                                          ? 'Cancel invitation'
                                          : 'Remove from Organization'}
                                      </MenuItem>
                                    </Tooltip>
                                  </>
                                )}
                              </Dropdown>
                            </TD>
                          </TR>
                        );
                      })
                    )}
                  </TBody>
                </Table>
              </div>
            )}
          </CardBody>
        </Card>

        <Modal
          open={openDialog}
          onClose={handleCloseDialog}
          size="md"
          title={editingUser ? 'Edit User' : 'Add a team member'}
          footer={
            <>
              <Button onClick={handleCloseDialog} disabled={submitting}>
                Cancel
              </Button>
              <Button
                variant="primary"
                onClick={handleSubmit}
                loading={submitting}
                disabled={
                  editingUser
                    ? !formData.firstName || !formData.lastName
                    : !formData.email || !formData.role
                }
              >
                {editingUser
                  ? submitting
                    ? 'Saving…'
                    : 'Update'
                  : submitting
                    ? 'Sending…'
                    : 'Send invitation'}
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-4">
            <Input
              label="Email"
              type="email"
              value={formData.email}
              onChange={(e) => setFormData({ ...formData, email: e.target.value })}
              required
              disabled={!!editingUser}
            />

            {/* Only when editing somebody who already exists. Asking an inviter to
                type a stranger's name means guessing it, and the invitee overwrites
                it with their own the moment they accept. */}
            {editingUser && (
              <div className="flex gap-4">
                <Input
                  fieldClassName="flex-1"
                  label="First Name"
                  value={formData.firstName}
                  onChange={(e) => setFormData({ ...formData, firstName: e.target.value })}
                  required
                />
                <Input
                  fieldClassName="flex-1"
                  label="Last Name"
                  value={formData.lastName}
                  onChange={(e) => setFormData({ ...formData, lastName: e.target.value })}
                  required
                />
              </div>
            )}

            <Select
              label="Role"
              required
              value={formData.role}
              onChange={(e) => setFormData({ ...formData, role: e.target.value })}
              disabled={!!editingUser && editingUser.id === currentUser?.id}
              hint={
                editingUser && editingUser.id === currentUser?.id
                  ? 'You can’t change your own role. Ask another admin.'
                  : roles.find((r) => r.id === formData.role)?.description
              }
            >
              <option value="">Choose a role…</option>
              {assignableRoles.map((role) => (
                <option key={role.id} value={role.id}>
                  {role.name}
                </option>
              ))}
            </Select>

            {/* What the chosen role actually grants, so the dropdown is not a guess. */}
            <RolePermissionSummary roleId={formData.role} />

            {!editingUser && (
              <Alert tone="info">
                <span className="block">
                  We email an invitation they can accept or decline. Nothing is shared
                  with your organization until they accept.
                </span>
                <span className="mt-1 block">
                  If they already have a Soocify account they keep their existing login.
                  If not, they choose their own name and password when accepting.
                </span>
              </Alert>
            )}
          </div>
        </Modal>

        <UserPermissionsDialog
          open={openPermissionsDialog}
          onClose={() => {
            setOpenPermissionsDialog(false);
            setSelectedUser(null);
          }}
          user={selectedUser}
        />
      </div>
    </>
  );
}
