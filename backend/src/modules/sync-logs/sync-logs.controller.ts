import { BadRequestException, Controller, Get, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';
import { OptionalUuidPipe } from '../analytics/pipes/query-pipes';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RoleGuard } from '../auth/guards/role.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../users/entities/user.entity';
import { SyncLogsService } from './sync-logs.service';

/**
 * Why a channel is quiet.
 *
 * Scoped to the caller's organization at the query, never by a parameter — an id in a
 * query string is a suggestion, and this table names accounts and the errors their
 * tokens produced.
 */
@ApiTags('sync-logs')
@Controller('sync-logs')
@UseGuards(JwtAuthGuard, RoleGuard, PermissionsGuard)
export class SyncLogsController {
  constructor(private readonly syncLogs: SyncLogsService) {}

  @Get()
  @RequirePermissions('social_accounts:read')
  @ApiOperation({ summary: 'Recent sync runs and their failures' })
  @ApiResponse({ status: 200, description: 'Sync log entries, newest first' })
  async recent(
    @CurrentUser() user: User,
    @Query('accountId', OptionalUuidPipe) accountId?: string,
    @Query('failuresOnly') failuresOnly?: string,
    @Query('limit') limit?: string,
  ) {
    let parsedLimit: number | undefined;
    if (limit !== undefined && limit !== '') {
      parsedLimit = Number(limit);
      if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 500) {
        throw new BadRequestException('limit must be an integer between 1 and 500');
      }
    }
    return this.syncLogs.recent(user.organizationId, {
      socialAccountId: accountId,
      failuresOnly: failuresOnly === 'true',
      limit: parsedLimit,
    });
  }
}
