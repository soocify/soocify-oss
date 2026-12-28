import { Injectable, NotFoundException, BadRequestException, OnModuleInit, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, IsNull } from 'typeorm';
import { Permission } from './entities/permission.entity';
import { RolePermission } from './entities/role-permission.entity';
import { UserSidebarAccess } from './entities/user-sidebar-access.entity';
import { SidebarItem } from './entities/sidebar-item.entity';
import { UserPermission } from './entities/user-permission.entity';
import {
  MembershipStatus,
  OrganizationMember,
} from '../organizations/entities/organization-member.entity';
import { UserRole, AccountType } from '@/common/enums';
import { RealtimeGateway } from '../realtime/realtime.gateway';

@Injectable()
export class PermissionsService implements OnModuleInit {
  private readonly logger = new Logger(PermissionsService.name);

  constructor(
    @InjectRepository(Permission)
    private permissionRepository: Repository<Permission>,
    @InjectRepository(RolePermission)
    private rolePermissionRepository: Repository<RolePermission>,
    @InjectRepository(UserSidebarAccess)
    private userSidebarAccessRepository: Repository<UserSidebarAccess>,
    @InjectRepository(SidebarItem)
    private sidebarItemRepository: Repository<SidebarItem>,
    @InjectRepository(UserPermission)
    private userOverrideRepository: Repository<UserPermission>,
    private readonly realtimeGateway: RealtimeGateway,
  ) {}

  async onModuleInit() {
    await this.ensureDefaultsSeeded();
  }

  /**
   * Ensure default permissions and sidebar items are seeded
   */
  private async ensureDefaultsSeeded(): Promise<void> {
    try {
      // Check if permissions exist
      const permissionCount = await this.permissionRepository.count();
      if (permissionCount === 0) {
        this.logger.log('Seeding default permissions...');
        await this.seedDefaultPermissions();
        await this.assignDefaultRolePermissions();
        this.logger.log('Default permissions seeded successfully');
      }

      // Check if sidebar items exist
      const sidebarCount = await this.sidebarItemRepository.count();
      if (sidebarCount === 0) {
        this.logger.log('Seeding default sidebar items...');
        await this.seedDefaultSidebarItems();
        this.logger.log('Default sidebar items seeded successfully');
      }
    } catch (error) {
      this.logger.error('Failed to seed defaults:', error);
    }
  }

  async checkPermission(
    role: UserRole,
    resource: string,
    action: string,
    organizationId?: string,
    roleId?: string | null,
    userId?: string,
  ): Promise<boolean> {
    const permission = await this.permissionRepository.findOne({
      where: { resource, action, isActive: true },
    });

    if (!permission) {
      return false;
    }

    // An exception made for this person specifically outranks their role, in both
    // directions. Checked first because that is what it means: the owner looked at this
    // member and decided something different from everybody else holding the role.
    if (userId && organizationId) {
      const override = await this.userOverrideRepository.findOne({
        where: { userId, organizationId, permissionId: permission.id },
        select: { isGranted: true },
      });

      if (override) return override.isGranted;
    }

    // A role row, where the user has one, is the authority: it is what an organization
    // edits. Checked before the enum-keyed rows so a customer's own grants win over the
    // defaults those rows represent.
    if (roleId) {
      const byRole = await this.rolePermissionRepository.findOne({
        where: { roleId, permissionId: permission.id, isGranted: true },
      });

      if (byRole) return true;

      // A role that has been given any grants at all is the complete answer: not finding
      // this one means it was not granted. Falling through to the enum defaults here is
      // what let a Content Creator read analytics after that grant had been removed from
      // their role — the default said yes, and the customer's own decision was ignored.
      const configured = await this.rolePermissionRepository.count({ where: { roleId } });

      if (configured > 0) return false;
    }

    // First check for organization-specific permission
    let rolePermission = await this.rolePermissionRepository.findOne({
      where: {
        role,
        permissionId: permission.id,
        organizationId: organizationId,
        isGranted: true,
      },
    });

    // If not found and organizationId was provided, fall back to global permissions
    if (!rolePermission && organizationId) {
      rolePermission = await this.rolePermissionRepository.findOne({
        where: {
          role,
          permissionId: permission.id,
          organizationId: IsNull(),
          isGranted: true,
        },
      });
    }

    return !!rolePermission;
  }

