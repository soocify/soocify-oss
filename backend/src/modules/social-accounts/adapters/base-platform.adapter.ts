import { Logger } from '@nestjs/common';
import {
  IPlatformAdapter,
  PlatformPostData,
  PlatformPostResult,
  PlatformPost,
  PlatformOAuthData,
  PlatformAudienceMetrics,
  TokenRefreshResult,
  PublicProfile,
  PublicPost,
} from '../../../common/interfaces/platform.interface';
import { PlatformType } from '../../../common/enums';
import { SocialAccount } from '../entities/social-account.entity';
import { OAuthTokenService } from '../../../common/services/oauth-token.service';

/**
 * Base abstract class for platform adapters
 * Provides common functionality and structure
 */
export abstract class BasePlatformAdapter implements IPlatformAdapter {
  protected readonly logger: Logger;
  protected oauthTokenService: OAuthTokenService;

  constructor(
    public readonly platform: PlatformType,
  ) {
    this.logger = new Logger(`${platform}Adapter`);
  }

  /**
   * Set OAuth token service (injected after construction)
   */
  setOAuthTokenService(service: OAuthTokenService): void {
    this.oauthTokenService = service;
  }

  /**
   * Abstract methods that must be implemented by each platform
   */
  abstract connect(
    oauthData: PlatformOAuthData,
    organizationId: string,
    clientId?: string,
  ): Promise<Partial<SocialAccount>>;

  abstract post(
    account: SocialAccount,
    postData: PlatformPostData,
  ): Promise<PlatformPostResult>;

  abstract fetchPosts(
    account: SocialAccount,
    days: number,
  ): Promise<PlatformPost[]>;

  abstract refreshToken(account: SocialAccount): Promise<TokenRefreshResult>;

  abstract getAccountInfo(account: SocialAccount): Promise<Record<string, any>>;

  abstract getPostingLimits(): {
    maxTextLength: number;
    maxMediaCount: number;
    maxHashtags?: number;
    supportedMediaTypes: string[];
  };

  /**
   * Audience metrics for growth reporting.
   *
   * Default implementation reads the common field names off getAccountInfo(); adapters
   * whose platform names them differently override this.
   */
  async getAudienceMetrics(account: SocialAccount): Promise<PlatformAudienceMetrics> {
    const info = await this.getAccountInfo(account);

    return {
      followers: info.followers_count ?? info.followersCount,
      following: info.follows_count ?? info.followsCount,
      postsCount: info.media_count ?? info.postsCount,
      fetchedAt: new Date(),
      raw: info,
    };
  }

  /**
   * Most platforms publish nothing useful about accounts you have not connected, so
   * adapters opt in rather than out.
   */
  readonly supportsPublicLookup: boolean = false;

  async fetchPublicProfile(_handle: string, _account?: SocialAccount): Promise<PublicProfile> {
    throw new Error(`${this.platform} does not expose public profiles`);
  }

  async fetchPublicPosts(
    _handle: string,
    _days: number,
    _account?: SocialAccount,
  ): Promise<PublicPost[]> {
    throw new Error(`${this.platform} does not expose public posts`);
  }

  /**
   * Common helper: Validate token and refresh if needed
   */
  async ensureValidToken(account: SocialAccount): Promise<string> {
    if (this.oauthTokenService.isTokenExpired(account)) {
      this.logger.log(`Token expired for account ${account.id}, refreshing...`);
      const result = await this.refreshToken(account);
      return result.accessToken;
    }
    return account.accessToken;
  }

  /**
   * Common helper: Validate token
   */
  async validateToken(account: SocialAccount): Promise<boolean> {
    return this.oauthTokenService.validateToken(this.platform, account);
  }

  /**
   * Common helper: Extract hashtags from content
   */
  protected extractHashtags(content: string): string[] {
    const hashtagRegex = /#[\w]+/g;
    return content.match(hashtagRegex) || [];
  }

  /**
   * Common helper: Extract mentions from content
   */
  protected extractMentions(content: string): string[] {
    const mentionRegex = /@[\w]+/g;
    return content.match(mentionRegex) || [];
  }

  /**
   * The media this platform will take: the first `maxCount`, extras dropped.
   *
   * The composer tells the author "X accepts 4 — extra files will be dropped", so
   * failing the whole post here (as this used to) broke that promise. Returns a new
   * array: the caller's list is often the post entity's own, shared with the other
   * platforms in the same publish.
   */
  protected fitMediaUrls(mediaUrls: string[] | undefined, maxCount: number): string[] {
    const urls = mediaUrls || [];
    if (urls.length <= maxCount) return urls;
    this.logger.warn(
      `${this.platform} accepts ${maxCount} media files; publishing the first ${maxCount} of ${urls.length}`,
    );
    return urls.slice(0, maxCount);
  }

  /**
   * Common helper: Truncate content to platform limits
   */
  protected truncateContent(content: string, maxLength: number): string {
    if (content.length <= maxLength) {
      return content;
    }
    return content.substring(0, maxLength - 3) + '...';
  }

  /**
   * Common helper: Log successful post
   */
  protected logSuccess(
    account: SocialAccount,
    result: PlatformPostResult,
  ): void {
    this.logger.log(
      `Successfully posted to ${this.platform} account ${account.id} (${account.accountName}). Post ID: ${result.platformPostId}`,
    );
  }

  /**
   * Common helper: Log failed post
   */
  protected logError(account: SocialAccount, error: any): void {
    const responseData = error?.response?.data;
    const detail =
      responseData && typeof responseData === 'object'
        ? JSON.stringify(responseData).slice(0, 500)
        : typeof responseData === 'string' && responseData
          ? responseData.slice(0, 300)
          : '';
    this.logger.error(
      `Failed to post to ${this.platform} account ${account.id} (${account.accountName}): ${error.message}` +
        (detail ? ` — ${detail}` : ''),
    );
  }

  /**
   * Common helper: Create success result
   */
  protected createSuccessResult(
    platformPostId: string,
    url?: string,
    metadata?: Record<string, any>,
  ): PlatformPostResult {
    return {
      success: true,
      platformPostId,
      url,
      platform: this.platform,
      publishedAt: new Date(),
      metadata,
    };
  }

  /**
   * Common helper: Create error result
   */
  protected createErrorResult(error: string): PlatformPostResult {
    return {
      success: false,
      platform: this.platform,
      publishedAt: new Date(),
      error,
    };
  }

  /**
   * Common helper: Calculate date range for fetching posts
   */
  protected getDateRange(days: number): { startDate: Date; endDate: Date } {
    const endDate = new Date();
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - days);

    return { startDate, endDate };
  }

  /**
   * Common helper: Format date for API calls
   */
  protected formatDateForAPI(date: Date): string {
    return date.toISOString();
  }

  /**
   * Common helper: Parse platform-specific date
   */
  protected parseDate(dateString: string): Date {
    return new Date(dateString);
  }
}
