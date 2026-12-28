import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RoleGuard } from '../auth/guards/role.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../users/entities/user.entity';
import { SubscriptionLimitsService } from '../subscriptions/subscription-limits.service';
import { InboxLeadsService } from './inbox-leads.service';
import {
  CreateInboxLeadDto,
  LeadSettingsDto,
  ListInboxLeadsQueryDto,
  UpdateInboxLeadDto,
} from './dto/inbox-lead.dto';

/**
 * Leads: potential customers found in the inbox. Part of the inbox, so the same plan
 * capability and the inbox permissions apply: reading needs inbox:read, changing
 * leads inbox:reply (the people who answer customers), settings inbox:manage.
 */
@ApiTags('Inbox')
@ApiBearerAuth()
@Controller('inbox')
@UseGuards(JwtAuthGuard, RoleGuard, PermissionsGuard)
export class InboxLeadsController {
  constructor(
    private readonly leads: InboxLeadsService,
    private readonly subscriptionLimits: SubscriptionLimitsService,
  ) {}

  private requireInbox(user: User): Promise<void> {
    return this.subscriptionLimits.assertCapability(user.organizationId, 'hasInbox', 'The unified inbox');
  }

  @Get('leads')
  @RequirePermissions('inbox:read')
  @ApiOperation({ summary: 'List leads, with counts per status' })
  async list(@CurrentUser() user: User, @Query() query: ListInboxLeadsQueryDto) {
    await this.requireInbox(user);
    return this.leads.list(user.organizationId, query);
  }

  @Get('leads/settings')
  @RequirePermissions('inbox:read')
  @ApiOperation({ summary: 'Lead capture settings' })
  getSettings(@CurrentUser() user: User) {
    return this.leads.getSettings(user.organizationId);
  }

  @Patch('leads/settings')
  @RequirePermissions('inbox:manage')
  @ApiOperation({ summary: 'Lead settings: auto-capture, ignore list, pipeline stages and workflow rules' })
  async updateSettings(@CurrentUser() user: User, @Body() body: LeadSettingsDto) {
    await this.requireInbox(user);
    return this.leads.updateSettings(user.organizationId, body);
  }

  @Get('leads/export')
  @RequirePermissions('inbox:read')
  @ApiOperation({ summary: 'Download leads as CSV' })
  async export(
    @CurrentUser() user: User,
    @Res() res: Response,
    @Query('status') status?: string,
  ) {
    await this.requireInbox(user);
    const filter = status && /^[a-z0-9_]{1,20}$/.test(status) ? status : undefined;
    // Sent directly: the global response wrapper would turn the CSV into JSON.
    const csv = await this.leads.exportCsv(user.organizationId, filter);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="leads.csv"');
    res.send(`\uFEFF${csv}`);
  }

  @Post('leads')
  @RequirePermissions('inbox:reply')
  @ApiOperation({ summary: 'Add a lead by hand' })
  async create(@CurrentUser() user: User, @Body() body: CreateInboxLeadDto) {
    await this.requireInbox(user);
    return this.leads.create(user.organizationId, body, user.id);
  }

  @Get('leads/:id')
  @RequirePermissions('inbox:read')
  @ApiOperation({ summary: 'One lead' })
  async get(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    await this.requireInbox(user);
    return this.leads.get(user.organizationId, id);
  }

  @Get('leads/:id/activity')
  @RequirePermissions('inbox:read')
  @ApiOperation({ summary: "A lead's conversations: its chat, and every email with its address" })
  async activity(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    await this.requireInbox(user);
    return this.leads.activity(user.organizationId, id);
  }

  @Patch('leads/:id')
  @RequirePermissions('inbox:reply')
  @ApiOperation({ summary: 'Update a lead: status, contact details, value, notes, owner' })
  async update(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateInboxLeadDto) {
    await this.requireInbox(user);
    return this.leads.update(user.organizationId, id, body);
  }

  @Delete('leads/:id')
  @RequirePermissions('inbox:reply')
  @ApiOperation({ summary: 'Delete a lead (the conversation stays)' })
  async remove(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    await this.requireInbox(user);
    await this.leads.remove(user.organizationId, id);
    return { deleted: true };
  }

  @Get('threads/:id/lead')
  @RequirePermissions('inbox:read')
  @ApiOperation({ summary: 'The lead saved from this conversation, if any' })
  async threadLead(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    await this.requireInbox(user);
    return { lead: await this.leads.findByThread(user.organizationId, id) };
  }

  @Post('threads/:id/lead')
  @RequirePermissions('inbox:reply')
  @ApiOperation({ summary: 'Save this conversation as a lead (filled in from the chat)' })
  async saveThreadAsLead(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    await this.requireInbox(user);
    return this.leads.createFromThread(user.organizationId, id, user.id);
  }
}
