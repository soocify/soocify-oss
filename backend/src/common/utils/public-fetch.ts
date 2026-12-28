import * as dns from 'dns';
import * as http from 'http';
import * as https from 'https';
import { isIP, LookupFunction } from 'net';
import { isPrivateAddress } from '../../modules/mcp/mcp-media';

/**
 * Options for axios when fetching a URL someone else chose (post media, RSS feeds,
 * logos). Refuses private, loopback and link-local addresses at every step:
 *  - the DNS answer, checked inside the socket's own lookup, so a host that
 *    resolves publicly once and privately the next time (rebinding) is still caught;
 *  - every redirect hop, so a public page cannot bounce the request inward;
 *  - IP literals, which skip DNS entirely.
 *
 * URLs on this API's own host are left alone: in development uploads live on
 * localhost and the publisher downloads them from there.
 */
const guardedLookup: LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...(options as dns.LookupOptions), all: true }, (error, addresses) => {
    if (error) return (callback as any)(error);
    const list = (addresses as unknown as dns.LookupAddress[]) || [];
    const blocked = list.find((entry) => isPrivateAddress(entry.address));
    if (!list.length || blocked) {
      const refusal = Object.assign(new Error(`Refused to fetch ${hostname}: it points at a private network address.`), {
        code: 'EPRIVATEADDR',
      });
      return (callback as any)(refusal);
    }
    if ((options as dns.LookupOptions)?.all) return (callback as any)(null, list);
    return (callback as any)(null, list[0].address, list[0].family);
  });
};

const httpAgent = new http.Agent({ lookup: guardedLookup, keepAlive: false });
const httpsAgent = new https.Agent({ lookup: guardedLookup, keepAlive: false });

function hostIsPrivateLiteral(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (/^localhost$/i.test(host) || /\.localhost$/i.test(host)) return true;
  return isIP(host) !== 0 && isPrivateAddress(host);
}

function isOwnLocalMedia(url: string): boolean {
  // Only allow the local-storage bypass for static uploaded media files in non-production
  // (never for the whole API origin, which includes redirecting routes like /s/:code).
  if (process.env.NODE_ENV === 'production') return false;
  const api = (process.env.API_URL || '').trim().replace(/\/+$/, '');
  return !!api && url.startsWith(`${api}/api/v1/media/files/`);
}

export class PrivateAddressError extends Error {
  readonly code = 'EPRIVATEADDR';
}

export function publicFetchOptions(url: string): Record<string, any> {
  if (isOwnLocalMedia(url)) return { maxRedirects: 0 };
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new PrivateAddressError(`Not a valid URL: ${String(url).slice(0, 120)}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new PrivateAddressError(`Only http(s) URLs can be fetched, not ${parsed.protocol}`);
  }
  if (hostIsPrivateLiteral(parsed.hostname)) {
    throw new PrivateAddressError(`Refused to fetch ${parsed.hostname}: it is a private network address.`);
  }
  return {
    httpAgent,
    httpsAgent,
    maxRedirects: 5,
    beforeRedirect: (options: { hostname?: string; host?: string; protocol?: string }) => {
      const rawHost = options.hostname || options.host || '';
      // Strip port from host if hostname was not provided (preserving IPv6 brackets)
      const host = rawHost.startsWith('[')
        ? rawHost.replace(/\]:\d+$/, ']')
        : rawHost.replace(/:\d+$/, '');
      if (options.protocol && options.protocol !== 'http:' && options.protocol !== 'https:') {
        throw new PrivateAddressError(`Refused a redirect to ${options.protocol}`);
      }
      if (hostIsPrivateLiteral(host)) {
        throw new PrivateAddressError(`Refused a redirect to ${host}: it is a private network address.`);
      }
    },
  };
}
