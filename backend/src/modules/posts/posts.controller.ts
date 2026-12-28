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
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { SubscriptionLimitGuard } from '../../common/guards/subscription-limit.guard';
import { CheckSubscriptionLimit } from '../../common/decorators/check-subscription-limit.decorator';
import { SubscriptionLimitType } from '../subscriptions/subscription-limits.service';
import { PostsService } from './posts.service';
import { SchedulePostDto } from './dto/schedule-post.dto';
import { UpdatePostDto } from './dto/update-post.dto';
import { CreatePostDto } from './dto/create-post.dto';
import { RepostPostDto } from './dto/repost-post.dto';
import { ApprovePostDto } from './dto/approve-post.dto';
import { RejectPostDto } from './dto/reject-post.dto';
import { SubmitForApprovalDto } from './dto/submit-for-approval.dto';
import { AuthenticatedRequest } from '@/common/interfaces';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { PostVideoService } from './post-video.service';
import { PublishedPostEditorService } from './services/published-post-editor.service';
import { TRANSITIONS } from '../media/video-composer.service';

@ApiTags('posts')
@Controller('posts')
// Signed in is not enough: a Viewer is read-only. Reads need posts:read; every
// write below names its own permission, which overrides this default.
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions('posts:read')
@ApiBearerAuth()
export class PostsController {
  private readonly logger = new Logger(PostsController.name);

  constructor(
    private readonly postsService: PostsService,
    private readonly postVideo: PostVideoService,
    private readonly publishedEditor: PublishedPostEditorService,
  ) {}

  @Get(':postId/published')
  @ApiOperation({ summary: 'Each platform copy of a live post, its text, and whether it can still be edited there' })
  @RequirePermissions('posts:read')
  async getPublishedEditOptions(@Request() req: AuthenticatedRequest, @Param('postId') postId: string) {
    return this.publishedEditor.options(postId, req.user.organizationId);
  }

  @Patch(':postId/published/:postPlatformId')
  @ApiOperation({ summary: 'Edit a live post on one platform (text, and title/link where the platform allows)' })
  @RequirePermissions('posts:update')
  async editPublished(
    @Request() req: AuthenticatedRequest,
    @Param('postId') postId: string,
    @Param('postPlatformId') postPlatformId: string,
    @Body() body: { text?: string; title?: string; link?: string },
  ) {
    this.logger.log(`[PATCH /posts/${postId}/published/${postPlatformId}] User: ${req.user.id}`);
    return this.publishedEditor.edit(postId, postPlatformId, req.user.organizationId, {
      text: typeof body?.text === 'string' ? body.text : undefined,
      title: typeof body?.title === 'string' ? body.title : undefined,
      link: typeof body?.link === 'string' ? body.link : undefined,
    });
  }

  // Declared before ':postId' so 'mentions' is not read as a post id.
  @Get('mentions/recent')
  @ApiOperation({ summary: 'Accounts this organization has mentioned before, most used first' })
  async getRecentMentions(@Request() req: AuthenticatedRequest) {
    return this.postsService.getRecentMentions(req.user.organizationId);
  }

  @Get('scheduled')
  @ApiOperation({ summary: 'Get all scheduled posts' })
  async getScheduledPosts(
    @Request() req: AuthenticatedRequest,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('clientId') clientId?: string,
    @Query('status') status?: string,
  ) {
    this.logger.log(`[GET /scheduled] User: ${req.user.id}, Org: ${req.user.organizationId}`);

    const start = startDate ? new Date(startDate) : undefined;
    const end = endDate ? new Date(endDate) : undefined;

    return this.postsService.getScheduledPosts(
      req.user.organizationId,
      start,
      end,
      clientId,
      status,
    );
  }

