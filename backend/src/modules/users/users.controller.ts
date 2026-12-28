import { Controller, Get, Post, Delete, Patch, UseGuards, Param, Body, Query, ForbiddenException } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiResponse, ApiForbiddenResponse, ApiNotFoundResponse, ApiQuery } from '@nestjs/swagger';
import { UsersService } from './users.service';
import { InvitationsService } from '../organizations/invitations.service';
import { assertCanGrantRole } from '../../common/authorization/role-rank';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RoleGuard } from '../auth/guards/role.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from './entities/user.entity';
import { Roles } from '../auth/decorators/roles.decorator';
import { UserRole } from '../../common/enums';
import { UpdateUserDto } from './dto/update-user.dto';

@ApiTags('users')
@Controller('users')
@UseGuards(JwtAuthGuard, RoleGuard)
@ApiBearerAuth()
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly invitations: InvitationsService,
  ) {}

  @Post('invite')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'Invite a new user to an organization' })
  @ApiResponse({ status: 201, description: 'User invited successfully' })
  @ApiForbiddenResponse({ description: 'User does not have permission to invite users' })
  async inviteUser(
    @Body() inviteData: {
      email: string;
      role: UserRole;
      /**
       * The organization's own role row, where the caller picked one.
       *
       * Without it a custom role could not be invited into: the enum is all that
       * travelled, and an organization's "Social Editor" based on content_creator
       * arrived as plain Content Creator.
       */
      roleId?: string;
      organizationId?: string;
      /** Accepted but ignored: the invitee gives their own name when accepting. */
      firstName?: string;
      lastName?: string;
      /** The address of an uploaded picture, not the file itself. */
      avatarUrl?: string;
    },
    @CurrentUser() user: User,
  ) {
    // Users can only invite to their own organization (unless super_admin)
    const orgId = inviteData.organizationId || user.organizationId;
    if (user.role !== UserRole.SUPER_ADMIN && orgId !== user.organizationId) {
      throw new ForbiddenException('You can only invite users to your own organization');
    }

    // Only the address and the role are needed. The invitee supplies their own name and
    // password when they accept, so nothing about them has to be guessed here.
    //
    // The caller's own role goes with it: what may be granted is capped against it in
    // one place, rather than by ad-hoc checks here. The check that used to sit here
    // covered exactly one pair — manager inviting admin — and said nothing about
    // super_admin, which is the one that hands over the platform.
    return this.invitations.invite({
      email: inviteData.email,
      role: inviteData.role,
      roleId: inviteData.roleId,
      organizationId: orgId,
      invitedByUserId: user.id,
      invitedByRole: user.role,
      invitedByName: `${user.firstName} ${user.lastName}`.trim(),
    });
  }

  @Post(':id/resend-invitation')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'Re-send an invitation with a fresh temporary password' })
  @ApiResponse({ status: 201, description: 'Invitation re-sent' })
  @ApiForbiddenResponse({ description: 'User does not have permission to invite users' })
  @ApiNotFoundResponse({ description: 'User not found' })
  async resendInvitation(@Param('id') id: string, @CurrentUser() user: User) {
    const targetUser = await this.usersService.findOne(id);

    if (
      user.role !== UserRole.SUPER_ADMIN &&
      !(await this.usersService.isMemberOf(targetUser.id, user.organizationId))
    ) {
      throw new ForbiddenException('You can only re-invite users in your own organization');
    }

    const targetOrgRole = await this.usersService.getRoleInOrganization(targetUser.id, user.organizationId);
    if (
      user.role === UserRole.MANAGER &&
      (targetOrgRole === UserRole.ADMIN || targetOrgRole === UserRole.SUPER_ADMIN)
    ) {
      throw new ForbiddenException('Managers cannot re-invite admin users');
    }

    return this.usersService.resendInvitation(id, `${user.firstName} ${user.lastName}`.trim());
  }

  @Get('/')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  @ApiOperation({
    summary: 'List all users with filters (role, status, search, pagination)',
  })
  @ApiQuery({ name: 'page', required: false, type: Number, description: 'Page number (default: 1)' })
  @ApiQuery({ name: 'limit', required: false, type: Number, description: 'Items per page (default: 10)' })
  @ApiQuery({ name: 'search', required: false, type: String, description: 'Search by email, first name, or last name' })
  @ApiQuery({ name: 'role', required: false, enum: UserRole, description: 'Filter by user role' })
  @ApiQuery({ name: 'isActive', required: false, type: Boolean, description: 'Filter by active status' })
  @ApiQuery({ name: 'organizationId', required: false, type: String, description: 'Filter by organization ID' })
  @ApiQuery({ name: 'roles', required: false, type: String, description: 'Comma-separated roles to filter by (takes precedence over `role`)' })
  @ApiQuery({ name: 'scope', required: false, enum: ['platform', 'tenant'], description: 'platform = staff of the platform organization; tenant = agency/client users. Super admin only; omit for both' })
  @ApiResponse({
    status: 200,
    description: 'Users listed successfully',
  })
  @ApiForbiddenResponse({
    description: 'User does not have permission to list users',
  })
  async listUsers(
    @CurrentUser() currentUser: User,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('search') search?: string,
    @Query('role') role?: UserRole,
    @Query('isActive') isActive?: string,
    @Query('organizationId') organizationId?: string,
    @Query('roles') roles?: string,
    @Query('scope') scope?: 'platform' | 'tenant',
  ) {
    // Non-super admins can only see users in their own organization
    const isSuperAdmin = currentUser.role === UserRole.SUPER_ADMIN;
    const orgFilter = isSuperAdmin ? organizationId : currentUser.organizationId;

    const roleList = roles
      ?.split(',')
      .map(value => value.trim())
      .filter((value): value is UserRole =>
        Object.values(UserRole).includes(value as UserRole),
      );

    return this.usersService.findAllWithFilters({
      page: page ? parseInt(page, 10) : 1,
      limit: limit ? parseInt(limit, 10) : 10,
      search,
      role,
      roles: roleList?.length ? roleList : undefined,
      isActive: isActive !== undefined ? isActive === 'true' : undefined,
      organizationId: orgFilter,
      // The platform/tenant split only means anything to somebody who can see across
      // organizations; for anyone else the list is already their own organization.
      scope: isSuperAdmin && (scope === 'platform' || scope === 'tenant') ? scope : undefined,
    });
  }

  @Get('organization/:organizationId')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'Get users by organization ID' })
  @ApiResponse({ status: 200, description: 'List of users' })
  @ApiForbiddenResponse({ description: 'User does not have permission to view users' })
  async getUsersByOrganization(
    @Param('organizationId') organizationId: string,
    @CurrentUser() user: User,
  ) {
    // Users can only view the team of their own organization (unless super_admin)
    if (user.role !== UserRole.SUPER_ADMIN && organizationId !== user.organizationId) {
      throw new ForbiddenException('You can only view users in your own organization');
    }
    return this.usersService.findAll(organizationId);
  }


  /**
   * An admin edits their own name and picture. Admin means admin of their home
   * organization: the request carries the role of whichever workspace they switched
   * into, so an admin working as a content creator elsewhere was refused by `PATCH :id`.
   * The home membership's role travels on the request as `homeRole`. Only these
   * fields pass. Declared before `:id` so "me" wins.
   */
  @Patch('me')
  @ApiOperation({ summary: 'Update your own name and profile picture (admins)' })
  async updateMe(
    @Body() body: { firstName?: string; lastName?: string; avatarUrl?: string },
    @CurrentUser() currentUser: User,
  ) {
    const admins = [UserRole.SUPER_ADMIN, UserRole.ADMIN];
    // homeRole is set on the request user by AuthService.validateJwtPayload.
    const homeRole = (currentUser as any).homeRole as UserRole | null;
    if (!admins.includes(currentUser.role) && !(homeRole && admins.includes(homeRole))) {
      throw new ForbiddenException('Only admins can change their name and profile picture');
    }
    const { firstName, lastName, avatarUrl } = body;
    return this.usersService.updateUser(currentUser.id, { firstName, lastName, avatarUrl });
  }

  @Patch(':id')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  @ApiOperation({ summary: 'Update a user' })
  @ApiResponse({ status: 200, description: 'User updated successfully' })
  @ApiForbiddenResponse({ description: 'User does not have permission to update users' })
  @ApiNotFoundResponse({ description: 'User not found' })
  async updateUser(
    @Param('id') id: string,
    @Body() updateData: UpdateUserDto,
    @CurrentUser() currentUser: User,
  ) {
    // Get the target user to check permissions
    const targetUser = await this.usersService.findOne(id);

    // Users can only update members of their own organization (unless super_admin)
    if (
      currentUser.role !== UserRole.SUPER_ADMIN &&
      !(await this.usersService.isMemberOf(targetUser.id, currentUser.organizationId))
    ) {
      throw new ForbiddenException('You can only update users in your own organization');
    }

    // Prevent users from modifying their own role or deactivating themselves
    if (id === currentUser.id) {
      if (updateData.role && updateData.role !== currentUser.role) {
        throw new ForbiddenException('You cannot change your own role');
      }
      if (updateData.isActive === false) {
        throw new ForbiddenException('You cannot deactivate your own account');
      }
    }

    // Resolve actual membership role (User.role is not persisted in DB) and platform super-admin status.
    const targetOrgRole = await this.usersService.getRoleInOrganization(
      targetUser.id,
      currentUser.organizationId,
    );
    const targetIsSuperAdmin = await this.usersService.isSuperAdmin(targetUser.id);

    // Only super_admin can modify another admin or a platform super_admin
    if (
      (targetOrgRole === UserRole.ADMIN || targetOrgRole === UserRole.SUPER_ADMIN || targetIsSuperAdmin) &&
      currentUser.role !== UserRole.SUPER_ADMIN &&
      id !== currentUser.id
    ) {
      throw new ForbiddenException('Only super admins can modify admin users');
    }

    // Nobody hands out more access than they hold. `role` arrives in the request body
    // and was written straight through: an organization administrator could set a second
    // account they control to super_admin and come back as the platform operator.
    if (updateData.role) {
      const organization = await this.usersService.organizationOf(currentUser.organizationId);
      assertCanGrantRole(updateData.role, currentUser.role, organization?.accountType);
    }

    // Changing somebody's address changes where their password-reset mail goes, so an
    // administrator could point a member's account at a mailbox they own and take it
    // over with "forgot password". Their address is theirs to change.
    if (updateData.email && updateData.email.toLowerCase() !== targetUser.email.toLowerCase()) {
      throw new ForbiddenException(
        'An email address can only be changed by its owner, from their own settings.',
      );
    }

    return this.usersService.updateUser(id, updateData, currentUser.organizationId);
  }

  /**
   * Withdraw an invitation nobody has answered.
   *
   * Separate from removing a member because there is no account to remove: the row is
   * addressed by the membership's own id, and `@Delete(':id')` below would read that as
   * a user id and find nothing. Declared first so the literal segment wins over it.
   */
  /**
   * Re-send an invitation that has not been answered.
   *
   * Declared before `:id/resend-invitation` for the same reason cancel is: the
   * id here belongs to the membership, not to a user, and most pending invites
   * have no user row at all.
   */
  @Post('invitations/:membershipId/resend')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'Re-send an unanswered invitation with a fresh link' })
  @ApiResponse({ status: 201, description: 'Invitation re-sent' })
  @ApiNotFoundResponse({ description: 'No pending invitation with that id' })
  async resendPendingInvitation(
    @Param('membershipId') membershipId: string,
    @CurrentUser() currentUser: User,
  ) {
    return this.invitations.resend({
      membershipId,
      organizationId: currentUser.organizationId,
      invitedByName: [currentUser.firstName, currentUser.lastName].filter(Boolean).join(' '),
    });
  }

  @Delete('invitations/:membershipId')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'Cancel an invitation that has not been answered' })
  @ApiResponse({ status: 200, description: 'Invitation cancelled' })
  @ApiNotFoundResponse({ description: 'No pending invitation with that id' })
  async cancelInvitation(
    @Param('membershipId') membershipId: string,
    @CurrentUser() currentUser: User,
  ) {
    return this.usersService.cancelInvitation(membershipId, currentUser.organizationId);
  }

  @Get(':id/removal-impact')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  @ApiOperation({ summary: 'What removing this user would leave hanging' })
  async removalImpact(@Param('id') id: string, @CurrentUser() currentUser: User) {
    const targetUser = await this.usersService.findOne(id);

    if (
      currentUser.role !== UserRole.SUPER_ADMIN &&
      !(await this.usersService.isMemberOf(targetUser.id, currentUser.organizationId))
    ) {
      throw new ForbiddenException('You can only inspect users in your own organization');
    }

    const organizationId =
      currentUser.role === UserRole.SUPER_ADMIN && targetUser.organizationId !== currentUser.organizationId
        ? targetUser.organizationId
        : currentUser.organizationId;

    return this.usersService.removalImpact(id, organizationId);
  }

  @Delete(':id')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  @ApiOperation({ summary: 'Soft delete a user (mark as deleted)' })
  @ApiResponse({ status: 200, description: 'User deleted successfully' })
  @ApiForbiddenResponse({ description: 'User does not have permission to delete users' })
  @ApiNotFoundResponse({ description: 'User not found' })
  async deleteUser(
    @Param('id') id: string,
    @CurrentUser() currentUser: User,
  ) {
    // Prevent users from deleting themselves
    if (id === currentUser.id) {
      throw new ForbiddenException('You cannot delete your own account');
    }

    // Get the target user to check permissions
    const targetUser = await this.usersService.findOne(id);

    // Prevent deletion of super admins (check active memberships rather than transient User.role)
    if (await this.usersService.isSuperAdmin(targetUser.id)) {
      throw new ForbiddenException('Super admin accounts cannot be deleted');
    }

    // Deleting the account itself is the platform's call: it wipes their login and
    // takes them out of every workspace, including ones this admin does not run.
    if (currentUser.role === UserRole.SUPER_ADMIN) {
      await this.usersService.deleteUser(id);
      return { message: `User "${targetUser.email}" has been deleted successfully` };
    }

    // A workspace admin removes them from this workspace's team, which is what the
    // Users page asks ("Remove from this organization? They keep their account").
    // removeFromOrganization refuses anyone not on this team, so it is the check too,
    // and it finds switched-off members as well as active ones.
    return this.usersService.removeFromOrganization(id, currentUser.organizationId, currentUser.role);
  }


}
