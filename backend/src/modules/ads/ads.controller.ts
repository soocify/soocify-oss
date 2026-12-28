import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AdActor, AdsService } from './ads.service';
import { MetaCampaignInput } from './meta-ads.provider';
import { AdCampaignInput, DateRange } from './platforms/types';
import { AdNetworksService } from './ad-networks.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../users/entities/user.entity';

@ApiTags('Ads')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('ads')
export class AdsController {
  constructor(private readonly adsService: AdsService) {}

  /** A person in the app, for the ad actions log. */
  private actor(user: User): AdActor {
    const name = [(user as any).firstName, (user as any).lastName].filter(Boolean).join(' ');
    return { type: 'user', id: user.id, label: name || user.email || null };
  }

  // ---- spend limits and the log --------------------------------------------------

  @Get('settings')
  @RequirePermissions('analytics:read')
  @ApiOperation({ summary: 'Ad spend limits for this workspace' })
  getSettings(@CurrentUser() user: User) {
    return this.adsService.getSettings(user.organizationId);
  }

  @Patch('settings')
  @RequirePermissions('developer:manage')
  @ApiOperation({ summary: 'Set ad spend limits, and whether AI assistants may launch ads' })
  updateSettings(
    @CurrentUser() user: User,
    @Body()
    body: {
      currency?: string | null;
      dailyLimit?: number | null;
      monthlyLimit?: number | null;
      maxCampaignDailyBudget?: number | null;
      aiMayLaunch?: boolean;
    },
  ) {
    return this.adsService.updateSettings(user.organizationId, body);
  }

  @Get('actions')
  @RequirePermissions('analytics:read')
  @ApiOperation({ summary: 'Everything done to ads through Soocify, and by whom' })
  listActions(@CurrentUser() user: User, @Query('limit') limit?: string) {
    return this.adsService.listActions(user.organizationId, limit ? parseInt(limit, 10) : 50);
  }

  @Get('overview')
  @RequirePermissions('analytics:read')
  @ApiOperation({ summary: 'Every connected ad platform at once: totals, per-platform, top campaigns, limits in use' })
  overview(@CurrentUser() user: User, @Query('range') range?: DateRange) {
    return this.adsService.overview(user.organizationId, range || 'last_30d');
  }

  // ---- other ad platforms: Google, TikTok, LinkedIn, Pinterest, Snapchat ------------

  @Get('platforms')
  @RequirePermissions('analytics:read')
  @ApiOperation({ summary: 'Ad platforms, whether each is available and connected' })
  listPlatforms(@CurrentUser() user: User) {
    return this.adsService.listAdPlatforms(user.organizationId);
  }

  @Post('platforms/:platform/connect')
  @RequirePermissions('developer:manage')
  @ApiOperation({ summary: 'Start signing in to an ad platform; returns the URL to open' })
  connectPlatform(@CurrentUser() user: User, @Param('platform') platform: string) {
    return this.adsService.connectAdPlatform(user.organizationId, user.id, platform);
  }

  @Delete('platforms/:platform')
  @RequirePermissions('developer:manage')
  @ApiOperation({ summary: 'Disconnect an ad platform' })
  disconnectPlatform(@CurrentUser() user: User, @Param('platform') platform: string) {
    return this.adsService.disconnectAdPlatform(user.organizationId, this.actor(user), platform);
  }

  @Get('platforms/:platform/accounts')
  @RequirePermissions('analytics:read')
  platformAccounts(@CurrentUser() user: User, @Param('platform') platform: string) {
    return this.adsService.networkAccounts(user.organizationId, platform);
  }

  @Get('platforms/:platform/accounts/:accountId/campaigns')
  @RequirePermissions('analytics:read')
  platformCampaigns(
    @CurrentUser() user: User,
    @Param('platform') platform: string,
    @Param('accountId') accountId: string,
    @Query('range') range?: DateRange,
  ) {
    return this.adsService.networkCampaigns(user.organizationId, platform, accountId, range || 'last_30d');
  }

  @Get('platforms/:platform/accounts/:accountId/locations')
  @RequirePermissions('analytics:read')
  platformLocations(
    @CurrentUser() user: User,
    @Param('platform') platform: string,
    @Param('accountId') accountId: string,
    @Query('q') q: string,
  ) {
    return this.adsService.networkLocations(user.organizationId, platform, accountId, q);
  }

  @Post('platforms/:platform/campaigns')
  @RequirePermissions('posts:publish')
  @ApiOperation({ summary: 'Build a campaign on another platform (paused), and optionally launch it' })
  createPlatformCampaign(
    @CurrentUser() user: User,
    @Param('platform') platform: string,
    @Body() body: AdCampaignInput & { launch?: boolean },
  ) {
    return this.adsService.createNetworkCampaign(user.organizationId, this.actor(user), platform, body);
  }

  @Post('platforms/:platform/accounts/:accountId/campaigns/:campaignId/launch')
  @RequirePermissions('posts:publish')
  launchPlatformCampaign(
    @CurrentUser() user: User,
    @Param('platform') platform: string,
    @Param('accountId') accountId: string,
    @Param('campaignId') campaignId: string,
  ) {
    return this.adsService.launchNetworkCampaign(user.organizationId, this.actor(user), platform, accountId, campaignId);
  }

