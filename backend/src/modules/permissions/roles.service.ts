import { ADVOCATE_ROLE_GRANTS, ADVOCATE_ROLE_SLUG } from './advocate-role';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ModuleRef } from '@nestjs/core';
import { SubscriptionLimitsService } from '../subscriptions/subscription-limits.service';
import { EntityManager, In, IsNull, Repository } from 'typeorm';
import { UserRole, AccountType } from '../../common/enums';
import { User } from '../users/entities/user.entity';
import { OrganizationMember } from '../organizations/entities/organization-member.entity';
import { OrganizationMembersService } from '../organizations/organization-members.service';
import { Permission } from './entities/permission.entity';
import { Role } from './entities/role.entity';
import { RolePermission } from './entities/role-permission.entity';
import { SidebarItem } from './entities/sidebar-item.entity';
import { assertCanGrantRole } from '../../common/authorization/role-rank';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { getErrorMessage } from '../../common/utils';

/**
 * Roles owned by an organization: creating them, granting them, assigning them.
 *
 * Every organization gets its own copy of the system roles, so editing "Manager" changes
 * that customer's Manager alone. Custom roles sit alongside them and are what this exists
 * for — the enum could never express "our editors, who may also see billing".
 */
@Injectable()
export class RolesService {
  private readonly logger = new Logger(RolesService.name);

  constructor(
    @InjectRepository(Role)
    private readonly roleRepository: Repository<Role>,
    @InjectRepository(RolePermission)
    private readonly rolePermissionRepository: Repository<RolePermission>,
    @InjectRepository(Permission)
    private readonly permissionRepository: Repository<Permission>,
    @InjectRepository(SidebarItem)
    private readonly sidebarRepository: Repository<SidebarItem>,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    @InjectRepository(OrganizationMember)
    private readonly memberRepository: Repository<OrganizationMember>,
    private readonly membersService: OrganizationMembersService,
    private readonly realtimeGateway: RealtimeGateway,
    // Looked up lazily: importing the subscriptions module here would close a cycle.
    private readonly moduleRef: ModuleRef,
  ) {}

  /**
   * Tell everyone affected to refetch what they may do.
   *
   * Without this the client has no way to learn that a role changed, which is why it
   * used to refetch its permissions on every page mount. Editing a role moves everybody
   * holding it, so the whole organization is signalled and each client re-reads its own.
   */
  private announce(organizationId: string): void {
    try {
      this.realtimeGateway.emitPermissionsUpdated({ organizationId });
    } catch (error) {
      // The change is saved either way. A socket that is down must not fail the write —
      // the client still picks the change up on its next natural refetch.
      this.logger.warn(`Could not announce a permissions change: ${getErrorMessage(error)}`);
    }
  }

  /**
   * Copy the system templates into a new organization.
   *
   * Called when an organization is created. Idempotent, so it can also repair an
   * organization that predates roles without duplicating anything.
   */
  async seedForOrganization(organizationId: string, accountType?: string): Promise<Role[]> {
    const all = await this.roleRepository.find({
      where: { organizationId: IsNull() },
      order: { sortOrder: 'ASC' },
    });

    // A template scoped to account types is skipped for everyone else.
    const templates = all.filter(
      template =>
        !template.appliesToAccountTypes?.length ||
        !accountType ||
        template.appliesToAccountTypes.includes(accountType),
    );

    const existing = await this.roleRepository.find({ where: { organizationId } });
    const have = new Set(existing.map(role => role.slug));

    // Templates carry every permission, because they are copied into all account types.
    // A company copy must not come away holding Clients or the platform's Admin grants.
    const grantable = new Set(
      (await this.permissionRepository.find({ where: { isActive: true } }))
        .filter(permission =>
          this.isOfferedToAccountType(
            permission.appliesToAccountTypes,
            accountType as AccountType | undefined,
          ),
        )
        .map(permission => permission.id),
    );

    const created: Role[] = [];

    for (const template of templates) {
      if (have.has(template.slug)) continue;

      const role = await this.roleRepository.save(
        this.roleRepository.create({
          organizationId,
          name: template.name,
          slug: template.slug,
          description: template.description,
          baseRole: template.baseRole,
          isSystem: true,
          isDefault: template.isDefault,
          sortOrder: template.sortOrder,
          appliesToAccountTypes: template.appliesToAccountTypes,
        }),
      );

      // The defaults for a fresh role come from the enum-keyed grants, which are what the
      // system roles have always meant. Advocate is the exception: it stands in for Viewer
      // only for the coarse guards, and must not inherit everything a Viewer can see.
      const defaults =
        template.slug === ADVOCATE_ROLE_SLUG
          ? (await this.permissionRepository.find({ where: { isActive: true } }))
              .filter(p => ADVOCATE_ROLE_GRANTS.includes(`${p.resource}:${p.action}`))
              .map(p => ({ permissionId: p.id }))
          : await this.rolePermissionRepository.find({
              where: { role: template.baseRole, organizationId: IsNull(), isGranted: true },
            });

      const applicable = defaults.filter(grant => grantable.has(grant.permissionId));

      if (applicable.length) {
        await this.rolePermissionRepository.save(
          applicable.map(grant =>
            this.rolePermissionRepository.create({
              roleId: role.id,
              role: template.baseRole,
              permissionId: grant.permissionId,
              organizationId,
              isGranted: true,
            }),
          ),
        );
      }

      created.push(role);
    }

    if (created.length) {
      this.logger.log(`Seeded ${created.length} roles for organization ${organizationId}`);
    }

    return created;
  }

