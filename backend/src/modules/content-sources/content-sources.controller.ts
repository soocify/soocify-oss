import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Query,
  Body,
  UseGuards,
  ParseUUIDPipe,
} from '@nestjs/common';
import { OptionalUuidPipe } from '../analytics/pipes/query-pipes';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { ContentSourcesService } from './content-sources.service';
import {
  CreateFeedDto,
  CreateHashtagSetDto,
  UpdateFeedDto,
  UpdateHashtagSetDto,
} from './dto/content-sources.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RoleGuard } from '../auth/guards/role.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../users/entities/user.entity';

@ApiTags('content-sources')
@Controller('content-sources')
@UseGuards(JwtAuthGuard, RoleGuard, PermissionsGuard)
@ApiBearerAuth()
export class ContentSourcesController {
  constructor(private readonly service: ContentSourcesService) {}

  // Hashtag collections -------------------------------------------------------

  @Get('hashtags')
  @RequirePermissions('hashtags:read')
  @ApiOperation({ summary: 'Saved hashtag sets, most used first' })
  listHashtags(
    @CurrentUser() user: User,
    @Query('clientId', OptionalUuidPipe) clientId?: string,
  ) {
    return this.service.listHashtags(user.organizationId, clientId);
  }

  @Get('hashtags/search')
  @RequirePermissions('hashtags:read')
  @ApiOperation({ summary: 'Search saved, post, and related hashtags' })
  searchHashtags(
    @CurrentUser() user: User,
    @Query('q') q?: string,
    @Query('platform') platform?: string,
  ) {
    return this.service.searchHashtags(user.organizationId, q || '', platform);
  }

  @Post('hashtags')
  @RequirePermissions('hashtags:write')
  @ApiOperation({ summary: 'Save a set of hashtags' })
  createHashtags(
    @CurrentUser() user: User,
    @Body() body: CreateHashtagSetDto,
  ) {
    return this.service.createHashtags(user.organizationId, body);
  }

  @Patch('hashtags/:id')
  @RequirePermissions('hashtags:update')
  updateHashtags(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateHashtagSetDto,
  ) {
    return this.service.updateHashtags(user.organizationId, id, body);
  }

  @Delete('hashtags/:id')
  @RequirePermissions('hashtags:delete')
  removeHashtags(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.removeHashtags(user.organizationId, id);
  }

  @Post('hashtags/:id/use')
  @RequirePermissions('hashtags:read')
  @ApiOperation({ summary: 'Take a set into a post, and count the use' })
  useHashtags(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.recordHashtagUse(user.organizationId, id);
  }

  // Feeds ---------------------------------------------------------------------

  @Get('feeds')
  @RequirePermissions('feeds:read')
  @ApiOperation({ summary: 'Connected feeds and what they have imported' })
  listFeeds(@CurrentUser() user: User) {
    return this.service.listFeeds(user.organizationId);
  }

  @Post('feeds')
  @RequirePermissions('feeds:write')
  @ApiOperation({ summary: 'Connect an RSS or Atom feed' })
  @ApiResponse({ status: 201, description: 'Feed connected, with how many items it holds' })
  @ApiResponse({ status: 400, description: 'The feed could not be read' })
  createFeed(
    @CurrentUser() user: User,
    @Body() body: CreateFeedDto,
  ) {
    return this.service.createFeed(user.organizationId, body);
  }

  @Patch('feeds/:id')
  @RequirePermissions('feeds:update')
  updateFeed(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateFeedDto) {
    return this.service.updateFeed(user.organizationId, id, body);
  }

  @Delete('feeds/:id')
  @RequirePermissions('feeds:delete')
  removeFeed(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.removeFeed(user.organizationId, id);
  }

  @Post('feeds/:id/import')
  @RequirePermissions('feeds:update')
  @ApiOperation({ summary: 'Check this feed now' })
  importNow(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.importNow(user.organizationId, id);
  }

  @Get('feeds/:id/items')
  @RequirePermissions('feeds:read')
  @ApiOperation({ summary: 'What this feed has imported' })
  feedItems(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.feedItems(user.organizationId, id);
  }
}
