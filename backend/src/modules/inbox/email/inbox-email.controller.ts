import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, Res, UseGuards } from '@nestjs/common';
import { Response } from 'express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RoleGuard } from '../../auth/guards/role.guard';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { Public } from '../../auth/decorators/public.decorator';
import { User } from '../../users/entities/user.entity';
import { InboxEmailService } from './inbox-email.service';
import { DraftEmailDto, EmailAccountDto, ImportHistoryDto, SendEmailDto, UpdateEmailAccountDto } from './inbox-email.dto';

/**
 * Email in the inbox. Connecting and changing mailboxes is inbox:manage; sending and
 * AI drafts are inbox:reply, like answering any other conversation. The plan must
 * include "Email from the inbox"; each email sent spends credits.
 */
@ApiTags('Inbox')
@ApiBearerAuth()
@Controller('inbox')
@UseGuards(JwtAuthGuard, RoleGuard, PermissionsGuard)
export class InboxEmailController {
  constructor(private readonly email: InboxEmailService) {}

  @Get('email/accounts')
  @RequirePermissions('inbox:read')
  @ApiOperation({ summary: 'Connected mailboxes, the plan allowance and the cost per email' })
  overview(@CurrentUser() user: User) {
    return this.email.overview(user.organizationId);
  }

  @Post('email/accounts/test')
  @RequirePermissions('inbox:manage')
  @ApiOperation({ summary: 'Check mailbox settings (IMAP and SMTP login) without saving' })
  test(@CurrentUser() user: User, @Body() body: UpdateEmailAccountDto) {
    return this.email.test(user.organizationId, body);
  }

  @Post('email/accounts')
  @RequirePermissions('inbox:manage')
  @ApiOperation({ summary: 'Connect a mailbox' })
  create(@CurrentUser() user: User, @Body() body: EmailAccountDto) {
    return this.email.create(user.organizationId, user.id, body);
  }

  @Post('email/accounts/:id/test')
  @RequirePermissions('inbox:manage')
  @ApiOperation({ summary: 'Check a connected mailbox, with changes from the form' })
  testExisting(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateEmailAccountDto) {
    return this.email.test(user.organizationId, body, id);
  }

  @Patch('email/accounts/:id')
  @RequirePermissions('inbox:manage')
  @ApiOperation({ summary: 'Change a mailbox: servers, password, signature, what to import, pause' })
  update(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateEmailAccountDto) {
    return this.email.update(user.organizationId, id, body);
  }

  @Delete('email/accounts/:id')
  @RequirePermissions('inbox:manage')
  @ApiOperation({ summary: 'Disconnect a mailbox (its email conversations are removed)' })
  async remove(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    await this.email.remove(user.organizationId, id);
    return { deleted: true };
  }

  @Get('email/oauth/:provider/url')
  @RequirePermissions('inbox:manage')
  @ApiOperation({ summary: 'Start OAuth sign-in (Microsoft, Google, Zoho, or Yahoo) for 2-way email sync' })
  oauthUrl(
    @CurrentUser() user: User,
    @Param('provider') provider: string,
    @Query('accountType') accountType?: 'm365' | 'personal',
    @Query('region') region?: string,
    @Query('returnTo') returnTo?: string,
    @Query('accountId') accountId?: string,
  ) {
    return this.email.getOAuthUrl(provider, user.organizationId, user.id, {
      accountType,
      region,
      returnTo,
      accountId,
    });
  }

  @Get('email/oauth/:provider/callback')
  @Public()
  @ApiOperation({ summary: 'Email OAuth callback (Microsoft, Google, Zoho, or Yahoo)' })
  async oauthCallback(
    @Res() res: Response,
    @Param('provider') provider: string,
    @Query('code') code?: string,
    @Query('state') state?: string,
    @Query('error') error?: string,
    @Query('error_description') errorDescription?: string,
    @Query('location') location?: string,
    @Query('accounts-server') accountsServer?: string,
  ) {
    const redirectUrl = await this.email.handleOAuthCallback(provider, {
      code,
      state,
      error,
      errorDescription,
      location,
      accountsServer,
    });
    return res.redirect(redirectUrl);
  }

  @Post('email/accounts/:id/import')
  @RequirePermissions('inbox:manage')
  @ApiOperation({ summary: 'Import past emails since a date (runs in the background)' })
  startImport(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Body() body: ImportHistoryDto) {
    return this.email.startImport(user.organizationId, id, user.id, body);
  }

  @Delete('email/accounts/:id/import')
  @RequirePermissions('inbox:manage')
  @ApiOperation({ summary: 'Stop an email import' })
  cancelImport(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.email.cancelImport(user.organizationId, id);
  }

  @Post('email/accounts/:id/sync')
  @RequirePermissions('inbox:manage')
  @ApiOperation({ summary: 'Read new mail now' })
  sync(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.email.syncNow(user.organizationId, id);
  }

  @Post('email/send')
  @RequirePermissions('inbox:reply')
  @ApiOperation({ summary: 'Send a new email (charged to the credit balance)' })
  send(@CurrentUser() user: User, @Body() body: SendEmailDto) {
    return this.email.send(user.organizationId, user.id, body);
  }

  @Post('email/draft')
  @RequirePermissions('inbox:reply')
  @ApiOperation({ summary: 'Write an email with AI from what is known about the lead (spends AI credits)' })
  draft(@CurrentUser() user: User, @Body() body: DraftEmailDto) {
    return this.email.draft(user.organizationId, user.id, body);
  }

  @Get('leads/:id/emails')
  @RequirePermissions('inbox:read')
  @ApiOperation({ summary: "A lead's email conversations" })
  async leadEmails(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    await this.email.assertCanUseEmail(user.organizationId);
    return this.email.emailsForLead(user.organizationId, id);
  }
}
