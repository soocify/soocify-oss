import { Request } from 'express';

export interface ParsedUserAgent {
  browser: string;
  os: string;
  device: string;
  deviceType: 'desktop' | 'mobile' | 'tablet' | 'bot' | 'unknown';
}

/**
 * The client's IP, as far as it can be trusted.
 *
 * `req.ip` is Express's own answer, resolved from X-Forwarded-For only as deep
 * as the configured trust-proxy setting — so a client that sends the header
 * itself cannot claim to be someone else. Reading the header directly, as this
 * did before, took the caller's word for it: the address shown against a login
 * session was whatever the caller wanted it to say.
 *
 * The header is still read as a fallback, for the case where trust proxy is off
 * and `req.ip` is therefore just the socket address. IPv6-mapped IPv4
 * (::ffff:1.2.3.4) is normalized to plain IPv4.
 */
export function getClientIp(req: Request): string | null {
  // Caddy resolves the visitor from CF-Connecting-IP (via `trusted_proxies
  // cloudflare`) and puts it here. Preferred over req.ip because req.ip walks
  // back a fixed number of X-Forwarded-For entries and, in production, landed
  // on Cloudflare's own edge — which is how 172.69.x ended up recorded as the
  // address of a real session. Safe to trust: this service publishes no port,
  // so Caddy is the only thing that can reach it, and it sets the header on
  // every proxied request rather than forwarding a client's.
  const realIp = req.headers['x-real-ip'];
  let ip: string | undefined =
    (typeof realIp === 'string' && realIp.trim()) ||
    (Array.isArray(realIp) && realIp[0]) ||
    req.ip ||
    undefined;

  if (!ip) {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.length > 0) {
      ip = forwarded.split(',')[0].trim();
    } else if (Array.isArray(forwarded) && forwarded.length > 0) {
      ip = forwarded[0];
    }
  }

  ip = ip || req.socket?.remoteAddress || undefined;

  if (!ip) return null;

  // Normalize IPv6-mapped IPv4 addresses.
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (ip === '::1') ip = '127.0.0.1';

  return ip;
}

/**
 * Lightweight, dependency-free User-Agent parser. Good enough to show a
 * human-readable "Chrome on macOS" style label for the sessions list.
 */
export function parseUserAgent(ua?: string | null): ParsedUserAgent {
  const unknown: ParsedUserAgent = {
    browser: 'Unknown browser',
    os: 'Unknown OS',
    device: 'Unknown device',
    deviceType: 'unknown',
  };

  if (!ua) return unknown;

  const s = ua.toLowerCase();

  // Bots / crawlers
  if (/bot|crawler|spider|crawling|curl|wget|postman|insomnia/.test(s)) {
    return {
      browser: /curl/.test(s)
        ? 'curl'
        : /postman/.test(s)
          ? 'Postman'
          : /insomnia/.test(s)
            ? 'Insomnia'
            : 'Bot',
      os: 'Unknown OS',
      device: 'API client',
      deviceType: 'bot',
    };
  }

  // OS detection
  let os = 'Unknown OS';
  if (/windows nt 10/.test(s)) os = 'Windows 10/11';
  else if (/windows nt 6\.3/.test(s)) os = 'Windows 8.1';
  else if (/windows nt 6\.2/.test(s)) os = 'Windows 8';
  else if (/windows nt 6\.1/.test(s)) os = 'Windows 7';
  else if (/windows/.test(s)) os = 'Windows';
  else if (/iphone os|ios/.test(s)) os = 'iOS';
  else if (/ipad/.test(s)) os = 'iPadOS';
  else if (/mac os x/.test(s)) os = 'macOS';
  else if (/android/.test(s)) {
    const m = ua.match(/Android\s([\d.]+)/i);
    os = m ? `Android ${m[1]}` : 'Android';
  } else if (/cros/.test(s)) os = 'ChromeOS';
  else if (/linux/.test(s)) os = 'Linux';

  // Browser detection (order matters — Edge/Brave/Opera masquerade as Chrome)
  let browser = 'Unknown browser';
  const ver = (re: RegExp): string => {
    const m = ua.match(re);
    return m && m[1] ? ` ${m[1].split('.')[0]}` : '';
  };
  if (/edg\//.test(s)) browser = `Edge${ver(/Edg\/([\d.]+)/)}`;
  else if (/opr\/|opera/.test(s)) browser = `Opera${ver(/OPR\/([\d.]+)/)}`;
  else if (/brave/.test(s)) browser = 'Brave';
  else if (/samsungbrowser/.test(s)) browser = 'Samsung Internet';
  else if (/firefox|fxios/.test(s)) browser = `Firefox${ver(/(?:Firefox|FxiOS)\/([\d.]+)/)}`;
  else if (/chrome|crios/.test(s)) browser = `Chrome${ver(/(?:Chrome|CriOS)\/([\d.]+)/)}`;
  else if (/safari/.test(s)) browser = `Safari${ver(/Version\/([\d.]+)/)}`;

  // Device type
  let deviceType: ParsedUserAgent['deviceType'] = 'desktop';
  let device = 'Desktop';
  if (/ipad|tablet/.test(s)) {
    deviceType = 'tablet';
    device = /ipad/.test(s) ? 'iPad' : 'Tablet';
  } else if (/mobi|iphone|android.*mobile/.test(s)) {
    deviceType = 'mobile';
    device = /iphone/.test(s) ? 'iPhone' : /android/.test(s) ? 'Android phone' : 'Mobile';
  }

  return { browser, os, device, deviceType };
}
