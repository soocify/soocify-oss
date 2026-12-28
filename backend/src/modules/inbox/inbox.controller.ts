import {
  ParseUUIDPipe,
  Controller,
  Delete,
  Get,
  Post,
  Patch,
  Param,
  Body,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiResponse, ApiQuery } from '@nestjs/swagger';
import { InboxService } from './inbox.service';
import { InboxSyncService } from './inbox-sync.service';
import { InboxAutoReplyService, InboxAutoReplySettings } from './inbox-auto-reply.service';
import { ConfigService } from '@nestjs/config';
import { FAST_POLL_MINUTES, POLL_MINUTES, inboxDelivery } from './inbox-delivery';
import { SubscriptionLimitsService } from '../subscriptions/subscription-limits.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RoleGuard } from '../auth/guards/role.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../users/entities/user.entity';
import { InboxChannel, InboxThreadStatus } from './entities/inbox-thread.entity';
import { PlatformType } from '../../common/enums';

@ApiTags('inbox')
@Controller('inbox')
@UseGuards(JwtAuthGuard, RoleGuard, PermissionsGuard)
@ApiBearerAuth()
export class InboxController {
  constructor(
    private readonly inboxService: InboxService,
    private readonly syncService: InboxSyncService,
    private readonly subscriptionLimits: SubscriptionLimitsService,
    private readonly autoReply: InboxAutoReplyService,
    private readonly config: ConfigService,
  ) {}

  @Get('threads')
  @RequirePermissions('inbox:read')
  @ApiOperation({ summary: 'List conversations across every connected account' })
  @ApiQuery({ name: 'channel', required: false, enum: InboxChannel })
  @ApiQuery({ name: 'platform', required: false, enum: PlatformType })
  @ApiQuery({ name: 'status', required: false, enum: InboxThreadStatus })
  @ApiQuery({ name: 'unreadOnly', required: false, type: Boolean })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiResponse({ status: 200, description: 'Conversations, newest activity first' })
  async findThreads(
    @CurrentUser() user: User,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('channel') channel?: InboxChannel,
    @Query('platform') platform?: PlatformType,
    @Query('status') status?: InboxThreadStatus,
    @Query('unreadOnly') unreadOnly?: string,
    @Query('assignedToMe') assignedToMe?: string,
    @Query('search') search?: string,
  ) {
    // "Comments, messages and reviews in one inbox" is a paid line on the pricing
    // page and had no guard behind it.
    await this.subscriptionLimits.assertCapability(
      user.organizationId,
      'hasInbox',
      'The unified inbox',
    );
    return this.inboxService.findThreads(user.organizationId, {
      page: page ? parseInt(page, 10) : undefined,
      limit: limit ? parseInt(limit, 10) : undefined,
      channel,
      platform,
      status,
      unreadOnly: unreadOnly === 'true',
      assignedToUserId: assignedToMe === 'true' ? user.id : undefined,
      search,
    });
  }

  @Get('unread')
  @RequirePermissions('inbox:read')
  @ApiOperation({ summary: 'Unread conversation counts, by channel' })
  unreadSummary(@CurrentUser() user: User) {
    return this.inboxService.unreadSummary(user.organizationId);
  }

  @Get('capabilities')
  @RequirePermissions('inbox:read')
  @ApiOperation({ summary: 'Which conversation types each platform supports' })
  capabilities() {
    return this.inboxService.capabilities();
  }

  @Get('delivery')
  @RequirePermissions('inbox:read')
  @ApiOperation({ summary: 'Per platform: live (webhook) or checked on a timer, and when last checked' })
  async delivery(@CurrentUser() user: User) {
    const settings = await this.autoReply.getSettings(user.organizationId);
    return this.inboxService.deliveryStatus(
      user.organizationId,
      (platform) => inboxDelivery(platform, this.config),
      settings.enabled ? FAST_POLL_MINUTES : POLL_MINUTES,
    );
  }

  @Get('auto-reply')
  @RequirePermissions('inbox:read')
  @ApiOperation({ summary: 'AI reply settings for comments and messages' })
  getAutoReply(@CurrentUser() user: User) {
    return this.autoReply.getSettingsForClient(user.organizationId);
  }