  /**
   * Everything one person may do, role and personal exceptions together.
   *
   * `userId` is optional only because older callers ask about a role in the abstract.
   * Pass it wherever the answer is about a person — otherwise an exception made for them
   * is invisible here, and the menu locks a page their owner deliberately opened.
   */
  async getUserPermissions(
    role: UserRole,
    organizationId?: string,
    roleId?: string | null,
    userId?: string,
  ): Promise<Permission[]> {
    // Single optimized query instead of multiple queries
    // Build dynamic where condition to avoid multiple DB hits
    
    let rolePermissions: any[] = [];

    // Priority 1: Custom role for this user (if roleId exists)
    if (roleId) {
      rolePermissions = await this.rolePermissionRepository.find({
        where: { roleId, isGranted: true },
        relations: ['permission'],
      });

      if (rolePermissions.length > 0) {
        return this.applyOverrides(
          rolePermissions.map(rp => rp.permission).filter(p => p && p.isActive),
          userId,
          organizationId,
        );
      }
    }

    // Priority 2: Organization-specific role permissions (single query with OR fallback)
    // Use QueryBuilder for a single query instead of two separate ones
    const qb = this.rolePermissionRepository
      .createQueryBuilder('rp')
      .leftJoinAndSelect('rp.permission', 'permission')
      .where('rp.role = :role', { role })
      .andWhere('rp.isGranted = :isGranted', { isGranted: true })
      .andWhere('permission.isActive = :isActive', { isActive: true })
      .orderBy('rp.id', 'ASC');

    if (organizationId) {
      // Try org-specific first, then global - all in one query
      qb.andWhere('(rp.organizationId = :organizationId OR rp.organizationId IS NULL)', { organizationId });
    } else {
      // No org filter - get global permissions only
      qb.andWhere('rp.organizationId IS NULL');
    }

    rolePermissions = await qb.getMany();

    // Deduplicate if we got both org-specific and global (org-specific takes precedence)
    const permissionMap = new Map();
    for (const rp of rolePermissions) {
      if (rp.permission && !permissionMap.has(rp.permission.id)) {
        permissionMap.set(rp.permission.id, rp.permission);
      }
    }

    return this.applyOverrides(
      Array.from(permissionMap.values()),
      userId,
      organizationId,
    );
  }

  /**
   * Fold one person's exceptions into what their role gave them.
   *
   * Both directions matter: a revoked permission has to disappear from this list, not
   * merely fail at the guard, or the menu keeps offering a page that then refuses them.
   */
  private async applyOverrides(
    fromRole: Permission[],
    userId?: string,
    organizationId?: string,
  ): Promise<Permission[]> {
    if (!userId || !organizationId) return fromRole;

    const overrides = await this.userOverrideRepository.find({
      where: { userId, organizationId },
      relations: ['permission'],
    });

    if (!overrides.length) return fromRole;

    const byId = new Map(fromRole.map(permission => [permission.id, permission]));

    for (const override of overrides) {
      if (override.isGranted) {
        if (override.permission?.isActive) byId.set(override.permissionId, override.permission);
      } else {
        byId.delete(override.permissionId);
      }
    }

    return Array.from(byId.values());
  }

  async getMenuPermissions(role: UserRole, organizationId?: string): Promise<string[]> {
    const permissions = await this.getUserPermissions(role, organizationId);

    const menuItems = new Set<string>();

    permissions.forEach(permission => {
      if (permission.resource === 'dashboard' && permission.action === 'view') {
        menuItems.add('dashboard');
      }
      if (permission.resource === 'posts' && (permission.action === 'view' || permission.action === 'read')) {
        menuItems.add('posts');
      }
      if (permission.resource === 'social_accounts' && (permission.action === 'view' || permission.action === 'read')) {
        menuItems.add('social-accounts');
      }
      if (permission.resource === 'clients' && (permission.action === 'view' || permission.action === 'read')) {
        menuItems.add('clients');
      }
      if (permission.resource === 'analytics' && (permission.action === 'view' || permission.action === 'read')) {
        menuItems.add('analytics');
      }
      if (permission.resource === 'team' && (permission.action === 'view' || permission.action === 'read')) {
        menuItems.add('team');
      }
      if (permission.resource === 'billing' && (permission.action === 'view' || permission.action === 'read')) {
        menuItems.add('billing');
      }
      if (permission.resource === 'settings' && (permission.action === 'view' || permission.action === 'read')) {
        menuItems.add('settings');
      }
      if (permission.resource === 'approvals' && (permission.action === 'view' || permission.action === 'read')) {
        menuItems.add('approvals');
      }
      if (permission.resource === 'calendar' && (permission.action === 'view' || permission.action === 'read')) {
        menuItems.add('calendar');
      }
      if (permission.resource === 'campaigns' && (permission.action === 'view' || permission.action === 'read')) {
        menuItems.add('campaigns');
      }
    });

    return Array.from(menuItems);
  }

  /**
   * Get all permissions in the system
   */
  async getAllPermissions(): Promise<Permission[]> {
    return this.permissionRepository.find({
      where: { isActive: true },
      order: { category: 'ASC', resource: 'ASC', action: 'ASC' },
    });
  }

