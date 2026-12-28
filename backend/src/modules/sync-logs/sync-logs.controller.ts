import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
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
@UseGuards(JwtAuthGuard)
export class SyncLogsController {
  constructor(private readonly syncLogs: SyncLogsService) {}

  @Get()
  @ApiOperation({ summary: 'Recent sync runs and their failures' })
  @ApiResponse({ status: 200, description: 'Sync log entries, newest first' })
  async recent(
    @CurrentUser() user: User,
    @Query('accountId') accountId?: string,
    @Query('failuresOnly') failuresOnly?: string,
    @Query('limit') limit?: string,
  ) {
    return this.syncLogs.recent(user.organizationId, {
      socialAccountId: accountId,
      failuresOnly: failuresOnly === 'true',
      limit: limit ? Number(limit) : undefined,
    });
  }
}
