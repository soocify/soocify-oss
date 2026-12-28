import {
  Controller,
  Get,
  Post as HttpPost,
  Patch,
  Delete,
  Param,
  Body,
  Query,
  UseGuards,
  ParseUUIDPipe,
} from '@nestjs/common';
import { OptionalUuidPipe } from '../analytics/pipes/query-pipes';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiResponse, ApiQuery } from '@nestjs/swagger';
import { ContentCategoriesService } from './content-categories.service';
import {
  AddCategoryPostDto,
  AddVariationDto,
  CreateCategoryDto,
  UpdateCategoryDto,
} from './dto/content-category.dto';
import { BestTimesService } from './best-times.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RoleGuard } from '../auth/guards/role.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../users/entities/user.entity';

@ApiTags('content-categories')
@Controller('content-categories')
@UseGuards(JwtAuthGuard, RoleGuard, PermissionsGuard)
@ApiBearerAuth()
export class ContentCategoriesController {
  constructor(
    private readonly service: ContentCategoriesService,
    private readonly bestTimesService: BestTimesService,
  ) {}

  @Get()
  @RequirePermissions('categories:read')
  @ApiOperation({ summary: 'Categories, their posting times and queue depth' })
  @ApiQuery({ name: 'clientId', required: false })
  findAll(
    @CurrentUser() user: User,
    @Query('clientId', OptionalUuidPipe) clientId?: string,
  ) {
    return this.service.findAll(user.organizationId, clientId);
  }

  @HttpPost()
  @RequirePermissions('categories:write')
  @ApiOperation({ summary: 'Create a category and its posting times' })
  @ApiResponse({ status: 201, description: 'Category created' })
  create(@CurrentUser() user: User, @Body() body: CreateCategoryDto) {
    return this.service.create(user.organizationId, body);
  }

  @Get('best-times')
  @RequirePermissions('categories:read')
  @ApiOperation({ summary: 'When this organization’s posts have done best, as weekly slots' })
  @ApiQuery({ name: 'socialAccountId', required: false })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  bestTimes(
    @CurrentUser() user: User,
    @Query('socialAccountId', OptionalUuidPipe) socialAccountId?: string,
    @Query('limit') limit?: string,
  ) {
    return this.bestTimesService.suggest(user.organizationId, {
      socialAccountId,
      limit: limit ? parseInt(limit, 10) : undefined,
    });
  }

  @Get(':id')
  @RequirePermissions('categories:read')
  findOne(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.findOne(user.organizationId, id);
  }

  @Patch(':id')
  @RequirePermissions('categories:update')
  @ApiOperation({ summary: 'Rename a category, recolour it, or change its posting times' })
  update(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateCategoryDto) {
    return this.service.update(user.organizationId, id, body);
  }

  @Delete(':id')
  @RequirePermissions('categories:delete')
  @ApiOperation({ summary: 'Delete a category (its posts stay in the library)' })
  remove(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.remove(user.organizationId, id);
  }

  @Get(':id/queue')
  @RequirePermissions('categories:read')
  @ApiOperation({ summary: 'What is waiting in this category, in the order it goes out' })
  queue(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.queue(user.organizationId, id);
  }

  @HttpPost(':id/posts')
  @RequirePermissions('categories:update')
  @ApiOperation({ summary: 'Put a post into this category’s queue' })
  addPost(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: AddCategoryPostDto,
  ) {
    return this.service.addPost(user.organizationId, id, body.postId, body.expiresAt ?? undefined);
  }

  @Delete('posts/:postId')
  @RequirePermissions('categories:update')
  @ApiOperation({ summary: 'Take a post out of its queue' })
  removePost(@CurrentUser() user: User, @Param('postId', ParseUUIDPipe) postId: string) {
    return this.service.removePost(user.organizationId, postId);
  }

  @HttpPost('fill')
  @RequirePermissions('categories:schedule')
  @ApiOperation({ summary: 'Fill upcoming slots now instead of waiting for the sweep' })
  fill(@CurrentUser() user: User) {
    return this.service.fillNow(user.organizationId);
  }

  // Variations ---------------------------------------------------------------

  @Get('posts/:postId/variations')
  @RequirePermissions('categories:read')
  @ApiOperation({ summary: 'Alternative wordings rotated on each publish' })
  listVariations(@CurrentUser() user: User, @Param('postId', ParseUUIDPipe) postId: string) {
    return this.service.listVariations(user.organizationId, postId);
  }

  @HttpPost('posts/:postId/variations')
  @RequirePermissions('categories:update')
  addVariation(
    @CurrentUser() user: User,
    @Param('postId', ParseUUIDPipe) postId: string,
    @Body() body: AddVariationDto,
  ) {
    return this.service.addVariation(user.organizationId, postId, body.content, body.mediaUrls);
  }

  @Delete('posts/:postId/variations/:variationId')
  @RequirePermissions('categories:update')
  removeVariation(
    @CurrentUser() user: User,
    @Param('postId', ParseUUIDPipe) postId: string,
    @Param('variationId', ParseUUIDPipe) variationId: string,
  ) {
    return this.service.removeVariation(user.organizationId, postId, variationId);
  }
}