  /**
   * Whether an account type is offered this page at all. An empty list means
   * every type.
   *
   * This is a floor, not one rule among several: a per-user or per-role sidebar
   * selection says which of an account's pages someone sees, and cannot hand
   * them a page the account type does not have. A creator has no clients and no
   * company profile, so no role configuration should be able to put Clients or
   * Settings in front of one.
   */
  private isOfferedToAccountType(item: SidebarItem, accountType: AccountType): boolean {
    if (!item) return false;
    if (item.isDivider || item.sectionLabel) return true;
    if (!item.allowedAccountTypes?.length) return true;
    return item.allowedAccountTypes.includes(accountType);
  }

  /**
   * Get sidebar items for user based on role and account type
   * If user has custom sidebar access, use that instead of role-based access
   */
  async getSidebarForUser(
    role: UserRole,
    accountType: AccountType,
    organizationId?: string,
    userId?: string,
    roleId?: string | null,
  ): Promise<SidebarItem[]> {
    // Combine both queries: fetch sidebar items AND permissions in parallel to reduce latency
    // This was: 1 sidebar query + 1-3 permission queries. Now: 2 parallel queries total
    
    const [allItems, permissions] = await Promise.all([
      // Get sidebar items - single query
      this.sidebarItemRepository.find({
        where: { isVisible: true },
        order: { sortOrder: 'ASC' },
      }),
      // Get user permissions - optimized to single query
      this.getUserPermissions(role, organizationId, roleId, userId),
    ]);

    const held = new Set(permissions.map(p => `${p.resource}:${p.action}`));

    const forAccountType = allItems.filter(
      item => item.isDivider || item.sectionLabel || this.isOfferedToAccountType(item, accountType),
    );

    return forAccountType.map(item => {
      // Dividers and headings are layout; they are never gated.
      const gated = !item.isDivider && !item.sectionLabel && Boolean(item.requiredPermission);

      // super_admin is the platform operator and reaches everything by definition.
      const permitted =
        role === UserRole.SUPER_ADMIN || !gated || held.has(item.requiredPermission!);

      return Object.assign(item, { permitted });
    });
  }

  async createSidebarItem(data: {
    label: string;
    path?: string;
    iconName?: string;
    parentId?: string;
    sortOrder?: number;
    allowedAccountTypes?: AccountType[];
    allowedRoles?: UserRole[];
    requiredPermission?: string;
    isDivider?: boolean;
    sectionLabel?: string;
    description?: string;
  }): Promise<SidebarItem> {
    const item = this.sidebarItemRepository.create(data);
    return this.sidebarItemRepository.save(item);
  }

  /**
   * Bulk create sidebar items
   */
  async bulkCreateSidebarItems(items: Array<{
    label: string;
    path?: string;
    iconName?: string;
    parentId?: string;
    sortOrder?: number;
    allowedAccountTypes?: AccountType[];
    allowedRoles?: UserRole[];
    requiredPermission?: string;
    isDivider?: boolean;
    sectionLabel?: string;
    description?: string;
  }>): Promise<SidebarItem[]> {
    // Clear existing items
    // delete({}) is refused by TypeORM 0.3 (empty criteria); a query-builder delete is not.
    // Per-user sidebar rows point at the items and are no longer used (the menu is
    // derived from permissions); they go first so the foreign key does not refuse.
    await this.sidebarItemRepository.manager
      .createQueryBuilder()
      .delete()
      .from('user_sidebar_access')
      .execute();
    await this.sidebarItemRepository.createQueryBuilder().delete().execute();

    const created: SidebarItem[] = [];
    for (const itemData of items) {
      const item = this.sidebarItemRepository.create(itemData);
      const saved = await this.sidebarItemRepository.save(item);
      created.push(saved);
    }

    return created;
  }

  /**
   * Get user with organization details
   */
  async getUserWithOrganization(userId: string): Promise<any> {
    const userRepository = this.permissionRepository.manager.getRepository('users');
    const user = await userRepository.findOne({
      where: { id: userId },
      relations: ['organization'],
    });
    return user;
  }

  /**
   * Get all sidebar items, optionally filtered by account type
   */
  async getAllSidebarItems(accountType?: AccountType): Promise<SidebarItem[]> {
    const items = await this.sidebarItemRepository.find({
      order: { sortOrder: 'ASC' },
    });

    // If no account type specified, return all items
    if (!accountType) {
      return items;
    }

    // Same rule the sidebar itself is resolved with, so an administrator can
    // only assign a role pages the account type actually has.
    return items.filter(item => this.isOfferedToAccountType(item, accountType));
  }