  /** Every role this organization can assign, with how many people hold each. */
  async list(organizationId: string) {
    const roles = await this.roleRepository.find({
      where: { organizationId },
      order: { sortOrder: 'ASC', name: 'ASC' },
    });

    // Counted from memberships, which is where a person's role in an organization lives.
    // The user row no longer carries one: an account can be in several organizations
    // with a different role in each.
    const counts = await this.memberRepository
      .createQueryBuilder('member')
      .select('member.role_id', 'roleId')
      .addSelect('COUNT(*)', 'count')
      .where('member.organization_id = :organizationId', { organizationId })
      .andWhere('member.role_id IS NOT NULL')
      .andWhere('member.is_active = true')
      .andWhere("member.status = 'accepted'")
      .groupBy('member.role_id')
      .getRawMany();

    const byRole = new Map(counts.map(row => [row.roleId, Number(row.count)]));

    return roles.map(role => ({ ...role, memberCount: byRole.get(role.id) ?? 0 }));
  }

  async get(id: string, organizationId: string) {
    const role = await this.roleRepository.findOne({ where: { id, organizationId } });

    if (!role) {
      throw new NotFoundException('Role not found');
    }

    const grants = await this.rolePermissionRepository.find({
      where: { roleId: role.id, isGranted: true },
    });


    return {
      ...role,
      permissionIds: grants.map(grant => grant.permissionId),
    };
  }

  /**
   * Create a role for this organization.
   *
   * `baseRole` decides what the role can reach through the coarse `@Roles()` checks, and
   * is capped at the creator's own level: without that, any admin could mint a role based
   * on super_admin and assign it to themselves.
   */
  async create(
    organizationId: string,
    actor: { role: UserRole },
    input: {
      name: string;
      description?: string;
      baseRole?: UserRole;
      permissionIds?: string[];
    },
  ) {
    const name = (input.name || '').trim();

    if (!name) {
      throw new BadRequestException('A role needs a name');
    }

    const slug = await this.uniqueSlug(organizationId, name);
    const accountType = await this.accountTypeOf(organizationId);
    const baseRole = this.capBaseRole(input.baseRole ?? UserRole.VIEWER, actor.role, accountType);

    // One transaction for the role and its grants. Saving the role first and then
    // failing on the permissions leaves a role that grants nothing and cannot be
    // recreated under its own name — which is exactly what happened before this.
    const role = await this.roleRepository.manager.transaction(async manager => {
      const created = await manager.save(
        manager.create(Role, {
          organizationId,
          name,
          slug,
          description: input.description ?? null,
          baseRole,
          isSystem: false,
          isDefault: false,
          sortOrder: 100,
        }),
      );

      await this.setPermissions(created, input.permissionIds ?? [], organizationId, manager);
      this.announce(organizationId);

      return created;
    });

    return this.get(role.id, organizationId);
  }

