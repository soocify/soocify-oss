import { DataSource } from 'typeorm';
import { UserRole } from '../../common/enums';

/**
 * Default permissions and role grants. Run once after the migrations on a new
 * install (`npm run seed:defaults`), before anyone signs up: each new workspace
 * copies these templates for its own roles. Safe to run again.
 */
export async function seedDefaults(dataSource: DataSource) {
  const permissionRepository = dataSource.getRepository('permissions');
  const rolePermissionRepository = dataSource.getRepository('role_permissions');
  const sidebarItemRepository = dataSource.getRepository('sidebar_items');

  console.log('Seeding permissions...');
  await seedPermissions(permissionRepository);
  console.log('Assigning role permissions...');
  await seedRolePermissions(permissionRepository, rolePermissionRepository);
  await seedLaterGrants(permissionRepository, rolePermissionRepository);
  console.log('Adding core menu items...');
  await seedCoreSidebar(sidebarItemRepository);
  console.log('Defaults seeded.');
}

// Seed all default permissions
async function seedPermissions(permissionRepository: any) {
  const defaultPermissions = [
    // Dashboard
    { resource: 'dashboard', action: 'view', name: 'View Dashboard', category: 'General', description: 'View the dashboard' },

    // Posts - Full CRUD
    { resource: 'categories', action: 'read', name: 'Read Categories', category: 'Content', description: 'View content categories and their queues' },
    { resource: 'categories', action: 'write', name: 'Create Categories', category: 'Content', description: 'Create content categories' },
    { resource: 'categories', action: 'update', name: 'Update Categories', category: 'Content', description: 'Edit categories, posting times and queue order' },
    { resource: 'categories', action: 'delete', name: 'Delete Categories', category: 'Content', description: 'Delete content categories' },
    { resource: 'categories', action: 'schedule', name: 'Fill Queues', category: 'Content', description: 'Fill upcoming category slots on demand' },

    { resource: 'inbox', action: 'read', name: 'Read Inbox', category: 'Content', description: 'View comments, messages and reviews' },
    { resource: 'inbox', action: 'reply', name: 'Reply in Inbox', category: 'Content', description: 'Reply to conversations from Soocify' },
    { resource: 'inbox', action: 'manage', name: 'Manage Inbox', category: 'Content', description: 'Assign, close and sync conversations' },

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
    const existing = await permissionRepository.findOne({
      where: { resource: permData.resource, action: permData.action },
    });

    if (!existing) {
      await permissionRepository.save(permData);
    }
  }
}

// Assign permissions to roles
async function seedRolePermissions(permissionRepository: any, rolePermissionRepository: any) {
  const permissions = await permissionRepository.find({ where: { isActive: true } });

  const rolePermissionMap: Record<string, string[]> = {
    // SUPER_ADMIN (Platform Owner) - All permissions
    [UserRole.SUPER_ADMIN]: ['*:*'],

    // ADMIN (Organization Owner) - Full access to organization resources
    [UserRole.ADMIN]: [
      'dashboard:view',
      'posts:*',
      'categories:*',
      'inbox:*',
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

    // MANAGER - Manage content and team
    [UserRole.MANAGER]: [
      'dashboard:view',
      'posts:*',
      'categories:*',
      'inbox:*',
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
    [UserRole.CONTENT_CREATOR]: [
      'dashboard:view',
      'posts:read',
      'posts:write',
      'posts:update',
      'posts:schedule',
      // Creators answer their own audience, but do not run the queue.
      'categories:read',
      'categories:write',
      'categories:update',
      'inbox:read',
      'inbox:reply',
      'social_accounts:read',
      'analytics:read',
      'calendar:read',
      'calendar:write',
      'approvals:write',
    ],

    // VIEWER - Read-only access
    [UserRole.VIEWER]: [
      'dashboard:view',
      'posts:read',
      'categories:read',
      'inbox:read',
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
          await createOrUpdateRolePermission(rolePermissionRepository, role, permission.id);
        }
      } else if (action === '*') {
        // Grant all actions for a resource
        const resourcePermissions = permissions.filter((p: any) => p.resource === resource);
        for (const permission of resourcePermissions) {
          await createOrUpdateRolePermission(rolePermissionRepository, role, permission.id);
        }
      } else {
        // Grant specific permission
        const permission = permissions.find((p: any) => p.resource === resource && p.action === action);
        if (permission) {
          await createOrUpdateRolePermission(rolePermissionRepository, role, permission.id);
        }
      }
    }
  }
}

/**
 * Grants that later migrations add by copying from existing template roles. On a
 * fresh install the migrations run before this seed, so there is nothing to copy
 * from yet; grant them here instead.
 */
