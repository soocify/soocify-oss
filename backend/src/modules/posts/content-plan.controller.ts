import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  Request,
  Logger,
  ParseUUIDPipe,
} from '@nestjs/common';
import { OptionalDatePipe, OptionalUuidPipe } from '../analytics/pipes/query-pipes';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ContentPlanService } from './content-plan.service';
import { CreateContentPlanDto } from './dto/create-content-plan.dto';
import { UpdateContentPlanDto } from './dto/update-content-plan.dto';
import { AuthenticatedRequest } from '@/common/interfaces';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';

@ApiTags('content-plans')
@Controller('content-plans')
// Signed in is not enough: a Viewer is read-only. Reads need calendar:read; every
// write below names its own permission, which overrides this default.
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions('calendar:read')
@ApiBearerAuth()
export class ContentPlanController {
  private readonly logger = new Logger(ContentPlanController.name);

  constructor(private readonly contentPlanService: ContentPlanService) {}

  @Get()
  @ApiOperation({ summary: 'Get all content plans' })
  async getContentPlans(
    @Request() req: AuthenticatedRequest,
    @Query('startDate', new OptionalDatePipe('startDate')) startDate?: string,
    @Query('endDate', new OptionalDatePipe('endDate')) endDate?: string,
    @Query('clientId', OptionalUuidPipe) clientId?: string,
    @Query('isFulfilled') isFulfilled?: string,
  ) {
    this.logger.log(`[GET /content-plans] User: ${req.user.id}, Org: ${req.user.organizationId}`);

    const start = startDate ? new Date(startDate) : undefined;
    const end = endDate ? new Date(endDate) : undefined;
    const fulfilled = isFulfilled !== undefined ? isFulfilled === 'true' : undefined;

    return this.contentPlanService.getContentPlans(
      req.user.organizationId,
      start,
      end,
      clientId,
      fulfilled,
    );
  }

  @Get('client/:clientId')
  @ApiOperation({ summary: 'Get content plans for a specific client' })
  async getContentPlansByClient(
    @Request() req: AuthenticatedRequest,
    @Param('clientId', ParseUUIDPipe) clientId: string,
    @Query('startDate', new OptionalDatePipe('startDate')) startDate?: string,
    @Query('endDate', new OptionalDatePipe('endDate')) endDate?: string,
  ) {
    this.logger.log(`[GET /content-plans/client/${clientId}] User: ${req.user.id}`);

    const start = startDate ? new Date(startDate) : undefined;
    const end = endDate ? new Date(endDate) : undefined;

    return this.contentPlanService.getContentPlansByClient(
      req.user.organizationId,
      clientId,
      start,
      end,
    );
  }

  @Post()
  @ApiOperation({ summary: 'Create a new content plan' })
  @RequirePermissions('calendar:write')
  async createContentPlan(
    @Request() req: AuthenticatedRequest,
    @Body() createContentPlanDto: CreateContentPlanDto,
  ) {
    this.logger.log(`[POST /content-plans] User: ${req.user.id}, Org: ${req.user.organizationId}`);

    return this.contentPlanService.createContentPlan(
      req.user.organizationId,
      req.user.id,
      createContentPlanDto,
    );
  }

  @Patch(':planId')
  @ApiOperation({ summary: 'Update a content plan' })
  @RequirePermissions('calendar:update')
  async updateContentPlan(
    @Request() req: AuthenticatedRequest,
    @Param('planId', ParseUUIDPipe) planId: string,
    @Body() updateContentPlanDto: UpdateContentPlanDto,
  ) {
    this.logger.log(`[PATCH /content-plans/${planId}] User: ${req.user.id}`);

    return this.contentPlanService.updateContentPlan(
      planId,
      req.user.organizationId,
      updateContentPlanDto,
    );
  }

  @Post(':planId/fulfill/:postId')
  @ApiOperation({ summary: 'Mark a content plan as fulfilled by a post' })
  @RequirePermissions('calendar:write')
  async fulfillContentPlan(
    @Request() req: AuthenticatedRequest,
    @Param('planId', ParseUUIDPipe) planId: string,
    @Param('postId', ParseUUIDPipe) postId: string,
  ) {
    this.logger.log(`[POST /content-plans/${planId}/fulfill/${postId}] User: ${req.user.id}`);

    return this.contentPlanService.fulfillContentPlan(
      planId,
      req.user.organizationId,
      postId,
    );
  }

  @Delete(':planId')
  @ApiOperation({ summary: 'Delete a content plan' })
  @RequirePermissions('calendar:delete')
  async deleteContentPlan(
    @Request() req: AuthenticatedRequest,
    @Param('planId', ParseUUIDPipe) planId: string,
  ) {
    this.logger.log(`[DELETE /content-plans/${planId}] User: ${req.user.id}`);

    return this.contentPlanService.deleteContentPlan(planId, req.user.organizationId, {
      id: req.user.id,
      role: req.user.role,
    });
  }
}
