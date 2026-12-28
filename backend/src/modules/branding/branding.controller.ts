import { Controller, Get, Patch, Body, Query, UseGuards } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiQuery } from '@nestjs/swagger';
import { BrandingService } from './branding.service';
import { OrganizationBranding } from './branding.entity';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RoleGuard } from '../auth/guards/role.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../users/entities/user.entity';
import { SubscriptionLimitsService } from '../subscriptions/subscription-limits.service';

@ApiTags('branding')
@Controller('branding')
export class BrandingController {
  constructor(private readonly brandingService: BrandingService,
    private readonly subscriptionLimits: SubscriptionLimitsService,) {}

  /**
   * Public on purpose: the login page has to know whose branding to wear before
   * anybody has signed in. Only the presentational fields are exposed.
   */
  @Get('public')
  @ApiOperation({ summary: 'Branding for a hostname, for the sign-in screen' })
  @ApiQuery({ name: 'host', required: true })
  byDomain(@Query('host') host: string) {
    return this.brandingService.byDomain(host || '');
  }

  @Get()
  @UseGuards(JwtAuthGuard, RoleGuard, PermissionsGuard)
  @ApiBearerAuth()
  @RequirePermissions('settings:read')
  @ApiOperation({ summary: 'This organization’s branding' })
  get(@CurrentUser() user: User) {
    return this.brandingService.get(user.organizationId);
  }

  @Patch()
  @UseGuards(JwtAuthGuard, RoleGuard, PermissionsGuard)
  @ApiBearerAuth()
  @RequirePermissions('settings:update')
  @ApiOperation({ summary: 'Change the name, logo, colours and sending address' })
  async update(@CurrentUser() user: User, @Body() body: Partial<OrganizationBranding>) {
    // Reading branding stays open so an organization that downgrades still sees
    // what it had; changing it is the paid part.
    await this.subscriptionLimits.assertCapability(
      user.organizationId,
      'hasWhiteLabel',
      'White-label branding',
    );
    return this.brandingService.update(user.organizationId, body);
  }

  @Get('dns')
  @UseGuards(JwtAuthGuard, RoleGuard, PermissionsGuard)
  @ApiBearerAuth()
  @RequirePermissions('settings:read')
  @ApiOperation({ summary: 'The DNS records needed for a custom domain or sending address' })
  dns(@CurrentUser() user: User) {
    return this.brandingService.dnsInstructions(user.organizationId);
  }
}
