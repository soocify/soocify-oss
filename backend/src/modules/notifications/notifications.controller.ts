import { Controller, Get, Put, Post, Patch, Delete, Body, Param, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';
import { OptionalDatePipe, QueryInt } from '../analytics/pipes/query-pipes';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import {
  NotificationPreferencesService,
  NotificationPreferences,
} from './notification-preferences.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RoleGuard } from '../auth/guards/role.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { UserRole } from '../../common/enums';
import { PerformanceReportService } from './performance-report.service';
import { MarketingEmailService, MarketingEmailPayload } from './marketing-email.service';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../users/entities/user.entity';
import { PushService } from './push.service';
import { RegisterDeviceDto, UnregisterDeviceDto } from './dto/device.dto';
import { InAppNotificationsService } from './in-app-notifications.service';

@ApiTags('notifications')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('notifications')
export class NotificationsController {
  constructor(
    private readonly preferencesService: NotificationPreferencesService,
    private readonly performanceReportService: PerformanceReportService,
    private readonly marketingEmailService: MarketingEmailService,
    private readonly pushService: PushService,
    private readonly inApp: InAppNotificationsService,
  ) {}

  // ---- In-app notification centre (live updates arrive over the socket) ----

  @Get()
  @ApiOperation({ summary: 'In-app notifications for the active organization, newest first' })
  list(
    @CurrentUser() user: User,
    @QueryInt({ name: 'limit', min: 1, max: 100, clamp: true }) limit?: number,
    @Query('before', new OptionalDatePipe('before')) before?: string,
  ) {
    return this.inApp.list(user.id, user.organizationId, { limit, before });
  }

  @Get('unread-count')
  @ApiOperation({ summary: 'Unread in-app notifications' })
  async unreadCount(@CurrentUser() user: User) {
    return { unreadCount: await this.inApp.unreadCount(user.id, user.organizationId) };
  }

  @Post('read-all')
  @ApiOperation({ summary: 'Mark every in-app notification read' })
  readAll(@CurrentUser() user: User) {
    return this.inApp.markAllRead(user.id, user.organizationId);
  }

  @Patch(':id/read')
  @ApiOperation({ summary: 'Mark one in-app notification read' })
  read(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.inApp.markRead(user.id, user.organizationId, id);
  }

  @Get('preferences')
  @ApiOperation({ summary: "Get the current user's notification preferences" })
  async getPreferences(@CurrentUser() user: User) {
    return this.preferencesService.get(user.id);
  }

  @Put('preferences')
  @ApiOperation({ summary: "Update the current user's notification preferences" })
  async updatePreferences(
    @CurrentUser() user: User,
    @Body() body: Partial<NotificationPreferences>,
  ) {
    return this.preferencesService.update(user.id, body);
  }

  /**
   * Send a product update to everyone who opted into marketing email.
   * Platform owners only; pass dryRun to see the audience without sending.
   */
  @Post('marketing-email')
  @UseGuards(RoleGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Broadcast a product update to opted-in users' })
  async sendMarketingEmail(@Body() payload: MarketingEmailPayload) {
    return this.marketingEmailService.send(payload);
  }

  /** Run a performance report now rather than waiting for its cron. */
  @Post('reports/run')
  @UseGuards(RoleGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Send weekly or monthly performance reports immediately' })
  async runReport(@Body() body: { period?: 'weekly' | 'monthly' }) {
    const period = body?.period === 'monthly' ? 'monthly' : 'weekly';
    await this.performanceReportService.sendReports(period);
    return { message: `${period} reports dispatched` };
  }

  // ---- Devices (push notifications) ---------------------------------------

  /**
   * Register this installation for push.
   *
   * Called on sign-in and whenever the platform rotates the token, which it does
   * on its own schedule — so the client is expected to call this more than once
   * per install, and re-registering is deliberately idempotent.
   */
  @Post('devices')
  @ApiOperation({ summary: 'Register a device for push notifications' })
  async registerDevice(@CurrentUser() user: User, @Body() dto: RegisterDeviceDto) {
    const device = await this.pushService.register({
      userId: user.id,
      organizationId: user.organizationId,
      token: dto.token,
      platform: dto.platform,
      appVersion: dto.appVersion ?? null,
      deviceName: dto.deviceName ?? null,
    });
    return { id: device.id, registered: true };
  }

  /** Called on sign-out. Silences this device without touching the others. */
  @Delete('devices')
  @ApiOperation({ summary: 'Unregister a device from push notifications' })
  async unregisterDevice(@CurrentUser() user: User, @Body() dto: UnregisterDeviceDto) {
    return this.pushService.unregister(user.id, dto.token);
  }

  @Get('devices')
  @ApiOperation({ summary: 'Devices registered for push on this account' })
  async listDevices(@CurrentUser() user: User) {
    const devices = await this.pushService.listDevices(user.id);
    return devices.map((d) => ({
      id: d.id,
      platform: d.platform,
      deviceName: d.deviceName,
      appVersion: d.appVersion,
      lastSeenAt: d.lastSeenAt,
    }));
  }

  /** Whether push can actually be delivered, for the health page. */
  @Get('push/status')
  @UseGuards(RoleGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Whether push notifications are configured' })
  async pushStatus() {
    return { configured: await this.pushService.isConfigured() };
  }
}
