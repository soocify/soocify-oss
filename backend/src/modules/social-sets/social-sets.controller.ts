import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { OptionalUuidPipe } from '../analytics/pipes/query-pipes';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RoleGuard } from '../auth/guards/role.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../users/entities/user.entity';
import { SocialSetsService } from './social-sets.service';
import { ReorderSocialSetsDto, SocialSetDto } from './dto/social-set.dto';

@ApiTags('social-sets')
@Controller('social-sets')
@UseGuards(JwtAuthGuard, RoleGuard, PermissionsGuard)
@ApiBearerAuth()
export class SocialSetsController {
  constructor(private readonly sets: SocialSetsService) {}

  @Get()
  @RequirePermissions('posts:read')
  @ApiOperation({ summary: 'Saved groups of accounts to post to together' })
  list(@CurrentUser() user: User, @Query('clientId', OptionalUuidPipe) clientId?: string) {
    return this.sets.list(user.organizationId, clientId || undefined);
  }

  @Post()
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Save a group of accounts as a social set' })
  create(@CurrentUser() user: User, @Body() body: SocialSetDto) {
    return this.sets.create(user.organizationId, user.id, body || {});
  }

  @Patch('order')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Reorder social sets' })
  async reorder(@CurrentUser() user: User, @Body() body: ReorderSocialSetsDto) {
    await this.sets.reorder(user.organizationId, Array.isArray(body?.ids) ? body.ids.slice(0, 100) : []);
    return { success: true };
  }

  @Patch(':id')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Rename a social set or change its accounts' })
  update(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Body() body: SocialSetDto) {
    return this.sets.update(user.organizationId, id, body || {});
  }

  @Delete(':id')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Delete a social set (the accounts are not affected)' })
  async remove(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    await this.sets.remove(user.organizationId, id);
    return { success: true };
  }
}
