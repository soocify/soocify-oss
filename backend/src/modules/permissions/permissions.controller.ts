import { Controller, Get, Post, Put, Delete, UseGuards, Request, Body, Param, ParseUUIDPipe, ParseEnumPipe } from '@nestjs/common';
import { CheckPermissionDto, PermissionIdsDto } from './dto/permissions.dto';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiResponse, ApiForbiddenResponse } from '@nestjs/swagger';
import { JwtAuthGuard } from '@/modules/auth/guards/jwt-auth.guard';
import { RoleGuard } from '@/modules/auth/guards/role.guard';
import { Roles } from '@/modules/auth/decorators/roles.decorator';
import { PermissionsService } from './permissions.service';
import { UserPermissionsService } from './user-permissions.service';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { PermissionsGuard } from '@/common/guards/permissions.guard';
import { AuthenticatedRequest } from '@/common/interfaces';
import { UserRole } from '@/common/enums';
import { PermissionsVersionService } from '@/modules/realtime/permissions-version.service';

@ApiTags('Permissions')
@Controller('permissions')
@UseGuards(JwtAuthGuard, RoleGuard, PermissionsGuard)
@ApiBearerAuth()
export class PermissionsController {
  constructor(
    private readonly permissionsService: PermissionsService,
    private readonly userPermissions: UserPermissionsService,
    private readonly permissionsVersion: PermissionsVersionService,
  ) {}

  @Get('my-permissions')
  @ApiOperation({ summary: 'Get current user permissions' })
  async getMyPermissions(@Request() req: AuthenticatedRequest) {
    const { id, role, organizationId, roleId } = req.user as any;

    // Their own role row and their own exceptions, not the enum defaults: this is what
    // the client hides and shows controls on, and it has to match what the guard will do.
    return this.permissionsService.getUserPermissions(role, organizationId, roleId, id);
  }

  @Get('menu-items')
  @ApiOperation({ summary: 'Get menu items for current user' })
  async getMenuItems(@Request() req: AuthenticatedRequest) {
    const { role, organizationId } = req.user;
    const menuItems = await this.permissionsService.getMenuPermissions(role, organizationId);
    return { menuItems };
  }

  @Get('sidebar')
  @ApiOperation({ summary: 'Get sidebar items for current user based on role and account type' })
  async getSidebar(@Request() req: AuthenticatedRequest) {
    const { id: userId, role, organizationId, roleId } = req.user as any;

    // Get organization to determine account type
    const { accountType } = req.user.organization || {};

    // Read before the answer, so a change landing mid-request leaves the client
    // with an older version and one extra refetch, never a stale answer marked fresh.
    const permissionsVersion = await this.permissionsVersion.current(userId, organizationId);

    const sidebarItems = await this.permissionsService.getSidebarForUser(
      role,
      accountType!,
      organizationId,
      userId,
      // The organization's own role, where the user has one: what it lists wins over the
      // permission-derived default.
      roleId,
    );

    return { sidebarItems, permissionsVersion };
  }

  @Get('all')
  @ApiOperation({ summary: 'Get all available permissions' })
  async getAllPermissions() {
    return this.permissionsService.getAllPermissions();
  }

  @Post('check')
  @ApiOperation({ summary: 'Check if user has specific permission' })
  async checkPermission(
    @Request() req: AuthenticatedRequest,
    @Body() body: CheckPermissionDto,
  ) {
    const { id: userId, role, organizationId } = req.user;
    const { resource, action } = body;

    const hasPermission = await this.permissionsService.checkPermission(
      role,
      resource,
      action,
      organizationId,
    );

    return { hasPermission };
  }

  @Post('seed')
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Seed default permissions and sidebar items (Admin only)' })
  @ApiForbiddenResponse({ description: 'User does not have permission to seed permissions' })
  async seedDefaults(@Request() req: AuthenticatedRequest) {
    await this.permissionsService.seedDefaultPermissions();
    await this.permissionsService.assignDefaultRolePermissions();
    await this.permissionsService.seedDefaultSidebarItems();

    return { message: 'Permissions and sidebar items seeded successfully' };
  }

  // ============ ROLE MANAGEMENT ============

  @Get('roles')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  @ApiOperation({ summary: 'Get all available roles' })
  @ApiResponse({ status: 200, description: 'List of all roles' })
  @ApiForbiddenResponse({ description: 'User does not have permission to view roles' })
  async getAllRoles(@Request() req: AuthenticatedRequest) {
    return this.permissionsService.getAllRoles();
  }

