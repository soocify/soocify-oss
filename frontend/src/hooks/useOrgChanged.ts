'use client';

import { useEffect, useRef } from 'react';
import { ORG_CHANGED_EVENT } from '@/lib/liveQueries';

/**
 * Run `onChange` when the server says one of `resources` changed in this workspace
 * (database triggers → `org:changed` → RealtimeProvider), whoever changed it.
 * For screens that load with their own fetch rather than React Query.
 *
 * The latest `onChange` is always the one called, so it can read current filters
 * without re-subscribing.
 */
export function useOrgChanged(resources: string[], onChange: () => void) {
  const latest = useRef(onChange);
  latest.current = onChange;
  const key = resources.join(',');

  useEffect(() => {
    const wanted = key.split(',');
    const handler = (event: Event) => {
      const changed: string[] = (event as CustomEvent).detail?.resources ?? [];
      if (changed.some((r) => wanted.includes(r))) latest.current();
    };
    window.addEventListener(ORG_CHANGED_EVENT, handler);
    return () => window.removeEventListener(ORG_CHANGED_EVENT, handler);
  }, [key]);
}
