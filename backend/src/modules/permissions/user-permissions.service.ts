import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Repository } from 'typeorm';
import { AccountType, UserRole } from '../../common/enums';
import { Organization } from '../organizations/entities/organization.entity';
import { OrganizationMember, MembershipStatus } from '../organizations/entities/organization-member.entity';
import { Role } from './entities/role.entity';
import { Permission } from './entities/permission.entity';
import { RolePermission } from './entities/role-permission.entity';
import { UserPermission } from './entities/user-permission.entity';
import { User } from '../users/entities/user.entity';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { getErrorMessage } from '../../common/utils';

/** What a single permission means for one person, and where that answer came from. */
export interface EffectivePermission {
  id: string;
  resource: string;
  action: string;
  name: string;
  description: string | null;
  category: string;
  /** Whether the role they hold carries this. */
  fromRole: boolean;
  /** The exception on top, if one has been made. */
  override: 'granted' | 'revoked' | null;
  /** What actually happens when they try. */
  allowed: boolean;
}

/**
 * Permissions as they apply to one person, rather than to a role.
 *
 * Roles answer for everybody who holds them. This answers for one member: the role's
 * grants, plus the exceptions an owner has made for them specifically. Two people can
 * hold the same role and still differ, without a near-duplicate role per exception.
 *
 * Only the differences are stored. A permission with no exception follows the role, so
 * editing a role still moves everyone who has not been singled out — which is what makes
 * roles worth having.
 */
@Injectable()
export class UserPermissionsService {
  private readonly logger = new Logger(UserPermissionsService.name);

  constructor(
    @InjectRepository(UserPermission)
    private readonly overrideRepository: Repository<UserPermission>,
    @InjectRepository(Permission)
    private readonly permissionRepository: Repository<Permission>,
    @InjectRepository(RolePermission)
    private readonly rolePermissionRepository: Repository<RolePermission>,
    @InjectRepository(Role)
    private readonly roleRepository: Repository<Role>,
    @InjectRepository(OrganizationMember)
    private readonly memberRepository: Repository<OrganizationMember>,
    @InjectRepository(Organization)
    private readonly organizationRepository: Repository<Organization>,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    private readonly realtimeGateway: RealtimeGateway,
  ) {}

  /**
   * Tell one person's open sessions to refetch what they may do.
   *
   * Only them: an exception is about this member, so signalling the organization would
   * make everybody else refetch for a change that does not touch them.
   */
  private announce(userId: string): void {
    try {
      this.realtimeGateway.emitPermissionsUpdated({ userId });
    } catch (error) {
      // Saved either way; a socket that is down must not fail the write.
      this.logger.warn(`Could not announce an access change: ${getErrorMessage(error)}`);
    }
  }

  /**
   * The exceptions recorded for someone, keyed by permission.
   *
   * Deliberately small and cheap: this is read on the request path, and there are only
   * ever a handful of rows per member because it stores differences, not a whole set.
   */
  async overridesFor(userId: string, organizationId: string): Promise<Map<string, boolean>> {
    const rows = await this.overrideRepository.find({
      where: { userId, organizationId },
      select: { permissionId: true, isGranted: true },
    });

    return new Map(rows.map(row => [row.permissionId, row.isGranted]));
  }

  /**
   * Whether one permission is open to someone, given what their role already answered.
   *
   * The role's answer is passed in rather than recomputed so the caller keeps one
   * source for it, and so a member with no exceptions costs a single indexed lookup.
   */
  async decide(
    userId: string | undefined,
    organizationId: string | undefined,
    permissionId: string,
    roleAnswer: boolean,
  ): Promise<boolean> {
    if (!userId || !organizationId) return roleAnswer;

    const override = await this.overrideRepository.findOne({
      where: { userId, organizationId, permissionId },
      select: { isGranted: true },
    });

    return override ? override.isGranted : roleAnswer;
  }

