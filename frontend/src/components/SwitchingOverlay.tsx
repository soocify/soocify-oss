'use client';

import React from 'react';
import { Skeleton } from '@/components/ui';

/**
 * Covers the app while switching workspace.
 *
 * A switch is a request and then a full page load. Without this, all anyone saw was
 * the menu greying out and then the page reloading by itself, which reads as
 * something going wrong rather than something happening. Stays up until the browser
 * leaves the page, so there is no gap before the new workspace starts loading.
 */
export default function SwitchingOverlay({ name }: { name: string | null }) {
  if (!name) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed inset-0 z-[100] flex items-center justify-center bg-canvas/80 backdrop-blur-sm"
    >
      <div className="flex w-full max-w-sm flex-col items-center gap-3 rounded-2xl border border-border bg-surface px-8 py-6 text-center shadow-sm">
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-muted">
          <div className="h-full w-1/3 animate-[loader_1.2s_ease-in-out_infinite] rounded-full bg-brand" />
        </div>
        <p className="text-[15px] font-semibold text-text">Switching to {name}…</p>
        <p className="text-sm text-text-muted">Loading its posts, channels and settings.</p>
        <div className="mt-1 w-full space-y-2">
          <Skeleton className="h-3 w-4/5 mx-auto" />
          <Skeleton className="h-3 w-3/5 mx-auto" />
        </div>
      </div>
    </div>
  );
}