  @Get('roles/:role/permissions')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  @ApiOperation({ summary: 'Get permissions for a specific role' })
  @ApiResponse({ status: 200, description: 'Role permissions retrieved successfully' })
  @ApiForbiddenResponse({ description: 'User does not have permission to view role permissions' })
  async getRolePermissions(
    @Param('role', new ParseEnumPipe(UserRole)) role: string,
    @Request() req: AuthenticatedRequest,
  ) {
    const permissions = await this.permissionsService.getRolePermissions(
      role as any,
      req.user.organizationId,
    );

    return { role, permissions };
  }

  @Post('roles/:role/permissions')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  @ApiOperation({ summary: 'Update permissions for a specific role (Admin only)' })
  @ApiResponse({ status: 200, description: 'Role permissions updated successfully' })
  @ApiForbiddenResponse({ description: 'User does not have permission to update role permissions' })
  async updateRolePermissions(
    @Param('role', new ParseEnumPipe(UserRole)) role: string,
    @Body() body: PermissionIdsDto,
    @Request() req: AuthenticatedRequest,
  ) {
    const result = await this.permissionsService.updateRolePermissions(
      role as any,
      body.permissionIds,
      req.user.organizationId,
    );

    return {
      message: 'Role permissions updated successfully',
      role,
      permissions: result,
    };
  }

  // ============ USER SIDEBAR ACCESS MANAGEMENT ============

  @Get('sidebar-items')
  @ApiOperation({ summary: 'Get all available sidebar items (for selection)' })
  @ApiResponse({ status: 200, description: 'All sidebar items retrieved successfully' })
  async getAllSidebarItems(@Request() req: AuthenticatedRequest) {
    // Get the account type from the user's organization
    const user = await this.permissionsService.getUserWithOrganization(req.user.id);
    const accountType = user?.organization?.accountType;

    return this.permissionsService.getAllSidebarItems(accountType);
  }

  // The per-user sidebar routes that used to sit here are gone.
  //
  // They took a user id and nothing else — no organization scoping, and no membership
  // check — so an administrator of one organization could read, overwrite or wipe the
  // navigation of any user id they could name, in any other organization.
  //
  // Patching the scoping would have preserved something we had already decided against:
  // the menu is derived from the role's permissions, so a per-user sidebar override is a
  // second source of truth that quietly disagrees with it. Removing them closes the hole
  // and the contradiction together. Access for one person is `users/:userId/access`
  // below, which is scoped to the caller's organization and verifies membership.

  /**
   * One member's access, as it actually applies to them.
   *
   * Returns the whole catalogue their organization has, each line saying whether it
   * comes from their role or from an exception made for them, so the caller can show
   * what is available to give as well as what has been given.
   */
  @Get('users/:userId/access')
  @RequirePermissions('users:manage')
  @ApiOperation({ summary: "A member's effective permissions, role and exceptions apart" })
  @ApiForbiddenResponse({ description: 'You do not have permission to manage members' })
  async getUserAccess(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.userPermissions.accessFor(userId, req.user.organizationId);
  }

  /**
   * Set what one member may do.
   *
   * The role is not touched. Everybody else holding it keeps exactly what they had —
   * that is the whole reason for editing a person rather than a role. Only the
   * differences from the role are stored, so a later change to the role still moves
   * this member on everything they have not been singled out for.
   */
  @Put('users/:userId/access')
  @RequirePermissions('users:manage')
  @ApiOperation({ summary: "Set one member's permissions without changing their role" })
  @ApiForbiddenResponse({ description: 'You do not have permission to manage members' })
  async setUserAccess(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() body: PermissionIdsDto,
    @Request() req: AuthenticatedRequest,
  ) {
    await this.userPermissions.assertCanEditAccess(req.user, userId, req.user.organizationId);

    const result = await this.userPermissions.setAccess(
      userId,
      req.user.organizationId,
      body.permissionIds ?? [],
      req.user.id,
      req.user.role,
    );

    return {
      message:
        result.granted || result.revoked
          ? `Saved. ${result.granted} added and ${result.revoked} removed for this person only; their role is unchanged.`
          : 'Saved. This person now follows their role exactly.',
      ...result,
    };
  }

  /** Drop every exception, putting a member back on their role exactly. */
  @Delete('users/:userId/access')
  @RequirePermissions('users:manage')
  @ApiOperation({ summary: 'Reset a member to their role' })
  @ApiForbiddenResponse({ description: 'You do not have permission to manage members' })
  async resetUserAccess(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Request() req: AuthenticatedRequest,
  ) {
    await this.userPermissions.assertCanEditAccess(req.user, userId, req.user.organizationId);

    const { removed } = await this.userPermissions.resetToRole(userId, req.user.organizationId);

    return {
      message: removed
        ? `Removed ${removed} exception${removed === 1 ? '' : 's'}. This person now follows their role.`
        : 'This person was already following their role.',
      removed,
    };
  }
}