  /**
   * Everything needed to show and edit one member's access.
   *
   * Returns the whole catalogue their organization has — not only what they hold — so
   * the dialog can show what is available to give as well as what is already given, and
   * can say for each line whether it comes from the role or from an exception.
   */
  async accessFor(
    userId: string,
    organizationId: string,
  ): Promise<{
    user: { id: string; firstName: string; lastName: string; email: string };
    role: { id: string | null; name: string; description: string | null } | null;
    accountType: AccountType;
    permissions: EffectivePermission[];
    counts: { fromRole: number; granted: number; revoked: number; allowed: number; total: number };
  }> {
    const [user, membership, organization] = await Promise.all([
      this.userRepository.findOne({ where: { id: userId } }),
      this.memberRepository.findOne({
        where: { userId, organizationId, status: MembershipStatus.ACCEPTED },
      }),
      this.organizationRepository.findOne({ where: { id: organizationId } }),
    ]);

    if (!user) throw new NotFoundException('That user no longer exists');
    if (!membership) throw new NotFoundException('That user is not a member of this organization');

    const accountType = (organization?.accountType as AccountType) ?? AccountType.COMPANY;

    // Only what this kind of organization actually has. A company has no Clients page
    // and no platform Admin, and offering those would let an owner tick access that
    // nothing ever reads — which reads as access given.
    const catalogue = (
      await this.permissionRepository.find({
        where: { isActive: true },
        order: { category: 'ASC', resource: 'ASC', action: 'ASC' },
      })
    ).filter(
      permission =>
        !permission.appliesToAccountTypes?.length ||
        permission.appliesToAccountTypes.includes(accountType),
    );

    const [fromRole, overrides, role] = await Promise.all([
      this.roleGrants(membership, organizationId),
      this.overridesFor(userId, organizationId),
      membership.roleId
        ? this.roleRepository.findOne({ where: { id: membership.roleId } })
        : Promise.resolve(null),
    ]);

    const permissions: EffectivePermission[] = catalogue.map(permission => {
      const inherited = fromRole.has(permission.id);
      const exception = overrides.get(permission.id);

      return {
        id: permission.id,
        resource: permission.resource,
        action: permission.action,
        name: permission.name,
        description: permission.description ?? null,
        category: permission.category,
        fromRole: inherited,
        override:
          exception === undefined ? null : exception ? 'granted' : 'revoked',
        allowed: exception === undefined ? inherited : exception,
      };
    });

    return {
      user: {
        id: user.id,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
      },
      role: role
        ? { id: role.id, name: role.name, description: role.description ?? null }
        : { id: null, name: String(membership.role).replace(/_/g, ' '), description: null },
      accountType,
      counts: {
        total: permissions.length,
        fromRole: permissions.filter(p => p.fromRole).length,
        granted: permissions.filter(p => p.override === 'granted').length,
        revoked: permissions.filter(p => p.override === 'revoked').length,
        allowed: permissions.filter(p => p.allowed).length,
      },
      permissions,
    };
  }

  /**
   * Record the exceptions for one member.
   *
   * Given the complete set of permissions that should be open to them, works out which
   * of those differ from their role and stores only those. Anything matching the role is
   * deleted rather than stored as agreement: an exception that says the same thing as the
   * role is invisible until the role changes, and then silently overrules it.
   *
   * The role itself is never touched. Everybody else holding it is unaffected — that is
   * the whole reason for editing a person rather than a role.
   */
  /**
   * Who may change a member's own permissions. The same rules as changing a role:
   * not your own (removing your access locks you out of the page that puts it back,
   * and resetting it undoes a restriction someone else set), and admins are equals —
   * only a super admin can change an admin's.
   */
  async assertCanEditAccess(
    actor: { id: string; role: UserRole },
    userId: string,
    organizationId: string,
  ): Promise<void> {
    if (userId === actor.id) {
      throw new ForbiddenException('You cannot change your own permissions. Ask another administrator.');
    }

    const membership = await this.memberRepository.findOne({ where: { userId, organizationId } });
    const isAdmin = membership?.role === UserRole.ADMIN || membership?.role === UserRole.SUPER_ADMIN;
    if (isAdmin && actor.role !== UserRole.SUPER_ADMIN) {
      throw new ForbiddenException('Only super admins can change an administrator’s permissions');
    }
  }