  async update(
    id: string,
    organizationId: string,
    actor: { role: UserRole },
    input: {
      name?: string;
      description?: string;
      baseRole?: UserRole;
      permissionIds?: string[];
      isDefault?: boolean;
    },
  ) {
    const role = await this.roleRepository.findOne({ where: { id, organizationId } });

    if (!role) {
      throw new NotFoundException('Role not found');
    }

    if (input.name !== undefined) role.name = input.name.trim() || role.name;
    if (input.description !== undefined) role.description = input.description;

    if (input.baseRole !== undefined) {
      // Seeded roles keep their base: "Administrator" that no longer passes admin checks
      // would break the guards silently rather than visibly.
      if (role.isSystem && input.baseRole !== role.baseRole) {
        throw new BadRequestException(
          `${role.name} is a built-in role, so what it is based on cannot change. Create a custom role instead.`,
        );
      }

      role.baseRole = this.capBaseRole(
        input.baseRole,
        actor.role,
        await this.accountTypeOf(organizationId),
      );
    }

    if (input.isDefault === true) {
      // One default per organization, or new members get whichever row is found first.
      await this.roleRepository.update({ organizationId }, { isDefault: false });
      role.isDefault = true;
    }

    await this.roleRepository.save(role);

    if (input.permissionIds) await this.setPermissions(role, input.permissionIds, organizationId);

    this.announce(organizationId);

    return this.get(role.id, organizationId);
  }

  /**
   * Delete a custom role, moving anyone holding it to a replacement.
   *
   * Built-in roles are kept: they are what the seeded grants and the guards are written
   * against, and an organization that deleted "Administrator" would have no way back.
   */
  async remove(id: string, organizationId: string, replacementRoleId?: string) {
    const role = await this.roleRepository.findOne({ where: { id, organizationId } });

    if (!role) {
      throw new NotFoundException('Role not found');
    }

    if (role.isSystem) {
      throw new BadRequestException(
        `${role.name} is a built-in role and cannot be deleted. You can rename it or change its permissions.`,
      );
    }

    // Who holds a role is recorded on the membership; users has no role_id column.
    const holders = await this.memberRepository.count({ where: { roleId: role.id, organizationId } });

    if (holders > 0) {
      if (!replacementRoleId) {
        throw new BadRequestException(
          `${holders} ${holders === 1 ? 'person holds' : 'people hold'} this role. ` +
            `Choose a role to move them to first.`,
        );
      }

      const replacement = await this.roleRepository.findOne({
        where: { id: replacementRoleId, organizationId },
      });

      if (!replacement) {
        throw new NotFoundException('Replacement role not found');
      }

      await this.memberRepository.update(
        { roleId: role.id, organizationId },
        { roleId: replacement.id, role: replacement.baseRole as UserRole },
      );
    }

    await this.roleRepository.remove(role);
    this.announce(organizationId);

    return { message: `${role.name} deleted`, movedUsers: holders };
  }

  /**
   * Assign a role to a member.
   *
   * The enum column is written at the same time, because the coarse guards and 134 other
   * places still read it. Letting the two drift is how someone ends up holding a role
   * whose name says one thing and whose access says another.
   */
  async assignToUser(
    userId: string,
    roleId: string,
    organizationId: string,
    actor: { role: UserRole; id: string },
  ) {
    const role = await this.roleRepository.findOne({ where: { id: roleId, organizationId } });

    if (!role) {
      throw new NotFoundException('Role not found');
    }

    // Membership, not the user's home organization, decides who is on this team —
    // one account can work in several organizations with a different role in each.
    const membership = await this.membersService.findMembership(userId, organizationId);

    if (!membership) {
      throw new NotFoundException('User not found in this organization');
    }

    const user = await this.userRepository.findOne({ where: { id: userId } });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    // Same rule as editing a user: your own role is for someone else to change.
    if (userId === actor.id) {
      throw new ForbiddenException('You cannot change your own role');
    }

    // An organization with no administrator cannot invite, bill or recover itself —
    // the same guard as removing a member.
    const isAdmin = (value: UserRole) => value === UserRole.ADMIN || value === UserRole.SUPER_ADMIN;

    // Admins are equals: only the platform can change one, the same rule as editing a
    // user. Read from the membership, because that is their role in this workspace.
    if (isAdmin(membership.role) && actor.role !== UserRole.SUPER_ADMIN) {
      throw new ForbiddenException('Only super admins can change an administrator’s role');
    }

    if (
      isAdmin(membership.role) &&
      !isAdmin(role.baseRole) &&
      (await this.membersService.countAdmins(organizationId)) <= 1
    ) {
      throw new ForbiddenException(
        `${user.email} is the only administrator of this organization. ` +
          `Give someone else an administrator role first, or nobody will be able to manage it.`,
      );
    }

    // Nobody hands out more than they hold.
    this.capBaseRole(role.baseRole, actor.role, await this.accountTypeOf(organizationId));

    // Advocates take no seat, so moving one onto any other role needs a free one. Without
    // this, inviting everyone as an Advocate and promoting them afterwards would get
    // round the plan's limit.
    if (role.slug !== ADVOCATE_ROLE_SLUG && membership.roleId) {
      const current = await this.roleRepository.findOne({ where: { id: membership.roleId } });
      if (current?.slug === ADVOCATE_ROLE_SLUG) {
        await this.moduleRef
          .get(SubscriptionLimitsService, { strict: false })
          .checkUserLimit(organizationId, role.id);
      }
    }

    // The role applies here; it only touches the account itself when this is the
    // organization that account calls home.
    await this.membersService.setRole(userId, organizationId, role.baseRole, role.id);

    if (user.organizationId === organizationId) {
      user.roleId = role.id;
      user.role = role.baseRole;
      await this.userRepository.save(user);
    }

    this.announce(organizationId);

    return { id: user.id, roleId: role.id, roleName: role.name, role: role.baseRole };
  }

