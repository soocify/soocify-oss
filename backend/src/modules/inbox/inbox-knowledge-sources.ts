import axios from 'axios';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'crypto';
import { publicFetchOptions } from '../../common/utils/public-fetch';

/**
 * Live data the AI may look up before answering a message: a business's own
 * catalogue, booking system or website API (Nimto venues, a product feed …).
 *
 * Each source is one HTTPS GET. Placeholders in the URL are filled from the
 * customer's message: {query} (a short search phrase: "Pokhara", "deluxe room"),
 * {place}, {date} and {date_to} (YYYY-MM-DD, e.g. check-in and check-out) and
 * {guests}. A source whose placeholders the message does not answer is skipped.
 * An API key travels in one optional header and is stored encrypted; it is never
 * sent back to the browser.
 */
export interface KnowledgeSource {
  id: string;
  name: string;
  url: string;
  headerName: string | null;
  /** Encrypted at rest ("enc:…"); masked in anything returned to the browser. */
  headerValue: string | null;
  enabled: boolean;
}

export const MAX_SOURCES = 5;
export const MASK = '••••••••';
const MAX_BODY_BYTES = 512 * 1024;
const MAX_TEXT_PER_SOURCE = 3500;
const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;
/** Headers a source may not set: they would let it pose as something else. */
const FORBIDDEN_HEADERS = new Set(['host', 'cookie', 'content-length', 'connection', 'transfer-encoding']);

function key(secret: string): Buffer {
  return createHash('sha256').update(`inbox-knowledge-source:${secret}`).digest();
}

export function encryptSecret(value: string, secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(secret), iv);
  const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return `enc:${Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64')}`;
}

export function decryptSecret(stored: string | null, secret: string): string | null {
  if (!stored) return null;
  if (!stored.startsWith('enc:')) return stored;
  try {
    const raw = Buffer.from(stored.slice(4), 'base64');
    const decipher = createDecipheriv('aes-256-gcm', key(secret), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/** Validates what the browser sent, keeping stored secrets the browser only saw masked. */
export function resolveSources(raw: unknown, previous: KnowledgeSource[], secret: string): KnowledgeSource[] {
  if (!Array.isArray(raw)) return previous;
  const byId = new Map(previous.map((s) => [s.id, s]));
  const out: KnowledgeSource[] = [];
  for (const item of raw.slice(0, MAX_SOURCES)) {
    if (!item || typeof item !== 'object') continue;
    const r = item as any;
    const url = typeof r.url === 'string' ? r.url.trim() : '';
    let parsed: URL;
    try {
      parsed = new URL(url.replace(/\{\w+\}/g, 'x'));
    } catch {
      continue;
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) continue;
    const headerName =
      typeof r.headerName === 'string' && HEADER_NAME.test(r.headerName.trim()) && !FORBIDDEN_HEADERS.has(r.headerName.trim().toLowerCase())
        ? r.headerName.trim()
        : null;
    const id = typeof r.id === 'string' && byId.has(r.id) ? r.id : randomUUID();
    let headerValue: string | null = null;
    if (headerName) {
      // The saved key stays only for the same site: otherwise a changed URL would
      // carry it to a host of the editor's choosing.
      const prev = byId.get(id);
      const sameOrigin = prev ? safeOrigin(prev.url) === safeOrigin(url) : false;
      if (r.headerValue === MASK || r.headerValue === undefined) headerValue = sameOrigin ? prev?.headerValue ?? null : null;
      else if (typeof r.headerValue === 'string' && r.headerValue.trim()) headerValue = encryptSecret(r.headerValue.trim().slice(0, 2000), secret);
    }
    out.push({
      id,
      name: (typeof r.name === 'string' && r.name.trim() ? r.name.trim() : parsed.hostname).slice(0, 60),
      url: url.slice(0, 1000),
      headerName,
      headerValue,
      enabled: r.enabled !== false,
    });
  }
  return out;
}

function safeOrigin(url: string): string | null {
  try {
    return new URL(url.replace(/\{\w+\}/g, 'x')).origin;
  } catch {
    return null;
  }
}

/** Stored form → what may be shown in the browser. */
export function maskSources(sources: KnowledgeSource[]): KnowledgeSource[] {
  return sources.map((s) => ({ ...s, headerValue: s.headerValue ? MASK : null }));
}

export function readStoredSources(raw: unknown): KnowledgeSource[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((s: any) => s && typeof s.id === 'string' && typeof s.url === 'string')
    .slice(0, MAX_SOURCES)
    .map((s: any) => ({
      id: s.id,
      name: String(s.name || ''),
      url: s.url,
      headerName: s.headerName || null,
      headerValue: s.headerValue || null,
      enabled: s.enabled !== false,
    }));
}

/**
 * Keeps what an AI can use from a JSON answer: short text and numbers, a few
 * items of each list, a few levels deep. Image URLs, ids and long blobs go.
 */
export function compactJson(value: unknown, depth = 0): unknown {
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    if (/^https?:\/\/\S+\.(png|jpe?g|webp|gif|svg|mp4)(\?|$)/i.test(value)) return undefined;
    if (/^[0-9a-f-]{32,36}$/i.test(value)) return undefined;
    return value.length > 300 ? `${value.slice(0, 300)}…` : value;
  }
  if (depth >= 4) return undefined;
  if (Array.isArray(value)) {
    const items = value.slice(0, 8).map((v) => compactJson(v, depth + 1)).filter((v) => v !== undefined);
    return items.length ? items : undefined;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/(^id$|Id$|_id$|image|thumbnail|avatar|logo|icon|password|token|secret|hash)/i.test(k)) continue;
      const c = compactJson(v, depth + 1);
      if (c !== undefined && !(typeof c === 'object' && c !== null && !Array.isArray(c) && !Object.keys(c).length)) out[k] = c;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return undefined;
}

/** One lookup, as text for the prompt. Never throws: a failing source is skipped. */
export async function fetchSource(
  source: KnowledgeSource,
  values: Record<string, string>,
  secret: string,
): Promise<{ text: string | null; error: string | null }> {
  // Dots alone would let a customer's words walk the path ("..") on the source's host.
  const url = source.url.replace(/\{(\w+)\}/g, (_, name: string) =>
    encodeURIComponent(String(values[name] ?? '').replace(/^\.+$/, '')),
  );
  const headerValue = decryptSecret(source.headerValue, secret);
  try {
    const response = await axios.get(url, {
      ...publicFetchOptions(url),
      timeout: 6000,
      maxContentLength: MAX_BODY_BYTES,
      // A redirect would forward the API key header to wherever it points.
      maxRedirects: headerValue ? 0 : 2,
      responseType: 'text',
      transformResponse: (d) => d,
      headers: {
        Accept: 'application/json, text/plain;q=0.8, */*;q=0.5',
        'User-Agent': 'Soocify-Inbox/1.0',
        ...(source.headerName && headerValue ? { [source.headerName]: headerValue } : {}),
      },
    });
    const body = String(response.data ?? '');
    let text: string;
    try {
      text = JSON.stringify(compactJson(JSON.parse(body)) ?? {});
    } catch {
      text = body.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    }
    text = text.trim().slice(0, MAX_TEXT_PER_SOURCE);
    return { text: text || null, error: null };
  } catch (error: any) {
    const status = error?.response?.status;
    return { text: null, error: status ? `HTTP ${status}` : String(error?.message || 'request failed').slice(0, 200) };
  }
}
