import { Injectable, Logger, Optional } from '@nestjs/common';
import { fitHashtagsToPlatform } from '../../../common/constants/hashtag-limits';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Post } from '../entities/post.entity';
import { ContentType, PlatformType } from '../../../common/enums';
import { PostPlatform } from '../entities/post-platform.entity';
import { SocialAccount } from '../../social-accounts/entities/social-account.entity';
import { PlatformAdapterFactory } from '../../social-accounts/adapters/platform-adapter.factory';
import { PlatformPostData, PlatformPostResult } from '../../../common/interfaces/platform.interface';
import { extractApiError, getUserFriendlyMessage } from '../../../common/utils/api-error.util';
import { PostStatus, PublishStatus } from '../../../common/enums';
import { canCommentOnOwnPost } from '../../inbox/inbox-capability';
import { RealtimeGateway } from '../../realtime/realtime.gateway';
import { publishThreadReplies } from './thread-publisher';
// import { NotificationsService } from '../../notifications/notifications.service'; // TODO: Uncomment when notifications module exists

/**
 * Service responsible for publishing posts to social media platforms
 * Uses platform adapters to eliminate duplicate code
 */
/**
 * Append the post's hashtags and mentions to the caption.
 *
 * They are stored in their own columns but platforms only ever see the caption,
 * so anything not already written into the content has to be appended here.
 * Tags the author already typed inline are skipped rather than duplicated.
 */
