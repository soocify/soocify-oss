'use client';

import { useEffect, useState } from 'react';

/**
 * Whether the viewport is narrow enough to hide the permanent sidebar.
 *
 * 640px is Tailwind's `sm`, so this and the `sm:` classes around it agree. It
 * starts false and corrects on mount: the server has no viewport, and rendering
 * the mobile shell first would make every desktop load flash the wrong layout.
 */
export function useIsMobile(query = '(max-width: 639px)'): boolean {
  const [isMobile, setIsMobile] = useState(false);

  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setIsMobile(media.matches);

    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [query]);

  return isMobile;
}
