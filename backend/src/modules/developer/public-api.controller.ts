import { Controller, Get, Post, Body, Param, Query, Req, UseGuards, ParseUUIDPipe } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiSecurity, ApiResponse, ApiQuery } from '@nestjs/swagger';
import { ApiKeyGuard } from './api-key.guard';
import { RequireScopes } from './require-scopes.decorator';
import { PostsService } from '../posts/posts.service';
import { ContentCategoriesService } from '../content-categories/content-categories.service';
import { LinksService } from '../links/links.service';
import { ContentGenerationService } from '../ai/content-generation.service';
import { AiGenerationWorker } from '../ai/ai-generation.worker';
import { GenerateContentDto } from '../ai/dto/generate-content.dto';
import { PostStatus } from '../../common/enums';

/**
 * The public API.
 *
 * Deliberately small and stable: create a post, queue it, list what is scheduled,
 * shorten a link. Enough to wire Soocify into someone else's automation without
 * promising them every internal endpoint, which would freeze the internals.
 */
@ApiTags('public-api')
@ApiSecurity('api-key')
@Controller('v1')
@UseGuards(ApiKeyGuard)
export class PublicApiController {
  constructor(
    private readonly postsService: PostsService,
    private readonly categoriesService: ContentCategoriesService,
    private readonly linksService: LinksService,
    private readonly generation: ContentGenerationService,
    private readonly aiWorker: AiGenerationWorker,
  ) {}

  @Get('ping')
  @ApiOperation({ summary: 'Check a key works, and see what it can do' })
  ping(@Req() request: any) {
    return {
      ok: true,
      organizationId: request.user.organizationId,
      scopes: request.apiKey.scopes,
    };
  }

  @Post('ai/generate')
  @RequireScopes('ai:write')
  @ApiOperation({ summary: 'Generate content with AI, spending the account\'s credits' })
  @ApiResponse({ status: 201, description: 'The generation, including its outputs and token usage' })
  async generateContent(@Req() request: any, @Body() body: GenerateContentDto) {
    // A key acts for an organization, not a person, so no user is attributed.
    // Returns immediately with a queued generation; poll it for the outputs.
    const record = await this.generation.submit(request.user.organizationId, null, body);
    this.aiWorker.dispatch(record.id);
    return record;
  }

  @Get('posts')
  @RequireScopes('posts:read')
  @ApiOperation({ summary: 'List posts, by status' })
  @ApiQuery({ name: 'status', required: false, description: 'draft, scheduled, published, failed…' })
  listPosts(@Req() request: any, @Query('status') status?: string) {
    return this.postsService.getPostsByStatus(
      request.user.organizationId,
      (status as PostStatus) || PostStatus.SCHEDULED,
    );
  }

  @Post('posts')
  @RequireScopes('posts:write')
  @ApiOperation({ summary: 'Create a post, as a draft or queued in a category' })
  @ApiResponse({ status: 201, description: 'The created post' })
  createPost(
    @Req() request: any,
    @Body()
    body: {
      content: string;
      title?: string;
      mediaUrls?: string[];
      linkUrl?: string;
      firstComment?: string;
      categoryId?: string;
      socialAccountIds?: string[];
    },
  ) {
    // The key's own id stands in for an author: a key acts for the organization,
    // and attributing the post to a person who did not write it would be a small
    // lie in the audit trail.
    return this.postsService.createPost(
      request.user.organizationId,
      request.apiKey.createdById,
      body as any,
    );
  }

  @Get('categories')
  @RequireScopes('categories:read')
  @ApiOperation({ summary: 'Content categories and their queues' })
  listCategories(@Req() request: any) {
    return this.categoriesService.findAll(request.user.organizationId);
  }

  @Post('categories/:id/posts')
  @RequireScopes('categories:update')
  @ApiOperation({ summary: 'Put an existing post into a category queue' })
  queuePost(
    @Req() request: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { postId: string; expiresAt?: string },
  ) {
    return this.categoriesService.addPost(
      request.user.organizationId,
      id,
      body.postId,
      body.expiresAt,
    );
  }

  @Post('links')
  @RequireScopes('links:write')
  @ApiOperation({ summary: 'Shorten a URL' })
  shorten(@Req() request: any, @Body() body: { url: string; label?: string }) {
    return this.linksService.create(request.user.organizationId, body);
  }
}
