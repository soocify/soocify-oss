import axios from 'axios';
import * as crypto from 'crypto';
import { BlueskyOAuthService } from './bluesky-oauth.service';
import { SocialAccount } from '../entities/social-account.entity';
import { PlatformType } from '../../../common/enums';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

function makeConfigService(values: Record<string, string>) {
  return {
    get: jest.fn((key: string) => values[key]),
  } as any;
}

function decodeJwt(jwt: string) {
  const [h, p, s] = jwt.split('.');
  return {
    header: JSON.parse(Buffer.from(h, 'base64url').toString('utf8')),
    payload: JSON.parse(Buffer.from(p, 'base64url').toString('utf8')),
    signingInput: `${h}.${p}`,
    signature: Buffer.from(s, 'base64url'),
  };
}

describe('BlueskyOAuthService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('builds valid public HTTPS client metadata with same-hostname client_uri', () => {
    const service = new BlueskyOAuthService(
      makeConfigService({
        API_URL: 'https://api.soocify.com',
        API_PREFIX: 'api/v1',
      }),
    );

    const meta = service.getClientMetadata();
    expect(meta).toEqual({
      client_id: 'https://api.soocify.com/api/v1/social-accounts/bluesky/client-metadata.json',
      client_name: 'Soocify',
      client_uri: 'https://api.soocify.com',
      redirect_uris: ['https://api.soocify.com/api/v1/social-accounts/bluesky/callback'],
      scope: 'atproto transition:generic',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      application_type: 'web',
      token_endpoint_auth_method: 'none',
      dpop_bound_access_tokens: true,
    });
    expect(service.getJwks()).toEqual({ keys: [] });
  });

  it('switches to confidential private_key_jwt mode and exposes public JWKS without private d', () => {
    const helper = new BlueskyOAuthService();
    const { privateJwk } = helper.generateEcKeyPair();
    const service = new BlueskyOAuthService(
      makeConfigService({
        API_URL: 'https://api.soocify.com',
        API_PREFIX: 'api/v1',
        BLUESKY_OAUTH_PRIVATE_JWK: JSON.stringify({ ...privateJwk, kid: 'soocify-key-1' }),
      }),
    );

    const meta = service.getClientMetadata();
    expect(meta.token_endpoint_auth_method).toBe('private_key_jwt');
    expect(meta.token_endpoint_auth_signing_alg).toBe('ES256');
    expect(meta.jwks_uri).toBe('https://api.soocify.com/api/v1/social-accounts/bluesky/jwks.json');

    const jwks = service.getJwks();
    expect(jwks.keys).toHaveLength(1);
    expect(jwks.keys[0]).toMatchObject({
      kty: 'EC',
      crv: 'P-256',
      x: privateJwk.x,
      y: privateJwk.y,
      kid: 'soocify-key-1',
      use: 'sig',
      alg: 'ES256',
    });
    expect(jwks.keys[0].d).toBeUndefined();
  });

  it('uses AT Protocol loopback client_id and 127.0.0.1 redirect_uri in local dev', () => {
    const service = new BlueskyOAuthService(
      makeConfigService({
        API_URL: 'http://localhost:3001',
        API_PREFIX: 'api/v1',
      }),
    );

    const cfg = service.resolveClientConfig();
    expect(cfg.isLoopback).toBe(true);
    expect(cfg.isConfidential).toBe(false);
    expect(cfg.redirectUri).toBe('http://127.0.0.1:3001/api/v1/social-accounts/bluesky/callback');
    const parsedClientId = new URL(cfg.clientId);
    expect(parsedClientId.origin + parsedClientId.pathname).toBe('http://localhost/');
    expect(parsedClientId.searchParams.get('redirect_uri')).toBe(cfg.redirectUri);
    expect(parsedClientId.searchParams.get('scope')).toBe('atproto transition:generic');
  });

  it('signs valid ES256 DPoP proofs (64-byte IEEE P1363) with htu normalized and ath bound', () => {
    const service = new BlueskyOAuthService();
    const { privateJwk, publicJwk } = service.generateEcKeyPair();
    const accessToken = 'test-access-token-123';
    const ath = service.computeAccessTokenHash(accessToken);

    const proof = service.signDpopProof({
      method: 'get',
      url: 'https://morel.us-east.host.bsky.network/xrpc/app.bsky.actor.getProfile?actor=did:plc:abc#frag',
      privateJwk,
      publicJwk,
      nonce: 'server-nonce-1',
      ath,
    });

    const { header, payload, signingInput, signature } = decodeJwt(proof);
    expect(header).toEqual({
      typ: 'dpop+jwt',
      alg: 'ES256',
      jwk: { kty: 'EC', crv: 'P-256', x: publicJwk.x, y: publicJwk.y },
    });
    expect((header.jwk as any).d).toBeUndefined();
    expect(payload.htm).toBe('GET');
    expect(payload.htu).toBe(
      'https://morel.us-east.host.bsky.network/xrpc/app.bsky.actor.getProfile',
    );
    expect(payload.nonce).toBe('server-nonce-1');
    expect(payload.ath).toBe(ath);
    expect(signature.length).toBe(64);

    const pubKeyObj = crypto.createPublicKey({
      key: publicJwk as unknown as crypto.JsonWebKey,
      format: 'jwk',
    });
    const valid = crypto.verify(
      'sha256',
      Buffer.from(signingInput),
      { key: pubKeyObj, dsaEncoding: 'ieee-p1363' },
      signature,
    );
    expect(valid).toBe(true);
  });

  it('completes PAR (with DPoP nonce retry) and callback with iss + DID/PDS trust validation', async () => {
    const service = new BlueskyOAuthService(
      makeConfigService({
        API_URL: 'https://api.soocify.com',
        API_PREFIX: 'api/v1',
      }),
    );

    // 1. Discovery for createAuthorizationUrl
    mockedAxios.get
      .mockResolvedValueOnce({
        data: { authorization_servers: ['https://bsky.social'] },
      } as any)
      .mockResolvedValueOnce({
        data: {
          issuer: 'https://bsky.social',
          authorization_endpoint: 'https://bsky.social/oauth/authorize',
          token_endpoint: 'https://bsky.social/oauth/token',
          pushed_authorization_request_endpoint: 'https://bsky.social/oauth/par',
        },
      } as any);

    // 2. PAR first attempt fails with use_dpop_nonce, second succeeds
    mockedAxios.post
      .mockRejectedValueOnce({
        isAxiosError: true,
        response: {
          status: 400,
          data: { error: 'use_dpop_nonce' },
          headers: { 'dpop-nonce': 'par-nonce-1' },
        },
      })
      .mockResolvedValueOnce({
        data: { request_uri: 'urn:ietf:params:oauth:request_uri:req-123', expires_in: 60 },
        headers: { 'dpop-nonce': 'par-nonce-2' },
      } as any);

    const authUrl = await service.createAuthorizationUrl({
      organizationId: 'org-1',
      userId: 'user-1',
      clientId: 'client-9',
    });

    const parsedAuth = new URL(authUrl);
    expect(parsedAuth.origin + parsedAuth.pathname).toBe('https://bsky.social/oauth/authorize');
    expect(parsedAuth.searchParams.get('client_id')).toBe(
      'https://api.soocify.com/api/v1/social-accounts/bluesky/client-metadata.json',
    );
    expect(parsedAuth.searchParams.get('request_uri')).toBe(
      'urn:ietf:params:oauth:request_uri:req-123',
    );

    // Extract generated state from the PAR form body
    const parFormBody = new URLSearchParams(mockedAxios.post.mock.calls[1][1] as string);
    const state = parFormBody.get('state')!;
    expect(state).toBeTruthy();
    expect(parFormBody.get('code_challenge_method')).toBe('S256');

    // Second PAR call should carry the retried DPoP nonce
    const secondParDpop = decodeJwt((mockedAxios.post.mock.calls[1][2] as any).headers.DPoP);
    expect(secondParDpop.payload.nonce).toBe('par-nonce-1');

    // 3. Callback token exchange + DID doc + PDS oauth-protected-resource check
    mockedAxios.post.mockResolvedValueOnce({
      data: {
        access_token: 'dpop-access-tok',
        refresh_token: 'dpop-refresh-tok',
        expires_in: 3600,
        sub: 'did:plc:alice123',
        scope: 'atproto transition:generic',
        token_type: 'DPoP',
      },
      headers: { 'dpop-nonce': 'tok-nonce-3' },
    } as any);

    mockedAxios.get
      .mockResolvedValueOnce({
        data: {
          alsoKnownAs: ['at://alice.bsky.social'],
          service: [
            {
              id: '#atproto_pds',
              type: 'AtprotoPersonalDataServer',
              serviceEndpoint: 'https://morel.us-east.host.bsky.network',
            },
          ],
        },
      } as any)
      .mockResolvedValueOnce({
        data: {
          authorization_servers: ['https://bsky.social'],
        },
      } as any);

    const callbackResult = await service.handleCallback(
      'auth-code-xyz',
      state,
      'https://bsky.social',
    );

    expect(callbackResult.organizationId).toBe('org-1');
    expect(callbackResult.clientId).toBe('client-9');
    expect(callbackResult.did).toBe('did:plc:alice123');
    expect(callbackResult.handle).toBe('alice.bsky.social');
    expect(callbackResult.serviceUrl).toBe('https://morel.us-east.host.bsky.network');
    expect(callbackResult.accessToken).toBe('dpop-access-tok');
    expect(callbackResult.refreshToken).toBe('dpop-refresh-tok');
    expect(callbackResult.oauth.issuer).toBe('https://bsky.social');

    // State is single-use: replaying it must fail
    await expect(
      service.handleCallback('auth-code-xyz', state, 'https://bsky.social'),
    ).rejects.toThrow(/expired or was already used/i);
  });

  it('rejects callback when iss does not match expected issuer', async () => {
    const service = new BlueskyOAuthService(
      makeConfigService({ API_URL: 'https://api.soocify.com' }),
    );

    mockedAxios.get
      .mockResolvedValueOnce({ data: { authorization_servers: ['https://bsky.social'] } } as any)
      .mockResolvedValueOnce({
        data: {
          issuer: 'https://bsky.social',
          authorization_endpoint: 'https://bsky.social/oauth/authorize',
          token_endpoint: 'https://bsky.social/oauth/token',
          pushed_authorization_request_endpoint: 'https://bsky.social/oauth/par',
        },
      } as any);
    mockedAxios.post.mockResolvedValueOnce({
      data: { request_uri: 'urn:req:1' },
      headers: {},
    } as any);

    await service.createAuthorizationUrl({ organizationId: 'org-1', userId: 'u-1' });
    const state = new URLSearchParams(mockedAxios.post.mock.calls[0][1] as string).get('state')!;

    await expect(
      service.handleCallback('code-1', state, 'https://evil-as.example'),
    ).rejects.toThrow(/invalid iss/i);
  });

  it('retries PDS resource requests once on 401 use_dpop_nonce challenge', async () => {
    const service = new BlueskyOAuthService();
    const { privateJwk, publicJwk } = service.generateEcKeyPair();

    mockedAxios.request
      .mockRejectedValueOnce({
        isAxiosError: true,
        response: {
          status: 401,
          headers: {
            'www-authenticate': 'DPoP error="use_dpop_nonce"',
            'dpop-nonce': 'pds-nonce-42',
          },
          data: { error: 'use_dpop_nonce' },
        },
      })
      .mockResolvedValueOnce({
        data: { ok: true },
        headers: { 'dpop-nonce': 'pds-nonce-43' },
      } as any);

    const res = await service.requestWithDpop(
      { dpopPrivateJwk: privateJwk, dpopPublicJwk: publicJwk },
      'pds-token',
      {
        method: 'GET',
        url: 'https://morel.us-east.host.bsky.network/xrpc/app.bsky.actor.getProfile',
        params: { actor: 'did:plc:alice123' },
      },
    );

    expect(res.data).toEqual({ ok: true });
    expect(mockedAxios.request).toHaveBeenCalledTimes(2);
    const retryConfig = mockedAxios.request.mock.calls[1][0];
    expect((retryConfig.headers as any).Authorization).toBe('DPoP pds-token');
    const retryDpop = decodeJwt((retryConfig.headers as any).DPoP);
    expect(retryDpop.payload.nonce).toBe('pds-nonce-42');
    expect(retryDpop.payload.ath).toBe(service.computeAccessTokenHash('pds-token'));
  });

  it('refreshes OAuth tokens using the session DPoP key and confidential client assertion', async () => {
    const helper = new BlueskyOAuthService();
    const { privateJwk: clientKey } = helper.generateEcKeyPair();
    const { privateJwk: dpopPrivateJwk, publicJwk: dpopPublicJwk } = helper.generateEcKeyPair();

    const service = new BlueskyOAuthService(
      makeConfigService({
        API_URL: 'https://api.soocify.com',
        BLUESKY_OAUTH_PRIVATE_JWK: JSON.stringify({ ...clientKey, kid: 'client-kid' }),
      }),
    );

    mockedAxios.post.mockResolvedValueOnce({
      data: {
        access_token: 'new-access',
        refresh_token: 'new-refresh',
        expires_in: 3600,
      },
      headers: {},
    } as any);

    const account = {
      id: 'acc-bsky',
      platform: PlatformType.BLUESKY,
      refreshToken: 'old-refresh',
      metadata: {
        authType: 'oauth',
        oauth: {
          issuer: 'https://bsky.social',
          tokenEndpoint: 'https://bsky.social/oauth/token',
          clientId: 'https://api.soocify.com/api/v1/social-accounts/bluesky/client-metadata.json',
          dpopPrivateJwk,
          dpopPublicJwk,
          scope: 'atproto transition:generic',
        },
      },
    } as unknown as SocialAccount;

    const refreshed = await service.refreshOAuthToken(account);
    expect(refreshed.accessToken).toBe('new-access');
    expect(refreshed.refreshToken).toBe('new-refresh');

    const body = new URLSearchParams(mockedAxios.post.mock.calls[0][1] as string);
    expect(body.get('grant_type')).toBe('refresh_token');
    expect(body.get('refresh_token')).toBe('old-refresh');
    expect(body.get('client_assertion_type')).toBe(
      'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
    );
    const assertion = decodeJwt(body.get('client_assertion')!);
    expect(assertion.header).toEqual({ alg: 'ES256', kid: 'client-kid' });
    expect(assertion.payload.aud).toBe('https://bsky.social');
    expect(assertion.payload.iss).toBe(account.metadata.oauth.clientId);
  });
});
