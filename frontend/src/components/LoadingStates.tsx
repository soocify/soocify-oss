'use client';

import { motion } from 'framer-motion';
import { Skeleton } from '@/components/ui';

/**
 * A placeholder block. Uses the same sweeping shimmer surface as `Skeleton` so
 * every loading state across the app animates in step.
 */
export function Bar({ className = '' }: { className?: string }) {
  return <span aria-hidden className={`skeleton block ${className}`} />;
}

/**
 * Placeholder rows for a table that is still loading: a header strip and a few rows of
 * bars, so the area keeps the shape of what is about to appear instead of showing a
 * spinner in empty space.
 */
export function TableSkeleton({ rows = 5, columns = 5 }: { rows?: number; columns?: number }) {
  return (
    <div role="status" aria-label="Loading" className="space-y-3 py-2">
      <div className="flex gap-4">
        {Array.from({ length: columns }).map((_, index) => (
          <Bar key={index} className="h-3 flex-1" />
        ))}
      </div>
      {Array.from({ length: rows }).map((_, row) => (
        <div key={row} className="flex gap-4 border-t border-border pt-3">
          {Array.from({ length: columns }).map((__, column) => (
            <Bar key={column} className={`h-4 flex-1 ${column === 0 ? 'w-full' : ''}`} />
          ))}
        </div>
      ))}
      <span className="sr-only">Loading…</span>
    </div>
  );
}

/**
 * Page-level loading skeleton
 */
export function PageLoader() {
  return (
    <div role="status" aria-label="Loading" className="w-full space-y-5 p-6">
      <div className="flex items-center justify-between gap-4">
        <div className="space-y-2">
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-3.5 w-72 max-w-full" />
        </div>
        <Skeleton className="h-9 w-28" rounded="lg" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="space-y-3 rounded-xl border border-border bg-surface p-4">
            <div className="flex items-center gap-3">
              <Skeleton className="h-9 w-9 shrink-0" rounded="full" />
              <div className="flex-1 space-y-1.5">
                <Skeleton className="h-3.5 w-2/3" />
                <Skeleton className="h-3 w-1/2" />
              </div>
            </div>
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-4/5" />
          </div>
        ))}
      </div>
      <div className="rounded-xl border border-border bg-surface p-4">
        <TableSkeleton rows={4} columns={4} />
      </div>
      <span className="sr-only">Loading…</span>
    </div>
  );
}

/**
 * Top loading bar for page transitions
 */
export function TopLoadingBar({ loading }: { loading: boolean }) {
  if (!loading) return null;

  return (
    <div className="fixed inset-x-0 top-0 z-[9999] h-0.5 overflow-hidden bg-transparent">
      {/* Indeterminate: the request has no measurable progress, so a moving
          stripe is the honest signal that something is happening. */}
      <div className="h-full w-1/3 animate-[loader_1.2s_ease-in-out_infinite] bg-brand" />
    </div>
  );
}

/**
 * Inline shimmer loader with message
 */
export function InlineLoader({ message = 'Loading…' }: { message?: string }) {
  return (
    <div role="status" aria-label={message} className="w-full space-y-2 p-4">
      <div className="flex items-center gap-3">
        <Skeleton className="h-7 w-7 shrink-0" rounded="full" />
        <div className="flex-1 space-y-1.5">
          <Skeleton className="h-3.5 w-48 max-w-full" />
          <Skeleton className="h-3 w-32 max-w-full" />
        </div>
      </div>
      {message && <p className="text-xs text-text-muted">{message}</p>}
    </div>
  );
}

/**
 * Pulsing dot indicator
 */
export function PulsingDot() {
  return (
    <motion.div
      animate={{
        scale: [1, 1.2, 1],
        opacity: [0.7, 1, 0.7],
      }}
      transition={{
        duration: 1.5,
        repeat: Infinity,
        ease: 'easeInOut',
      }}
      // The colour was a hardcoded blue that ignored the theme; the brand token
      // is the same idea and follows dark mode.
      className="inline-block size-2 rounded-full bg-brand"
    />
  );
}

/**
 * Component-level loading skeleton
 */
export function ComponentLoader() {
  return (
    <div className="space-y-2 p-4">
      <Bar className="h-10 w-[60%]" />
      <Bar className="h-4 w-[80%]" />
      <Bar className="h-4 w-[70%]" />
      <Bar className="mt-4 h-[200px] w-full" />
    </div>
  );
}

/**
 * Card skeleton loader
 */
export function CardLoader() {
  return (
    <div className="space-y-2 p-4">
      <Bar className="size-10 rounded-full" />
      <Bar className="h-4 w-full" />
      <Bar className="h-4 w-[60%]" />
      <Bar className="mt-4 h-[118px] w-full" />
    </div>
  );
}

/**
 * Table skeleton loader
 */
export function TableLoader({ rows = 5 }: { rows?: number }) {
  return (
    <div className="space-y-3">
      {Array.from({ length: rows }).map((_, index) => (
        <div key={index} className="flex gap-3">
          <Bar className="size-10 shrink-0 rounded-full" />
          <div className="flex-1 space-y-2">
            <Bar className="h-4 w-[80%]" />
            <Bar className="h-4 w-[60%]" />
          </div>
        </div>
      ))}
    </div>
  );
}