  @Post('auto-reply/test-source')
  @RequirePermissions('inbox:manage')
  @ApiOperation({ summary: 'Try a live-data source for AI replies and see what it returns' })
  testSource(@CurrentUser() user: User, @Body() body: any) {
    return this.autoReply.testSource(user.organizationId, body);
  }

  @Post('threads/:id/ai-paused')
  @RequirePermissions('inbox:reply')
  @ApiOperation({ summary: 'Stop or resume AI replies for one conversation' })
  setAiPaused(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Body() body: { paused?: boolean }) {
    return this.autoReply.setThreadPaused(user.organizationId, id, body?.paused !== false);
  }

  @Patch('auto-reply')
  @RequirePermissions('inbox:manage')
  @ApiOperation({ summary: 'Turn AI replies on or off, and choose how they work' })
  async updateAutoReply(@CurrentUser() user: User, @Body() body: Partial<InboxAutoReplySettings>) {
    await this.subscriptionLimits.assertCapability(user.organizationId, 'hasInbox', 'The unified inbox');
    return this.autoReply.updateSettings(user.organizationId, body);
  }

  @Post('threads/:id/suggest-reply')
  @RequirePermissions('inbox:reply')
  @ApiOperation({ summary: 'Have the AI draft a reply to the latest message (1 AI credit)' })
  suggestReply(@CurrentUser() user: User, @Param('id') id: string) {
    return this.autoReply.suggestNow(user.organizationId, id, user.id);
  }

  @Delete('threads/:id/suggestion')
  @RequirePermissions('inbox:reply')
  @ApiOperation({ summary: 'Dismiss the AI-drafted reply' })
  dismissSuggestion(@CurrentUser() user: User, @Param('id') id: string) {
    return this.autoReply.dismiss(user.organizationId, id);
  }

  @Get('threads/:id')
  @RequirePermissions('inbox:read')
  @ApiOperation({ summary: 'One conversation with its messages' })
  findThread(@CurrentUser() user: User, @Param('id') id: string) {
    return this.inboxService.findThread(user.organizationId, id);
  }

  @Post('threads/:id/reply')
  @RequirePermissions('inbox:reply')
  @ApiOperation({ summary: 'Reply, sent back to the platform the thread came from' })
  @ApiResponse({ status: 201, description: 'Reply sent' })
  @ApiResponse({ status: 400, description: 'The platform rejected the reply' })
  reply(@CurrentUser() user: User, @Param('id') id: string, @Body() body: { text: string }) {
    return this.inboxService.reply(user.organizationId, id, body.text, user.id);
  }

  @Delete('messages/:messageId')
  @RequirePermissions('inbox:reply')
  @ApiOperation({ summary: 'Delete a failed outbound message or comment from the thread' })
  deleteFailedMessage(@CurrentUser() user: User, @Param('messageId') messageId: string) {
    return this.inboxService.deleteFailedMessage(user.organizationId, messageId);
  }

  @Patch('threads/:id/read')
  @RequirePermissions('inbox:read')
  @ApiOperation({ summary: 'Mark a conversation as read' })
  markRead(@CurrentUser() user: User, @Param('id') id: string) {
    return this.inboxService.markRead(user.organizationId, id);
  }

  @Patch('threads/:id/status')
  @RequirePermissions('inbox:manage')
  @ApiOperation({ summary: 'Open, hold or close a conversation' })
  setStatus(
    @CurrentUser() user: User,
    @Param('id') id: string,
    @Body() body: { status: InboxThreadStatus },
  ) {
    return this.inboxService.setStatus(user.organizationId, id, body.status);
  }

  @Patch('threads/:id/assign')
  @RequirePermissions('inbox:manage')
  @ApiOperation({ summary: 'Hand a conversation to a team member' })
  assign(
    @CurrentUser() user: User,
    @Param('id') id: string,
    @Body() body: { userId: string | null },
  ) {
    return this.inboxService.assign(user.organizationId, id, body.userId ?? null);
  }

  @Post('sync')
  @RequirePermissions('inbox:manage')
  @ApiOperation({ summary: 'Pull conversations from every connected account now' })
  @ApiResponse({ status: 201, description: 'How many new messages were found' })
  sync(@CurrentUser() user: User, @Body() body?: { since?: string; platform?: PlatformType }) {
    return this.syncService.syncOrganization(
      user.organizationId,
      body?.since,
      body?.platform,
      user.id,
    );
  }
}
