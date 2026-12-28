import { PlatformType } from '../enums';
import { SocialAccount } from '../../modules/social-accounts/entities/social-account.entity';

export interface TikTokPostOptions {
  /** Upload to the creator's TikTok inbox as a draft (video.upload) instead of posting. */
  sendAsDraft?: boolean;
  privacyLevel?: 'PUBLIC_TO_EVERYONE' | 'MUTUAL_FOLLOW_FRIENDS' | 'FOLLOWER_OF_CREATOR' | 'SELF_ONLY';
  disableComment?: boolean;
  disableDuet?: boolean;
  disableStitch?: boolean;
  brandOrganicToggle?: boolean;
  brandContentToggle?: boolean;
  /** song_clip_id from TikTok Commercial Music Library (discovery.cml.read) */
  musicSoundId?: string;
  /** Photo posts: let TikTok add recommended music (the API cannot attach a chosen track). */
  autoAddMusic?: boolean;
}

/**
 * Represents the data required to create a post on any platform
 */
export interface PlatformPostData {
  content: string;
  mediaUrls?: string[];
  hashtags?: string[];
  mentions?: string[];
  linkUrl?: string;
  isShort?: boolean; // For YouTube Shorts, Instagram Reels, etc.
  /** Publish to the 24-hour story surface rather than the feed. */
  isStory?: boolean;
  title?: string; // For YouTube videos
  /** Cover image for a video (public URL) and the second of the published video it shows. */
  coverUrl?: string;
  coverAtSec?: number;
  scheduledFor?: Date;
  tiktok?: TikTokPostOptions;
  /** Target Pinterest board ID override (defaults to the account's defaultBoardId). */
  boardId?: string;
  /** Discord channel override (defaults to the server's chosen channel). */
  discordChannelId?: string;
}

/**
 * Represents the result of posting to a platform
 */
export interface PlatformPostResult {
  success: boolean;
  platformPostId?: string;
  url?: string;
  platform: PlatformType;
  publishedAt: Date;
  error?: string;
  metadata?: Record<string, any>;
}

/**
 * Represents a post fetched from a platform with its analytics
 */
export interface PlatformPost {
  id: string;
  platform: PlatformType;
  /** What the post is known by, where the platform has one (a YouTube video title). */
  title?: string;
  content: string;
  contentType?: string;
  mediaUrls?: string[];
  thumbnailUrl?: string;
  embedUrl?: string;
  publishedAt: Date;
  url?: string;
  analytics?: PlatformAnalytics;
  rawData?: Record<string, any>;
}

/**
 * Analytics data structure for a post
 */
export interface PlatformAnalytics {
  impressions?: number;
  reach?: number;
  engagement?: number;
  likes?: number;
  comments?: number;
  shares?: number;
  saves?: number;
  clicks?: number;
  views?: number; // For video content
  watchTime?: number; // For video content in seconds
  clickThroughRate?: number;
  engagementRate?: number;
}

/**
 * Audience-level metrics for a connected account.
 *
 * Captured on a schedule so growth can be derived from the difference between
 * consecutive snapshots — platforms generally expose current totals, not history.
 */
export interface PlatformAudienceMetrics {
  followers?: number;
  following?: number;
  postsCount?: number;
  views?: number;
  likes?: number;
  fetchedAt: Date;
  raw?: Record<string, any>;
}

/**
 * OAuth connection data for platform authentication
 */
export interface PlatformOAuthData {
  code?: string;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: Date;
  scope?: string[];
  accountId?: string;
  accountName?: string;
  accountType?: string;
  metadata?: Record<string, any>;
}

/**
 * Token refresh result
 */
export interface TokenRefreshResult {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: Date;
}

/**
 * Content analysis insight
 */
export interface ContentInsight {
  type: 'best_time' | 'content_type' | 'hashtag' | 'audience_growth' | 'engagement_pattern';
  title: string;
  description: string;
  data: Record<string, any>;
  recommendations?: string[];
  confidence?: number; // 0-1 score
}