  @Get('scheduled/client/:clientId')
  @ApiOperation({ summary: 'Get scheduled posts for a specific client' })
  async getScheduledPostsByClient(
    @Request() req: AuthenticatedRequest,
    @Param('clientId') clientId: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    this.logger.log(`[GET /scheduled/client/${clientId}] User: ${req.user.id}`);

    const start = startDate ? new Date(startDate) : undefined;
    const end = endDate ? new Date(endDate) : undefined;

    return this.postsService.getScheduledPostsByClient(
      req.user.organizationId,
      clientId,
      start,
      end,
    );
  }

  @Post('schedule')
  @ApiOperation({ summary: 'Schedule a new post' })
  @UseGuards(SubscriptionLimitGuard)
  @CheckSubscriptionLimit(SubscriptionLimitType.POSTS)
  @RequirePermissions('posts:schedule')
  async schedulePost(@Request() req: AuthenticatedRequest, @Body() createPostDto: SchedulePostDto) {
    this.logger.log(`[POST /schedule] User: ${req.user.id}, Org: ${req.user.organizationId}`);

    return this.postsService.schedulePost(
      req.user.organizationId,
      req.user.id,
      createPostDto as any, // Type assertion since DTO has string but service accepts string | Date
      req.user.role,
      req.user.roleId,
    );
  }

  @Patch('scheduled/:postId')
  @ApiOperation({ summary: 'Update a scheduled post' })
  @RequirePermissions('posts:update')
  async updateScheduledPost(
    @Request() req: AuthenticatedRequest,
    @Param('postId') postId: string,
    @Body() updatePostDto: UpdatePostDto,
  ) {
    this.logger.log(`[PATCH /scheduled/${postId}] User: ${req.user.id}`);

    return this.postsService.updateScheduledPost(
      postId,
      req.user.organizationId,
      updatePostDto,
      { role: req.user.role, roleId: req.user.roleId },
    );
  }

  /**
   * Update a post, scheduled or not.
   *
   * The client has always called this; only `PATCH /posts/scheduled/:postId` existed, so
   * editing a draft — including one imported from a feed — answered 404 before reaching
   * a handler. The same service backs both: it only touches a schedule when the post has
   * one, so a draft is updated correctly.
   *
   * Declared after the literal 'scheduled' route above, which therefore still wins.
   */
  @Patch(':postId')
  @ApiOperation({ summary: 'Update a post' })
  @RequirePermissions('posts:update')
  async updatePost(
    @Request() req: AuthenticatedRequest,
    @Param('postId') postId: string,
    @Body() updatePostDto: UpdatePostDto,
  ) {
    this.logger.log(`[PATCH /posts/${postId}] User: ${req.user.id}`);

    return this.postsService.updateScheduledPost(
      postId,
      req.user.organizationId,
      updatePostDto,
      { role: req.user.role, roleId: req.user.roleId },
    );
  }

  @Delete('scheduled/:postId')
  @ApiOperation({ summary: 'Delete a scheduled post' })
  @RequirePermissions('posts:delete')
  async deleteScheduledPost(@Request() req: AuthenticatedRequest, @Param('postId') postId: string) {
    this.logger.log(`[DELETE /scheduled/${postId}] User: ${req.user.id}`);

    return this.postsService.deleteScheduledPost(postId, req.user.organizationId, {
      id: req.user.id,
      role: req.user.role,
    });
  }

  // ========== POST MANAGEMENT ==========

  @Post()
  @ApiOperation({ summary: 'Create a new draft post' })
  @UseGuards(SubscriptionLimitGuard)
  @CheckSubscriptionLimit(SubscriptionLimitType.POSTS)
  @RequirePermissions('posts:write')
  async createPost(@Request() req: AuthenticatedRequest, @Body() createPostDto: CreatePostDto) {
    this.logger.log(`[POST /posts] User: ${req.user.id}, Org: ${req.user.organizationId}`);

    return this.postsService.createPost(
      req.user.organizationId,
      req.user.id,
      createPostDto,
      req.user.role,
      req.user.roleId,
    );
  }

  @Get(':postId')
  @ApiOperation({ summary: 'Get post by ID' })
  async getPostById(@Request() req: AuthenticatedRequest, @Param('postId') postId: string) {
    this.logger.log(`[GET /posts/${postId}] User: ${req.user.id}`);

    return this.postsService.getPostById(postId, req.user.organizationId);
  }

