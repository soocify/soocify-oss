/**
 * Most hashtags a platform accepts on one post. Instagram (December 2025) and
 * TikTok (2025) both cap posts at five; the extra ones are refused in-app.
 * Platforms not listed have no cap worth enforcing.
 */
export const PLATFORM_HASHTAG_LIMITS: Readonly<Record<string, number>> = {
  instagram: 5,
  tiktok: 5,
};

/** Hashtags to aim for when no platform caps them. */
export const DEFAULT_MAX_HASHTAGS = 10;

/** The tightest cap among these platforms, or DEFAULT_MAX_HASHTAGS when none caps. */
export function hashtagLimitFor(platforms: Iterable<string>): number {
  let limit = DEFAULT_MAX_HASHTAGS;
  for (const platform of platforms) {
    const cap = PLATFORM_HASHTAG_LIMITS[platform];
    if (cap !== undefined && cap < limit) limit = cap;
  }
  return limit;
}

const INLINE_HASHTAG = /(^|\s)#[\p{L}\p{N}_]+/gu;

/** How many #hashtags a piece of text contains. */
export function countInlineHashtags(text: string): number {
  return text.match(INLINE_HASHTAG)?.length ?? 0;
}

/**
 * Keep the first `max` inline hashtags and drop the rest, tidying the spaces they
 * leave behind. `max` of 0 removes them all.
 */
export function limitInlineHashtags(text: string, max: number): string {
  let kept = 0;
  const out = text.replace(INLINE_HASHTAG, (match, lead: string) => {
    if (kept < max) {
      kept += 1;
      return match;
    }
    return lead;
  });
  return out === text
    ? text
    : out
        .replace(/[ \t]+\n/g, '\n')
        .replace(/[ \t]{2,}/g, ' ')
        .trim();
}

/**
 * The caption a platform will accept: on a capped platform (Instagram, TikTok)
 * only the first hashtags up to its cap are kept. Hashtags typed into the caption
 * come before the appended ones, so the author's own picks survive first.
 */
export function fitHashtagsToPlatform(platform: string, content: string): string {
  const cap = PLATFORM_HASHTAG_LIMITS[platform];
  if (cap === undefined || !content || countInlineHashtags(content) <= cap) return content;
  return limitInlineHashtags(content, cap);
}