export function appendTags(content: string, hashtags?: string[], mentions?: string[]): string {
  const normalize = (tag: string, prefix: string) => {
    const bare = tag.trim().replace(/^[#@]+/, '');
    return bare ? `${prefix}${bare}` : '';
  };

  const tags = [
    ...(hashtags || []).map((tag) => normalize(tag, '#')),
    ...(mentions || []).map((tag) => normalize(tag, '@')),
  ].filter(Boolean);

  // Case-insensitive whole-tag match, so #Sale does not re-add over an inline #sale.
  const missing = tags.filter(
    (tag) => !new RegExp(`${tag}(?![\\w])`, 'i').test(content),
  );

  const unique = [...new Set(missing)];
  if (unique.length === 0) {
    return content;
  }

  return content ? `${content}\n\n${unique.join(' ')}` : unique.join(' ');
}

/**
 * Put the post's link in the caption, unless the platform takes it as a separate
 * field (a Facebook link card, a Pin's destination) or the author already typed it.
 * Without this the "Link URL" box was silently dropped everywhere else.
 */
export function appendLink(content: string, linkUrl?: string | null, nativeLink = false): string {
  const url = linkUrl?.trim();
  if (!url || nativeLink || content.includes(url)) return content;
  return content ? `${content}\n\n${url}` : url;
}

/** Platforms whose adapter sends linkUrl as its own field. */
export const NATIVE_LINK_PLATFORMS = new Set(['facebook', 'pinterest', 'google_business']);

@Injectable()
export class PostPublisherService {
  private readonly logger = new Logger(PostPublisherService.name);

  constructor(
    @InjectRepository(Post)
    private postRepository: Repository<Post>,
    @InjectRepository(PostPlatform)
    private postPlatformRepository: Repository<PostPlatform>,
    @InjectRepository(SocialAccount)
    private socialAccountRepository: Repository<SocialAccount>,
    private readonly platformAdapterFactory: PlatformAdapterFactory,
    @Optional() private readonly realtimeGateway?: RealtimeGateway,
    // private readonly notificationsService: NotificationsService, // TODO: Uncomment when notifications module exists
  ) {}

  /**
   * Publish a post to a single platform
   */
  async publishToSinglePlatform(
    post: Post,
    postPlatform: PostPlatform,
    socialAccount: SocialAccount,
  ): Promise<PlatformPostResult> {
    try {
      if (socialAccount.organizationId !== post.organizationId) {
        this.logger.error(
          `Refused cross-tenant publish: post ${post.id} (org ${post.organizationId}) -> socialAccount ${socialAccount.id} (org ${socialAccount.organizationId})`,
        );
        const result: PlatformPostResult = {
          success: false,
          platform: socialAccount.platform,
          publishedAt: new Date(),
          error: 'Social account does not belong to this organization',
        };
        await this.updatePostPlatformStatus(postPlatform, result);
        return result;
      }

      this.logger.log(
        `Publishing post ${post.id} to ${socialAccount.platform} (${socialAccount.accountName})`,
      );

      // Get the appropriate adapter
      const adapter = this.platformAdapterFactory.getAdapter(socialAccount.platform);

      // Prepare post data
      const baseContent = postPlatform.platformSpecificContent || post.content || '';
      const content = fitHashtagsToPlatform(
        socialAccount.platform,
        appendLink(
          appendTags(baseContent, post.hashtags, post.mentions),
          post.linkUrl,
          NATIVE_LINK_PLATFORMS.has(socialAccount.platform),
        ),
      );

      const postData: PlatformPostData = {
        content,
        mediaUrls: post.mediaUrls,
        hashtags: this.extractHashtags(content),
        linkUrl: post.linkUrl,
        title: post.title,
        coverUrl: (post as any).metadata?.cover?.url,
        coverAtSec: (post as any).metadata?.cover?.atSec,
        isShort: (post as any).metadata?.isShort,
        tiktok: (post as any).metadata?.tiktok,
        boardId: (post as any).metadata?.pinterestBoardId,
        discordChannelId: (post as any).metadata?.discordChannelId,
        // A story is a content type, not a metadata flag — without this the
        // choice was made in the composer and then dropped at publish time.
        isStory: post.contentType === ContentType.STORY,
      };

      // Publish using adapter
      const result = await adapter.post(socialAccount, postData);

      // Update post platform status
      await this.updatePostPlatformStatus(postPlatform, result);

      if (result.success) {
        await this.publishStoryCopy(post, socialAccount, postData, adapter);
        await publishThreadReplies(post, socialAccount, adapter, result.platformPostId, this.logger);
        await this.postFirstComment(post, socialAccount, adapter, result.platformPostId);
      }

      return result;
    } catch (error) {
      const apiError = extractApiError(error, socialAccount.platform);
      this.logger.error(
        `Failed to publish post ${post.id} to ${socialAccount.platform}: ${apiError.message}`,
      );

      // Update with error
      await this.updatePostPlatformStatus(postPlatform, {
        success: false,
        platform: socialAccount.platform,
        publishedAt: new Date(),
        error: apiError.message,
      });

      // Send notification if retryable
      if (apiError.retryable) {
        // await this.notifyRetryableFailure(post, socialAccount, apiError.message); // TODO: Uncomment when notifications module exists
        this.logger.warn(`Retryable failure for post ${post.id} on ${socialAccount.platform}: ${apiError.message}`);
      }

      return {
        success: false,
        platform: socialAccount.platform,
        publishedAt: new Date(),
        error: apiError.message,
      };
    }
  }

  /** "First comment" on publish-now too; the scheduler already does it for timed posts. */
  private async postFirstComment(
    post: Post,
    socialAccount: SocialAccount,
    adapter: unknown,
    platformPostId?: string,
  ): Promise<void> {
    const text = post.firstComment?.trim();
    if (!text || !platformPostId || !canCommentOnOwnPost(adapter)) return;
    try {
      await adapter.commentOnOwnPost(socialAccount, platformPostId, text);
    } catch (error: any) {
      this.logger.warn(`First comment failed on ${socialAccount.platform} for post ${post.id}: ${error.message}`);
    }
  }

  /** Notify connected clients that a background publish/retry job has started. */
  emitPublishStarted(post: Post, targets: PostPlatform[]): void {
    if (!post.organizationId) return;
    this.realtimeGateway?.emitPublishProgress(post.organizationId, {
      event: 'started',
      postId: post.id,
      postTitle: this.resolvePostLabel(post),
      total: targets.length,
      channels: targets.map((p) => ({
        postPlatformId: p.id,
        platform: p.socialAccount?.platform,
        accountName: p.socialAccount?.accountName,
      })),
      at: new Date().toISOString(),
    });
  }

  private resolvePostLabel(post: Post): string {
    const title = post.title?.trim();
    if (title && title !== 'Untitled Post') return title;
    const firstLine = (post.content || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean);
    return firstLine ? firstLine.slice(0, 60) : 'Post';
  }

  /**
   * Publish a post to multiple platforms
   */
  async publishToMultiplePlatforms(
    post: Post,
  ): Promise<{ success: number; failed: number; results: PlatformPostResult[] }> {
    // Load all related data if not already loaded
    if (!post.platforms) {
      const loadedPost = await this.postRepository.findOne({
        where: { id: post.id },
        relations: ['platforms', 'platforms.socialAccount'],
      });
      if (!loadedPost) {
        throw new Error(`Post ${post.id} not found`);
      }
      post = loadedPost;
    }

    const targets = (post.platforms || []).filter(
      (p) => p.publishStatus !== PublishStatus.PUBLISHED,
    );

    this.logger.log(`Publishing post ${post.id} to ${targets.length} platform(s)`);
    return this.executeTargets(post, targets);
  }

  /**
   * Publish a list of target PostPlatform rows concurrently and push a realtime
   * progress event after each channel completes, followed by a final summary event.
   */
  private async executeTargets(
    post: Post,
    targets: PostPlatform[],
  ): Promise<{ success: number; failed: number; results: PlatformPostResult[] }> {
    const postTitle = this.resolvePostLabel(post);
    const total = targets.length;
    const results: PlatformPostResult[] = [];
    let completed = 0;
    let successCount = 0;
    let failedCount = 0;

    await Promise.allSettled(
      targets.map(async (postPlatform) => {
        const result = await this.publishToSinglePlatform(
          post,
          postPlatform,
          postPlatform.socialAccount,
        );

        results.push(result);
        completed += 1;
        if (result.success) {
          successCount += 1;
        } else {
          failedCount += 1;
        }

        if (post.organizationId) {
          this.realtimeGateway?.emitPublishProgress(post.organizationId, {
            event: 'channel',
            postId: post.id,
            postTitle,
            postPlatformId: postPlatform.id,
            platform: postPlatform.socialAccount?.platform || result.platform,
            accountName: postPlatform.socialAccount?.accountName,
            success: result.success,
            url: result.url,
            error: result.error,
            completed,
            total,
            succeeded: successCount,
            failed: failedCount,
            at: new Date().toISOString(),
          });
        }
      }),
    );

    const finalStatus = await this.recalculatePostStatus(post);

    if (post.organizationId) {
      this.realtimeGateway?.emitPublishProgress(post.organizationId, {
        event: 'completed',
        postId: post.id,
        postTitle,
        postStatus: finalStatus,
        completed,
        total,
        succeeded: successCount,
        failed: failedCount,
        at: new Date().toISOString(),
      });
    }

    this.logger.log(
      `Post ${post.id} publishing complete: ${successCount} succeeded, ${failedCount} failed`,
    );

    return {
      success: successCount,
      failed: failedCount,
      results,
    };
  }

  /**
   * Recompute the parent post's status from all of its enabled platform rows.
   *
   * A post that reached nothing goes back to DRAFT rather than FAILED: the content is
   * still good, the failure is usually a token or a media URL, and a draft is what the
   * author can edit and retry. The per-platform rows keep publishStatus FAILED and the
   * platform's own error message, so nothing about the failure is lost.
   */
  async recalculatePostStatus(post: Post): Promise<PostStatus> {
    const allPlatforms = await this.postPlatformRepository.find({
      where: { postId: post.id, isEnabled: true },
    });

    const publishedCount = allPlatforms.filter(
      (p) => p.publishStatus === PublishStatus.PUBLISHED,
    ).length;

    if (allPlatforms.length > 0 && publishedCount === allPlatforms.length) {
      post.status = PostStatus.PUBLISHED;
    } else if (publishedCount > 0) {
      post.status = PostStatus.PARTIALLY_PUBLISHED;
    } else {
      post.status = PostStatus.DRAFT;
    }

    await this.postRepository.update(post.id, { status: post.status });
    return post.status;
  }

  /**
   * Also put the post out as a story, when the author asked for both.
   *
   * The composer offers feed / story / both for Facebook and Instagram; "both" is
   * two publishes, because the two surfaces are separate graph edges. A story that
   * fails never fails the post — the feed copy is already live — so the outcome is
   * recorded on the post's metadata and the error swallowed.
   */
  private async publishStoryCopy(
    post: Post,
    socialAccount: SocialAccount,
    postData: PlatformPostData,
    adapter: { post: (account: SocialAccount, data: PlatformPostData) => Promise<PlatformPostResult> },
  ): Promise<void> {
    const wantsStory = (post as any).metadata?.shareToStory === true;
    const storyCapable =
      socialAccount.platform === PlatformType.FACEBOOK ||
      socialAccount.platform === PlatformType.INSTAGRAM;

    // Already a story-only post, no media to show, or not asked for: nothing to do.
    if (!wantsStory || !storyCapable || post.contentType === ContentType.STORY) return;
    if (!postData.mediaUrls || postData.mediaUrls.length === 0) return;

    let outcome: Record<string, any>;
    try {
      const result = await adapter.post(socialAccount, {
        ...postData,
        // A story shows one piece of media and carries no caption.
        mediaUrls: [postData.mediaUrls[0]],
        isStory: true,
      });
      outcome = result.success
        ? { success: true, platformPostId: result.platformPostId, url: result.url }
        : { success: false, error: result.error };
      this.logger.log(
        `Story copy for post ${post.id} on ${socialAccount.platform}: ${result.success ? 'published' : result.error}`,
      );
    } catch (error) {
      const apiError = extractApiError(error, socialAccount.platform);
      outcome = { success: false, error: apiError.message };
      this.logger.warn(
        `Story copy failed for post ${post.id} on ${socialAccount.platform}: ${apiError.message}`,
      );
    }

    await this.recordStoryOutcome(post, socialAccount.id, outcome);
  }

  /** Keep each account's story result beside the post, so the UI can show it. */
  private async recordStoryOutcome(
    post: Post,
    socialAccountId: string,
    outcome: Record<string, any>,
  ): Promise<void> {
    try {
      const entry = { ...outcome, at: new Date().toISOString() };
      if (typeof this.postRepository.query === 'function') {
        await this.postRepository.query(
          `UPDATE posts
              SET metadata = jsonb_set(
                jsonb_set(COALESCE(metadata, '{}'::jsonb), '{storyResults}', COALESCE(metadata->'storyResults', '{}'::jsonb), true),
                ARRAY['storyResults', $2::text],
                $3::jsonb,
                true
              )
            WHERE id = $1`,
          [post.id, socialAccountId, JSON.stringify(entry)],
        );
      } else {
        const metadata = { ...((post as any).metadata || {}) };
        metadata.storyResults = {
          ...(metadata.storyResults || {}),
          [socialAccountId]: entry,
        };
        (post as any).metadata = metadata;
        await this.postRepository.update(post.id, { metadata } as any);
      }
    } catch (error) {
      this.logger.warn(`Could not record story outcome for post ${post.id}: ${error.message}`);
    }
  }

  /**
   * Update post platform status after publishing attempt
   */
  private async updatePostPlatformStatus(
    postPlatform: PostPlatform,
    result: PlatformPostResult,
  ): Promise<void> {
    postPlatform.publishStatus = result.success
      ? PublishStatus.PUBLISHED
      : PublishStatus.FAILED;

    if (result.success) {
      postPlatform.platformPostId = result.platformPostId || null;
      postPlatform.publishedUrl = result.url || null;
      postPlatform.publishedAt = result.publishedAt;
      postPlatform.errorMessage = null;
      postPlatform.lastAttemptAt = new Date();
    } else {
      postPlatform.errorMessage = result.error || null;
      postPlatform.lastAttemptAt = new Date();
      postPlatform.retryCount = (postPlatform.retryCount || 0) + 1;
    }

    await this.postPlatformRepository.save(postPlatform);
  }

  /**
   * Notify user about retryable failure
   * TODO: Uncomment when notifications module exists
   */
  /* private async notifyRetryableFailure(
    post: Post,
    socialAccount: SocialAccount,
    error: string,
  ): Promise<void> {
    try {
      await this.notificationsService.create({
        userId: post.createdBy,
        organizationId: post.organizationId,
        type: 'POST_PUBLISH_FAILED',
        title: 'Post Publishing Failed',
        message: `Failed to publish "${post.title}" to ${socialAccount.accountName}. ${getUserFriendlyMessage(extractApiError(new Error(error), socialAccount.platform))}`,
        data: {
          postId: post.id,
          platform: socialAccount.platform,
          accountId: socialAccount.id,
          error,
          retryable: true,
        },
        actionUrl: `/posts/${post.id}`,
      });
    } catch (error) {
      this.logger.error(`Failed to send notification: ${error.message}`);
    }
  } */

  /**
   * Extract hashtags from content
   */
  private extractHashtags(content: string): string[] {
    const hashtagRegex = /#[\w]+/g;
    return content.match(hashtagRegex) || [];
  }


  /**
   * Retry failed post platform and refresh the parent post's overall status.
   */
  async retryFailedPlatform(postPlatformId: string): Promise<PlatformPostResult> {
    const postPlatform = await this.postPlatformRepository.findOne({
      where: { id: postPlatformId },
      relations: ['post', 'socialAccount'],
    });

    if (!postPlatform) {
      throw new Error('Post platform not found');
    }

    if (postPlatform.publishStatus === PublishStatus.PUBLISHED) {
      throw new Error('Post already published to this platform');
    }

    const result = await this.publishToSinglePlatform(
      postPlatform.post,
      postPlatform,
      postPlatform.socialAccount,
    );

    await this.recalculatePostStatus(postPlatform.post);
    return result;
  }

  /**
   * Retry a specific subset of failed/unpublished platform rows for a post and update its status.
   */
  async retryPlatforms(
    post: Post,
    targets: PostPlatform[],
  ): Promise<{ success: number; failed: number; results: PlatformPostResult[] }> {
    const eligible = targets.filter((p) => p.publishStatus !== PublishStatus.PUBLISHED);
    return this.executeTargets(post, eligible);
  }

  /**
   * Get publishing statistics for a post
   */
  async getPublishingStats(postId: string) {
    const platforms = await this.postPlatformRepository.find({
      where: { postId },
      relations: ['socialAccount'],
    });

    return {
      total: platforms.length,
      published: platforms.filter(p => p.publishStatus === PublishStatus.PUBLISHED).length,
      failed: platforms.filter(p => p.publishStatus === PublishStatus.FAILED).length,
      pending: platforms.filter(p => p.publishStatus === PublishStatus.PENDING).length,
      platforms: platforms.map(p => ({
        platform: p.socialAccount.platform,
        accountName: p.socialAccount.accountName,
        status: p.publishStatus,
        publishedAt: p.publishedAt,
        url: p.publishedUrl,
        error: p.errorMessage,
        retryCount: p.retryCount,
      })),
    };
  }
}
