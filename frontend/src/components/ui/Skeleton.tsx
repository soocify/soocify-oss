import React from 'react';
import { cn } from './cn';

/**
 * A grey block with a light sweeping across it, shaped like the content that is
 * loading. Better than a spinner for lists and boards: the layout does not jump
 * when the real content arrives. Size it with className (h-4 w-32 …).
 */
export function Skeleton({ className, rounded }: { className?: string; rounded?: 'full' | 'md' | 'lg' }) {
  return (
    <span
      aria-hidden
      className={cn(
        'skeleton block',
        rounded === 'full' && '!rounded-full',
        rounded === 'lg' && '!rounded-lg',
        className,
      )}
    />
  );
}
