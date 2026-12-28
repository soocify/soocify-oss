import { Controller, Get, Post, Delete, Patch, Body, UseGuards, Param, Query, NotFoundException } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiResponse, ApiQuery, ApiForbiddenResponse } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RoleGuard } from '../auth/guards/role.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { User } from '../users/entities/user.entity';
import { OrganizationsService } from './organizations.service';
import { UpdateOrganizationDto } from './dto/update-organization.dto';
import { CreateClientDto } from './dto/create-client.dto';
import { AccountType, UserRole } from '../../common/enums';

@ApiTags('organizations')
@Controller('organizations')
export class OrganizationsController {
  constructor(private readonly organizationsService: OrganizationsService) {}

  @Get('/')
  @UseGuards(JwtAuthGuard, RoleGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'List all organizations with filters and pagination',
  })
  @ApiQuery({ name: 'page', required: false, type: Number, description: 'Page number (default: 1)' })
  @ApiQuery({ name: 'limit', required: false, type: Number, description: 'Items per page (default: 10)' })
  @ApiQuery({ name: 'search', required: false, type: String, description: 'Search by name, slug, or email' })
  @ApiQuery({ name: 'accountType', required: false, enum: AccountType, description: 'Filter by account type' })
  @ApiQuery({ name: 'isActive', required: false, type: Boolean, description: 'Filter by active status' })
  @ApiResponse({
    status: 200,
    description: 'Organizations listed successfully',
  })
  @ApiForbiddenResponse({
    description: 'User does not have permission to list organizations',
  })
  async listOrganizations(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('search') search?: string,
    @Query('accountType') accountType?: AccountType,
    @Query('isActive') isActive?: string,
  ) {
    return this.organizationsService.findAllWithFilters({
      page: page ? parseInt(page, 10) : 1,
      limit: limit ? parseInt(limit, 10) : 10,
      search,
      accountType,
      isActive: isActive !== undefined ? isActive === 'true' : undefined,
    });
  }

  @Get('pending-approval')
  @UseGuards(JwtAuthGuard, RoleGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List organizations awaiting approval (Platform Admin only)' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'accountType', required: false, type: String, description: 'Filter by account type key' })
  @ApiQuery({ name: 'status', required: false, type: String, description: 'pending (default), approved or rejected' })
  async listPendingApproval(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('accountType') accountType?: string,
    @Query('status') status?: string,
  ) {
    return this.organizationsService.findPendingApproval({
      page: page ? parseInt(page, 10) : undefined,
      limit: limit ? parseInt(limit, 10) : undefined,
      accountType,
      status,
    });
  }

  @Post(':id/approve')
  @UseGuards(JwtAuthGuard, RoleGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Approve an organization so it can publish (Platform Admin only)' })
  async approveOrganization(@Param('id') id: string, @CurrentUser() admin: User) {
    return this.organizationsService.approve(id, admin.id);
  }

  @Post(':id/reject')
  @UseGuards(JwtAuthGuard, RoleGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Reject an organization, blocking publishing (Platform Admin only)' })
  async rejectOrganization(
    @Param('id') id: string,
    @CurrentUser() admin: User,
    @Body() body: { reason?: string },
  ) {
    return this.organizationsService.reject(id, admin.id, body?.reason);
  }

  @Post(':id/revert-to-pending')
  @UseGuards(JwtAuthGuard, RoleGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Put a decided account back under review (Platform Admin only)' })
  async revertOrganizationToPending(@Param('id') id: string, @CurrentUser() admin: User) {
    return this.organizationsService.revertToPending(id, admin.id);
  }

  @Get('current')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get current organization' })
  @ApiResponse({ status: 200, description: 'Current organization details' })
  async getCurrentOrganization(@CurrentUser() user: User) {
    return this.organizationsService.getCurrentOrganization(user.organizationId);
  }

  @Get('by-slug/:slug')
  @ApiOperation({ summary: 'Get organization by slug' })
  @ApiResponse({ status: 200, description: 'Organization found' })
  @ApiResponse({ status: 404, description: 'Organization not found' })
  // NOTE: This endpoint is public to support login flow, but consider implementing
  // rate limiting to prevent abuse. See THROTTLE_TTL and THROTTLE_LIMIT in .env
  async getOrganizationBySlug(@Param('slug') slug: string) {
    const organization = await this.organizationsService.findBySlug(slug);
    if (!organization) {
      throw new NotFoundException('Organization not found');
    }
    // Public and unauthenticated: only what a login page could show. The full row
    // carries billing address, tax ids, Stripe ids, credit balance and settings.
    const { id, name, slug: orgSlug, logoUrl, accountType } = organization as any;
    return { id, name, slug: orgSlug, logoUrl, accountType };
  }

  @Get('check-exists')
  @ApiOperation({ summary: 'Check if organization exists by slug' })
  @ApiResponse({ status: 200, description: 'Organization exists status' })
  // NOTE: This endpoint is public to support login flow, but consider implementing
  // rate limiting to prevent abuse. See THROTTLE_TTL and THROTTLE_LIMIT in .env
  async checkOrganizationExists(@Query('slug') slug: string) {
    const exists = await this.organizationsService.existsBySlug(slug);
    return { exists };
  }

  @Patch('current')
  @UseGuards(JwtAuthGuard, RoleGuard)
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update current organization' })
  @ApiResponse({ status: 200, description: 'Organization updated successfully' })
  async updateCurrentOrganization(
    @CurrentUser() user: User,
    @Body() updateDto: UpdateOrganizationDto,
  ) {
    return this.organizationsService.update(user.organizationId, updateDto);
  }

  @Get('current/members')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get organization members' })
  @ApiResponse({ status: 200, description: 'List of organization members' })
  async getOrganizationMembers(@CurrentUser() user: User) {
    return this.organizationsService.getMembers(user.organizationId);
  }

  @Get('clients')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get agency clients' })
  @ApiResponse({ status: 200, description: 'List of clients' })
  async getClients(@CurrentUser() user: User) {
    return this.organizationsService.getClients(user.organizationId);
  }

  @Get('clients/:clientId')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get a single client' })
  @ApiResponse({ status: 200, description: 'Client details' })
  @ApiResponse({ status: 404, description: 'Client not found' })
  async getClient(
    @CurrentUser() user: User,
    @Param('clientId') clientId: string,
  ) {
    return this.organizationsService.getClient(user.organizationId, clientId);
  }

  @Post('clients')
  @UseGuards(JwtAuthGuard, RoleGuard)
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create a new client' })
  @ApiResponse({ status: 201, description: 'Client created successfully' })
  @ApiResponse({ status: 403, description: 'Only agencies can create clients' })
  async createClient(
    @CurrentUser() user: User,
    @Body() createClientDto: CreateClientDto,
  ) {
    return this.organizationsService.createClient(
      user.organizationId,
      createClientDto,
    );
  }

  @Delete('clients/:clientId')
  @UseGuards(JwtAuthGuard, RoleGuard)
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Delete a client' })
  @ApiResponse({ status: 200, description: 'Client deleted successfully' })
  @ApiResponse({ status: 403, description: 'Unauthorized to delete this client' })
  async deleteClient(
    @CurrentUser() user: User,
    @Param('clientId') clientId: string,
  ) {
    await this.organizationsService.deleteClient(user.organizationId, clientId);
    return { message: 'Client deleted successfully' };
  }

  // ============================================
  // ADMIN ENDPOINTS (must be at the end due to :id parameter)
  // ============================================

  @Get(':id')
  @UseGuards(JwtAuthGuard, RoleGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get organization by ID with full details (admin)' })
  @ApiResponse({ status: 200, description: 'Organization details with stats, users, clients, and social accounts' })
  @ApiResponse({ status: 404, description: 'Organization not found' })
  async getOrganizationById(@Param('id') id: string) {
    return this.organizationsService.getOrganizationDetailsForAdmin(id);
  }

  @Patch(':id/status')
  @UseGuards(JwtAuthGuard, RoleGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update organization status (admin)' })
  @ApiResponse({ status: 200, description: 'Organization status updated' })
  async updateOrganizationStatus(
    @Param('id') id: string,
    @Body('isActive') isActive: boolean,
  ) {
    return this.organizationsService.updateStatus(id, isActive);
  }

  @Patch(':id/plan')
  @UseGuards(JwtAuthGuard, RoleGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update organization plan (admin)' })
  @ApiResponse({ status: 200, description: 'Organization plan updated' })
  async updateOrganizationPlan(
    @Param('id') id: string,
    @Body('plan') plan: string,
  ) {
    return this.organizationsService.updatePlan(id, plan);
  }
}