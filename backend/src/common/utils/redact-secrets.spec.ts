import { redactSecrets } from './redact-secrets';

describe('redactSecrets', () => {
  // The shape a scheduled post came back in: author and accounts attached.
  const scheduled = () => ({
    id: 'post-1',
    content: 'Wedding checklist',
    scheduledFor: new Date('2026-12-23T12:45:00Z'),
    createdBy: {
      id: 'user-1',
      email: 'owner@example.com',
      passwordHash: '$2b$10$abcdefghijklmnopqrstuv',
      twoFactorSecret: 'JBSWY3DPEHPK3PXP',
      twoFactorRecoveryCodes: ['x'],
      resetToken: 'reset',
      verificationToken: 'verify',
    },
    platforms: [
      {
        id: 'pp-1',
        socialAccount: {
          id: 'acc-1',
          platform: 'facebook',
          accountId: '123',
          accountName: 'TheNimto',
          accessToken: 'EAAB-page-token',
          refreshToken: 'refresh-token',
          metadata: { userAccessToken: 'EAAB-user-token', pageCategory: 'Venue', dpopPrivateJwk: { d: 'x' } },
        },
      },
    ],
  });

  it('removes the password hash, 2FA secrets and reset tokens of a user', () => {
    const out: any = redactSecrets(scheduled());
    expect(out.createdBy).toEqual({ id: 'user-1', email: 'owner@example.com' });
  });

  it('removes platform tokens from connected accounts, including in metadata', () => {
    const out: any = redactSecrets(scheduled());
    const account = out.platforms[0].socialAccount;
    expect(account.accessToken).toBeUndefined();
    expect(account.refreshToken).toBeUndefined();
    expect(account.metadata).toEqual({ pageCategory: 'Venue' });
    expect(account.accountName).toBe('TheNimto');
    expect(JSON.stringify(out)).not.toMatch(/EAAB|\$2b\$|refresh-token|JBSWY/);
  });

  it("keeps a login response's own session tokens", () => {
    const login = { accessToken: 'jwt', refreshToken: 'jwt-refresh', user: { id: 'u', passwordHash: 'h' } };
    expect(redactSecrets(login)).toEqual({ accessToken: 'jwt', refreshToken: 'jwt-refresh', user: { id: 'u' } });
  });

  it('keeps dates, repeated references, and does not loop on cycles', () => {
    const shared = { id: 's' };
    const value: any = { a: shared, b: shared, when: new Date(0) };
    value.self = value;
    const out: any = redactSecrets(value);
    expect(out.a).toEqual({ id: 's' });
    expect(out.b).toEqual({ id: 's' });
    expect(out.when).toBeInstanceOf(Date);
    expect(out.self).toBeUndefined();
  });

  it('leaves the original object untouched', () => {
    const value = scheduled();
    redactSecrets(value);
    expect(value.createdBy.passwordHash).toBeDefined();
  });
});