  async setAccess(
    userId: string,
    organizationId: string,
    allowedPermissionIds: string[],
    actorId: string,
    actorRole?: UserRole,
  ): Promise<{ granted: number; revoked: number; followingRole: number }> {
    const membership = await this.memberRepository.findOne({
      where: { userId, organizationId, status: MembershipStatus.ACCEPTED },
    });

    if (!membership) {
      throw new NotFoundException('That user is not a member of this organization');
    }

    const organization = await this.organizationRepository.findOne({
      where: { id: organizationId },
    });
    const accountType = (organization?.accountType as AccountType) ?? AccountType.COMPANY;

    const catalogue = (
      await this.permissionRepository.find({ where: { isActive: true } })
    ).filter(
      permission =>
        !permission.appliesToAccountTypes?.length ||
        permission.appliesToAccountTypes.includes(accountType),
    );

    const known = new Set(catalogue.map(permission => permission.id));
    const unknown = allowedPermissionIds.filter(id => !known.has(id));

    if (unknown.length) {
      // Almost always a stale dialog naming a permission this account type does not
      // have. Saying so beats storing rows nothing will ever read.
      throw new BadRequestException(
        `${unknown.length} of those permissions do not apply to this organization`,
      );
    }

    const shouldAllow = new Set(allowedPermissionIds);
    const fromRole = await this.roleGrants(membership, organizationId);

    // Nobody hands out access they do not hold themselves. Administrators hold every
    // permission in their organization, so the check is for everyone else with
    // users:manage. Access the member already has is not a grant, so a full picture
    // sent back unchanged still saves.
    if (actorRole && actorRole !== UserRole.ADMIN && actorRole !== UserRole.SUPER_ADMIN) {
      const current = await this.overridesFor(userId, organizationId);
      const actorAccess = await this.accessFor(actorId, organizationId);
      const actorHolds = new Set(actorAccess.permissions.filter(p => p.allowed).map(p => p.id));
      const escalations = allowedPermissionIds.filter(id => {
        const already = current.has(id) ? current.get(id) : fromRole.has(id);
        return !already && !actorHolds.has(id);
      });
      if (escalations.length) {
        throw new ForbiddenException(
          `You cannot give ${escalations.length === 1 ? 'a permission' : `${escalations.length} permissions`} you do not hold yourself`,
        );
      }
    }

    const exceptions = catalogue
      .filter(permission => shouldAllow.has(permission.id) !== fromRole.has(permission.id))
      .map(permission => ({
        permissionId: permission.id,
        isGranted: shouldAllow.has(permission.id),
      }));

    await this.overrideRepository.manager.transaction(async manager => {
      // Replace wholesale: the caller sent a complete picture, and anything not in it
      // has gone back to following the role.
      await manager.delete(UserPermission, { userId, organizationId });

      if (exceptions.length) {
        await manager.insert(
          UserPermission,
          exceptions.map(exception => ({
            userId,
            organizationId,
            permissionId: exception.permissionId,
            isGranted: exception.isGranted,
            grantedByUserId: actorId,
          })),
        );
      }
    });

    const granted = exceptions.filter(exception => exception.isGranted).length;

    this.logger.log(
      `${actorId} set access for ${userId} in ${organizationId}: ${granted} added, ${exceptions.length - granted} removed`,
    );

    this.announce(userId);

    return {
      granted,
      revoked: exceptions.length - granted,
      followingRole: catalogue.length - exceptions.length,
    };
  }

  /** Drop every exception, putting someone back on their role exactly. */
  async resetToRole(userId: string, organizationId: string): Promise<{ removed: number }> {
    const { affected } = await this.overrideRepository.delete({ userId, organizationId });

    if (affected) this.announce(userId);

    return { removed: affected ?? 0 };
  }

  /**
   * The permissions a membership's role carries.
   *
   * Prefers the organization's own role row, which is what an owner edits. The
   * enum-keyed rows are consulted only for a membership predating roles, and only when
   * the role row carries no grants at all — a role that has been configured is the
   * complete answer, and falling through to the defaults would restore grants the
   * organization had deliberately removed.
   */
  private async roleGrants(
    membership: OrganizationMember,
    organizationId: string,
  ): Promise<Set<string>> {
    if (membership.roleId) {
      const byRole = await this.rolePermissionRepository.find({
        where: { roleId: membership.roleId, isGranted: true },
        select: { permissionId: true },
      });

      if (byRole.length) {
        return new Set(byRole.map(grant => grant.permissionId));
      }

      const configured = await this.rolePermissionRepository.count({
        where: { roleId: membership.roleId },
      });

      if (configured > 0) return new Set();
    }

    const scoped = await this.rolePermissionRepository.find({
      where: { role: membership.role, organizationId, isGranted: true },
      select: { permissionId: true },
    });

    if (scoped.length) {
      return new Set(scoped.map(grant => grant.permissionId));
    }

    const defaults = await this.rolePermissionRepository.find({
      where: { role: membership.role, organizationId: IsNull(), isGranted: true },
      select: { permissionId: true },
    });

    return new Set(defaults.map(grant => grant.permissionId));
  }

  /** Permissions by id, for callers that only hold ids. */
  async byIds(ids: string[]): Promise<Permission[]> {
    if (!ids.length) return [];
    return this.permissionRepository.find({ where: { id: In(ids) } });
  }
}