  /** Everything that can be granted, for building the editor. */
  /**
   * Everything a role in this organization can be granted.
   *
   * Filtered to the organization's account type: a company has no Clients,
   * Campaigns or Approvals, and Legal Documents belongs to the platform owner —
   * offering them here would let an administrator tick pages their organization
   * does not have, which the sidebar then filters out again anyway.
   *
   * Dividers are excluded for the same reason: they are drawn between sections,
   * not granted.
   */
  async catalogue(accountType?: AccountType) {
    const [permissions, allSidebarItems] = await Promise.all([
      this.permissionRepository.find({ where: { isActive: true }, order: { resource: 'ASC' } }),
      this.sidebarRepository.find({ order: { sortOrder: 'ASC' } }),
    ]);

    const sidebarItems = allSidebarItems.filter(
      (item) =>
        item.isVisible &&
        !item.isDivider &&
        // Section headings caption a group; they are not pages to grant.
        !item.sectionLabel &&
        this.isOfferedToAccountType(item.allowedAccountTypes, accountType),
    );

    return {
      permissions: permissions.filter((permission) =>
        this.isOfferedToAccountType(permission.appliesToAccountTypes, accountType),
      ),
      sidebarItems,
    };
  }

  /**
   * The same rule the sidebar itself is resolved with, applied to permissions too.
   *
   * An empty list means "every account type" rather than "none": that is what rows
   * created before the scope existed carry, and reading it as none would empty the
   * editor rather than widen it.
   */
  private isOfferedToAccountType(scope: string[] | undefined, accountType?: AccountType): boolean {
    if (!accountType) return true;
    if (!scope?.length) return true;
    return scope.includes(accountType);
  }

  /** Replace a role's grants with exactly this set. */
  private async setPermissions(
    role: Role,
    permissionIds: string[],
    organizationId: string,
    manager: EntityManager = this.roleRepository.manager,
  ) {
    await manager.delete(RolePermission, { roleId: role.id });

    if (!permissionIds.length) return;

    const valid = await manager.find(Permission, {
      where: { id: In(permissionIds), isActive: true },
    });

    await manager.save(
      valid.map(permission =>
        manager.create(RolePermission, {
          roleId: role.id,
          role: role.baseRole,
          permissionId: permission.id,
          organizationId,
          isGranted: true,
        }),
      ),
    );
  }


  /**
   * Refuse a base role above the actor's own.
   *
   * Privilege escalation is the obvious attack on user-defined roles: create one based on
   * super_admin, assign it to yourself, and the coarse guards let you through everywhere.
   */
  /** The organization's account type, which decides whether platform roles are offered. */
  private async accountTypeOf(organizationId: string): Promise<string | undefined> {
    const [row] = await this.roleRepository.manager.query(
      `SELECT "account_type" FROM "organizations" WHERE "id" = $1`,
      [organizationId],
    );

    return row?.account_type;
  }

  /**
   * Nobody hands out more than they hold.
   *
   * The rule itself lives in common/authorization so every path that grants a role uses
   * the same one — inviting used to have no such check at all.
   */
  private capBaseRole(
    requested: UserRole,
    actorRole: UserRole,
    accountType?: string,
  ): UserRole {
    return assertCanGrantRole(requested, actorRole, accountType);
  }

  private async uniqueSlug(organizationId: string, name: string): Promise<string> {
    const base =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 80) || 'role';

    let slug = base;
    let suffix = 2;

    while (await this.roleRepository.findOne({ where: { organizationId, slug } })) {
      slug = `${base}_${suffix++}`;
    }

    return slug;
  }
}
