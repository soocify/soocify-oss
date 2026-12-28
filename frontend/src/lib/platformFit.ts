/**
 * What a platform will cut from a post: media past its count, hashtags past
 * Instagram's and TikTok's five, captions past the length limit, video past the
 * duration. The server trims rather than failing, so the composer and the edit page
 * use this to tell the author before they publish, schedule or save.
 */
import { getPlatform } from '@/config/platforms';

/** Most hashtags per post; matches the server's PLATFORM_HASHTAG_LIMITS (hashtag-limits.ts). */
export const HASHTAG_LIMITS: Record<string, number> = { instagram: 5, tiktok: 5 };

/** A #hashtag at the start or after whitespace, as the server counts them. */
export const INLINE_HASHTAG = /(^|\s)#[\p{L}\p{N}_]+/gu;

export interface FitTarget {
  platform: string;
  accountName?: string;
  /** The caption exactly as this account will receive it (tags and link appended). */
  caption: string;
}

export function describeContentCuts(
  targets: FitTarget[],
  mediaCount: number,
  videoSeconds = 0,
): string[] {
  const cuts: string[] = [];
  for (const { platform, accountName, caption } of targets) {
    const meta = getPlatform(platform);
    if (!meta) continue;
    const who = accountName ? `${meta.name} (${accountName})` : meta.name;

    if (mediaCount > meta.maxMediaCount) {
      const first = meta.maxMediaCount + 1;
      const dropped = first === mediaCount ? `file ${first}` : `files ${first}–${mediaCount}`;
      cuts.push(`${who}: takes ${meta.maxMediaCount} — ${dropped} won't be published.`);
    }

    const cap = HASHTAG_LIMITS[platform];
    if (cap) {
      const tags = caption.match(INLINE_HASHTAG) ?? [];
      if (tags.length > cap) {
        const extra = tags
          .slice(cap)
          .map((tag) => tag.trim())
          .join(' ');
        cuts.push(`${who}: allows ${cap} hashtags — ${extra} will be removed.`);
      }
    }

    if (caption.length > meta.maxTextLength) {
      cuts.push(
        `${who}: caption is ${caption.length.toLocaleString()} characters, limit ${meta.maxTextLength.toLocaleString()} — the end will be cut off.`,
      );
    }

    if (meta.maxVideoSeconds != null && videoSeconds > meta.maxVideoSeconds) {
      cuts.push(
        `${who}: video is ${Math.round(videoSeconds)}s, limit ${meta.maxVideoSeconds}s — it may be refused.`,
      );
    }
  }
  return cuts;
}

/**
 * Append the tags the caption does not already contain, the way the server's
 * appendTags does, so what is checked is what gets published.
 */
export function appendMissingTags(content: string, tags: string[]): string {
  const missing = [...new Set(tags.filter((tag) => tag.length > 1))].filter((tag) => {
    const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return !new RegExp(`${escaped}(?![\\w])`, 'i').test(content);
  });
  if (missing.length === 0) return content;
  return content ? `${content}\n\n${missing.join(' ')}` : missing.join(' ');
}

/** A copy of `list` with the item at `from` moved to `to`. */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}
