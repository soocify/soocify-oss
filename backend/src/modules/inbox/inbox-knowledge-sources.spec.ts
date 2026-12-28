import { compactJson, decryptSecret, encryptSecret, maskSources, MASK, resolveSources } from './inbox-knowledge-sources';

describe('knowledge sources', () => {
  const secret = 'test-secret';

  it('encrypts API keys and masks them for the browser', () => {
    const [s] = resolveSources(
      [{ name: 'Nimto', url: 'https://api.example.com/search?q={query}', headerName: 'x-api-key', headerValue: 'k123' }],
      [],
      secret,
    );
    expect(s.headerValue).toMatch(/^enc:/);
    expect(decryptSecret(s.headerValue, secret)).toBe('k123');
    expect(maskSources([s])[0].headerValue).toBe(MASK);
  });

  it('keeps the stored key when the browser sends the mask back', () => {
    const [first] = resolveSources([{ url: 'https://a.example.com/x', headerName: 'x-api-key', headerValue: 'k1' }], [], secret);
    const [again] = resolveSources([{ id: first.id, url: 'https://a.example.com/x', headerName: 'x-api-key', headerValue: MASK }], [first], secret);
    expect(decryptSecret(again.headerValue, secret)).toBe('k1');
  });

  it('drops the saved key when the address moves to another site', () => {
    const [first] = resolveSources([{ url: 'https://a.example.com/x', headerName: 'x-api-key', headerValue: 'k1' }], [], secret);
    const [moved] = resolveSources([{ id: first.id, url: 'https://evil.example.net/x', headerName: 'x-api-key', headerValue: MASK }], [first], secret);
    expect(moved.headerValue).toBeNull();
  });

  it('refuses plain http, credentials in the URL and dangerous headers', () => {
    expect(resolveSources([{ url: 'http://a.example.com' }], [], secret)).toEqual([]);
    expect(resolveSources([{ url: 'https://u:p@a.example.com' }], [], secret)).toEqual([]);
    expect(resolveSources([{ url: 'https://a.example.com', headerName: 'Host', headerValue: 'x' }], [], secret)[0].headerName).toBeNull();
  });

  it('keeps useful fields and drops ids, images and secrets', () => {
    const out = compactJson({
      data: [{ id: '3f1c2b9a-1111-4222-8333-444455556666', name: 'Lakeside Hall', city: 'Pokhara', price: 120000, image: 'https://x/y.jpg', token: 'z' }],
    });
    expect(out).toEqual({ data: [{ name: 'Lakeside Hall', city: 'Pokhara', price: 120000 }] });
  });
});
