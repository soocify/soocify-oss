/**
 * Best-effort IP geolocation for the "login sessions" list.
 *
 * - Private / loopback / reserved IPs resolve to "Local network" (dev boxes,
 *   LAN, containers) without any external call.
 * - Public IPs are looked up via the free ip-api.com endpoint (no API key),
 *   with a short timeout. Any failure returns null so the caller can degrade
 *   gracefully — geolocation is a nice-to-have, never a hard dependency.
 *
 * Results are cached in-process by IP to avoid hammering the API when a user
 * has several sessions from the same address.
 */

const cache = new Map<string, string | null>();

function isPrivateIp(ip: string): boolean {
  if (ip === '127.0.0.1' || ip === '::1' || ip === 'localhost') return true;
  if (ip.startsWith('10.') || ip.startsWith('192.168.')) return true;
  if (ip.startsWith('169.254.')) return true; // link-local
  // 172.16.0.0 – 172.31.255.255
  const m = ip.match(/^172\.(\d+)\./);
  if (m) {
    const second = parseInt(m[1], 10);
    if (second >= 16 && second <= 31) return true;
  }
  // IPv6 unique-local / link-local
  if (/^f[cd][0-9a-f]{2}:/i.test(ip) || /^fe80:/i.test(ip)) return true;
  return false;
}

export async function lookupLocation(ip?: string | null): Promise<string | null> {
  if (!ip) return null;
  if (isPrivateIp(ip)) return 'Local network';

  if (cache.has(ip)) return cache.get(ip) ?? null;

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2500);
    const res = await fetch(
      `http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,country,regionName,city`,
      { signal: controller.signal },
    );
    clearTimeout(timeout);

    if (!res.ok) {
      cache.set(ip, null);
      return null;
    }

    const data = (await res.json()) as {
      status?: string;
      country?: string;
      regionName?: string;
      city?: string;
    };

    if (data.status !== 'success') {
      cache.set(ip, null);
      return null;
    }

    const location = [data.city, data.regionName, data.country]
      .filter(Boolean)
      .join(', ');
    const result = location || null;
    cache.set(ip, result);
    return result;
  } catch {
    // Network error / timeout / abort — degrade silently.
    cache.set(ip, null);
    return null;
  }
}
