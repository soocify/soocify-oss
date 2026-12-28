import { generateKeyPairSync, createSign } from 'crypto';
import axios from 'axios';
import { GoogleIdentityService, largerGooglePicture } from './google-identity.service';

jest.mock('axios');

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...(publicKey.export({ format: 'jwk' }) as any), kid: 'k1', alg: 'RS256', use: 'sig' };
(axios.get as jest.Mock).mockResolvedValue({ data: { keys: [jwk] }, headers: { 'cache-control': 'max-age=3600' } });

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
function token(payload: Record<string, any>, kid = 'k1', key = privateKey) {
  const head = b64({ alg: 'RS256', kid, typ: 'JWT' });
  const body = b64(payload);
  const sig = createSign('RSA-SHA256').update(`${head}.${body}`).sign(key).toString('base64url');
  return `${head}.${body}.${sig}`;
}
const now = () => Math.floor(Date.now() / 1000);
const good = (over: Record<string, any> = {}) => ({
  iss: 'https://accounts.google.com', aud: 'client-1', sub: '123', exp: now() + 600,
  email: 'Maya@Example.com', email_verified: true, given_name: 'Maya', family_name: 'Rahman',
  picture: 'https://lh3.googleusercontent.com/a/abc=s96-c', ...over,
});

describe('GoogleIdentityService', () => {
  const svc = new GoogleIdentityService({ get: (k: string) => (k === 'GOOGLE_CLIENT_ID' ? 'client-1' : undefined) } as any);

  it('accepts a valid Google token and returns the profile', async () => {
    const profile = await svc.verify(token(good()));
    expect(profile).toEqual({
      sub: '123', email: 'maya@example.com', firstName: 'Maya', lastName: 'Rahman',
      avatarUrl: 'https://lh3.googleusercontent.com/a/abc=s256-c', locale: null,
    });
  });

  it.each([
    ['another app', good({ aud: 'someone-else' })],
    ['another issuer', good({ iss: 'https://evil.example' })],
    ['an expired token', good({ exp: now() - 3600 })],
    ['an unverified email', good({ email_verified: false })],
  ])('refuses %s', async (_label, payload) => {
    await expect(svc.verify(token(payload))).rejects.toThrow();
  });

  it('refuses a token signed with a different key', async () => {
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    await expect(svc.verify(token(good(), 'k1', other))).rejects.toThrow();
  });

  it('refuses a tampered payload', async () => {
    const [h, , s] = token(good()).split('.');
    await expect(svc.verify(`${h}.${b64(good({ email: 'admin@soocify.com' }))}.${s}`)).rejects.toThrow();
  });

  it('asks Google for a larger picture', () => {
    expect(largerGooglePicture('https://x/a=s96-c')).toBe('https://x/a=s256-c');
    expect(largerGooglePicture('https://x/a')).toBe('https://x/a');
  });
});
