'use client';

import { Suspense, useEffect } from 'react';
import Script from 'next/script';
import { usePathname, useSearchParams } from 'next/navigation';

const GA_MEASUREMENT_ID = process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID?.trim();
const IS_GTM = Boolean(GA_MEASUREMENT_ID?.startsWith('GTM-'));

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

/** Fire a custom GA4 / GTM event when Google Analytics / Tag Manager is configured. */
export function trackEvent(name: string, params?: Record<string, unknown>) {
  if (!GA_MEASUREMENT_ID || typeof window === 'undefined') return;
  if (IS_GTM) {
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push({ event: name, ...params });
    return;
  }
  window.gtag?.('event', name, params);
}

const SENSITIVE_QUERY_KEYS = new Set([
  'token',
  'code',
  'state',
  'code_challenge',
  'next',
  'txnid',
  'access_token',
  'refresh_token',
]);

function sanitizedPagePath(pathname: string, searchParams: URLSearchParams | null): string {
  // Redact invitation credential segments from analytics paths.
  const safePath = pathname.startsWith('/invitations/') ? '/invitations/[redacted]' : pathname;
  if (!searchParams) return safePath;
  const filtered = new URLSearchParams();
  searchParams.forEach((value, key) => {
    if (!SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
      filtered.append(key, value);
    }
  });
  const query = filtered.toString();
  return query ? `${safePath}?${query}` : safePath;
}

function RouteChangeTracker({ tagId, isGtm }: { tagId: string; isGtm: boolean }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();

  useEffect(() => {
    const pagePath = sanitizedPagePath(pathname || '/', searchParams);
    if (isGtm) {
      window.dataLayer = window.dataLayer || [];
      window.dataLayer.push({ event: 'page_view', page_path: pagePath });
      return;
    }
    window.gtag?.('event', 'page_view', {
      page_path: pagePath,
      send_to: tagId,
    });
  }, [tagId, isGtm, pathname, searchParams]);

  return null;
}

/**
 * Loads Google Tag Manager (`gtm.js`) for `GTM-*` IDs or Google Analytics 4 (`gtag.js`)
 * for `G-*` IDs, and tracks App Router page views.
 */
export function GoogleAnalytics() {
  if (!GA_MEASUREMENT_ID) return null;

  const scriptSrc = IS_GTM
    ? `https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(GA_MEASUREMENT_ID)}`
    : `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(GA_MEASUREMENT_ID)}`;

  const initScript = IS_GTM
    ? `
        window.dataLayer = window.dataLayer || [];
        window.dataLayer.push({ 'gtm.start': new Date().getTime(), event: 'gtm.js' });
        function gtag(){dataLayer.push(arguments);}
        window.gtag = window.gtag || gtag;
        gtag('js', new Date());
      `
    : `
        window.dataLayer = window.dataLayer || [];
        function gtag(){dataLayer.push(arguments);}
        window.gtag = gtag;
        gtag('js', new Date());
        gtag('config', '${GA_MEASUREMENT_ID}', { send_page_view: false });
      `;

  return (
    <>
      <Script src={scriptSrc} strategy="afterInteractive" />
      <Script id="ga-gtm-init" strategy="afterInteractive">
        {initScript}
      </Script>
      <Suspense fallback={null}>
        <RouteChangeTracker tagId={GA_MEASUREMENT_ID} isGtm={IS_GTM} />
      </Suspense>
    </>
  );
}
