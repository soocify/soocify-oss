import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  Query,
  Request,
  UseGuards,
  Logger,
  ParseUUIDPipe,
  ParseEnumPipe,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { AuthenticatedRequest } from '../../common/interfaces/authenticated-request.interface';
import { CompetitorsService } from './competitors.service';
import { CreateCompetitorDto } from './dto/create-competitor.dto';
import { SetScheduleDto } from './dto/set-schedule.dto';
import { SyncTrigger } from './entities/competitor-sync-run.entity';
import { PlatformType } from '../../common/enums';
import { OptionalDatePipe, QueryInt, OptionalPlatformPipe, OptionalUuidPipe } from '../analytics/pipes/query-pipes';

@ApiTags('competitors')
@Controller('competitors')
// Competitor data costs credits to gather and is commercially sensitive, so reading it
// is a permission like any other. Mutations carry the action they perform.
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions('competitors:read')
@ApiBearerAuth()
export class CompetitorsController {
  private readonly logger = new Logger(CompetitorsController.name);

  constructor(private readonly competitorsService: CompetitorsService) {}

  @Get('platforms')
  @ApiOperation({
    summary: 'Platforms competitors can be tracked on, flagged by whether you are on them',
  })
  async getSupportedPlatforms(@Request() req: AuthenticatedRequest) {
    return this.competitorsService.getSupportedPlatforms(req.user.organizationId);
  }

  @Get()
  @ApiOperation({ summary: 'List tracked competitors' })
  async list(@Request() req: AuthenticatedRequest, @Query('clientId', OptionalUuidPipe) clientId?: string) {
    return this.competitorsService.list(req.user.organizationId, clientId);
  }

  @Get('comparison')
  @ApiOperation({ summary: 'Your performance against each tracked competitor' })
  @ApiResponse({ status: 200, description: 'Per-platform comparison' })
  async getComparison(
    @Request() req: AuthenticatedRequest,
    @QueryInt({ name: 'days', min: 1, max: 3650, clamp: true }) days?: number,
    @Query('clientId', OptionalUuidPipe) clientId?: string,
    @Query('from', new OptionalDatePipe('from')) from?: string,
    @Query('to', new OptionalDatePipe('to')) to?: string,
  ) {
    // from/to describe an explicit window; both are needed, otherwise `days`
    // (a rolling window ending now) applies.
    const range =
      from && to
        ? { from: new Date(from), to: new Date(new Date(to).setHours(23, 59, 59, 999)) }
        : undefined;

    return this.competitorsService.getComparison(
      req.user.organizationId,
      days ?? 30,
      clientId,
      range,
    );
  }

  @Get('timeseries')
  @ApiOperation({ summary: 'Engagement over time for you and each competitor on a platform' })
  async getTimeSeries(
    @Request() req: AuthenticatedRequest,
    @Query('platform', new OptionalPlatformPipe(true)) platform: PlatformType,
    @QueryInt({ name: 'days', min: 1, max: 3650, clamp: true }) days?: number,
    @Query('interval', new ParseEnumPipe(['day', 'week'], { optional: true })) interval?: 'day' | 'week',
    @Query('clientId', OptionalUuidPipe) clientId?: string,
  ) {
    return this.competitorsService.getTimeSeries(
      req.user.organizationId,
      platform,
      days ?? 30,
      interval === 'week' ? 'week' : 'day',
      clientId,
    );
  }

  @Get(':id/posts')
  @ApiOperation({ summary: 'Individual posts captured for one competitor' })
  async getPosts(
    @Request() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @QueryInt({ name: 'days', min: 1, max: 3650, clamp: true }) days?: number,
  ) {
    return this.competitorsService.getPosts(
      id,
      req.user.organizationId,
      days ?? 30,
    );
  }

  @Post()
  @RequirePermissions('competitors:write')
  @ApiOperation({ summary: 'Track a competitor by their public handle' })
  async add(@Request() req: AuthenticatedRequest, @Body() dto: CreateCompetitorDto) {
    this.logger.log(`[POST /competitors] ${dto.platform}/${dto.handle}`);
    return this.competitorsService.add(req.user.organizationId, dto);
  }

  @Post('sync')
  @RequirePermissions('competitors:update')
  @ApiOperation({ summary: 'Refresh every tracked competitor' })
  async syncAll(@Request() req: AuthenticatedRequest, @QueryInt({ name: 'days', min: 1, max: 3650, clamp: true }) days?: number) {
    return this.competitorsService.syncAll(
      req.user.organizationId,
      days ?? 30,
      req.user.id,
    );
  }

  @Post(':id/sync')
  @RequirePermissions('competitors:update')
  @ApiOperation({ summary: 'Refresh one competitor' })
  async sync(
    @Request() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @QueryInt({ name: 'days', min: 1, max: 3650, clamp: true }) days?: number,
  ) {
    return this.competitorsService.sync(
      id,
      req.user.organizationId,
      days ?? 30,
      SyncTrigger.MANUAL,
      req.user.id,
    );
  }

  @Get(':id/runs')
  @ApiOperation({ summary: 'Recent refresh attempts for one competitor, with what each cost' })
  async getRuns(
    @Request() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @QueryInt({ name: 'limit', min: 1, max: 200, clamp: true }) limit?: number,
  ) {
    return this.competitorsService.getSyncRuns(
      id,
      req.user.organizationId,
      limit ?? 20,
    );
  }

  @Get('usage')
  @ApiOperation({ summary: 'What competitor tracking has cost this organization' })
  async getUsage(@Request() req: AuthenticatedRequest, @QueryInt({ name: 'days', min: 1, max: 3650, clamp: true }) days?: number) {
    return this.competitorsService.getUsageSummary(
      req.user.organizationId,
      days ?? 30,
    );
  }

  @Post(':id/schedule')
  @RequirePermissions('competitors:update')
  @ApiOperation({ summary: 'Set or clear this competitor\'s daily refresh' })
  async setSchedule(
    @Request() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SetScheduleDto,
  ) {
    return this.competitorsService.setSchedule(id, req.user.organizationId, dto);
  }

  @Delete(':id')
  @RequirePermissions('competitors:delete')
  @ApiOperation({ summary: 'Stop tracking a competitor' })
  async remove(@Request() req: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    await this.competitorsService.remove(id, req.user.organizationId);
    return { message: 'Competitor removed' };
  }
}
