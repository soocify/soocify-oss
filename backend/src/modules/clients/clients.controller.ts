import { RoleGuard } from '../auth/guards/role.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { UserRole } from '../../common/enums';
import { Controller, Get, Post, Body, Patch, Param, Delete, UseGuards, ParseUUIDPipe } from '@nestjs/common';
import { AddClientTeamMemberDto, UpdateClientTeamMemberDto } from './dto/client-team-member.dto';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { ClientsService } from './clients.service';
import { CreateClientDto } from './dto/create-client.dto';
import { UpdateClientDto } from './dto/update-client.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { SubscriptionLimitGuard } from '../../common/guards/subscription-limit.guard';
import { CheckSubscriptionLimit } from '../../common/decorators/check-subscription-limit.decorator';
import { SubscriptionLimitType } from '../subscriptions/subscription-limits.service';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../users/entities/user.entity';

@ApiTags('clients')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('clients')
export class ClientsController {
  constructor(private readonly clientsService: ClientsService) {}

  @UseGuards(RoleGuard)

  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)

  @Post()
  @ApiOperation({ summary: 'Create a new client' })
  @ApiResponse({ status: 201, description: 'Client created successfully' })
  @ApiResponse({ status: 409, description: 'Client with this slug already exists' })
  @UseGuards(SubscriptionLimitGuard)
  @CheckSubscriptionLimit(SubscriptionLimitType.CLIENTS)
  async create(@Body() createClientDto: CreateClientDto, @CurrentUser() user: User) {
    return this.clientsService.create(user.organizationId, createClientDto);
  }

  @Get()
  @ApiOperation({ summary: 'Get all clients for the organization' })
  @ApiResponse({ status: 200, description: 'List of clients' })
  async findAll(@CurrentUser() user: User) {
    return this.clientsService.findAll(user.organizationId);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a client by ID' })
  @ApiResponse({ status: 200, description: 'Client details' })
  @ApiResponse({ status: 404, description: 'Client not found' })
  async findOne(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: User) {
    return this.clientsService.findOne(id, user.organizationId);
  }

  @Get('slug/:slug')
  @ApiOperation({ summary: 'Get a client by slug' })
  @ApiResponse({ status: 200, description: 'Client details' })
  @ApiResponse({ status: 404, description: 'Client not found' })
  async findBySlug(@Param('slug') slug: string, @CurrentUser() user: User) {
    return this.clientsService.findBySlug(slug, user.organizationId);
  }

  @UseGuards(RoleGuard)

  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)

  @Patch(':id')
  @ApiOperation({ summary: 'Update a client' })
  @ApiResponse({ status: 200, description: 'Client updated successfully' })
  @ApiResponse({ status: 404, description: 'Client not found' })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() updateClientDto: UpdateClientDto,
    @CurrentUser() user: User,
  ) {
    return this.clientsService.update(id, user.organizationId, updateClientDto);
  }

  @UseGuards(RoleGuard)

  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a client' })
  @ApiResponse({ status: 200, description: 'Client deleted successfully' })
  @ApiResponse({ status: 400, description: 'Cannot delete client with social accounts' })
  @ApiResponse({ status: 404, description: 'Client not found' })
  async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: User) {
    await this.clientsService.remove(id, user.organizationId);
    return { message: 'Client deleted successfully' };
  }

  @UseGuards(RoleGuard)

  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)

  @Post(':id/deactivate')
  @ApiOperation({ summary: 'Deactivate a client' })
  @ApiResponse({ status: 200, description: 'Client deactivated successfully' })
  async deactivate(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: User) {
    return this.clientsService.deactivate(id, user.organizationId);
  }

  @Get(':id/team-members')
  @ApiOperation({ summary: 'Get assigned and available team members for a client' })
  async getTeamMembers(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: User) {
    return this.clientsService.getTeamMembers(id, user.organizationId);
  }

  @UseGuards(RoleGuard)

  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)

  @Post(':id/team-members')
  @ApiOperation({ summary: 'Assign a team member to a client' })
  async assignTeamMember(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: AddClientTeamMemberDto,
    @CurrentUser() user: User,
  ) {
    return this.clientsService.assignTeamMember(
      id,
      user.organizationId,
      body.userId,
      body.accessRole || 'editor',
    );
  }

  @UseGuards(RoleGuard)

  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)

  @Patch(':id/team-members/:userId')
  @ApiOperation({ summary: 'Update a team member access role for a client' })
  async updateTeamMemberRole(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() body: UpdateClientTeamMemberDto,
    @CurrentUser() user: User,
  ) {
    return this.clientsService.updateTeamMemberRole(
      id,
      user.organizationId,
      userId,
      body.accessRole,
    );
  }

  @UseGuards(RoleGuard)

  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)

  @Delete(':id/team-members/:userId')
  @ApiOperation({ summary: 'Remove a team member from a client' })
  async removeTeamMember(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @CurrentUser() user: User,
  ) {
    return this.clientsService.removeTeamMember(id, user.organizationId, userId);
  }

  @UseGuards(RoleGuard)

  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)

  @Post(':id/activate')
  @ApiOperation({ summary: 'Activate a client' })
  @ApiResponse({ status: 200, description: 'Client activated successfully' })
  async activate(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: User) {
    return this.clientsService.activate(id, user.organizationId);
  }
}
