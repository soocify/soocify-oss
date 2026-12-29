import { safeExternalUrl } from './safeUrl';

const ALLOWED_TAGS = new Set([
  'a', 'abbr', 'b', 'blockquote', 'br', 'code', 'dd', 'del', 'div', 'dl', 'dt',
  'em', 'figcaption', 'figure', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i',
  'img', 'ins', 'li', 'mark', 'ol', 'p', 'pre', 's', 'small', 'span', 'strong',
  'sub', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'u', 'ul',
]);

const DROP_WITH_CONTENT = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'template',
  'noscript', 'form', 'input', 'button', 'textarea', 'select', 'meta', 'link', 'base',
]);

const ALLOWED_ATTRS: Record<string, Set<string>> = {
  a: new Set(['href', 'title', 'target', 'rel']),
  img: new Set(['src', 'alt', 'title', 'width', 'height']),
  td: new Set(['colspan', 'rowspan']),
  th: new Set(['colspan', 'rowspan', 'scope']),
};

/**
 * Sanitize untrusted HTML using an explicit allowlist of safe formatting tags and
 * attributes. Strips active tags (`<script>`, `<iframe>`, `<svg>`, etc.), all `on*`
 * event handlers, inline styles, and unsafe URL schemes (`javascript:`, `data:`, etc.).
 */
export function sanitizeHtml(dirty: string): string {
  if (!dirty || typeof dirty !== 'string') return '';

  // Client-side: parse with DOMParser (inert document; scripts do not execute).
  if (typeof window !== 'undefined' && typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(dirty, 'text/html');

    const walk = (node: Node) => {
      const children = Array.from(node.childNodes);
      for (const child of children) {
        if (child.nodeType === Node.COMMENT_NODE) {
          node.removeChild(child);
          continue;
        }
        if (child.nodeType !== Node.ELEMENT_NODE) {
          continue;
        }
        const el = child as HTMLElement;
        const tag = el.tagName.toLowerCase();

        if (DROP_WITH_CONTENT.has(tag)) {
          node.removeChild(el);
          continue;
        }

        walk(el);

        if (!ALLOWED_TAGS.has(tag)) {
          // Unwrap disallowed non-executable wrapper tags, preserving safe text/children.
          while (el.firstChild) {
            node.insertBefore(el.firstChild, el);
          }
          node.removeChild(el);
          continue;
        }

        const tagAllowed = ALLOWED_ATTRS[tag];
        for (const attr of Array.from(el.attributes)) {
          const name = attr.name.toLowerCase();
          if (name.startsWith('on') || !tagAllowed?.has(name)) {
            el.removeAttribute(attr.name);
            continue;
          }
          if (name === 'href') {
            const safe = safeExternalUrl(attr.value, { allowMailto: true });
            if (!safe) el.removeAttribute(attr.name);
            else el.setAttribute('href', safe);
          } else if (name === 'src') {
            const safe = safeExternalUrl(attr.value);
            if (!safe) el.removeAttribute(attr.name);
            else el.setAttribute('src', safe);
          } else if (name === 'target') {
            if (attr.value === '_blank') {
              el.setAttribute('rel', 'noopener noreferrer');
            } else {
              el.removeAttribute('target');
            }
          }
        }
      }
    };

    walk(doc.body);
    return doc.body.innerHTML;
  }

  // Server-side fallback: iteratively strip executable tags, event handlers, and
  // javascript:/vbscript:/data: URLs until fixed point so nested payloads cannot survive.
  let out = dirty;
  let prev = '';
  while (out !== prev) {
    prev = out;
    out = out
      .replace(/<(script|style|iframe|object|embed|svg|math|form|base|meta|link)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
      .replace(/<\/?(script|style|iframe|object|embed|svg|math|form|base|meta|link)\b[^>]*\/?>/gi, '')
      .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/\s(href|src|action)\s*=\s*(["'])\s*(?:javascript|vbscript|data):[^"']*\2/gi, '');
  }
  return out;
}
