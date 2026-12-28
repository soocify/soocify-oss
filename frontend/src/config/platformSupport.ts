import { ContentType, PlatformType } from '@/types/post';

/**
 * Which platforms can publish each content type. Single source of truth shared by
 * every create-post surface so the social-account options stay consistent.
 *
 * These mirror what each backend adapter actually implements — a channel listed here
 * for a content type will accept that post, and one left out would fail at publish
 * time. Stories and Reels stay Meta-only: no other connected channel exposes them.
 */
export const PLATFORM_SUPPORT: Record<ContentType, PlatformType[]> = {
  [ContentType.TEXT]: [
    PlatformType.FACEBOOK,
    PlatformType.TWITTER,
    PlatformType.LINKEDIN,
    PlatformType.THREADS,
    PlatformType.BLUESKY,
    PlatformType.MASTODON,
    PlatformType.GOOGLE_BUSINESS,
    PlatformType.DISCORD,
  ],
  [ContentType.IMAGE]: [
    PlatformType.FACEBOOK,
    PlatformType.INSTAGRAM,
    // Photo mode on the Content Posting API — one image or many.
    PlatformType.TIKTOK,
    PlatformType.TWITTER,
    PlatformType.LINKEDIN,
    PlatformType.THREADS,
    PlatformType.PINTEREST,
    PlatformType.BLUESKY,
    PlatformType.MASTODON,
    PlatformType.GOOGLE_BUSINESS,
    PlatformType.DISCORD,
  ],
  [ContentType.VIDEO]: [
    PlatformType.FACEBOOK,
    PlatformType.INSTAGRAM,
    PlatformType.TWITTER,
    PlatformType.LINKEDIN,
    PlatformType.TIKTOK,
    PlatformType.YOUTUBE,
    PlatformType.THREADS,
    PlatformType.PINTEREST,
    PlatformType.BLUESKY,
    PlatformType.MASTODON,
    PlatformType.GOOGLE_BUSINESS,
    PlatformType.DISCORD,
  ],
  [ContentType.CAROUSEL]: [
    PlatformType.FACEBOOK,
    PlatformType.INSTAGRAM,
    // Up to 35 photos in a single TikTok photo post.
    PlatformType.TIKTOK,
    PlatformType.LINKEDIN,
    PlatformType.TWITTER,
    PlatformType.THREADS,
    // Four images per post, embedded as a single gallery
    PlatformType.BLUESKY,
    PlatformType.MASTODON,
    PlatformType.DISCORD,
  ],
  [ContentType.STORY]: [PlatformType.FACEBOOK, PlatformType.INSTAGRAM],
  [ContentType.REEL]: [
    PlatformType.FACEBOOK,
    PlatformType.INSTAGRAM,
    PlatformType.TIKTOK,
    PlatformType.YOUTUBE,
  ],
};

export function getSupportedPlatforms(contentType: ContentType): PlatformType[] {
  return PLATFORM_SUPPORT[contentType] || [];
}

export function platformSupportsContentType(platform: string, contentType: ContentType): boolean {
  return getSupportedPlatforms(contentType).includes(platform as PlatformType);
}
