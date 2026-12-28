import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../users/entities/user.entity';
import { NotificationLogService } from './notification-log.service';

/** Which emails this organization was sent, and which ones failed. */
@ApiTags('notification-logs')
@Controller('notification-logs')
@UseGuards(JwtAuthGuard)
export class NotificationLogController {
  constructor(private readonly logs: NotificationLogService) {}

  @Get()
  @ApiOperation({ summary: 'Recent notification emails, newest first' })
  async recent(
    @CurrentUser() user: User,
    @Query('relatedId') relatedId?: string,
    @Query('failuresOnly') failuresOnly?: string,
    @Query('limit') limit?: string,
  ) {
    return this.logs.recent(user.organizationId, {
      relatedId,
      failuresOnly: failuresOnly === 'true',
      limit: limit ? Number(limit) : undefined,
    });
  }
}
