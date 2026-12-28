'use client';

import { useEffect } from 'react';
import { registerServiceWorker } from '@/utils/registerServiceWorker';

/**
 * ServiceWorkerRegistration Component
 * Automatically registers the service worker when the app loads
 * This enables offline caching and background sync
 */
export function ServiceWorkerRegistration() {
  useEffect(() => {
    // Only register service worker in production or if explicitly enabled
    const shouldRegisterSW =
      process.env.NODE_ENV === 'production' ||
      process.env.NEXT_PUBLIC_ENABLE_SW === 'true';

    if (shouldRegisterSW) {
      registerServiceWorker();
    } else {
      if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
        navigator.serviceWorker
          .getRegistrations()
          .then((regs) => regs.forEach((reg) => reg.unregister()))
          .catch(() => undefined);
      }
      if (process.env.NODE_ENV === 'development') {
        console.log('[SW] Service worker disabled in development. Set NEXT_PUBLIC_ENABLE_SW=true to enable.');
      }
    }
  }, []);

  // This component doesn't render anything
  return null;
}
