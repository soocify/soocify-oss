import { Controller, Get, Param, Query, UseGuards, Res } from '@nestjs/common';
import { Response } from 'express';
import { ApiOperation, ApiQuery } from '@nestjs/swagger';
import { AnalyticsService } from './analytics.service';
import { AnalyticsExportService } from './analytics-export.service';
import { allMetricSupport } from './metric-support';
import { PostAnalyticsResponse } from './dto/post-analytics.response';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../users/entities/user.entity';
import { ContentAnalysisAgent } from './agents/content-analysis.agent';
import { SubscriptionLimitsService } from '../subscriptions/subscription-limits.service';

@Controller('analytics')
// Reading analytics is a permission, not something every member has. Until this guard
// was added the page was hidden from some roles by the menu and served to all of them by
// the API — which is not access control, it is decoration.
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions('analytics:read')
export class AnalyticsController {
  constructor(
    private readonly analyticsService: AnalyticsService,
    private readonly contentAnalysisAgent: ContentAnalysisAgent,
    private readonly exportService: AnalyticsExportService,
    private readonly subscriptionLimits: SubscriptionLimitsService,
  ) {}

  /**
   * How far back this organization may read, for the client to render its range
   * picker honestly. The clamp below is what actually enforces it.
   */
  @Get('retention')
  @ApiOperation({ summary: "The plan's analytics retention window" })
  async getRetention(@CurrentUser() user: User) {
    return this.subscriptionLimits.getAnalyticsWindow(user.organizationId);
  }

  @Get('metric-support')
  async getMetricSupport() {
    // Declared before the parameterised routes below so 'metric-support' is not read
    // as an id. No organization scoping: this is a statement about the platforms
    // themselves, identical for everyone.
    return allMetricSupport();
  }

  @Get('dashboard')
  async getDashboard(
    @CurrentUser() user: User,
    @Query('clientId') clientId?: string,
  ) {
    // The dashboard takes no date parameters, so the plan's window is passed in
    // rather than clamped out of a request that never carried one.
    const { analyticsDays } = await this.subscriptionLimits.getAnalyticsWindow(
      user.organizationId,
    );
    return this.analyticsService.getDashboard(
      user.organizationId,
      analyticsDays,
      clientId,
    );
  }

  @Get()
  async getAnalytics(
    @CurrentUser() user: User,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('clientId') clientId?: string,
    @Query('socialAccountId') socialAccountId?: string,
  ) {
    return this.analyticsService.getAnalytics(
      user.organizationId,
      {
        startDate: await this.subscriptionLimits.clampAnalyticsStart(
          user.organizationId,
          startDate ? new Date(startDate) : undefined,
        ),
        endDate: endDate ? new Date(endDate) : undefined,
        clientId,
        socialAccountId,
      }
    );
  }

  @Get('posts/:postId')
  async getPostAnalytics(
    @CurrentUser() user: User,
    @Param('postId') postId: string,
  ): Promise<any> {
    return this.analyticsService.getPostAnalytics(postId, user.organizationId);
  }

  @Get('social-accounts/:socialAccountId')
  async getSocialAccountAnalytics(
    @CurrentUser() user: User,
    @Param('socialAccountId') socialAccountId: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    return this.analyticsService.getSocialAccountAnalytics(
      socialAccountId,
      user.organizationId,
      {
        startDate: await this.subscriptionLimits.clampAnalyticsStart(
          user.organizationId,
          startDate ? new Date(startDate) : undefined,
        ),
        endDate: endDate ? new Date(endDate) : undefined,
      }
    );
  }

  @Get('client/:clientId')
  async getClientAnalytics(
    @CurrentUser() user: User,
    @Param('clientId') clientId: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    return this.analyticsService.getClientAnalytics(
      clientId,
      user.organizationId,
      {
        startDate: await this.subscriptionLimits.clampAnalyticsStart(
          user.organizationId,
          startDate ? new Date(startDate) : undefined,
        ),
        endDate: endDate ? new Date(endDate) : undefined,
      }
    );
  }

  @Get('export')
  @ApiOperation({ summary: 'Published posts and their numbers, as a CSV' })
  @ApiQuery({ name: 'startDate', required: false })
  @ApiQuery({ name: 'endDate', required: false })
  @ApiQuery({ name: 'clientId', required: false })
  @ApiQuery({ name: 'socialAccountId', required: false })
  @ApiQuery({ name: 'platform', required: false })
  async exportCsv(
    @CurrentUser() user: User,
    @Res() res: Response,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('clientId') clientId?: string,
    @Query('socialAccountId') socialAccountId?: string,
    @Query('platform') platform?: string,
  ) {
    // Exporting the raw numbers is the concrete thing "advanced analytics" buys:
    // the charts stay on every plan, taking the data away with you does not.
    await this.subscriptionLimits.assertCapability(
      user.organizationId,
      'hasAdvancedAnalytics',
      'Analytics export',
    );

    const csv = await this.exportService.exportPosts(user.organizationId, {
      startDate: await this.subscriptionLimits.clampAnalyticsStart(
        user.organizationId,
        startDate ? new Date(startDate) : undefined,
      ),
      endDate: endDate ? new Date(endDate) : undefined,
      clientId,
      socialAccountId,
      platform,
    });

    const scope = platform ? `${platform.toLowerCase()}-` : '';
    const filename = `soocify-analytics-${scope}${new Date().toISOString().slice(0, 10)}.csv`;

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    // Excel reads a bare UTF-8 CSV as Latin-1 and mangles every accent; the BOM
    // is what stops "Ståhl" arriving as "StÃ¥hl".
    res.send('\uFEFF' + csv);
  }

  @Get('insights')
  async getContentInsights(
    @CurrentUser() user: User,
    @Query('days') days?: string,
  ) {
    const requested = days ? parseInt(days) : 90;
    const { analyticsDays } = await this.subscriptionLimits.getAnalyticsWindow(
      user.organizationId,
    );
    const daysToAnalyze =
      analyticsDays === -1 ? requested : Math.min(requested, analyticsDays);
    return this.contentAnalysisAgent.generateInsights(
      user.organizationId,
      daysToAnalyze,
    );
  }
}
