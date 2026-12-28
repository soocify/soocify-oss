import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RoleGuard } from '../auth/guards/role.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { UserRole } from '../../common/enums';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../users/entities/user.entity';
import { ContentGenerationService } from './content-generation.service';
import { AiProviderService } from './ai-provider.service';
import { AiGenerationWorker } from './ai-generation.worker';
import { GenerateContentDto } from './dto/generate-content.dto';
import { UpdateAiProfileDto } from './dto/update-ai-profile.dto';
import { PostTemplateDto } from './dto/post-template.dto';
import { PostTemplateService } from './post-template.service';
import { BrandLearningService } from './brand-learning.service';
import { AI_CREDIT_COST } from './ai-pricing';
import { AiCreditsService } from './ai-credits.service';
import { AccountAiService } from './account-ai.service';
import { AiUsageAdminService } from './ai-usage-admin.service';
import { parseUsageRange } from '../usage/usage-range';
import { TrainAccountAiDto, UpdateAccountAiProfileDto } from './dto/train-account-ai.dto';
import { ComposePostAiDto } from './dto/compose-post-ai.dto';

/**
 * AI content generation for signed-in users.
 *
 * Every route acts for the organization on the token; nothing takes an
 * organization id from the caller.
 */
@ApiTags('ai')
@Controller('ai')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class AiController {
  constructor(
    private readonly generation: ContentGenerationService,
    private readonly provider: AiProviderService,
    private readonly worker: AiGenerationWorker,
    private readonly templates: PostTemplateService,
    private readonly brandLearning: BrandLearningService,
    private readonly aiCredits: AiCreditsService,
    private readonly accountAi: AccountAiService,
    private readonly usageAdmin: AiUsageAdminService,
  ) {}

  @Get('status')
  @ApiOperation({ summary: 'Whether generation is configured, and what it costs' })
  async status() {
    const configured = await this.provider.isConfigured();
    return {
      configured,
      provider: await this.provider.providerName(),
      // Named so the UI can say which model produced a result.
      textModel: configured ? await this.provider.textModel() : null,
      imageModel: configured ? await this.provider.imageModel() : null,
      videoAvailable: false,
      pricing: AI_CREDIT_COST,
    };
  }

  @Post('admin/test')
  @UseGuards(RoleGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Check the configured AI provider and key with one tiny request (super admin)' })
  testConnection() {
    return this.provider.testConnection();
  }

  @Get('admin/usage')
  @UseGuards(RoleGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'AI tokens, credits and cost per organization (super admin)' })
  adminUsage(
    @Query('days') days?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('q') q?: string,
  ) {
    return this.usageAdmin.overview(parseUsageRange({ days, from, to }), q);
  }

  @Get('admin/usage/:organizationId')
  @UseGuards(RoleGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'One organization\'s AI usage by user and model (super admin)' })
  adminOrganizationUsage(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Query('days') days?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.usageAdmin.organization(organizationId, parseUsageRange({ days, from, to }));
  }

  @Get('profile')
  @ApiOperation({ summary: 'The brand parameters applied to every generation' })
  getProfile(@CurrentUser() user: User, @Query('clientId') clientId?: string) {
    return this.generation.getProfile(user.organizationId, clientId);
  }

  @Put('profile')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Update the brand parameters' })
  updateProfile(
    @CurrentUser() user: User,
    @Body() dto: UpdateAiProfileDto,
    @Query('clientId') clientId?: string,
  ) {
    return this.generation.updateProfile(user.organizationId, dto, clientId);
  }

  @Post('brand/learn')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('posts:write')
  @ApiOperation({
    summary: "Read the organization's (or client's) website and published posts to work out its brand",
  })
  learnBrand(
    @CurrentUser() user: User,
    @Body() body?: { clientId?: string; websiteUrl?: string },
  ) {
    return this.brandLearning.learn(
      user.organizationId,
      user.id,
      body?.clientId,
      body?.websiteUrl,
    );
  }

  // ---- post templates ------------------------------------------------------

  @Get('templates')
  @ApiOperation({ summary: 'The post templates this organization has' })
  listTemplates(@CurrentUser() user: User) {
    return this.templates.list(user.organizationId);
  }

  @Post('templates')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Create a post template' })
  createTemplate(@CurrentUser() user: User, @Body() dto: PostTemplateDto) {
    return this.templates.create(user.organizationId, dto);
  }

  @Put('templates/:id')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Update a post template' })
  updateTemplate(
    @CurrentUser() user: User,
    @Param('id') id: string,
    @Body() dto: PostTemplateDto,
  ) {
    return this.templates.update(user.organizationId, id, dto);
  }

  @Delete('templates/:id')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Delete a post template' })
  deleteTemplate(@CurrentUser() user: User, @Param('id') id: string) {
    return this.templates.remove(user.organizationId, id);
  }

  @Post('generate')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Queue a generation; poll the returned id for the result' })
  async generate(@CurrentUser() user: User, @Body() dto: GenerateContentDto) {
    const record = await this.generation.submit(user.organizationId, user.id, dto);
    // Started now rather than on the next sweep, so the usual case is quick.
    this.worker.dispatch(record.id);
    return record;
  }

  @Get('generations/:id')
  @ApiOperation({ summary: 'One generation, for polling a submission to completion' })
  findOne(@CurrentUser() user: User, @Param('id') id: string) {
    return this.generation.findOne(user.organizationId, id);
  }

  @Get('images')
  @ApiOperation({ summary: 'Every generated image, as usable URLs' })
  images(@CurrentUser() user: User, @Query('limit') limit?: string) {
    return this.generation.listImages(user.organizationId, limit ? parseInt(limit, 10) : 24);
  }

  @Get('generations')
  @ApiOperation({ summary: 'Recent generations, successful and failed' })
  listGenerations(@CurrentUser() user: User, @Query('limit') limit?: string) {
    return this.generation.listGenerations(
      user.organizationId,
      limit ? parseInt(limit, 10) : 25,
    );
  }

  @Get('usage')
  @ApiOperation({ summary: 'Credits and tokens spent on generation' })
  usage(@CurrentUser() user: User, @Query('days') days?: string) {
    return this.generation.usageSummary(
      user.organizationId,
      days ? parseInt(days, 10) : 30,
    );
  }

  // ---- AI usage (unlimited in the self-hosted edition) ----

  @Get('credits')
  @ApiOperation({ summary: 'AI usage this month' })
  getAiCredits(@CurrentUser() user: User) {
    return this.aiCredits.getBalance(user.organizationId);
  }

  // ---- Per-social-account AI training & multimodal post composition ----

  @Get('accounts/:accountId/profile')
  @ApiOperation({ summary: 'Get the trained AI profile for one social account' })
  getAccountAiProfile(@CurrentUser() user: User, @Param('accountId') accountId: string) {
    return this.accountAi.getAccountProfile(user.organizationId, accountId);
  }

  @Put('accounts/:accountId/profile')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Update custom AI voice/training settings for one social account' })
  updateAccountAiProfile(
    @CurrentUser() user: User,
    @Param('accountId') accountId: string,
    @Body() dto: UpdateAccountAiProfileDto,
  ) {
    return this.accountAi.updateAccountProfile(user.organizationId, accountId, dto);
  }

  @Post('accounts/:accountId/train')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('posts:write')
  @ApiOperation({
    summary: 'Train a social account AI profile from its post history (spends AI credits)',
  })
  trainAccountAi(
    @CurrentUser() user: User,
    @Param('accountId') accountId: string,
    @Body() dto: TrainAccountAiDto,
  ) {
    return this.accountAi.trainAccount(user.organizationId, user.id, accountId, dto);
  }

  @Get('compose-history')
  @ApiOperation({ summary: 'Past AI captions, titles, hashtags and first comments, to reuse' })
  composeHistory(
    @CurrentUser() user: User,
    @Query('limit') limit?: string,
    @Query('q') q?: string,
    @Query('offset') offset?: string,
  ) {
    return this.accountAi.composeHistory(
      user.organizationId,
      limit ? parseInt(limit, 10) || 30 : 30,
      q,
      offset ? parseInt(offset, 10) || 0 : 0,
    );
  }

  @Delete('compose-history/:id')
  @ApiOperation({ summary: 'Remove one entry from the AI history' })
  hideComposeHistory(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.accountAi.hideComposeHistory(user.organizationId, id);
  }

  @Post('compose-post')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('posts:write')
  @ApiOperation({
    summary:
      'Generate caption, title, hashtags, first comment & per-account captions from history and image/video frames',
  })
  composePostWithAi(@CurrentUser() user: User, @Body() dto: ComposePostAiDto) {
    return this.accountAi.composePost(user.organizationId, user.id, dto);
  }
}