/**
 * A competitor's public profile.
 *
 * Everything here is readable without the account's permission. Audience-level insight
 * metrics (impressions, reach) are absent because no platform exposes them for accounts
 * you do not own.
 */
export interface PublicProfile {
  platformAccountId: string;
  handle: string;
  displayName?: string;
  profileImageUrl?: string;
  followerCount?: number;
  followingCount?: number;
  postsCount?: number;
  /** Lifetime views, as a string — YouTube channel totals exceed a 32-bit integer. */
  totalViews?: string;
  raw?: Record<string, any>;
}

/**
 * A competitor's public post with the engagement the platform publishes.
 *
 * Note what is missing versus PlatformAnalytics: impressions, reach, saves and clicks
 * are owner-only everywhere, so competitor comparison has to be built on engagement
 * relative to audience size rather than on absolute delivery.
 */
export interface PublicPost {
  platformPostId: string;
  content?: string;
  url?: string;
  mediaUrls?: string[];
  publishedAt: Date;
  likes?: number;
  comments?: number;
  shares?: number;
  views?: string;
  raw?: Record<string, any>;
}

/**
 * Base interface that all platform adapters must implement
 */
export interface IPlatformAdapter {
  /**
   * Platform identifier
   */
  readonly platform: PlatformType;

  /**
   * Connect/authenticate a social account
   * @param oauthData OAuth data from the platform
   * @param organizationId Organization ID
   * @param clientId Optional client ID
   */
  connect(
    oauthData: PlatformOAuthData,
    organizationId: string,
    clientId?: string,
  ): Promise<Partial<SocialAccount>>;

  /**
   * Post content to the platform
   * @param account Social account to post from
   * @param postData Post data including content and media
   */
  post(
    account: SocialAccount,
    postData: PlatformPostData,
  ): Promise<PlatformPostResult>;

  /**
   * Fetch posts from the platform for analytics
   * @param account Social account to fetch from
   * @param days Number of days to look back
   */
  fetchPosts(
    account: SocialAccount,
    days: number,
  ): Promise<PlatformPost[]>;

  /**
   * Refresh the OAuth token for the account
   * @param account Social account with expired token
   */
  refreshToken(account: SocialAccount): Promise<TokenRefreshResult>;

  /**
   * Validate if the account's token is still valid
   * @param account Social account to validate
   */
  validateToken(account: SocialAccount): Promise<boolean>;

  /**
   * Get platform-specific account information
   * @param account Social account
   */
  getAccountInfo(account: SocialAccount): Promise<Record<string, any>>;

  /**
   * Get audience-level metrics (followers, post count) for growth reporting.
   */
  getAudienceMetrics(account: SocialAccount): Promise<PlatformAudienceMetrics>;

  /**
   * Whether this platform exposes enough public data to track an account nobody has
   * connected. False for most: TikTok, LinkedIn, Pinterest and Google Business have no
   * public read API at all, and Meta's requires app review that is rarely granted.
   */
  readonly supportsPublicLookup: boolean;

  /**
   * Look up a public profile by handle, for competitor tracking.
   *
   * @param handle the platform's public identifier — @name, channel id, or did
   * @param account an already-connected account whose token authorises the read, where
   *                the platform requires one even for public data
   */
  fetchPublicProfile(handle: string, account?: SocialAccount): Promise<PublicProfile>;

  /**
   * Recent public posts for a handle, newest first.
   */
  fetchPublicPosts(
    handle: string,
    days: number,
    account?: SocialAccount,
  ): Promise<PublicPost[]>;

  /**
   * Get platform-specific posting limits
   */
  getPostingLimits(): {
    maxTextLength: number;
    maxMediaCount: number;
    maxHashtags?: number;
    supportedMediaTypes: string[];
  };
}

/**
 * Factory function type for creating platform adapters
 */
export type PlatformAdapterFactory = () => IPlatformAdapter;