  @Get()
  @ApiOperation({ summary: 'Get posts by status' })
  async getPostsByStatus(
    @Request() req: AuthenticatedRequest,
    @Query('status') status?: string,
    @Query('clientId') clientId?: string,
    @Query('socialAccountId') socialAccountId?: string,
  ) {
    this.logger.log(`[GET /posts] User: ${req.user.id}, Status: ${status}`);

    // Default to DRAFT if no status provided
    const postStatus = status || 'draft';

    return this.postsService.getPostsByStatus(
      req.user.organizationId,
      postStatus as any,
      clientId,
      socialAccountId,
    );
  }

  // ========== APPROVAL WORKFLOW ==========

  @Get('pending-approval/list')
  @ApiOperation({ summary: 'Get all posts pending approval' })
  async getPendingApprovalPosts(
    @Request() req: AuthenticatedRequest,
    @Query('clientId') clientId?: string,
  ) {
    this.logger.log(`[GET /posts/pending-approval/list] User: ${req.user.id}`);

    return this.postsService.getPendingApprovalPosts(
      req.user.organizationId,
      clientId,
    );
  }

  @Post(':postId/publish')
  @ApiOperation({ summary: 'Publish a post immediately to its platforms' })
  // Anyone who writes posts; whether this one may go out now depends on the
  // approval setting and the post, which the service checks.
  @RequirePermissions('posts:write')
  async publishNow(
    @Request() req: AuthenticatedRequest,
    @Param('postId') postId: string,
    @Query('background') background?: string,
  ) {
    const runInBackground = background === 'true' || background === '1';
    this.logger.log(`[POST /posts/${postId}/publish] User: ${req.user.id}, background: ${runInBackground}`);
    return this.postsService.publishNow(
      postId,
      req.user.organizationId,
      {
        role: req.user.role,
        roleId: req.user.roleId,
      },
      runInBackground,
    );
  }

  @Post(':postId/retry-failed')
  @ApiOperation({ summary: 'Retry publishing all failed platforms on a post' })
  @RequirePermissions('posts:write')
  async retryFailedPlatforms(
    @Request() req: AuthenticatedRequest,
    @Param('postId') postId: string,
    @Query('background') background?: string,
  ) {
    const runInBackground = background === 'true' || background === '1';
    this.logger.log(`[POST /posts/${postId}/retry-failed] User: ${req.user.id}, background: ${runInBackground}`);
    return this.postsService.retryFailedPlatforms(
      postId,
      req.user.organizationId,
      undefined,
      {
        role: req.user.role,
        roleId: req.user.roleId,
      },
      runInBackground,
    );
  }

  @Post(':postId/platforms/:postPlatformId/retry')
  @ApiOperation({ summary: 'Retry publishing a single failed platform on a post' })
  @RequirePermissions('posts:write')
  async retryFailedPlatform(
    @Request() req: AuthenticatedRequest,
    @Param('postId') postId: string,
    @Param('postPlatformId') postPlatformId: string,
    @Query('background') background?: string,
  ) {
    const runInBackground = background === 'true' || background === '1';
    this.logger.log(
      `[POST /posts/${postId}/platforms/${postPlatformId}/retry] User: ${req.user.id}, background: ${runInBackground}`,
    );
    return this.postsService.retryFailedPlatforms(
      postId,
      req.user.organizationId,
      postPlatformId,
      {
        role: req.user.role,
        roleId: req.user.roleId,
      },
      runInBackground,
    );
  }

