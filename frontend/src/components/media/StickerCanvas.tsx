'use client';

import React, { useRef } from 'react';
import { StickerLayer } from './overlays';
import { safeImageUrl } from '@/utils/safeUrl';

interface StickerCanvasProps {
  stickers: StickerLayer[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onMove: (id: string, x: number, y: number) => void;
  onResize: (id: string, width: number) => void;
  /** Playhead, so a timed sticker appears and goes when it will in the export. */
  currentTime?: number;
}

/**
 * The draggable preview of the sticker layers.
 *
 * A sibling of TextLayerCanvas rather than part of it: both place things by
 * fractions of the frame, but a sticker resizes on one axis and has no typography
 * at all, and folding the two together would mean a component that branches on
 * which kind of layer it is holding at every step.
 */
export default function StickerCanvas({
  stickers,
  selectedId,
  onSelect,
  onMove,
  onResize,
  currentTime,
}: StickerCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const dragging = useRef<string | null>(null);
  const resizing = useRef<{ id: string; startX: number; width: number } | null>(null);

  return (
    <div
      ref={containerRef}
      onPointerMove={(event) => {
        const box = containerRef.current?.getBoundingClientRect();
        if (!box) return;

        if (resizing.current) {
          const { id, startX, width } = resizing.current;
          onResize(id, Math.min(1, Math.max(0.05, width + ((event.clientX - startX) / box.width) * 2)));
          return;
        }

        if (!dragging.current) return;
        onMove(
          dragging.current,
          Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)),
          Math.min(1, Math.max(0, (event.clientY - box.top) / box.height)),
        );
      }}
      onPointerUp={() => {
        dragging.current = null;
        resizing.current = null;
      }}
      onPointerLeave={() => {
        dragging.current = null;
        resizing.current = null;
      }}
      className="pointer-events-none absolute inset-0 touch-none"
    >
      {stickers.map((sticker) => {
        const start = sticker.start ?? 0;
        const end = sticker.end ?? Infinity;
        // The one being edited stays put regardless of the playhead, or
        // selecting it to change its timing would make it vanish.
        const onScreen =
          currentTime === undefined ||
          selectedId === sticker.id ||
          (currentTime >= start && currentTime <= end);

        return (
          <div
            key={sticker.id}
            onPointerDown={(event) => {
              event.stopPropagation();
              event.currentTarget.setPointerCapture(event.pointerId);
              dragging.current = sticker.id;
              onSelect(sticker.id);
            }}
            className="pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 cursor-move"
            // Position, size and opacity are per-sticker state, so they stay
            // inline; a utility class cannot carry a value that changes as you drag.
            style={{
              left: `${sticker.x * 100}%`,
              top: `${sticker.y * 100}%`,
              width: `${sticker.width * 100}%`,
              display: onScreen ? 'block' : 'none',
              opacity: sticker.opacity,
              outline: selectedId === sticker.id ? '2px dashed rgba(255,255,255,.8)' : 'none',
              outlineOffset: 2,
            }}
          >
            {safeImageUrl(sticker.url) && (
              <img
                src={safeImageUrl(sticker.url)}
                alt=""
                draggable={false}
                className="pointer-events-none block w-full"
              />
            )}

            {selectedId === sticker.id && (
              <div
                onPointerDown={(event) => {
                  event.stopPropagation();
                  event.currentTarget.setPointerCapture(event.pointerId);
                  resizing.current = {
                    id: sticker.id,
                    startX: event.clientX,
                    width: sticker.width,
                  };
                }}
                className="absolute -bottom-2 -right-2 size-[18px] cursor-ew-resize rounded-full border-2 border-white bg-brand shadow"
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
