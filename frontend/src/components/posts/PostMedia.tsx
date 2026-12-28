'use client';

import { useState } from 'react';

import {
  BrokenImage as BrokenImageIcon,
  ChevronLeft as ChevronLeftIcon,
  ChevronRight as ChevronRightIcon,
} from '@/components/icons';

/**
 * A post's media, played and browsed in place.
 *
 * Everything here stops click propagation. The card around it navigates to the post, and
 * a play button that opens a detail page instead of playing is the most annoying possible
 * outcome — scrubbing a video would navigate away mid-drag.
 *
 * Item type is inferred from the URL rather than the post's contentType, because a
 * carousel can mix video and stills and the post-level type only names the dominant one.
 */
interface Props {
  mediaUrls: string[];
  /** Post-level type, used only as a hint when a URL carries no extension. */
  contentType?: string;
  height?: number;
}

const VIDEO_PATTERN = /\.(mp4|mov|webm|m4v|avi)(\?|$)/i;

const isVideo = (url: string, contentType?: string) =>
  VIDEO_PATTERN.test(url) || (contentType === 'video' && !/\.(jpe?g|png|gif|webp)(\?|$)/i.test(url));

export default function PostMedia({ mediaUrls, contentType, height = 200 }: Props) {
  const [index, setIndex] = useState(0);
  const [failed, setFailed] = useState<Record<number, boolean>>({});

  if (!mediaUrls?.length) return null;

  const stop = (event: React.SyntheticEvent) => {
    event.stopPropagation();
  };

  const current = mediaUrls[index];
  const multiple = mediaUrls.length > 1;

  const step = (delta: number) => (event: React.MouseEvent) => {
    event.stopPropagation();
    setIndex((prev) => (prev + delta + mediaUrls.length) % mediaUrls.length);
  };

  return (
    <div
      onClick={stop}
      className="relative mb-3 overflow-hidden rounded-lg bg-surface-sunken"
      style={{ height }}
    >
      {failed[index] ? (
        // A visible reason beats a blank grey rectangle: these are signed CDN links that
        // expire, and "the image is gone" is useful information about the post.
        <div className="flex h-full flex-col items-center justify-center gap-1 text-text-subtle">
          <BrokenImageIcon />
          <span className="text-xs">Media unavailable</span>
        </div>
      ) : isVideo(current, contentType) ? (
        <video
          key={current}
          src={current}
          controls
          // Only the first frame until someone presses play — a grid of cards must not
          // pull down nine videos at once.
          preload="metadata"
          playsInline
          onClick={stop}
          onError={() => setFailed((prev) => ({ ...prev, [index]: true }))}
          className="size-full bg-black object-contain"
        />
      ) : (
        <img
          key={current}
          src={current}
          alt=""
          loading="lazy"
          onError={() => setFailed((prev) => ({ ...prev, [index]: true }))}
          className="block size-full object-cover"
        />
      )}

      {multiple && (
        <>
          <button
            type="button"
            aria-label="Previous media"
            onClick={step(-1)}
            className="absolute left-1 top-1/2 -translate-y-1/2 rounded-full bg-black/45 p-1 text-white hover:bg-black/65"
          >
            <ChevronLeftIcon fontSize="small" />
          </button>

          <button
            type="button"
            aria-label="Next media"
            onClick={step(1)}
            className="absolute right-1 top-1/2 -translate-y-1/2 rounded-full bg-black/45 p-1 text-white hover:bg-black/65"
          >
            <ChevronRightIcon fontSize="small" />
          </button>

          {/* Dots, so the card shows at a glance that there is more than one image. */}
          <div className="absolute inset-x-0 bottom-1.5 flex justify-center gap-1">
            {mediaUrls.map((url, dot) => (
              <button
                key={url}
                type="button"
                aria-label={`Show media ${dot + 1}`}
                aria-current={dot === index}
                onClick={(event) => {
                  event.stopPropagation();
                  setIndex(dot);
                }}
                className={`size-1.5 rounded-full ${dot === index ? 'bg-white' : 'bg-white/45'
                  }`}
              />
            ))}
          </div>

          <span className="absolute right-1.5 top-1.5 rounded bg-black/55 px-1.5 text-xs text-white">
            {index + 1}/{mediaUrls.length}
          </span>
        </>
      )}
    </div>
  );
}
