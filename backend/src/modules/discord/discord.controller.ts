import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, Res, UseGuards, ParseUUIDPipe } from '@nestjs/common';
import { OptionalUuidPipe } from '../analytics/pipes/query-pipes';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { User } from '../users/entities/user.entity';
import { AutoModPreset, ChannelInput, DiscordService, ModerationAction, RoleInput } from './discord.service';

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** The popup page after Discord sends the person back: tells the opener and closes. */
function resultPage(ok: boolean, title: string, detail: string, account?: unknown) {
  const message = ok
    ? { type: 'oauth-success', platform: 'discord', account }
    : { type: 'oauth-error', platform: 'discord', error: title, errorDescription: detail };
  return `<!DOCTYPE html><html><head><title>${escapeHtml(title)}</title><meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{font-family:-apple-system,Segoe UI,Roboto,sans-serif;background:#0f1012;color:#f4f4f5;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0}
.c{background:#1a1b1f;border:1px solid #2a2b31;border-radius:16px;padding:32px;max-width:420px;text-align:center}h2{margin:12px 0}p{color:#a1a1aa;line-height:1.5}</style></head>
<body><div class="c"><div style="font-size:48px">${ok ? '✅' : '⚠️'}</div><h2>${escapeHtml(title)}</h2><p>${escapeHtml(detail)}</p></div>
<script>try{if(window.opener){window.opener.postMessage(${JSON.stringify(message).replace(/</g, '\\u003c')},'*');setTimeout(function(){window.close()},${ok ? 900 : 4000});}}catch(e){}</script></body></html>`;
}

@ApiTags('discord')
@Controller('discord')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@ApiBearerAuth()
export class DiscordController {
  constructor(private readonly discord: DiscordService) {}

  @Get('status')
  @RequirePermissions('social_accounts:read')
  status() {
    return { configured: this.discord.configured, redirectUri: this.discord.redirectUri };
  }

  @Get('install-url')
  @RequirePermissions('social_accounts:write')
  @ApiOperation({ summary: 'Link that adds the Soocify bot to a Discord server' })
  installUrl(@CurrentUser() user: User, @Query('clientId', OptionalUuidPipe) clientId?: string, @Query('manage') manage?: string) {
    return { url: this.discord.installUrl(user.organizationId, user.id, clientId || undefined, manage === 'true' || manage === '1') };
  }

  @Public()
  @Get('callback')
  async callback(
    @Query('code') code: string,
    @Query('state') state: string,
    @Query('permissions') permissions: string,
    @Query('error') error: string,
    @Query('error_description') errorDescription: string,
    @Res() res: Response,
  ) {
    if (error) {
      return res.status(400).send(resultPage(false, 'Discord was not connected', errorDescription || 'The install was cancelled.'));
    }
    try {
      const account = await this.discord.completeInstall(code, state, permissions);
      return res.send(
        resultPage(true, `${account.accountName} connected`, 'You can close this window.', {
          id: account.id,
          platform: account.platform,
          accountName: account.accountName,
        }),
      );
    } catch (err: any) {
      return res.status(400).send(resultPage(false, 'Discord was not connected', err?.message || 'Something went wrong.'));
    }
  }

  @Get('servers')
  @RequirePermissions('social_accounts:read')
  servers(@CurrentUser() user: User) {
    return this.discord.servers(user.organizationId);
  }

  @Get('accounts/:id/channels')
  @RequirePermissions('posts:read')
  channels(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.discord.channels(user.organizationId, id);
  }

  @Patch('accounts/:id/channel')
  @RequirePermissions('social_accounts:write')
  setChannel(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Body() body: { channelId: string }) {
    return this.discord.setDefaultChannel(user.organizationId, id, body?.channelId);
  }

  @Get('accounts/:id/stats')
  @RequirePermissions('analytics:read')
  stats(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.discord.stats(user.organizationId, id);
  }

  @Post('accounts/:id/messages')
  @RequirePermissions('posts:write')
  send(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { channelId?: string; content: string; mediaUrls?: string[]; replyTo?: string },
  ) {
    return this.discord.sendMessage(user.organizationId, id, body || ({} as any));
  }

  @Get('accounts/:id/channels/:channelId/messages')
  @RequirePermissions('posts:read')
  messages(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Param('channelId') channelId: string, @Query('limit') limit?: string) {
    return this.discord.recentMessages(user.organizationId, id, channelId, Number(limit) || 25);
  }

  @Patch('accounts/:id/channels/:channelId/messages/:messageId')
  @RequirePermissions('posts:write')
  edit(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('channelId') channelId: string,
    @Param('messageId') messageId: string,
    @Body() body: { content: string },
  ) {
    return this.discord.editMessage(user.organizationId, id, channelId, messageId, body?.content || '');
  }

  @Delete('accounts/:id/channels/:channelId/messages/:messageId')
  @RequirePermissions('posts:write')
  remove(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Param('channelId') channelId: string, @Param('messageId') messageId: string) {
    return this.discord.deleteMessage(user.organizationId, id, channelId, messageId);
  }

