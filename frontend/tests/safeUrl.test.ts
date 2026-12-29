import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  safeEmbedUrl,
  safeExternalUrl,
  safeInternalRedirect,
} from '@/utils/safeUrl';

describe('safeExternalUrl', () => {
  it('accepts valid https and http URLs and trims surrounding whitespace', () => {
    assert.equal(safeExternalUrl('https://soocify.com'), 'https://soocify.com/');
    assert.equal(
      safeExternalUrl('https://soocify.com/docs?ref=nav#top'),
      'https://soocify.com/docs?ref=nav#top',
    );
    assert.equal(safeExternalUrl('http://example.org/path'), 'http://example.org/path');
    assert.equal(safeExternalUrl('  https://soocify.com/app  '), 'https://soocify.com/app');
  });

  it('rejects dangerous schemes and non-URLs', () => {
    assert.equal(safeExternalUrl('javascript:alert(1)'), undefined);
    assert.equal(safeExternalUrl('JAVASCRIPT:alert(1)'), undefined);
    assert.equal(safeExternalUrl('data:text/html,<script>alert(1)</script>'), undefined);
    assert.equal(safeExternalUrl('vbscript:msgbox(1)'), undefined);
    assert.equal(safeExternalUrl('file:///etc/passwd'), undefined);
    assert.equal(safeExternalUrl('/relative/path'), undefined);
    assert.equal(safeExternalUrl('not a valid url'), undefined);
  });

  it('rejects empty, nullish, and ASCII control-character inputs', () => {
    assert.equal(safeExternalUrl(''), undefined);
    assert.equal(safeExternalUrl('   '), undefined);
    assert.equal(safeExternalUrl(null), undefined);
    assert.equal(safeExternalUrl(undefined), undefined);
    assert.equal(safeExternalUrl('https://soocify.com/\nfoo'), undefined);
    assert.equal(safeExternalUrl('https://soocify.com/\rfoo'), undefined);
    assert.equal(safeExternalUrl('https://soocify.com/\0foo'), undefined);
    assert.equal(safeExternalUrl('https://soocify.com/\tfoo'), undefined);
  });

  it('only allows mailto URLs when allowMailto is enabled', () => {
    assert.equal(safeExternalUrl('mailto:support@soocify.com'), undefined);
    assert.equal(
      safeExternalUrl('mailto:support@soocify.com', { allowMailto: false }),
      undefined,
    );
    assert.equal(
      safeExternalUrl('mailto:support@soocify.com', { allowMailto: true }),
      'mailto:support@soocify.com',
    );
    assert.equal(
      safeExternalUrl('javascript:alert(1)', { allowMailto: true }),
      undefined,
    );
  });
});

describe('safeInternalRedirect', () => {
  it('accepts safe relative paths with query strings and hashes', () => {
    assert.equal(safeInternalRedirect('/dashboard'), '/dashboard');
    assert.equal(safeInternalRedirect('/posts?tab=drafts#top'), '/posts?tab=drafts#top');
    assert.equal(safeInternalRedirect('/'), '/');
  });

  it('rejects protocol-relative, absolute, backslash, and control-char paths', () => {
    assert.equal(safeInternalRedirect('//evil.example.com'), '/dashboard');
    assert.equal(safeInternalRedirect('https://evil.example.com/login'), '/dashboard');
    assert.equal(safeInternalRedirect('http://evil.example.com'), '/dashboard');
    assert.equal(safeInternalRedirect('/\\evil.example.com'), '/dashboard');
    assert.equal(safeInternalRedirect('\\evil.example.com'), '/dashboard');
    assert.equal(safeInternalRedirect('/dashboard\n'), '/dashboard');
    assert.equal(safeInternalRedirect('/dashboard\r\nLocation: https://evil.example.com'), '/dashboard');
    assert.equal(safeInternalRedirect('/dashboard\0'), '/dashboard');
    assert.equal(safeInternalRedirect('posts/drafts'), '/dashboard');
  });

  it('returns the provided fallback for empty or nullish paths', () => {
    assert.equal(safeInternalRedirect(''), '/dashboard');
    assert.equal(safeInternalRedirect(null), '/dashboard');
    assert.equal(safeInternalRedirect(undefined), '/dashboard');
    assert.equal(safeInternalRedirect('', '/settings'), '/settings');
    assert.equal(safeInternalRedirect('//evil.example.com', '/home'), '/home');
  });
});

describe('safeEmbedUrl', () => {
  it('accepts trusted HTTPS embed hosts', () => {
    assert.equal(
      safeEmbedUrl('https://www.youtube.com/embed/abc123'),
      'https://www.youtube.com/embed/abc123',
    );
    assert.equal(
      safeEmbedUrl('https://player.vimeo.com/video/123456'),
      'https://player.vimeo.com/video/123456',
    );
    assert.equal(
      safeEmbedUrl('https://www.tiktok.com/embed/v2/7123456789'),
      'https://www.tiktok.com/embed/v2/7123456789',
    );
    assert.equal(
      safeEmbedUrl('https://WWW.YOUTUBE.COM/embed/abc123'),
      'https://www.youtube.com/embed/abc123',
    );
    assert.equal(
      safeEmbedUrl('https://youtube-nocookie.com/embed/xyz'),
      'https://youtube-nocookie.com/embed/xyz',
    );
  });

  it('rejects non-HTTPS, untrusted hosts, and unsafe schemes', () => {
    assert.equal(safeEmbedUrl('http://www.youtube.com/embed/abc123'), undefined);
    assert.equal(safeEmbedUrl('http://player.vimeo.com/video/123456'), undefined);
    assert.equal(safeEmbedUrl('https://evil.example.com/embed'), undefined);
    assert.equal(safeEmbedUrl('https://youtube.com.evil.example.com/embed/abc'), undefined);
    assert.equal(safeEmbedUrl('javascript:alert(1)'), undefined);
    assert.equal(safeEmbedUrl('data:text/html,<iframe/>'), undefined);
    assert.equal(safeEmbedUrl(''), undefined);
    assert.equal(safeEmbedUrl(null), undefined);
    assert.equal(safeEmbedUrl(undefined), undefined);
  });
});
