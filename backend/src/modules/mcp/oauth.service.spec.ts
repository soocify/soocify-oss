import { createHash } from 'crypto';
import { OAuthService, OAUTH_SCOPES } from './oauth.service';

describe('OAuthService', () => {
  const config: any = {
    get: (key: string, fallback?: string) =>
      ({ JWT_SECRET: 'test-secret', API_URL: 'https://api.example.com', FRONTEND_URL: 'https://app.example.com' } as any)[key] ?? fallback,
  };
  const createKey = jest.fn(async () => ({ key: 'sk_minted' }));
  const developer: any = { createKey };
  const orgs: any = { findOne: async () => ({ id: 'org-1', name: 'Acme' }) };
  const service = new OAuthService(config, developer, orgs);

  const redirect = 'https://claude.ai/api/mcp/auth_callback';
  const verifier = 'a'.repeat(64);
  const challenge = createHash('sha256').update(verifier).digest('base64url');

  function authorize(clientId: string) {
    const { redirectUrl } = service.approve('org-1', 'user-1', {
      client_id: clientId,
      redirect_uri: redirect,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'xyz',
    });
    const url = new URL(redirectUrl);
    expect(url.searchParams.get('state')).toBe('xyz');
    return url.searchParams.get('code')!;
  }

  it('publishes discovery that points at the consent page and token endpoint', () => {
    expect(service.protectedResourceMetadata().resource).toBe('https://api.example.com/api/v1/mcp');
    const meta = service.authorizationServerMetadata();
    expect(meta.authorization_endpoint).toBe('https://app.example.com/oauth/authorize');
    expect(meta.token_endpoint).toBe('https://api.example.com/api/v1/oauth/token');
  });

  it('runs register → approve → token and mints a scoped key once', async () => {
    const client = service.register({ client_name: 'Claude', redirect_uris: [redirect] });
    const info = await service.describeRequest('org-1', client.client_id, redirect);
    expect(info).toMatchObject({ clientName: 'Claude', organizationName: 'Acme' });

    const code = authorize(client.client_id);
    const token = await service.exchange({
      grant_type: 'authorization_code',
      code,
      client_id: client.client_id,
      redirect_uri: redirect,
      code_verifier: verifier,
    });
    expect(token).toMatchObject({ access_token: 'sk_minted', token_type: 'Bearer' });
    expect(createKey).toHaveBeenCalledWith('org-1', expect.objectContaining({ scopes: OAUTH_SCOPES }), 'user-1');

    await expect(
      service.exchange({ grant_type: 'authorization_code', code, client_id: client.client_id, redirect_uri: redirect, code_verifier: verifier }),
    ).rejects.toMatchObject({ code: 'invalid_grant' });
  });

  it('refuses a wrong PKCE verifier, an unregistered redirect and a forged client', async () => {
    const client = service.register({ client_name: 'Claude', redirect_uris: [redirect] });
    const code = authorize(client.client_id);
    await expect(
      service.exchange({ grant_type: 'authorization_code', code, client_id: client.client_id, redirect_uri: redirect, code_verifier: 'b'.repeat(64) }),
    ).rejects.toMatchObject({ code: 'invalid_grant' });

    expect(() =>
      service.approve('org-1', 'user-1', { client_id: client.client_id, redirect_uri: 'https://evil.test/cb', code_challenge: challenge }),
    ).toThrow();

    const forged = client.client_id.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'));
    expect(() =>
      service.approve('org-1', 'user-1', { client_id: forged, redirect_uri: redirect, code_challenge: challenge }),
    ).toThrow();
  });

  it('rejects non-https redirect URIs at registration', () => {
    expect(() => service.register({ redirect_uris: ['http://evil.test/cb'] })).toThrow();
    expect(() => service.register({ redirect_uris: ['http://localhost:6274/cb'] })).not.toThrow();
  });
});
