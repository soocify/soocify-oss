import { Body, Controller, Get, Module, Put, Query, UseGuards, ParseUUIDPipe } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RoleGuard } from '../auth/guards/role.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { UserRole } from '../../common/enums';
import { ApiUsageMeter } from './api-usage-meter.service';
import { McpUsageMeter } from './mcp-usage-meter.service';
import { ApiUsageInterceptor } from './api-usage.interceptor';
import { UsageAdminService } from './usage-admin.service';
import { McpUsageAdminService } from './mcp-usage-admin.service';
import { parseUsageRange } from './usage-range';
import { XApiMeter } from './x-api-meter.service';
import { XPlanSettings, XUsageAdminService } from './x-usage-admin.service';
import { PlatformModule } from '../platform/platform.module';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../users/entities/user.entity';

/** Optional UUID query parameter: validated when given, ignored when empty. */
const optionalUuid = new ParseUUIDPipe({ optional: true });

@ApiTags('Admin usage')
@ApiBearerAuth()
@Controller('admin/usage')
@UseGuards(JwtAuthGuard, RoleGuard)
@Roles(UserRole.SUPER_ADMIN)
export class UsageAdminController {
  constructor(
    private readonly usage: UsageAdminService,
    private readonly x: XUsageAdminService,
    private readonly mcp: McpUsageAdminService,
  ) {}

  @Get('mcp')
  @ApiOperation({ summary: 'AI assistant (MCP) usage: calls by tool, assistant, organization and connection (super admin)' })
  mcpUsage(
    @Query('days') days?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('organizationId', optionalUuid) organizationId?: string,
  ) {
    return this.mcp.report(parseUsageRange({ days, from, to }), organizationId || undefined);
  }

  @Get('x')
  @ApiOperation({ summary: 'X (Twitter) API calls and estimated cost (super admin)' })
  xUsage(
    @Query('days') days?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('organizationId', optionalUuid) organizationId?: string,
  ) {
    return this.x.usage(parseUsageRange({ days, from, to }), organizationId || undefined);
  }

  @Put('x/rates')
  @ApiOperation({ summary: 'Set what the X API costs, for the estimates (super admin)' })
  setXRates(@Body() body: XPlanSettings, @CurrentUser() user: User) {
    return this.x.setRates(body, user?.id);
  }

  @Get('overview')
  @ApiOperation({ summary: 'Requests, AI and credits per organization (super admin)' })
  overview(
    @Query('days') days?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('q') q?: string,
  ) {
    return this.usage.overview(parseUsageRange({ days, from, to }), q);
  }

  @Get('api')
  @ApiOperation({ summary: 'Requests by day, route, API key and organization (super admin)' })
  api(
    @Query('days') days?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('organizationId', optionalUuid) organizationId?: string,
  ) {
    return this.usage.api(parseUsageRange({ days, from, to }), organizationId || undefined);
  }

  @Get('ai-credit-sales')
  @ApiOperation({ summary: 'AI credits sold, by card or platform credits (super admin)' })
  aiCreditSales(
    @Query('days') days?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('organizationId', optionalUuid) organizationId?: string,
  ) {
    return this.usage.aiCreditSales(parseUsageRange({ days, from, to }), organizationId || undefined);
  }

  @Get('credits')
  @ApiOperation({ summary: 'Platform credit movements (super admin)' })
  credits(
    @Query('days') days?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('organizationId', optionalUuid) organizationId?: string,
    @Query('reason') reason?: string,
    @Query('type') type?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.usage.credits(parseUsageRange({ days, from, to }), {
      organizationId: organizationId || undefined,
      reason,
      type,
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }
}

@Module({
  imports: [PlatformModule],
  controllers: [UsageAdminController],
  providers: [
    ApiUsageMeter,
    McpUsageMeter,
    McpUsageAdminService,
    UsageAdminService,
    // Counts every call to the X API, by hooking axios once at start-up.
    XApiMeter,
    XUsageAdminService,
    // Every request is counted, so the interceptor is global.
    { provide: APP_INTERCEPTOR, useClass: ApiUsageInterceptor },
  ],
  exports: [ApiUsageMeter, McpUsageMeter],
})
export class UsageModule {}
