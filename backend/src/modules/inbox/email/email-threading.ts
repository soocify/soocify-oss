/**
 * Plain helpers for email conversations: no network, no database, so they are
 * easy to test and safe to reuse in the sync, the sender and the tests.
 */

/** "<abc@x.com>" and "abc@x.com" → "<abc@x.com>"; empty → null. */
export function normalizeMessageId(value: string | null | undefined): string | null {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const inner = raw.replace(/^<|>$/g, '').trim();
  if (!inner || /\s/.test(inner)) return null;
  return `<${inner}>`;
}

/** All message ids in a References / In-Reply-To header, oldest first. */
export function parseReferences(value: string | string[] | null | undefined): string[] {
  const text = Array.isArray(value) ? value.join(' ') : String(value || '');
  const found = text.match(/<[^<>\s]+>/g) || [];
  return Array.from(new Set(found.map((id) => normalizeMessageId(id)!).filter(Boolean)));
}

/** "Re: Fwd: RE: Booking" → "Booking", for showing and matching subjects. */
export function baseSubject(subject: string | null | undefined): string {
  let s = String(subject || '').trim();
  // Repeat: "Re: Re: Fwd:" and "Re[2]:" stack up in long threads.
  for (let i = 0; i < 10; i += 1) {
    const next = s.replace(/^\s*(re|fw|fwd|aw|sv|vs|antw)(\[\d+\])?\s*:\s*/i, '');
    if (next === s) break;
    s = next;
  }
  return s.trim();
}

/** The subject for a reply: "Re: <subject>", never "Re: Re: …". */
export function replySubject(subject: string | null | undefined): string {
  const base = baseSubject(subject);
  return base ? `Re: ${base}` : 'Re:';
}

/**
 * The new part of a reply, without the quoted history under it. Email clients quote
 * in different ways; these are the common ones:
 *  - "On Mon, 1 Jan 2026 at 10:00, Ram <ram@x.com> wrote:" (Gmail, Apple Mail)
 *  - "-----Original Message-----" and "From: … Sent: …" blocks (Outlook)
 *  - lines starting with ">"
 * When nothing is left (a reply that is only a quote), the whole text is kept.
 */
export function stripQuotedReply(text: string | null | undefined): string {
  const source = String(text || '').replace(/\r\n/g, '\n');
  const lines = source.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const next = lines[i + 1] || '';
    if (/^\s*>/.test(line)) break;
    if (/^\s*-{2,}\s*(original message|forwarded message)\s*-{2,}\s*$/i.test(line)) break;
    if (/^_{10,}\s*$/.test(line)) break; // Outlook's divider line
    // "On … wrote:" may wrap onto a second line.
    if (/^\s*On\b.*\bwrote:\s*$/i.test(line)) break;
    if (/^\s*On\b/i.test(line) && /\bwrote:\s*$/i.test(next) && line.length < 200) break;
    if (/^\s*From:\s.+/i.test(line) && /^\s*(Sent|Date):\s.+/i.test(next)) break;
    out.push(line);
  }
  const reply = out.join('\n').trim();
  return reply || source.trim();
}

/**
 * Mail no person wrote: auto-replies, bounces, newsletters, mailing lists. Answering
 * those wastes credits and can loop two auto-responders forever.
 */
export function isAutomatedEmail(headers: Map<string, any> | Record<string, any>, from?: string | null): boolean {
  const get = (name: string): string => {
    const value = headers instanceof Map ? headers.get(name) : (headers as any)[name];
    if (value == null) return '';
    if (typeof value === 'string') return value.toLowerCase();
    if (typeof value === 'object' && 'value' in value) return String((value as any).value).toLowerCase();
    return String(value).toLowerCase();
  };
  const autoSubmitted = get('auto-submitted');
  if (autoSubmitted && autoSubmitted !== 'no') return true;
  if (/^(bulk|list|junk|auto_reply)$/.test(get('precedence'))) return true;
  if (get('list-id') || get('list-unsubscribe')) return true;
  if (get('x-autoreply') || get('x-autorespond') || get('x-auto-response-suppress').includes('all')) return true;
  const sender = String(from || '').toLowerCase();
  if (/^(mailer-daemon|postmaster|no-?reply|do-?not-?reply|bounce[s]?)([+.@-]|$)/.test(sender)) return true;
  return false;
}

/** "bookings@hotel.com" → "hotel.com", used to build our own Message-IDs. */
export function domainOf(address: string): string {
  const at = address.lastIndexOf('@');
  const domain = at >= 0 ? address.slice(at + 1).trim().toLowerCase() : '';
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain) ? domain : 'soocify.local';
}

const EMAIL_ADDRESS = /^[^\s@<>()",;:]+@[a-z0-9.-]+\.[a-z]{2,24}$/i;

export function isEmailAddress(value: string | null | undefined): boolean {
  return EMAIL_ADDRESS.test(String(value || '').trim());
}