  async seedDefaultPermissions(): Promise<void> {
    const defaultPermissions = [
      // Dashboard
      { resource: 'dashboard', action: 'view', name: 'View Dashboard', category: 'General', description: 'View the dashboard' },

      // Posts - Full CRUD
      { resource: 'posts', action: 'read', name: 'Read Posts', category: 'Content', description: 'View/read posts' },
      { resource: 'posts', action: 'write', name: 'Write Posts', category: 'Content', description: 'Create and edit posts' },
      { resource: 'posts', action: 'delete', name: 'Delete Posts', category: 'Content', description: 'Delete posts' },
      { resource: 'posts', action: 'update', name: 'Update Posts', category: 'Content', description: 'Update existing posts' },
      { resource: 'posts', action: 'publish', name: 'Publish Posts', category: 'Content', description: 'Publish posts' },
      { resource: 'posts', action: 'approve', name: 'Approve Posts', category: 'Content', description: 'Approve posts for publishing' },
      { resource: 'posts', action: 'schedule', name: 'Schedule Posts', category: 'Content', description: 'Schedule posts' },

      // Social Accounts - Full CRUD
      { resource: 'social_accounts', action: 'read', name: 'Read Social Accounts', category: 'Social', description: 'View social accounts' },
      { resource: 'social_accounts', action: 'write', name: 'Write Social Accounts', category: 'Social', description: 'Add social accounts' },
      { resource: 'social_accounts', action: 'update', name: 'Update Social Accounts', category: 'Social', description: 'Update social accounts' },
      { resource: 'social_accounts', action: 'delete', name: 'Delete Social Accounts', category: 'Social', description: 'Remove social accounts' },

      // Clients (Agency only) - Full CRUD
      { resource: 'clients', action: 'read', name: 'Read Clients', category: 'Agency', description: 'View clients' },
      { resource: 'clients', action: 'write', name: 'Write Clients', category: 'Agency', description: 'Add new clients' },
      { resource: 'clients', action: 'update', name: 'Update Clients', category: 'Agency', description: 'Update client information' },
      { resource: 'clients', action: 'delete', name: 'Delete Clients', category: 'Agency', description: 'Remove clients' },
      { resource: 'clients', action: 'manage', name: 'Manage Clients', category: 'Agency', description: 'Full client management' },

      // Analytics - Full CRUD
      { resource: 'analytics', action: 'read', name: 'Read Analytics', category: 'Reports', description: 'View analytics data' },
      { resource: 'analytics', action: 'write', name: 'Write Analytics', category: 'Reports', description: 'Create custom analytics' },
      { resource: 'analytics', action: 'update', name: 'Update Analytics', category: 'Reports', description: 'Update analytics settings' },
      { resource: 'analytics', action: 'delete', name: 'Delete Analytics', category: 'Reports', description: 'Delete analytics data' },
      { resource: 'analytics', action: 'export', name: 'Export Analytics', category: 'Reports', description: 'Export analytics reports' },

      // Team - Full CRUD
      { resource: 'team', action: 'read', name: 'Read Team', category: 'Administration', description: 'View team members' },
      { resource: 'team', action: 'write', name: 'Write Team', category: 'Administration', description: 'Add team members' },
      { resource: 'team', action: 'update', name: 'Update Team', category: 'Administration', description: 'Update team member info' },
      { resource: 'team', action: 'delete', name: 'Delete Team', category: 'Administration', description: 'Remove team members' },
      { resource: 'team', action: 'manage_roles', name: 'Manage Roles', category: 'Administration', description: 'Manage team member roles' },

      // Billing - Full CRUD
      { resource: 'billing', action: 'read', name: 'Read Billing', category: 'Administration', description: 'View billing information' },
      { resource: 'billing', action: 'write', name: 'Write Billing', category: 'Administration', description: 'Add billing methods' },
      { resource: 'billing', action: 'update', name: 'Update Billing', category: 'Administration', description: 'Update billing information' },
      { resource: 'billing', action: 'delete', name: 'Delete Billing', category: 'Administration', description: 'Remove billing methods' },
      { resource: 'billing', action: 'manage', name: 'Manage Billing', category: 'Administration', description: 'Full billing management' },

      // Settings - Full CRUD
      { resource: 'settings', action: 'read', name: 'Read Settings', category: 'Administration', description: 'View settings' },
      { resource: 'settings', action: 'write', name: 'Write Settings', category: 'Administration', description: 'Create new settings' },
      { resource: 'settings', action: 'update', name: 'Update Settings', category: 'Administration', description: 'Update settings' },
      { resource: 'settings', action: 'delete', name: 'Delete Settings', category: 'Administration', description: 'Delete settings' },

      // Approvals - Full CRUD
      { resource: 'approvals', action: 'read', name: 'Read Approvals', category: 'Content', description: 'View approval queue' },
      { resource: 'approvals', action: 'write', name: 'Write Approvals', category: 'Content', description: 'Submit for approval' },
      { resource: 'approvals', action: 'update', name: 'Update Approvals', category: 'Content', description: 'Update approval status' },
      { resource: 'approvals', action: 'delete', name: 'Delete Approvals', category: 'Content', description: 'Delete approval requests' },
      { resource: 'approvals', action: 'approve', name: 'Approve', category: 'Content', description: 'Approve items' },
      { resource: 'approvals', action: 'reject', name: 'Reject', category: 'Content', description: 'Reject items' },

      // Calendar - Full CRUD
      { resource: 'calendar', action: 'read', name: 'Read Calendar', category: 'Planning', description: 'View calendar' },
      { resource: 'calendar', action: 'write', name: 'Write Calendar', category: 'Planning', description: 'Add calendar events' },
      { resource: 'calendar', action: 'update', name: 'Update Calendar', category: 'Planning', description: 'Update calendar events' },
      { resource: 'calendar', action: 'delete', name: 'Delete Calendar', category: 'Planning', description: 'Delete calendar events' },

      // Campaigns - Full CRUD
      { resource: 'campaigns', action: 'read', name: 'Read Campaigns', category: 'Marketing', description: 'View campaigns' },
      { resource: 'campaigns', action: 'write', name: 'Write Campaigns', category: 'Marketing', description: 'Create campaigns' },
      { resource: 'campaigns', action: 'update', name: 'Update Campaigns', category: 'Marketing', description: 'Update campaigns' },
      { resource: 'campaigns', action: 'delete', name: 'Delete Campaigns', category: 'Marketing', description: 'Delete campaigns' },

      // Admin Panel (Platform Owner/Super Admin)
      { resource: 'admin', action: 'read', name: 'Read Admin Panel', category: 'Platform', description: 'View admin panel' },
      { resource: 'admin', action: 'write', name: 'Write Admin Panel', category: 'Platform', description: 'Create admin resources' },
      { resource: 'admin', action: 'update', name: 'Update Admin Panel', category: 'Platform', description: 'Update admin resources' },
      { resource: 'admin', action: 'delete', name: 'Delete Admin Panel', category: 'Platform', description: 'Delete admin resources' },
      { resource: 'admin', action: 'manage', name: 'Manage Admin', category: 'Platform', description: 'Full admin management' },

      // Users Management
      { resource: 'users', action: 'read', name: 'Read Users', category: 'Administration', description: 'View users' },
      { resource: 'users', action: 'write', name: 'Write Users', category: 'Administration', description: 'Create users' },
      { resource: 'users', action: 'update', name: 'Update Users', category: 'Administration', description: 'Update users' },
      { resource: 'users', action: 'delete', name: 'Delete Users', category: 'Administration', description: 'Delete users' },
      { resource: 'users', action: 'manage', name: 'Manage Users', category: 'Administration', description: 'Full user management' },

      // Roles Management
      { resource: 'roles', action: 'read', name: 'Read Roles', category: 'Administration', description: 'View roles' },
      { resource: 'roles', action: 'write', name: 'Write Roles', category: 'Administration', description: 'Create roles' },
      { resource: 'roles', action: 'update', name: 'Update Roles', category: 'Administration', description: 'Update roles' },
      { resource: 'roles', action: 'delete', name: 'Delete Roles', category: 'Administration', description: 'Delete roles' },
      { resource: 'roles', action: 'assign', name: 'Assign Roles', category: 'Administration', description: 'Assign roles to users' },

      // Permissions Management
      { resource: 'permissions', action: 'read', name: 'Read Permissions', category: 'Administration', description: 'View permissions' },
      { resource: 'permissions', action: 'write', name: 'Write Permissions', category: 'Administration', description: 'Create permissions' },
      { resource: 'permissions', action: 'update', name: 'Update Permissions', category: 'Administration', description: 'Update permissions' },
      { resource: 'permissions', action: 'delete', name: 'Delete Permissions', category: 'Administration', description: 'Delete permissions' },
      { resource: 'permissions', action: 'assign', name: 'Assign Permissions', category: 'Administration', description: 'Assign permissions' },
    ];

    for (const permData of defaultPermissions) {
      const existing = await this.permissionRepository.findOne({
        where: { resource: permData.resource, action: permData.action },
      });

      if (!existing) {
        const permission = this.permissionRepository.create(permData);
        await this.permissionRepository.save(permission);
      }
    }
  }

