import { Controller, Get, Post, Delete, Param, Body, UseGuards } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { DeveloperService, WEBHOOK_EVENTS } from './developer.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RoleGuard } from '../auth/guards/role.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../users/entities/user.entity';
import { SubscriptionLimitsService } from '../subscriptions/subscription-limits.service';

@ApiTags('developer')
@Controller('developer')
@UseGuards(JwtAuthGuard, RoleGuard, PermissionsGuard)
@ApiBearerAuth()
export class DeveloperController {
  constructor(private readonly developerService: DeveloperService,
    private readonly subscriptionLimits: SubscriptionLimitsService,) {}

  @Get('events')
  @RequirePermissions('developer:read')
  @ApiOperation({ summary: 'Events a webhook endpoint can subscribe to' })
  events() {
    return { events: WEBHOOK_EVENTS };
  }

  // API keys ------------------------------------------------------------------

  @Get('keys')
  @RequirePermissions('developer:read')
  @ApiOperation({ summary: 'API keys, without the keys themselves' })
  listKeys(@CurrentUser() user: User) {
    return this.developerService.listKeys(user.organizationId);
  }

  @Post('keys')
  @RequirePermissions('developer:manage')
  @ApiOperation({ summary: 'Create an API key — shown once, never again' })
  @ApiResponse({ status: 201, description: 'The key, in plaintext, for the only time' })
  async createKey(
    @CurrentUser() user: User,
    @Body() body: { name: string; scopes?: string[]; expiresAt?: string },
  ) {
    // Gated on issuing a key rather than on listing: an organization that
    // downgrades keeps seeing the keys it already has, and can revoke them,
    // but cannot mint new ones.
    await this.subscriptionLimits.assertCapability(
      user.organizationId,
      'hasApiAccess',
      'API access',
    );
    return this.developerService.createKey(user.organizationId, body, user.id);
  }

  @Delete('keys/:id')
  @RequirePermissions('developer:manage')
  @ApiOperation({ summary: 'Revoke a key' })
  revokeKey(@CurrentUser() user: User, @Param('id') id: string) {
    return this.developerService.revokeKey(user.organizationId, id);
  }

  // Webhook endpoints ---------------------------------------------------------

  @Get('webhooks')
  @RequirePermissions('developer:read')
  @ApiOperation({ summary: 'Where events are being sent' })
  listEndpoints(@CurrentUser() user: User) {
    return this.developerService.listEndpoints(user.organizationId);
  }

  @Post('webhooks')
  @RequirePermissions('developer:manage')
  @ApiOperation({ summary: 'Send events to an https endpoint' })
  createEndpoint(
    @CurrentUser() user: User,
    @Body() body: { url: string; events?: string[]; description?: string },
  ) {
    return this.developerService.createEndpoint(user.organizationId, body);
  }

  @Post('webhooks/:id/test')
  @RequirePermissions('developer:manage')
  @ApiOperation({ summary: 'Send a test delivery' })
  testEndpoint(@CurrentUser() user: User, @Param('id') id: string) {
    return this.developerService.testEndpoint(user.organizationId, id);
  }

  @Delete('webhooks/:id')
  @RequirePermissions('developer:manage')
  removeEndpoint(@CurrentUser() user: User, @Param('id') id: string) {
    return this.developerService.removeEndpoint(user.organizationId, id);
  }
}