  @Put('accounts/:id/channels/:channelId/pins/:messageId')
  @RequirePermissions('posts:write')
  pin(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Param('channelId') channelId: string, @Param('messageId') messageId: string) {
    return this.discord.pin(user.organizationId, id, channelId, messageId, true);
  }

  @Delete('accounts/:id/channels/:channelId/pins/:messageId')
  @RequirePermissions('posts:write')
  unpin(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Param('channelId') channelId: string, @Param('messageId') messageId: string) {
    return this.discord.pin(user.organizationId, id, channelId, messageId, false);
  }

  @Get('accounts/:id/events')
  @RequirePermissions('posts:read')
  events(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.discord.events(user.organizationId, id);
  }

  @Post('accounts/:id/events')
  @RequirePermissions('posts:write')
  createEvent(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Body() body: any) {
    return this.discord.createEvent(user.organizationId, id, body || {});
  }

  @Delete('accounts/:id/events/:eventId')
  @RequirePermissions('posts:write')
  deleteEvent(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Param('eventId') eventId: string) {
    return this.discord.deleteEvent(user.organizationId, id, eventId);
  }

  @Get('accounts/:id/roles')
  @RequirePermissions('social_accounts:read')
  roles(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.discord.roles(user.organizationId, id);
  }

  @Get('accounts/:id/members')
  @RequirePermissions('social_accounts:write')
  members(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Query('q') q: string) {
    return this.discord.findMembers(user.organizationId, id, q);
  }

  @Post('accounts/:id/moderation')
  @RequirePermissions('social_accounts:write')
  moderate(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { action: ModerationAction; userId: string; minutes?: number; roleId?: string; reason?: string; deleteMessageHours?: number },
  ) {
    return this.discord.moderate(user.organizationId, id, body);
  }

  /* ---------- Building the server ---------- */

  @Get('accounts/:id/structure')
  @RequirePermissions('social_accounts:read')
  structure(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.discord.structure(user.organizationId, id);
  }

  @Post('accounts/:id/channels')
  @RequirePermissions('social_accounts:write')
  createChannel(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Body() body: ChannelInput) {
    return this.discord.createChannel(user.organizationId, id, body || {});
  }

  @Patch('accounts/:id/channels/:channelId')
  @RequirePermissions('social_accounts:write')
  updateChannel(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Param('channelId') channelId: string, @Body() body: ChannelInput) {
    return this.discord.updateChannel(user.organizationId, id, channelId, body || {});
  }

  @Delete('accounts/:id/channels/:channelId')
  @RequirePermissions('social_accounts:write')
  deleteChannel(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Param('channelId') channelId: string) {
    return this.discord.deleteChannel(user.organizationId, id, channelId);
  }

  @Put('accounts/:id/channels/:channelId/access')
  @RequirePermissions('social_accounts:write')
  channelAccess(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('channelId') channelId: string,
    @Body() body: { roleId?: string; allow?: string[]; deny?: string[]; reset?: boolean },
  ) {
    return this.discord.setChannelAccess(user.organizationId, id, channelId, body || {});
  }

  @Post('accounts/:id/roles')
  @RequirePermissions('social_accounts:write')
  createRole(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Body() body: RoleInput) {
    return this.discord.createRole(user.organizationId, id, body || {});
  }

  @Patch('accounts/:id/roles/:roleId')
  @RequirePermissions('social_accounts:write')
  updateRole(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Param('roleId') roleId: string, @Body() body: RoleInput) {
    return this.discord.updateRole(user.organizationId, id, roleId, body || {});
  }

  @Delete('accounts/:id/roles/:roleId')
  @RequirePermissions('social_accounts:write')
  deleteRole(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Param('roleId') roleId: string) {
    return this.discord.deleteRole(user.organizationId, id, roleId);
  }

  @Post('accounts/:id/rules')
  @RequirePermissions('social_accounts:write')
  rules(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Body() body: { rules: string[]; title?: string; channelId?: string }) {
    return this.discord.postRules(user.organizationId, id, body || ({} as any));
  }

  @Get('accounts/:id/automod')
  @RequirePermissions('social_accounts:read')
  automod(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.discord.autoModRules(user.organizationId, id);
  }

  @Post('accounts/:id/automod')
  @RequirePermissions('social_accounts:write')
  createAutomod(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Body() body: { preset: AutoModPreset } & Record<string, any>) {
    return this.discord.createAutoModRule(user.organizationId, id, body);
  }

  @Delete('accounts/:id/automod/:ruleId')
  @RequirePermissions('social_accounts:write')
  deleteAutomod(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Param('ruleId') ruleId: string) {
    return this.discord.deleteAutoModRule(user.organizationId, id, ruleId);
  }

  @Patch('accounts/:id/server')
  @RequirePermissions('social_accounts:write')
  updateServer(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Body() body: any) {
    return this.discord.updateServer(user.organizationId, id, body || {});
  }

  @Post('accounts/:id/invites')
  @RequirePermissions('posts:write')
  invite(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Body() body: { channelId?: string; maxAgeHours?: number; maxUses?: number }) {
    return this.discord.createInvite(user.organizationId, id, body || {});
  }
}
