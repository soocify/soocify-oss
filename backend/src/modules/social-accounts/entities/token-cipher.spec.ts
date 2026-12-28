import { decryptToken, encryptToken, looksEncrypted, metadataTransformer, resetTokenCipherForTests } from './token-cipher';

describe('token-cipher', () => {
  const original = process.env.ENCRYPTION_KEY;
  afterEach(() => {
    process.env.ENCRYPTION_KEY = original;
    resetTokenCipherForTests();
  });

  describe('with a key', () => {
    beforeEach(() => {
      process.env.ENCRYPTION_KEY = 'a'.repeat(64);
      resetTokenCipherForTests();
    });

    it('round-trips and does not store plaintext', () => {
      const enc = encryptToken('EAAB-secret') as string;
      expect(enc).not.toContain('EAAB-secret');
      expect(looksEncrypted(enc)).toBe(true);
      expect(decryptToken(enc)).toBe('EAAB-secret');
    });

    it('is deterministic so TypeORM does not see an unchanged token as changed', () => {
      expect(encryptToken('tok')).toBe(encryptToken('tok'));
      expect(encryptToken('tok')).not.toBe(encryptToken('tok2'));
    });

    it('never double-encrypts', () => {
      const enc = encryptToken('tok') as string;
      expect(encryptToken(enc)).toBe(enc);
    });

    it('reads legacy plaintext as-is', () => {
      expect(decryptToken('plain-legacy-token')).toBe('plain-legacy-token');
      expect(decryptToken('a:b:c')).toBe('a:b:c');
      expect(decryptToken('')).toBe('');
      expect(decryptToken(null)).toBeNull();
    });

    it('encrypts only secret metadata keys', () => {
      const stored = metadataTransformer.to({
        facebookPageId: '1',
        userAccessToken: 'user-tok',
        appPassword: 'pw',
        oauth: { dpopPrivateJwk: { d: 'secret' }, dpopPublicJwk: { x: 'pub' } },
      });
      expect(stored.facebookPageId).toBe('1');
      expect(JSON.stringify(stored)).not.toMatch(/user-tok|"pw"|secret/);
      expect(stored.oauth.dpopPublicJwk).toEqual({ x: 'pub' });
      const read = metadataTransformer.from(stored);
      expect(read.userAccessToken).toBe('user-tok');
      expect(read.appPassword).toBe('pw');
      expect(read.oauth.dpopPrivateJwk).toEqual({ d: 'secret' });
    });
  });

  it('stores plaintext (no crash) when ENCRYPTION_KEY is missing', () => {
    delete process.env.ENCRYPTION_KEY;
    resetTokenCipherForTests();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(encryptToken('tok')).toBe('tok');
    expect(decryptToken('tok')).toBe('tok');
    warn.mockRestore();
  });
});