  async assignDefaultRolePermissions(): Promise<void> {
    const permissions = await this.permissionRepository.find({ where: { isActive: true } });

    const rolePermissionMap: Record<UserRole, string[]> = {
      // SUPER_ADMIN (Platform Owner) - All permissions
      [UserRole.SUPER_ADMIN]: ['*:*'],

      // ADMIN (Organization Owner) - Full access to organization resources
      [UserRole.ADMIN]: [
        'dashboard:view',
        'posts:*',
        'social_accounts:*',
        'clients:*',
        'analytics:*',
        'team:*',
        'billing:*',
        'settings:*',
        'approvals:*',
        'calendar:*',
        'campaigns:*',
        'users:*',
        'roles:*',
        'permissions:read',
      ],

      // MANAGER - Manage content and team, limited admin access
      [UserRole.MANAGER]: [
        'dashboard:view',
        'posts:*',
        'social_accounts:read',
        'social_accounts:update',
        'clients:read',
        'clients:update',
        'analytics:read',
        'analytics:export',
        'team:read',
        'team:write',
        'team:update',
        'approvals:*',
        'calendar:*',
        'campaigns:read',
        'campaigns:write',
        'campaigns:update',
      ],

      // CONTENT_CREATOR - Create and edit content
      // Edits anyone's posts and plans; deletes only their own (checked in the
      // services). No posts:publish: that would exempt them from approval.
      [UserRole.CONTENT_CREATOR]: [
        'dashboard:view',
        'posts:read',
        'posts:write',
        'posts:update',
        'posts:schedule',
        'posts:delete',
        'social_accounts:read',
        'analytics:read',
        'calendar:read',
        'calendar:write',
        'calendar:update',
        'calendar:delete',
        'approvals:write',
      ],

      // VIEWER - Read-only access
      [UserRole.VIEWER]: [
        'dashboard:view',
        'posts:read',
        'analytics:read',
        'calendar:read',
      ],

      // CLIENT - Limited access for agency clients
      [UserRole.CLIENT]: [
        'dashboard:view',
        'posts:read',
        'analytics:read',
        'approvals:read',
        'approvals:approve',
        'approvals:reject',
        'calendar:read',
      ],
    };

    for (const [role, patterns] of Object.entries(rolePermissionMap)) {
      for (const pattern of patterns) {
        const [resource, action] = pattern.split(':');

        if (resource === '*' && action === '*') {
          // Grant all permissions
          for (const permission of permissions) {
            await this.createOrUpdateRolePermission(role as UserRole, permission.id);
          }
        } else if (action === '*') {
          // Grant all actions for a resource
          const resourcePermissions = permissions.filter(p => p.resource === resource);
          for (const permission of resourcePermissions) {
            await this.createOrUpdateRolePermission(role as UserRole, permission.id);
          }
        } else {
          // Grant specific permission
          const permission = permissions.find(p => p.resource === resource && p.action === action);
          if (permission) {
            await this.createOrUpdateRolePermission(role as UserRole, permission.id);
          }
        }
      }
    }
  }

