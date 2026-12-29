import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sanitizeHtml } from '@/utils/sanitizeHtml';

describe('sanitizeHtml (SSR / Node path)', () => {
  it('handles empty input gracefully', () => {
    assert.equal(sanitizeHtml(''), '');
  });

  it('strips active and executable tags with their contents', () => {
    assert.equal(sanitizeHtml('<p>Hello</p><script>alert(1)</script>'), '<p>Hello</p>');
    assert.equal(
      sanitizeHtml('<iframe src="https://evil.example.com"></iframe><p>Safe</p>'),
      '<p>Safe</p>',
    );
    assert.equal(sanitizeHtml('<svg onload=alert(1)><circle r="5"/></svg>'), '');
    assert.equal(sanitizeHtml('<svg onload=alert(1)>'), '');
    assert.equal(sanitizeHtml('<style>body { display: none; }</style><p>Visible</p>'), '<p>Visible</p>');
    assert.equal(
      sanitizeHtml('<form action="/steal"><input name="token"/></form><p>Text</p>'),
      '<p>Text</p>',
    );
  });

  it('strips inline event handler attributes', () => {
    assert.equal(sanitizeHtml('<p onclick="alert(1)">Click</p>'), '<p>Click</p>');
    assert.equal(
      sanitizeHtml('<img src="https://soocify.com/logo.png" onerror=alert(1)>'),
      '<img src="https://soocify.com/logo.png">',
    );
    assert.equal(sanitizeHtml("<div onmouseover='alert(1)'>Hover</div>"), '<div>Hover</div>');
  });

  it('strips javascript:, vbscript:, and data: URL attributes', () => {
    assert.equal(sanitizeHtml('<a href="javascript:alert(1)">Bad link</a>'), '<a>Bad link</a>');
    assert.equal(sanitizeHtml('<a href="  JAVASCRIPT:alert(1)">Upper</a>'), '<a>Upper</a>');
    assert.equal(sanitizeHtml('<a href="vbscript:msgbox(1)">VB</a>'), '<a>VB</a>');
    assert.equal(
      sanitizeHtml('<img src="data:text/html,<script>alert(1)</script>" alt="bad">'),
      '<img alt="bad">',
    );
    assert.equal(
      sanitizeHtml('<img src="data:text/html,hello" alt="plain-data">'),
      '<img alt="plain-data">',
    );
  });

  it('preserves safe formatting tags and HTTPS links', () => {
    const safeParagraph = '<p>Hello <strong>world</strong></p>';
    assert.equal(sanitizeHtml(safeParagraph), safeParagraph);

    const safeLink = '<a href="https://soocify.com">Soocify</a>';
    assert.equal(sanitizeHtml(safeLink), '<a href="https://soocify.com/">Soocify</a>');
  });

  it('strips nested multi-character script payloads', () => {
    assert.equal(sanitizeHtml('<scr<script>ipt>alert(1)</scr</script>ipt>'), '');
  });
});
