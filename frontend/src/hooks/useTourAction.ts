'use client';

import { useEffect, useRef } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';

/**
 * Lets the guided tour do the thing it is describing.
 *
 * A tour that only points at a button leaves the reader to find it. This lets a
 * step arrive with `?tour=new-category` and have the page open its own form,
 * prefilled — so the reader lands looking at the thing, not hunting for it.
 *
 * Two rules make it safe to hand to a tour:
 *  - it only ever opens a form or a dialog; nothing is saved without the person
 *    pressing the button themselves;
 *  - the parameter is stripped once used, so a refresh or a back button does
 *    not reopen a dialog somebody has just dismissed.
 */
export function useTourAction(action: string, handler: () => void): void {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const done = useRef(false);

  // Held in a ref so a handler redefined each render does not re-run the action.
  const latestHandler = useRef(handler);
  latestHandler.current = handler;

  useEffect(() => {
    if (done.current) return;
    if (searchParams.get('tour') !== action) return;

    done.current = true;
    latestHandler.current();

    const remaining = new URLSearchParams(searchParams.toString());
    remaining.delete('tour');
    const query = remaining.toString();

    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }, [action, pathname, router, searchParams]);
}