  private async createOrUpdateRolePermission(
    role: UserRole,
    permissionId: string,
    organizationId?: string,
  ): Promise<void> {
    const existing = await this.rolePermissionRepository.findOne({
      where: { role, permissionId, organizationId: organizationId || undefined },
    });

    if (!existing) {
      const rolePermission = this.rolePermissionRepository.create({
        role,
        permissionId,
        organizationId,
        isGranted: true,
      });
      await this.rolePermissionRepository.save(rolePermission);
    }
  }

  /**
   * Seed default sidebar items
   */
  async seedDefaultSidebarItems(): Promise<void> {
    const sidebarItems = [
      // Dashboard - Available to all
      {
        label: 'Dashboard',
        path: '/dashboard',
        iconName: 'Dashboard',
        sortOrder: 10,
        allowedAccountTypes: [AccountType.COMPANY, AccountType.AGENCY],
        allowedRoles: [UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER, UserRole.CONTENT_CREATOR, UserRole.VIEWER, UserRole.CLIENT],
        requiredPermission: 'dashboard:view',
      },

      // Posts - Available to all
      {
        label: 'Posts',
        path: '/posts',
        iconName: 'PostAdd',
        sortOrder: 20,
        allowedAccountTypes: [AccountType.COMPANY, AccountType.AGENCY],
        allowedRoles: [UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER, UserRole.CONTENT_CREATOR, UserRole.VIEWER],
        requiredPermission: 'posts:read',
      },

      // Calendar - Available to all
      {
        label: 'Calendar',
        path: '/calendar',
        iconName: 'CalendarToday',
        sortOrder: 30,
        allowedAccountTypes: [AccountType.COMPANY, AccountType.AGENCY],
        allowedRoles: [UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER, UserRole.CONTENT_CREATOR, UserRole.VIEWER],
        requiredPermission: 'calendar:read',
      },

      // Analytics - Available to all
      {
        label: 'Analytics',
        path: '/analytics',
        iconName: 'Analytics',
        sortOrder: 40,
        allowedAccountTypes: [AccountType.COMPANY, AccountType.AGENCY],
        allowedRoles: [UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER, UserRole.CONTENT_CREATOR, UserRole.VIEWER, UserRole.CLIENT],
        requiredPermission: 'analytics:read',
      },

      // Users - anyone who can bring people in. A creator's seats come from the plan.
      {
        label: 'Users',
        path: '/users',
        iconName: 'ManageAccounts',
        sortOrder: 50,
        allowedAccountTypes: [AccountType.COMPANY, AccountType.AGENCY, AccountType.CREATOR],
        allowedRoles: [UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER],
        requiredPermission: 'users:read',
      },

      // Social Accounts - Company only
      {
        label: 'Social Accounts',
        path: '/social-accounts',
        iconName: 'AccountCircle',
        sortOrder: 60,
        allowedAccountTypes: [AccountType.COMPANY],
        allowedRoles: [UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER, UserRole.CONTENT_CREATOR],
        requiredPermission: 'social_accounts:read',
      },

      // Billing - Available to Admins only
      {
        label: 'Billing',
        path: '/billing',
        iconName: 'CreditCard',
        sortOrder: 70,
        allowedAccountTypes: [AccountType.COMPANY, AccountType.AGENCY],
        allowedRoles: [UserRole.SUPER_ADMIN, UserRole.ADMIN],
        requiredPermission: 'billing:read',
      },

      // Settings - Available to Admins only
      {
        label: 'Settings',
        path: '/settings',
        iconName: 'Settings',
        sortOrder: 80,
        allowedAccountTypes: [AccountType.COMPANY, AccountType.AGENCY],
        allowedRoles: [UserRole.SUPER_ADMIN, UserRole.ADMIN],
        requiredPermission: 'settings:read',
      },

      // Clients - Agency only
      {
        label: 'Clients',
        path: '/clients',
        iconName: 'Business',
        sortOrder: 90,
        allowedAccountTypes: [AccountType.AGENCY],
        allowedRoles: [UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER],
        requiredPermission: 'clients:read',
      },

      // Campaigns - Agency only
      {
        label: 'Campaigns',
        path: '/campaigns',
        iconName: 'Campaign',
        sortOrder: 100,
        allowedAccountTypes: [AccountType.AGENCY],
        allowedRoles: [UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER],
        requiredPermission: 'campaigns:read',
      },

      // Approvals - Agency only
      {
        label: 'Approvals',
        path: '/approvals',
        iconName: 'Approval',
        sortOrder: 110,
        allowedAccountTypes: [AccountType.AGENCY],
        allowedRoles: [UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER, UserRole.CLIENT],
        requiredPermission: 'approvals:read',
      },

      // Divider for Admin Section (Agency only)
      {
        label: 'divider-admin',
        path: '',
        iconName: '',
        sortOrder: 120,
        isDivider: true,
        allowedAccountTypes: [AccountType.AGENCY],
        allowedRoles: [UserRole.SUPER_ADMIN, UserRole.ADMIN],
        requiredPermission: undefined,
      },

      // Admin Section Header (Agency only)
      {
        label: 'ADMINISTRATION',
        path: '',
        iconName: '',
        sortOrder: 130,
        sectionLabel: 'ADMINISTRATION',
        allowedAccountTypes: [AccountType.AGENCY],
        allowedRoles: [UserRole.SUPER_ADMIN, UserRole.ADMIN],
        requiredPermission: undefined,
      },

      // Admin Panel (Agency only)
      {
        label: 'Admin Panel',
        path: '/admin',
        iconName: 'AdminPanelSettings',
        sortOrder: 140,
        allowedAccountTypes: [AccountType.AGENCY],
        allowedRoles: [UserRole.SUPER_ADMIN, UserRole.ADMIN],
        requiredPermission: 'admin:read',
      },

      // Admin Users (Agency only - for admin panel)
      {
        label: 'Users',
        path: '/admin/users',
        iconName: 'ManageAccounts',
        sortOrder: 150,
        allowedAccountTypes: [AccountType.AGENCY],
        allowedRoles: [UserRole.SUPER_ADMIN, UserRole.ADMIN],
        requiredPermission: 'users:read',
      },

      // Roles (Agency only)
      {
        label: 'Roles',
        path: '/admin/roles',
        iconName: 'Badge',
        sortOrder: 160,
        allowedAccountTypes: [AccountType.AGENCY],
        allowedRoles: [UserRole.SUPER_ADMIN, UserRole.ADMIN],
        requiredPermission: 'roles:read',
      },

      // Permissions (Agency only)
      {
        label: 'Permissions',
        path: '/admin/permissions',
        iconName: 'Security',
        sortOrder: 170,
        allowedAccountTypes: [AccountType.AGENCY],
        allowedRoles: [UserRole.SUPER_ADMIN, UserRole.ADMIN],
        requiredPermission: 'permissions:read',
      },

      // Divider for Organization Section (Agency only)
      {
        label: 'divider-org',
        path: '',
        iconName: '',
        sortOrder: 180,
        isDivider: true,
        allowedAccountTypes: [AccountType.AGENCY],
        allowedRoles: [UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER],
        requiredPermission: undefined,
      },

      // Organization Section Header (Agency only)
      {
        label: 'ORGANIZATION',
        path: '',
        iconName: '',
        sortOrder: 190,
        sectionLabel: 'ORGANIZATION',
        allowedAccountTypes: [AccountType.AGENCY],
        allowedRoles: [UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER],
        requiredPermission: undefined,
      },

      // Team (Agency only)
      {
        label: 'Team',
        path: '/team',
        iconName: 'Group',
        sortOrder: 200,
        allowedAccountTypes: [AccountType.AGENCY],
        allowedRoles: [UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER],
        requiredPermission: 'team:read',
      },
    ];

    await this.bulkCreateSidebarItems(sidebarItems);
  }

