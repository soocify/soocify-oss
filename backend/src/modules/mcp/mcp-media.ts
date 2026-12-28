import { BadRequestException } from '@nestjs/common';
import axios from 'axios';
import * as https from 'https';
import { promises as dns } from 'dns';
import { BlockList, isIP } from 'net';

/** What an assistant may put in the media library: things a post can carry. */
const ALLOWED_TYPES: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
  'application/pdf': '.pdf',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
};

/** Same ceiling as a manual upload. */
export const MCP_MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

/** Addresses a URL fetched on a user's say-so must never reach. */
const PRIVATE = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) PRIVATE.addSubnet(net, bits, 'ipv4');
// No ::ffff:0:0/96 rule here: Node's BlockList applies IPv4-mapped IPv6 rules to
// plain IPv4 addresses too, so that one line blocked every public IPv4 host.
// Mapped and IPv4-compatible addresses are unwrapped and checked as IPv4 below.
for (const [net, bits] of [
  ['::', 128], ['::1', 128], ['100::', 64], ['2001:db8::', 32], ['2002::', 16],
  ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
] as const) {
  PRIVATE.addSubnet(net, bits, 'ipv6');
}

/** True for loopback, private, link-local and other non-public addresses. */
export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return PRIVATE.check(address, 'ipv4');
  if (family === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
    if (mapped) return PRIVATE.check(mapped[1], 'ipv4');
    const compat = /^::(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
    if (compat) return PRIVATE.check(compat[1], 'ipv4');
    return PRIVATE.check(address, 'ipv6');
  }
  return true;
}

/** How many redirects a fetch follows, each one checked like the first URL. */
const MAX_REDIRECTS = 3;

export interface IncomingFile {
  buffer: Buffer;
  mimeType: string;
  fileName: string;
}

export function extensionFor(mimeType: string): string {
  const extension = ALLOWED_TYPES[mimeType];
  if (!extension) {
    throw new BadRequestException(
      `Files of type ${mimeType || 'unknown'} cannot go in the media library. Allowed: ${Object.keys(ALLOWED_TYPES).join(', ')}.`,
    );
  }
  return extension;
}

/** A file sent inline, as base64 (optionally a data: URL). */
export function fromBase64(data: string, mimeType?: string, fileName?: string): IncomingFile {
  let type = mimeType || '';
  let payload = data.trim();
  const dataUrl = /^data:([^;,]+);base64,/i.exec(payload);
  if (dataUrl) {
    type = type || dataUrl[1];
    payload = payload.slice(dataUrl[0].length);
  }
  const buffer = Buffer.from(payload, 'base64');
  if (buffer.length === 0) throw new BadRequestException('base64Data decoded to nothing.');
  return { buffer, mimeType: type.toLowerCase(), fileName: fileName || 'upload' };
}

/**
 * Fetch a public file by URL.
 *
 * The URL comes from a model, so it is treated as hostile: https only, every
 * address the host resolves to must be public, and redirects are not followed
 * (a public URL redirecting to an internal one is the classic way round the
 * first check).
 */
export async function fromUrl(url: string, fileName?: string): Promise<IncomingFile> {
  let { parsed: current, pinnedAddress, pinnedFamily } = await assertPublicUrl(url);

  for (let hop = 0; ; hop++) {
    // Pin the validated DNS IP on the socket so a TTL=0 rebinding server cannot
    // swap in a private address between assertPublicUrl() and the TCP connect.
    const pinnedAgent = new https.Agent({
      keepAlive: false,
      lookup: (_host, opts, cb) => {
        if ((opts as any)?.all) {
          return (cb as any)(null, [{ address: pinnedAddress, family: pinnedFamily }]);
        }
        return (cb as any)(null, pinnedAddress, pinnedFamily);
      },
    });
    const response = await axios
      .get<ArrayBuffer>(current.toString(), {
        httpsAgent: pinnedAgent,
        responseType: 'arraybuffer',
        timeout: 60000,
        // Redirects are followed by hand, so every hop is checked before it is fetched.
        maxRedirects: 0,
        maxContentLength: MCP_MAX_UPLOAD_BYTES,
        validateStatus: (status) => status === 200 || (status >= 301 && status <= 308),
      })
      .catch((error) => {
        throw new BadRequestException(`Could not download ${current.host}: ${error?.message || error}`);
      });

    if (response.status !== 200) {
      const location = response.headers['location'];
      if (!location || hop >= MAX_REDIRECTS) {
        throw new BadRequestException(`${current.host} redirected too many times, or nowhere.`);
      }
      ({ parsed: current, pinnedAddress, pinnedFamily } = await assertPublicUrl(
        new URL(String(location), current).toString(),
      ));
      continue;
    }

    const mimeType = String(response.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    const name = fileName || decodeURIComponent(current.pathname.split('/').pop() || 'upload');
    return { buffer: Buffer.from(response.data), mimeType, fileName: name };
  }
}

/** https, and every address the host resolves to is public. */
async function assertPublicUrl(
  url: string,
): Promise<{ parsed: URL; pinnedAddress: string; pinnedFamily: 4 | 6 }> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new BadRequestException('That is not a valid URL.');
  }
  if (parsed.protocol !== 'https:') throw new BadRequestException('Only https URLs can be fetched.');

  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  const literalFamily = isIP(host);
  const resolved = literalFamily
    ? [{ address: host, family: literalFamily as 4 | 6 }]
    : await dns.lookup(host, { all: true }).catch(() => []);
  if (resolved.length === 0) throw new BadRequestException(`Could not resolve ${host}.`);
  if (resolved.some((entry) => isPrivateAddress(entry.address))) {
    throw new BadRequestException(`${host} points at a private network address.`);
  }
  return {
    parsed,
    pinnedAddress: resolved[0].address,
    pinnedFamily: resolved[0].family as 4 | 6,
  };
}