  @Post('platforms/:platform/accounts/:accountId/campaigns/:campaignId/pause')
  @RequirePermissions('posts:publish')
  pausePlatformCampaign(
    @CurrentUser() user: User,
    @Param('platform') platform: string,
    @Param('accountId') accountId: string,
    @Param('campaignId') campaignId: string,
  ) {
    return this.adsService.pauseNetworkCampaign(user.organizationId, this.actor(user), platform, accountId, campaignId);
  }

  @Patch('platforms/:platform/accounts/:accountId/campaigns/:campaignId/budget')
  @RequirePermissions('posts:publish')
  platformBudget(
    @CurrentUser() user: User,
    @Param('platform') platform: string,
    @Param('accountId') accountId: string,
    @Param('campaignId') campaignId: string,
    @Body() body: { dailyBudget: number },
  ) {
    return this.adsService.updateNetworkBudget(user.organizationId, this.actor(user), platform, accountId, campaignId, Number(body?.dailyBudget));
  }

  // ---- building and running --------------------------------------------------------

  @Get('targeting/search')
  @RequirePermissions('analytics:read')
  @ApiOperation({ summary: 'Find interests, countries or cities to target' })
  searchTargeting(
    @CurrentUser() user: User,
    @Query('type') type: 'interest' | 'country' | 'city',
    @Query('q') query: string,
  ) {
    return this.adsService.searchTargeting(user.organizationId, type || 'interest', query);
  }

  @Post('campaigns')
  @RequirePermissions('posts:publish')
  @ApiOperation({ summary: 'Build a campaign (paused), and optionally launch it within the spend limits' })
  createCampaign(
    @CurrentUser() user: User,
    @Body() body: Omit<MetaCampaignInput, 'pageId'> & { pageAccountId?: string; launch?: boolean },
  ) {
    return this.adsService.createCampaign(user.organizationId, this.actor(user), body);
  }

  @Post('campaigns/:id/launch')
  @RequirePermissions('posts:publish')
  @ApiOperation({ summary: 'Start a paused campaign, within the spend limits' })
  launch(@CurrentUser() user: User, @Param('id') id: string) {
    return this.adsService.launchCampaign(user.organizationId, this.actor(user), id);
  }

  @Patch('campaigns/:id/budget')
  @RequirePermissions('posts:publish')
  @ApiOperation({ summary: "Change a campaign's budget; raising it is checked against the limits" })
  updateBudget(
    @CurrentUser() user: User,
    @Param('id') id: string,
    @Body() body: { dailyBudget?: number; lifetimeBudget?: number },
  ) {
    return this.adsService.updateBudget(user.organizationId, this.actor(user), id, body);
  }

  @Get('insights/:id')
  @RequirePermissions('analytics:read')
  @ApiOperation({ summary: 'Results for an ad account (act_…), campaign, ad set or ad' })
  insights(
    @CurrentUser() user: User,
    @Param('id') id: string,
    @Query('datePreset') datePreset?: string,
    @Query('level') level?: 'campaign' | 'adset' | 'ad',
  ) {
    return this.adsService.insights(user.organizationId, id, datePreset, level);
  }

  @Get('accounts')
  @RequirePermissions('analytics:read')
  @ApiOperation({ summary: 'Ad accounts this organization can spend from' })
  listAdAccounts(@CurrentUser() user: User) {
    return this.adsService.listAdAccounts(user.organizationId);
  }

  @Get('campaigns')
  @RequirePermissions('analytics:read')
  @ApiOperation({ summary: 'Campaigns in one ad account, with spend and results' })
  listCampaigns(
    @CurrentUser() user: User,
    @Query('adAccountId') adAccountId: string,
    @Query('datePreset') datePreset?: string,
  ) {
    return this.adsService.listCampaigns(user.organizationId, adAccountId, datePreset);
  }

  @Patch('campaigns/:id/status')
  @RequirePermissions('posts:publish')
  @ApiOperation({ summary: 'Pause or resume a campaign' })
  setCampaignStatus(
    @CurrentUser() user: User,
    @Param('id') id: string,
    @Body() body: { paused: boolean },
  ) {
    return this.adsService.setCampaignStatus(user.organizationId, id, body.paused, this.actor(user));
  }

  @Post('boost')
  @RequirePermissions('posts:publish')
  @ApiOperation({ summary: 'Put budget behind a post that is already published' })
  boostPost(
    @CurrentUser() user: User,
    @Body()
    body: {
      postId: string;
      adAccountId: string;
      dailyBudget: number;
      days: number;
      targeting?: { countries?: string[]; ageMin?: number; ageMax?: number };
    },
  ) {
    return this.adsService.boostPost(user.organizationId, body, this.actor(user));
  }
}

/**
 * Where an ad platform sends the person back after they sign in. Not behind
 * the JWT guard: it is a browser redirect, and the signed state says which
 * workspace and person started it.
 */
@ApiTags('Ads')
@Controller('ads/connect')
export class AdsConnectCallbackController {
  constructor(private readonly networks: AdNetworksService) {}

  @Get(':platform/callback')
  async callback(@Param('platform') platform: string, @Query() query: Record<string, string>, @Res() res: Response) {
    res.redirect(302, await this.networks.handleCallback(platform, query));
  }
}
