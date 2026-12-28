'use client';

import React, { useState } from 'react';
import {
  ChevronLeft as ChevronLeftIcon,
  ChevronRight as ChevronRightIcon,
} from '@/components/icons';
import { cn } from '@/components/ui';

/**
 * Reordering a post's media: drag a thumbnail onto another on desktop, or use the
 * ◀ ▶ buttons, which also work on touch screens (where browser drag-and-drop does
 * not). The order is the order platforms publish in, and media past a platform's
 * limit is dropped from the end.
 */
export function useMediaReorder(onMove: (from: number, to: number) => void) {
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState<number | null>(null);

  const reset = () => {
    setDragFrom(null);
    setDragOver(null);
  };

  /** Spread onto each thumbnail's outer element. */
  const itemProps = (index: number, enabled: boolean): React.HTMLAttributes<HTMLDivElement> & { draggable?: boolean } =>
    enabled
      ? {
          draggable: true,
          title: 'Drag to reorder',
          onDragStart: (e) => {
            setDragFrom(index);
            e.dataTransfer.effectAllowed = 'move';
            // Firefox will not start a drag without some data.
            e.dataTransfer.setData('text/plain', String(index));
          },
          onDragOver: (e) => {
            if (dragFrom === null) return; // a file from the desktop, not a reorder
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            if (dragOver !== index) setDragOver(index);
          },
          onDrop: (e) => {
            if (dragFrom === null) return;
            e.preventDefault();
            onMove(dragFrom, index);
            reset();
          },
          onDragEnd: reset,
        }
      : {};

  /** Classes for the thumbnail: grab cursor, faded while dragged, ringed as a target. */
  const itemClassName = (index: number, enabled: boolean) =>
    cn(
      enabled && 'cursor-grab active:cursor-grabbing',
      dragFrom === index && 'opacity-40',
      dragOver === index && dragFrom !== null && dragFrom !== index && 'ring-2 ring-brand',
    );

  return { itemProps, itemClassName };
}

/** Position number and ◀ ▶ buttons, laid over the bottom of a thumbnail. */
export function MediaOrderControls({
  index,
  count,
  onMove,
}: {
  index: number;
  count: number;
  onMove: (from: number, to: number) => void;
}) {
  if (count < 2) return null;
  const button =
    'flex h-6 w-6 items-center justify-center rounded-full bg-black/60 text-white transition-colors hover:bg-black/80 disabled:opacity-30';
  return (
    <div className="absolute inset-x-1 bottom-1 z-10 flex items-center justify-between">
      <button
        type="button"
        aria-label={`Move item ${index + 1} earlier`}
        disabled={index === 0}
        onClick={() => onMove(index, index - 1)}
        className={button}
      >
        <ChevronLeftIcon style={{ fontSize: 16 }} />
      </button>
      <span className="pointer-events-none rounded-full bg-black/65 px-1.5 text-[11px] font-semibold leading-5 text-white">
        {index + 1}
      </span>
      <button
        type="button"
        aria-label={`Move item ${index + 1} later`}
        disabled={index === count - 1}
        onClick={() => onMove(index, index + 1)}
        className={button}
      >
        <ChevronRightIcon style={{ fontSize: 16 }} />
      </button>
    </div>
  );
}