  /**
   * Grant sidebar access to a user
   */
  async grantUserSidebarAccess(
    userId: string,
    sidebarItemIds: string[],
    grantedBy: string,
  ): Promise<UserSidebarAccess[]> {
    // Remove existing access for this user
    await this.userSidebarAccessRepository.delete({ userId });

    // Grant new access
    const accessRecords: UserSidebarAccess[] = [];
    for (const sidebarItemId of sidebarItemIds) {
      const access = this.userSidebarAccessRepository.create({
        userId,
        sidebarItemId,
        grantedBy,
      });
      const saved = await this.userSidebarAccessRepository.save(access);
      accessRecords.push(saved);
    }

    // Push a refetch signal to just this user.
    this.realtimeGateway.emitPermissionsUpdated({ userId });

    return accessRecords;
  }

  /**
   * Revoke all sidebar access from a user (revert to role-based access)
   */
  async revokeUserSidebarAccess(userId: string): Promise<void> {
    await this.userSidebarAccessRepository.delete({ userId });
    this.realtimeGateway.emitPermissionsUpdated({ userId });
  }

  /**
   * Get user's custom sidebar access
   */
  async getUserSidebarAccess(userId: string): Promise<UserSidebarAccess[]> {
    return this.userSidebarAccessRepository.find({
      where: { userId },
      relations: ['sidebarItem'],
      order: { sidebarItem: { sortOrder: 'ASC' } },
    });
  }

