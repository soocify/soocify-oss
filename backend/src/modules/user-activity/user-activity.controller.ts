import { parsePaging } from '../../common/utils/pagination.util';
import { BadRequestException, Controller, Get, Query, Res, UseGuards } from '@nestjs/common';
import { Response } from 'express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../users/entities/user.entity';
import { UserActivityService } from './user-activity.service';
import { RoleGuard } from '../auth/guards/role.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { UserRole } from '../../common/enums';
import { ActivityCategory } from './activity-label';

const CATEGORIES: ActivityCategory[] = ['security', 'posts', 'accounts', 'media', 'billing', 'workspace', 'other'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Query filters for the workspace view, checked rather than trusted. */
function filtersFrom(query: { userId?: string; category?: string; from?: string; to?: string }) {
  const date = (value?: string) => {
    if (!value) return undefined;
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) throw new BadRequestException(`Not a date: ${value}`);
    return parsed;
  };
  if (query.userId && !UUID.test(query.userId)) throw new BadRequestException('Unknown person.');
  if (query.category && !CATEGORIES.includes(query.category as ActivityCategory)) {
    throw new BadRequestException('Unknown category.');
  }
  return {
    userId: query.userId || undefined,
    category: (query.category as ActivityCategory) || undefined,
    from: date(query.from),
    to: date(query.to),
  };
}

/**
 * Your own history, and your workspace's.
 *
 * `GET activity` needs nothing beyond being signed in: every account reads its
 * own history, and the user id comes from the token, never a parameter.
 * `GET activity/organization*` is for workspace admins, and the workspace too
 * comes from the session.
 */
@ApiTags('activity')
@Controller('activity')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class UserActivityController {
  constructor(private readonly activity: UserActivityService) {}

  @Get()
  @ApiOperation({ summary: 'Your own recent activity, newest first' })
  list(
    @CurrentUser() user: User,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.activity.listForUser(user.id, {
      ...parsePaging(page, limit, { limit: 25, maxLimit: 500 }),
    });
  }

  /**
   * Everything done in the workspace you are in, for its owner. The workspace is
   * the one on your session, never a parameter, so nobody can read another's.
   */
  @Get('organization')
  @UseGuards(RoleGuard)
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  @ApiOperation({ summary: "Your workspace's activity (workspace admins)" })
  organization(
    @CurrentUser() user: User,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('userId') userId?: string,
    @Query('category') category?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.activity.listForOrganization(user.organizationId, {
      ...parsePaging(page, limit, { limit: 50, maxLimit: 500 }),
      ...filtersFrom({ userId, category, from, to }),
    });
  }

  @Get('organization/people')
  @UseGuards(RoleGuard)
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  @ApiOperation({ summary: 'People with activity in your workspace, for filtering' })
  organizationPeople(@CurrentUser() user: User) {
    return this.activity.organizationPeople(user.organizationId);
  }

  @Get('organization/export')
  @UseGuards(RoleGuard)
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  @ApiOperation({ summary: "Download your workspace's activity as CSV" })
  async exportOrganization(
    @Res() res: Response,
    @CurrentUser() user: User,
    @Query('userId') userId?: string,
    @Query('category') category?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    // Sent directly: the global response wrapper would turn the CSV into JSON.
    const csv = await this.activity.exportForOrganization(user.organizationId, filtersFrom({ userId, category, from, to }));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="team-activity.csv"');
    res.send(`\uFEFF${csv}`);
  }
}