async function seedLaterGrants(permissionRepository: any, rolePermissionRepository: any) {
  const grants: Record<string, string[]> = {
    [UserRole.ADMIN]: ['competitors:*', 'permissions:*'],
    [UserRole.MANAGER]: ['competitors:read'],
    [UserRole.CONTENT_CREATOR]: ['competitors:read', 'calendar:update', 'calendar:delete', 'posts:delete'],
    [UserRole.VIEWER]: ['competitors:read'],
    [UserRole.CLIENT]: ['competitors:read'],
  };
  const permissions = await permissionRepository.find({ where: { isActive: true } });
  for (const [role, keys] of Object.entries(grants)) {
    for (const key of keys) {
      const [resource, action] = key.split(':');
      for (const permission of permissions.filter(
        (p: any) => p.resource === resource && (action === '*' || p.action === action),
      )) {
        await createOrUpdateRolePermission(rolePermissionRepository, role, permission.id);
      }
    }
  }
}

async function createOrUpdateRolePermission(
  rolePermissionRepository: any,
  role: string,
  permissionId: string,
) {
  const existing = await rolePermissionRepository.findOne({
    where: { role, permissionId, organizationId: null },
  });

  if (!existing) {
    await rolePermissionRepository.save({
      role,
      permissionId,
      organizationId: null,
      isGranted: true,
    });
  }
}


/**
 * The core menu entries. Later migrations add the rest (Inbox, Media, Ads...);
 * these were only ever created by the old seed, so a fresh install needs them.
 * Added only when missing, so customised menus are left alone.
 */
const CORE_SIDEBAR = [
  {
    "label": "Dashboard",
    "path": "/dashboard",
    "iconName": "Dashboard",
    "sortOrder": 10,
    "allowedAccountTypes": [
      "platform",
      "company",
      "agency",
      "creator"
    ],
    "allowedRoles": [],
    "requiredPermission": "dashboard:view"
  },
  {
    "label": "Posts",
    "path": "/posts",
    "iconName": "PostAdd",
    "sortOrder": 20,
    "allowedAccountTypes": [
      "platform",
      "company",
      "agency",
      "creator"
    ],
    "allowedRoles": [],
    "requiredPermission": "posts:read"
  },
  {
    "label": "Calendar",
    "path": "/calendar",
    "iconName": "CalendarToday",
    "sortOrder": 30,
    "allowedAccountTypes": [
      "platform",
      "company",
      "agency",
      "creator"
    ],
    "allowedRoles": [],
    "requiredPermission": "calendar:read"
  },
  {
    "label": "Analytics",
    "path": "/analytics",
    "iconName": "Analytics",
    "sortOrder": 40,
    "allowedAccountTypes": [
      "platform",
      "company",
      "agency",
      "creator"
    ],
    "allowedRoles": [],
    "requiredPermission": "analytics:read"
  },
  {
    "label": "Competitors",
    "path": "/competitors",
    "iconName": "Leaderboard",
    "sortOrder": 45,
    "allowedAccountTypes": [
      "platform",
      "company"
    ],
    "allowedRoles": [],
    "requiredPermission": "competitors:read"
  },
  {
    "label": "Users",
    "path": "/users",
    "iconName": "ManageAccounts",
    "sortOrder": 50,
    "allowedAccountTypes": [
      "company",
      "agency",
      "creator"
    ],
    "allowedRoles": [],
    "requiredPermission": "users:read"
  },
  {
    "label": "Settings",
    "path": "/settings",
    "iconName": "Settings",
    "sortOrder": 70,
    "allowedAccountTypes": [
      "company",
      "creator"
    ],
    "allowedRoles": [],
    "requiredPermission": null
  },
  {
    "label": "Clients",
    "path": "/clients",
    "iconName": "Business",
    "sortOrder": 80,
    "allowedAccountTypes": [
      "agency"
    ],
    "allowedRoles": [],
    "requiredPermission": "clients:read"
  },
  {
    "label": "Approvals",
    "path": "/posts/approvals",
    "iconName": "Approval",
    "sortOrder": 100,
    "allowedAccountTypes": [
      "agency"
    ],
    "allowedRoles": [],
    "requiredPermission": "approvals:read"
  },
  {
    "label": "Settings",
    "path": "/settings",
    "iconName": "Settings",
    "sortOrder": 120,
    "allowedAccountTypes": [
      "agency"
    ],
    "allowedRoles": [],
    "requiredPermission": null
  }
];

async function seedCoreSidebar(sidebarItemRepository: any) {
  for (const item of CORE_SIDEBAR) {
    const existing = await sidebarItemRepository.query(
      `SELECT 1 FROM "sidebar_items" WHERE "path" = $1 AND "allowed_account_types" = $2::jsonb LIMIT 1`,
      [item.path, JSON.stringify(item.allowedAccountTypes)],
    );
    if (!existing.length) {
      await sidebarItemRepository.save({ ...item, isVisible: true, isDivider: false });
    }
  }
}

if (require.main === module) {
  (async () => {
    const AppDataSource = (await import('../data-source')).default;
    if (!AppDataSource.isInitialized) {
      await AppDataSource.initialize();
    }
    await seedDefaults(AppDataSource);
    await AppDataSource.destroy();
    process.exit(0);
  })();
}