  /**
   * Check if user has custom sidebar access
   */
  async hasCustomSidebarAccess(userId: string): Promise<boolean> {
    const count = await this.userSidebarAccessRepository.count({ where: { userId } });
    return count > 0;
  }

  /**
   * Get user permissions by user ID (for permission management UI)
   */
  /**
   * What one member of this organization may actually do.
   *
   * Read through their membership, not the user row: the same account can hold a
   * different role in every organization it belongs to, and `users.role` no longer
   * exists — reading it was why an Owner showed up here holding almost nothing.
   */
  async getUserPermissionsByUserId(
    userId: string,
    organizationId: string,
  ): Promise<Permission[]> {
    const membership = await this.rolePermissionRepository.manager.findOne(OrganizationMember, {
      where: { userId, organizationId, status: MembershipStatus.ACCEPTED },
    });

    if (!membership) {
      return [];
    }

    return this.getUserPermissions(
      membership.role,
      organizationId,
      membership.roleId,
      userId,
    );
  }

  /**
   * Get all available roles
   */
  async getAllRoles(): Promise<Array<{ value: string; label: string; description: string }>> {
    const roles = Object.values(UserRole);

    const roleDescriptions: Record<string, { label: string; description: string }> = {
      [UserRole.SUPER_ADMIN]: {
        label: 'Super Admin',
        description: 'Full platform access with all permissions',
      },
      [UserRole.ADMIN]: {
        label: 'Admin',
        description: 'Organization administrator with full access to organization resources',
      },
      [UserRole.MANAGER]: {
        label: 'Manager',
        description: 'Can manage posts, calendar, and view analytics',
      },
      [UserRole.CONTENT_CREATOR]: {
        label: 'Content Creator',
        description: 'Can create and manage posts',
      },
      [UserRole.VIEWER]: {
        label: 'Viewer',
        description: 'Read-only access to organization resources',
      },
      [UserRole.CLIENT]: {
        label: 'Client',
        description: 'External client with limited access',
      },
    };

    return roles.map(role => ({
      value: role,
      label: roleDescriptions[role]?.label || role,
      description: roleDescriptions[role]?.description || '',
    }));
  }

  /**
   * Get permissions assigned to a specific role
   */
  async getRolePermissions(role: UserRole, organizationId?: string): Promise<Permission[]> {
    return this.getUserPermissions(role, organizationId);
  }

  /**
   * Update permissions for a specific role
   */
  async updateRolePermissions(
    role: UserRole,
    permissionIds: string[],
    organizationId?: string,
  ): Promise<RolePermission[]> {
    // First, remove existing permissions for this role
    await this.rolePermissionRepository.delete({
      role,
      organizationId: organizationId || IsNull(),
    });

    // Then add the new permissions
    const rolePermissions: RolePermission[] = [];
    for (const permissionId of permissionIds) {
      const createData: Partial<RolePermission> = {
        role,
        permissionId,
        isGranted: true,
      };

      // Only include organizationId if provided
      if (organizationId) {
        createData.organizationId = organizationId;
      }

      const saved = await this.rolePermissionRepository.save(createData);
      rolePermissions.push(saved as RolePermission);
    }

    // Tell everyone with this role (in this org) to refetch their permissions.
    this.realtimeGateway.emitPermissionsUpdated({ organizationId, role });

    return rolePermissions;
  }
}