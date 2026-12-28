import { isConnectionBroken } from './sync-logs.service';
import { SocialAccount } from '../social-accounts/entities/social-account.entity';

describe('broken connections', () => {
  const graph = (code: number, message = 'x') => ({ response: { data: { error: { code, message } } } });

  it('treats a refused login or missing permission as broken', () => {
    expect(isConnectionBroken(graph(190, 'Any of the pages_read_engagement permission(s) must be granted'))).toBe(true);
    expect(isConnectionBroken(graph(10))).toBe(true);
    expect(isConnectionBroken(graph(200))).toBe(true);
    expect(isConnectionBroken({ response: { status: 401 } })).toBe(true);
    expect(isConnectionBroken({ message: 'invalid_grant: Token has been expired or revoked.' })).toBe(true);
    expect(isConnectionBroken({ message: 'Invalid refresh token' })).toBe(true);
    expect(isConnectionBroken({ message: 'Bluesky OAuth failed: Refresh token replayed' })).toBe(true);
    expect(isConnectionBroken({ message: 'Bluesky authorization expired (Invalid refresh token). Please reconnect.' })).toBe(true);
  });

  it('does not treat a passing network or platform failure as broken', () => {
    expect(isConnectionBroken({ code: 'ECONNRESET', message: 'read ECONNRESET' })).toBe(false);
    expect(isConnectionBroken({ code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND graph.facebook.com' })).toBe(false);
    expect(isConnectionBroken({ message: 'UpstreamFailure' })).toBe(false);
    expect(isConnectionBroken(graph(2, 'Service temporarily unavailable'))).toBe(false);
  });

  it('clears "needs reconnecting" when the account is saved with a new token', () => {
    const account = Object.assign(new SocialAccount(), {
      accessToken: 'old',
      needsReconnect: true,
      reconnectReason: 'expired',
      reconnectSince: new Date(),
    });
    account.decryptTokens(); // what loading the row does

    account.clearReconnectOnNewToken();
    expect(account.needsReconnect).toBe(true); // same token: nothing changed

    account.accessToken = 'new';
    account.clearReconnectOnNewToken();
    expect(account).toMatchObject({ needsReconnect: false, reconnectReason: null, reconnectSince: null });
  });

  it('never exposes the remembered token when the account is copied into a response', () => {
    const account = Object.assign(new SocialAccount(), { accessToken: 'secret-token' });
    account.decryptTokens();
    const { accessToken, refreshToken, ...safe } = account as any;
    expect(JSON.stringify(safe)).not.toContain('secret-token');
  });
});
