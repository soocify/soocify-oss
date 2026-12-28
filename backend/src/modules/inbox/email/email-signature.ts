import { EmailSignatureLink } from '../entities/inbox-email-account.entity';

const SOCIAL_META: Record<string, { label: string; color: string }> = {
  website: { label: 'Website', color: '#64748B' },
  instagram: { label: 'Instagram', color: '#E4405F' },
  facebook: { label: 'Facebook', color: '#1877F2' },
  linkedin: { label: 'LinkedIn', color: '#0077B5' },
  twitter: { label: 'X', color: '#111827' },
  whatsapp: { label: 'WhatsApp', color: '#25D366' },
  youtube: { label: 'YouTube', color: '#FF0000' },
  tiktok: { label: 'TikTok', color: '#111827' },
  threads: { label: 'Threads', color: '#111827' },
  pinterest: { label: 'Pinterest', color: '#E60023' },
  bluesky: { label: 'Bluesky', color: '#0085FF' },
  mastodon: { label: 'Mastodon', color: '#6364FF' },
  google_business: { label: 'Google Business', color: '#4285F4' },
  discord: { label: 'Discord', color: '#5865F2' },
};

const escapeHtml = (input: string) =>
  input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export function sanitizeSignatureLinks(
  links?: EmailSignatureLink[] | null,
): EmailSignatureLink[] {
  if (!Array.isArray(links)) return [];
  const out: EmailSignatureLink[] = [];
  for (const item of links) {
    if (!item || typeof item !== 'object') continue;
    const platform = String(item.platform || '').trim().toLowerCase();
    const url = String(item.url || '').trim();
    if (!SOCIAL_META[platform] || !/^https?:\/\//i.test(url)) continue;
    const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim().slice(0, 120) : undefined;
    out.push({ platform, url: url.slice(0, 500), ...(label ? { label } : {}) });
    if (out.length >= 10) break;
  }
  return out;
}

/**
 * Formats an outgoing email with its mailbox signature and clickable social badges.
 * Returns both a plain-text body and (when social links or a signature exist) a clean,
 * Gmail/Outlook-safe HTML body.
 */
export function composeSignedEmail(
  bodyText: string,
  signature?: string | null,
  links?: EmailSignatureLink[] | null,
  iconBaseUrl?: string,
): { text: string; html?: string } {
  const cleanBody = bodyText.trim();
  const cleanSig = (signature || '').trim();
  const validLinks = sanitizeSignatureLinks(links);

  const textParts: string[] = [];
  if (cleanSig) textParts.push(cleanSig);
  if (validLinks.length > 0) {
    textParts.push(
      validLinks
        .map((link) => `${link.label || SOCIAL_META[link.platform].label}: ${link.url}`)
        .join('\n'),
    );
  }
  const text = textParts.length > 0 ? `${cleanBody}\n\n-- \n${textParts.join('\n\n')}` : cleanBody;

  if (!validLinks.length && !cleanSig) {
    return { text };
  }

  const base = iconBaseUrl ? iconBaseUrl.replace(/\/+$/, '') : '';
  const bodyHtml = `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.6;color:#111827;white-space:pre-line;">${escapeHtml(cleanBody)}</div>`;
  const sigHtml = cleanSig
    ? `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:13px;line-height:1.5;color:#475569;white-space:pre-line;">${escapeHtml(cleanSig)}</div>`
    : '';

  const linksHtml = validLinks.length
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:${cleanSig ? '10px' : '0'};border-collapse:collapse;"><tr>${validLinks
        .map((link) => {
          const meta = SOCIAL_META[link.platform];
          const label = escapeHtml(link.label || meta.label);
          const url = escapeHtml(link.url);
          const inner = base
            ? `<img src="${escapeHtml(`${base}/${link.platform}.png`)}" width="16" height="16" alt="${label}" style="display:block;border:0;" />`
            : `<span style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:12px;font-weight:600;color:#ffffff;line-height:1;white-space:nowrap;">${label}</span>`;
          const padding = base ? '7px' : '6px 11px';
          return `<td style="padding:0 6px 6px 0;"><a href="${url}" target="_blank" rel="noopener noreferrer" title="${label}" style="display:inline-block;background-color:${meta.color};border-radius:999px;padding:${padding};text-decoration:none;">${inner}</a></td>`;
        })
        .join('')}</tr></table>`
    : '';

  const html = [
    bodyHtml,
    `<div style="margin-top:18px;padding-top:12px;border-top:1px solid #e2e8f0;">${sigHtml}${linksHtml}</div>`,
  ].join('');

  return { text, html };
}