  @Post(':postId/repost')
  @ApiOperation({ summary: 'Repost an existing post to selected social accounts' })
  @UseGuards(SubscriptionLimitGuard)
  @CheckSubscriptionLimit(SubscriptionLimitType.POSTS)
  @RequirePermissions('posts:write')
  async repostPost(
    @Request() req: AuthenticatedRequest,
    @Param('postId') postId: string,
    @Body() repostDto: RepostPostDto,
    @Query('background') background?: string,
  ) {
    const runInBackground = background === 'true' || background === '1';
    this.logger.log(
      `[POST /posts/${postId}/repost] User: ${req.user.id}, accounts: ${repostDto.socialAccountIds?.length || 0}, mode: ${repostDto.mode || 'now'}, background: ${runInBackground}`,
    );
    return this.postsService.repostPost(
      postId,
      req.user.organizationId,
      req.user.id,
      repostDto,
      {
        role: req.user.role,
        roleId: req.user.roleId,
      },
      runInBackground,
    );
  }

  @Post(':postId/submit-approval')
  @ApiOperation({ summary: 'Submit post for approval' })
  @RequirePermissions('posts:write')
  async submitForApproval(
    @Request() req: AuthenticatedRequest,
    @Param('postId') postId: string,
    @Body() submitDto: SubmitForApprovalDto,
  ) {
    this.logger.log(`[POST /posts/${postId}/submit-approval] User: ${req.user.id}`);

    return this.postsService.submitForApproval(
      postId,
      req.user.organizationId,
      req.user.id,
      submitDto,
    );
  }

  @Post(':postId/approve')
  @ApiOperation({ summary: 'Approve a post' })
  @RequirePermissions('posts:approve')
  async approvePost(
    @Request() req: AuthenticatedRequest,
    @Param('postId') postId: string,
    @Body() approveDto: ApprovePostDto,
  ) {
    this.logger.log(`[POST /posts/${postId}/approve] User: ${req.user.id}`);

    return this.postsService.approvePost(
      postId,
      req.user.organizationId,
      req.user.id,
      approveDto,
    );
  }

  @Post(':postId/reject')
  @ApiOperation({ summary: 'Reject a post' })
  @RequirePermissions('posts:approve')
  async rejectPost(
    @Request() req: AuthenticatedRequest,
    @Param('postId') postId: string,
    @Body() rejectDto: RejectPostDto,
  ) {
    this.logger.log(`[POST /posts/${postId}/reject] User: ${req.user.id}`);

    return this.postsService.rejectPost(
      postId,
      req.user.organizationId,
      req.user.id,
      rejectDto,
    );
  }

  /**
   * Turn a post's photographs into a video.
   *
   * TikTok and YouTube Shorts reject anything that is not video, so this is what lets a
   * listing reach them at all. The track is chosen per post rather than configured once:
   * a venue walk-through and a mehendi close-up do not want the same music.
   */
  @Post(':postId/video')
  @ApiOperation({ summary: "Build a vertical video from this post's images" })
  @RequirePermissions('posts:write')
  async generateVideo(
    @Request() req: AuthenticatedRequest,
    @Param('postId') postId: string,
    @Body()
    body: {
      musicTrackId?: string;
      title?: string;
      subtitle?: string;
      callToAction?: string;
      transition?: string;
    },
  ) {
    this.logger.log(`[POST /posts/${postId}/video] User: ${req.user.id}`);

    return this.postVideo.generate(postId, req.user.organizationId, {
      userId: req.user.id,
      musicTrackId: body?.musicTrackId,
      title: body?.title,
      subtitle: body?.subtitle,
      callToAction: body?.callToAction,
      transition: body?.transition,
    });
  }

  @Get('video/transitions')
  @ApiOperation({ summary: 'The ways one photograph can become the next' })
  videoTransitions() {
    return Object.entries(TRANSITIONS).map(([key, value]) => ({
      key,
      label: value.label,
    }));
  }

  @Post(':postId/cancel')
  @ApiOperation({ summary: 'Cancel a scheduled post and revert to draft' })
  @RequirePermissions('posts:schedule')
  async cancelScheduledPost(@Request() req: AuthenticatedRequest, @Param('postId') postId: string) {
    this.logger.log(`[POST /posts/${postId}/cancel] User: ${req.user.id}`);

    return this.postsService.cancelScheduledPost(postId, req.user.organizationId);
  }
}
