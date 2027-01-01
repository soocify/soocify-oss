import { getApiUrl } from '@/lib/server';

/**
 * URL validation helpers for safely handling external links, postMessage origins,
 * iframe embeds, and post-login redirects.
 */

const TRUSTED_EMBED_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
  'tiktok.com',
  'www.tiktok.com',
  'instagram.com',
  'www.instagram.com',
  'facebook.com',
  'www.facebook.com',
  'web.facebook.com',
  'vimeo.com',
  'player.vimeo.com',
  'linkedin.com',
  'www.linkedin.com',
  'twitter.com',
  'platform.twitter.com',
  'x.com',
]);

/** Allow only http(s) URLs (and optionally mailto:) for external links / window.open. */
export function safeExternalUrl(
  rawUrl: string | null | undefined,
  options?: { allowMailto?: boolean },
): string | undefined {
  if (!rawUrl || typeof rawUrl !== 'string') return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed)) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    if (options?.allowMailto && parsed.protocol === 'mailto:') {
      return parsed.toString();
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * Validate a relative same-origin redirect path (e.g., `?next=...` or `landingPage`).
 * Rejects ASCII control characters that WHATWG URL parsing strips before resolving.
 */
export function safeInternalRedirect(
  rawPath: string | null | undefined,
  fallback = '/dashboard',
): string {
  if (!rawPath || typeof rawPath !== 'string') return fallback;
  if (/[\x00-\x1f\x7f\\]/.test(rawPath)) return fallback;
  if (!rawPath.startsWith('/') || rawPath.startsWith('//')) return fallback;
  if (typeof window === 'undefined') return rawPath;
  try {
    const parsed = new URL(rawPath, window.location.origin);
    if (parsed.origin !== window.location.origin) return fallback;
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}

/** Exact-origin verification for OAuth popup `postMessage` events. */
export function isAllowedOAuthOrigin(origin: string): boolean {
  if (!origin || typeof window === 'undefined') return false;
  const allowed = new Set<string>([window.location.origin]);
  try {
    const apiUrl = getApiUrl();
    if (apiUrl) allowed.add(new URL(apiUrl).origin);
  } catch {
    // ignore invalid env
  }
  if (allowed.has(origin)) return true;

  if (process.env.NODE_ENV !== 'production') {
    try {
      const parsed = new URL(origin);
      if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

/** Strict HTTPS + hostname allowlist check for embedded video/post iframes. */
export function safeEmbedUrl(rawUrl: string | null | undefined): string | undefined {
  if (!rawUrl || typeof rawUrl !== 'string') return undefined;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return undefined;
    const host = parsed.hostname.toLowerCase();
    if (!TRUSTED_EMBED_HOSTS.has(host)) return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

/**
 * Validate an image `src` URL: allows http(s):, blob:, relative `/` paths, and
 * raster `data:image/*` URIs (blocks `javascript:`, `data:text/html`, and inline SVG).
 */
export function safeImageUrl(rawUrl: string | null | undefined): string | undefined {
  if (!rawUrl || typeof rawUrl !== 'string') return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\x00-\x1f\x7f\\]/.test(trimmed)) return undefined;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    if (typeof window === 'undefined') return trimmed;
    try {
      const parsed = new URL(trimmed, window.location.origin);
      if (parsed.origin !== window.location.origin) return undefined;
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    } catch {
      return undefined;
    }
  }
  const dataMatch = /^data:image\/(png|jpeg|jpg|gif|webp|avif);base64,([A-Za-z0-9+/=]+)$/i.exec(trimmed);
  if (dataMatch) {
    return `data:image/${dataMatch[1].toLowerCase()};base64,${dataMatch[2]}`;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'blob:') {
      return parsed.toString();
    }
    return undefined;
  } catch {
    return undefined;
  }
}
