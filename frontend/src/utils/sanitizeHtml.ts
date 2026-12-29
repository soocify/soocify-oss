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

  // Server-side fallback: deterministic allowlist tag/attribute tokenizer (no DOM
  // required, no regex multi-character sanitization pitfalls).
  let current = dirty;
  for (let pass = 0; pass < 3; pass += 1) {
    const next = sanitizeHtmlServerPass(current);
    if (next === current) break;
    current = next;
  }
  return current;
}

function escapeAttrValue(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function findTagClose(input: string, start: number): number {
  let quote = '';
  for (let i = start; i < input.length; i += 1) {
    const ch = input[i];
    if (quote) {
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

function parseAttributes(rawAttrs: string): Array<[string, string]> {
  const attrs: Array<[string, string]> = [];
  let i = 0;
  const len = rawAttrs.length;
  while (i < len) {
    while (i < len && /\s/.test(rawAttrs[i])) i += 1;
    if (i >= len || rawAttrs[i] === '/') break;
    const nameStart = i;
    while (i < len && !/[\s=/>]/.test(rawAttrs[i])) i += 1;
    const name = rawAttrs.slice(nameStart, i).toLowerCase();
    if (!name) {
      i += 1;
      continue;
    }
    while (i < len && /\s/.test(rawAttrs[i])) i += 1;
    let value = '';
    if (i < len && rawAttrs[i] === '=') {
      i += 1;
      while (i < len && /\s/.test(rawAttrs[i])) i += 1;
      if (i < len && (rawAttrs[i] === '"' || rawAttrs[i] === "'")) {
        const q = rawAttrs[i];
        i += 1;
        const valStart = i;
        while (i < len && rawAttrs[i] !== q) i += 1;
        value = rawAttrs.slice(valStart, i);
        if (i < len) i += 1;
      } else {
        const valStart = i;
        while (i < len && !/[\s>]/.test(rawAttrs[i])) i += 1;
        value = rawAttrs.slice(valStart, i);
      }
    }
    attrs.push([name, value]);
  }
  return attrs;
}

function sanitizeHtmlServerPass(input: string): string {
  let out = '';
  let i = 0;
  const len = input.length;

  while (i < len) {
    const lt = input.indexOf('<', i);
    if (lt === -1) {
      out += input.slice(i);
      break;
    }
    out += input.slice(i, lt);

    // Handle nested `<` inside an unclosed tag fragment (e.g. `<scr<script>ipt>`).
    const close = findTagClose(input, lt + 1);
    if (close === -1) {
      break;
    }
    const inner = input.slice(lt + 1, close);
    const nestedLt = inner.indexOf('<');
    if (nestedLt !== -1 && !inner.startsWith('!--')) {
      // Check if this is a quoted attribute containing `<` vs a broken nested tag.
      const beforeNested = inner.slice(0, nestedLt);
      const hasQuote = beforeNested.includes('"') || beforeNested.includes("'");
      if (!hasQuote) {
        // Emit the outer prefix as raw text so the inner tag is parsed next.
        out += input.slice(lt, lt + 1 + nestedLt);
        i = lt + 1 + nestedLt;
        continue;
      }
    }

    if (inner.startsWith('!--')) {
      const commentEnd = input.indexOf('-->', lt + 4);
      i = commentEnd === -1 ? len : commentEnd + 3;
      continue;
    }

    const trimmed = inner.trim();
    const isClosing = trimmed.startsWith('/');
    const body = isClosing ? trimmed.slice(1).trim() : trimmed;
    let nameEnd = 0;
    while (nameEnd < body.length && /[a-zA-Z0-9-]/.test(body[nameEnd])) {
      nameEnd += 1;
    }
    const tag = body.slice(0, nameEnd).toLowerCase();
    const attrPart = body.slice(nameEnd);

    if (!tag) {
      i = close + 1;
      continue;
    }

    if (DROP_WITH_CONTENT.has(tag)) {
      if (!isClosing) {
        const closingMarker = `</${tag}`;
        const lowerRest = input.toLowerCase();
        const endIdx = lowerRest.indexOf(closingMarker, close + 1);
        if (endIdx !== -1) {
          const endGt = input.indexOf('>', endIdx + closingMarker.length);
          i = endGt === -1 ? len : endGt + 1;
          continue;
        }
      }
      i = close + 1;
      continue;
    }

    if (!ALLOWED_TAGS.has(tag)) {
      i = close + 1;
      continue;
    }

    if (isClosing) {
      out += `</${tag}>`;
      i = close + 1;
      continue;
    }

    const tagAllowed = ALLOWED_ATTRS[tag];
    const safeAttrs: string[] = [];
    let addRelNoopener = false;
    let hasRel = false;

    if (tagAllowed) {
      for (const [name, rawVal] of parseAttributes(attrPart)) {
        if (name.startsWith('on') || !tagAllowed.has(name)) continue;
        if (name === 'href') {
          const safe = safeExternalUrl(rawVal, { allowMailto: true });
          if (safe) safeAttrs.push(`href="${escapeAttrValue(safe)}"`);
        } else if (name === 'src') {
          const safe = safeExternalUrl(rawVal);
          if (safe) safeAttrs.push(`src="${escapeAttrValue(safe)}"`);
        } else if (name === 'target') {
          if (rawVal === '_blank') {
            safeAttrs.push('target="_blank"');
            addRelNoopener = true;
          }
        } else if (name === 'rel') {
          hasRel = true;
          safeAttrs.push(`rel="${escapeAttrValue(rawVal)}"`);
        } else {
          safeAttrs.push(`${name}="${escapeAttrValue(rawVal)}"`);
        }
      }
    }
    if (addRelNoopener && !hasRel) {
      safeAttrs.push('rel="noopener noreferrer"');
    }

    out += safeAttrs.length > 0 ? `<${tag} ${safeAttrs.join(' ')}>` : `<${tag}>`;
    i = close + 1;
  }

  return out;
}
