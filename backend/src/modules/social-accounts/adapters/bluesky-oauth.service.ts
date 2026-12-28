import { publicFetchOptions } from '../../../common/utils/public-fetch';
import { BadRequestException, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios, { AxiosRequestConfig, AxiosResponse } from 'axios';
import * as crypto from 'crypto';
import { SocialAccount } from '../entities/social-account.entity';
import { TokenRefreshResult } from '../../../common/interfaces/platform.interface';
import { extractApiError } from '../../../common/utils/api-error.util';

const DEFAULT_BLUESKY_SERVICE_URL = 'https://bsky.social';
const DEFAULT_PUBLIC_API_URL = 'https://public.api.bsky.app';
const DEFAULT_PLC_DIRECTORY_URL = 'https://plc.directory';
const DEFAULT_BLUESKY_SCOPE = 'atproto transition:generic';
const CLIENT_ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
const PENDING_STATE_TTL_MS = 15 * 60 * 1000; // 15 minutes

export interface EcPublicJwk {
  kty: 'EC';
  crv: 'P-256';
  x: string;
  y: string;
}

export interface EcPrivateJwk extends EcPublicJwk {
  d: string;
  kid?: string;
}

export interface BlueskyOAuthMetadata {
  issuer: string;
  tokenEndpoint: string;
  clientId: string;
  dpopPrivateJwk: EcPrivateJwk;
  dpopPublicJwk: EcPublicJwk;
  scope: string;
}

export interface BlueskyOAuthCallbackResult {
  organizationId: string;
  userId: string;
  clientId?: string;
  did: string;
  handle?: string;
  serviceUrl: string;
  accessToken: string;
  refreshToken?: string;
  expiresAt: Date;
  oauth: BlueskyOAuthMetadata;
}

interface PendingBlueskyOAuthState {
  organizationId: string;
  userId: string;
  clientId?: string;
  codeVerifier: string;
  dpopPrivateJwk: EcPrivateJwk;
  dpopPublicJwk: EcPublicJwk;
  issuer: string;
  tokenEndpoint: string;
  clientIdValue: string;
  redirectUri: string;
  scope: string;
  isConfidential: boolean;
  createdAt: number;
}

interface AuthServerMetadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  pushed_authorization_request_endpoint?: string;
}

interface ResolvedClientConfig {
  clientId: string;
  clientUri: string;
  redirectUri: string;
  scope: string;
  isLoopback: boolean;
  isConfidential: boolean;
  jwksUri?: string;
}

/**
 * AT Protocol OAuth 2.1 client for Bluesky.
 *
 * Implements the full AT Protocol OAuth profile using Node's built-in crypto:
 * - Client metadata URL as `client_id` (plus `http://localhost` loopback mode for local dev)
 * - Optional confidential `private_key_jwt` (ES256) client assertions when `BLUESKY_OAUTH_PRIVATE_JWK` is set
 * - Pushed Authorization Requests (PAR) + PKCE (S256) + `iss` verification
 * - Mandatory DPoP (ES256 `dpop+jwt`) with automatic `use_dpop_nonce` retry and `ath` binding
 * - DID document resolution and PDS `/.well-known/oauth-protected-resource` trust verification
 */
@Injectable()
export class BlueskyOAuthService {
  private readonly logger = new Logger(BlueskyOAuthService.name);
  private readonly pendingStates = new Map<string, PendingBlueskyOAuthState>();
  private readonly dpopNonces = new Map<string, string>();
  private cachedConfidentialKey: { privateJwk: EcPrivateJwk; kid: string } | null | undefined;

  constructor(@Optional() private readonly configService?: ConfigService) {}

  private env(key: string): string {
    const val = this.configService?.get<string>(key) ?? process.env[key];
    return typeof val === 'string' ? val.trim() : '';
  }

  getScope(): string {
    return this.env('BLUESKY_SCOPE') || DEFAULT_BLUESKY_SCOPE;
  }

  private getRawRedirectUri(): string {
    const override = this.env('BLUESKY_REDIRECT_URI');
    if (override) {
      return override.replace(/\/+$/, '');
    }
    const apiUrl = (this.env('API_URL') || 'http://localhost:3001').replace(/\/+$/, '');
    const prefix = (this.env('API_PREFIX') || 'api/v1').replace(/^\/+|\/+$/g, '');
    return `${apiUrl}/${prefix}/social-accounts/bluesky/callback`;
  }

  private getConfidentialKey(): { privateJwk: EcPrivateJwk; kid: string } | null {
    if (this.cachedConfidentialKey !== undefined) {
      return this.cachedConfidentialKey;
    }

    const raw = this.env('BLUESKY_OAUTH_PRIVATE_JWK');
    if (!raw) {
      this.cachedConfidentialKey = null;
      return null;
    }

    try {
      const parsed = JSON.parse(raw) as EcPrivateJwk;
      if (parsed.kty !== 'EC' || parsed.crv !== 'P-256' || !parsed.x || !parsed.y || !parsed.d) {
        throw new Error('BLUESKY_OAUTH_PRIVATE_JWK must be a P-256 EC private JWK (kty, crv, x, y, d)');
      }
      const kid = parsed.kid || this.computeJwkThumbprint(parsed);
      this.cachedConfidentialKey = {
        privateJwk: {
          kty: 'EC',
          crv: 'P-256',
          x: parsed.x,
          y: parsed.y,
          d: parsed.d,
          kid,
        },
        kid,
      };
      return this.cachedConfidentialKey;
    } catch (error: any) {
      this.logger.error(`Invalid BLUESKY_OAUTH_PRIVATE_JWK: ${error?.message || error}`);
      this.cachedConfidentialKey = null;
      return null;
    }
  }

  resolveClientConfig(): ResolvedClientConfig {
    const rawRedirect = this.getRawRedirectUri();
    const scope = this.getScope();

    let parsedRedirect: URL;
    try {
      parsedRedirect = new URL(rawRedirect);
    } catch {
      throw new BadRequestException(
        'API_URL or BLUESKY_REDIRECT_URI must be a valid URL for Bluesky OAuth.',
      );
    }

    const isLoopbackHost =
      parsedRedirect.hostname === 'localhost' ||
      parsedRedirect.hostname === '127.0.0.1' ||
      parsedRedirect.hostname === '[::1]';

    if (parsedRedirect.protocol === 'http:' && isLoopbackHost) {
      // AT Protocol OAuth requires IP literal (127.0.0.1) in loopback redirect_uri
      // and `http://localhost?redirect_uri=...&scope=...` as the synthetic client_id.
      const loopbackUrl = new URL(parsedRedirect.toString());
      if (loopbackUrl.hostname === 'localhost') {
        loopbackUrl.hostname = '127.0.0.1';
      }
      const redirectUri = loopbackUrl.toString();
      const clientParams = new URLSearchParams({
        redirect_uri: redirectUri,
        scope,
      });

      return {
        clientId: `http://localhost?${clientParams.toString()}`,
        clientUri: 'http://localhost',
        redirectUri,
        scope,
        isLoopback: true,
        isConfidential: false,
      };
    }

    if (parsedRedirect.protocol !== 'https:') {
      throw new BadRequestException(
        'Bluesky OAuth requires an HTTPS redirect URI (or localhost for local development). Set API_URL or BLUESKY_REDIRECT_URI to an https:// URL.',
      );
    }

    const prefix = (this.env('API_PREFIX') || 'api/v1').replace(/^\/+|\/+$/g, '');
    const clientId =
      this.env('BLUESKY_OAUTH_CLIENT_ID') ||
      `${parsedRedirect.origin}/${prefix}/social-accounts/bluesky/client-metadata.json`;
    const clientOrigin = new URL(clientId).origin;
    const confidentialKey = this.getConfidentialKey();

    return {
      clientId,
      // AT Protocol requires client_uri to share the exact hostname of client_id.
      clientUri: clientOrigin,
      redirectUri: rawRedirect,
      scope,
      isLoopback: false,
      isConfidential: Boolean(confidentialKey),
      jwksUri: confidentialKey
        ? `${clientOrigin}/${prefix}/social-accounts/bluesky/jwks.json`
        : undefined,
    };
  }

  /**
   * Public OAuth client metadata document served at `client_id`.
   */
  getClientMetadata(): Record<string, any> {
    const config = this.resolveClientConfig();

    const metadata: Record<string, any> = {
      client_id: config.clientId,
      client_name: 'Soocify',
      client_uri: config.clientUri,
      redirect_uris: [config.redirectUri],
      scope: config.scope,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      application_type: 'web',
      token_endpoint_auth_method: config.isConfidential ? 'private_key_jwt' : 'none',
      dpop_bound_access_tokens: true,
    };

    if (config.isConfidential && config.jwksUri) {
      metadata.token_endpoint_auth_signing_alg = 'ES256';
      metadata.jwks_uri = config.jwksUri;
    }

    return metadata;
  }

  /**
   * Public JWKS document served for confidential client authentication (`private_key_jwt`).
   */
  getJwks(): { keys: Array<Record<string, any>> } {
    const key = this.getConfidentialKey();
    if (!key) {
      return { keys: [] };
    }

    return {
      keys: [
        {
          kty: 'EC',
          crv: 'P-256',
          x: key.privateJwk.x,
          y: key.privateJwk.y,
          kid: key.kid,
          use: 'sig',
          alg: 'ES256',
        },
      ],
    };
  }

  /**
   * Start a Bluesky OAuth authorization flow via PAR and return the browser redirect URL.
   *
   * When `handleOrPds` is omitted, targets `https://bsky.social` directly so users sign in
   * on Bluesky's standard login page without typing their handle first.
   */
  async createAuthorizationUrl(params: {
    organizationId: string;
    userId: string;
    clientId?: string;
    handleOrPds?: string;
  }): Promise<string> {
    const clientConfig = this.resolveClientConfig();
    const { entryUrl, loginHint } = await this.resolveEntryServer(params.handleOrPds);
    const asMeta = await this.discoverAuthorizationServer(entryUrl);

    if (!asMeta.pushed_authorization_request_endpoint) {
      throw new BadRequestException(
        `Bluesky authorization server (${asMeta.issuer}) does not expose a PAR endpoint.`,
      );
    }

    const { privateJwk: dpopPrivateJwk, publicJwk: dpopPublicJwk } = this.generateEcKeyPair();
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
    const state = crypto.randomBytes(24).toString('base64url');

    const parEndpoint = asMeta.pushed_authorization_request_endpoint;
    const parResponse = await this.postToAuthServer<{ request_uri: string; expires_in?: number }>({
      url: parEndpoint,
      issuer: asMeta.issuer,
      clientId: clientConfig.clientId,
      isConfidential: clientConfig.isConfidential,
      dpopPrivateJwk,
      dpopPublicJwk,
      buildBody: () => {
        const form = new URLSearchParams({
          response_type: 'code',
          client_id: clientConfig.clientId,
          redirect_uri: clientConfig.redirectUri,
          scope: clientConfig.scope,
          state,
          code_challenge: codeChallenge,
          code_challenge_method: 'S256',
        });
        if (loginHint) {
          form.set('login_hint', loginHint);
        }
        return form;
      },
    });

    if (!parResponse?.request_uri) {
      throw new BadRequestException('Bluesky PAR request did not return a request_uri.');
    }

    this.pruneExpiredStates();
    this.pendingStates.set(state, {
      organizationId: params.organizationId,
      userId: params.userId,
      clientId: params.clientId,
      codeVerifier,
      dpopPrivateJwk,
      dpopPublicJwk,
      issuer: asMeta.issuer,
      tokenEndpoint: asMeta.token_endpoint,
      clientIdValue: clientConfig.clientId,
      redirectUri: clientConfig.redirectUri,
      scope: clientConfig.scope,
      isConfidential: clientConfig.isConfidential,
      createdAt: Date.now(),
    });

    const authUrl = new URL(asMeta.authorization_endpoint);
    authUrl.searchParams.set('client_id', clientConfig.clientId);
    authUrl.searchParams.set('request_uri', parResponse.request_uri);
    return authUrl.toString();
  }

  /**
   * Complete the Bluesky OAuth callback: validate state & `iss`, exchange the authorization
   * code with PKCE + DPoP, resolve the user's actual PDS from their DID document, and verify
   * that the PDS trusts the issuing authorization server.
   */
  async handleCallback(
    code: string,
    state: string,
    iss?: string,
  ): Promise<BlueskyOAuthCallbackResult> {
    if (!code || !state) {
      throw new BadRequestException('Missing code or state in Bluesky OAuth callback.');
    }

    const pending = this.pendingStates.get(state);
    // Single-use: consume state immediately to prevent replay.
    this.pendingStates.delete(state);

    if (!pending || Date.now() - pending.createdAt > PENDING_STATE_TTL_MS) {
      throw new BadRequestException(
        'Bluesky sign-in session expired or was already used. Please try connecting again.',
      );
    }

    // RFC 9207 issuer verification — required by AT Protocol OAuth to prevent mix-up attacks.
    const normalizedIss = (iss || '').replace(/\/+$/, '');
    const expectedIss = pending.issuer.replace(/\/+$/, '');
    if (!normalizedIss || normalizedIss !== expectedIss) {
      throw new BadRequestException(
        'Bluesky authorization server mismatch (invalid iss parameter).',
      );
    }

    const tokenData = await this.postToAuthServer<{
      access_token: string;
      refresh_token?: string;
      expires_in?: number;
      sub?: string;
      scope?: string;
      token_type?: string;
    }>({
      url: pending.tokenEndpoint,
      issuer: pending.issuer,
      clientId: pending.clientIdValue,
      isConfidential: pending.isConfidential,
      dpopPrivateJwk: pending.dpopPrivateJwk,
      dpopPublicJwk: pending.dpopPublicJwk,
      buildBody: () =>
        new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: pending.redirectUri,
          code_verifier: pending.codeVerifier,
          client_id: pending.clientIdValue,
        }),
    });

    const did = tokenData.sub;
    if (!tokenData.access_token || !did || !did.startsWith('did:')) {
      throw new BadRequestException('Bluesky token response did not include a valid DID and token.');
    }

    if (tokenData.token_type && tokenData.token_type.toLowerCase() !== 'dpop') {
      throw new BadRequestException(
        `Unexpected Bluesky token type "${tokenData.token_type}" (expected DPoP).`,
      );
    }

    const { pdsUrl, handle } = await this.resolveDidIdentity(did);
    await this.verifyPdsTrustsIssuer(pdsUrl, pending.issuer);

    const expiresInSeconds = Number(tokenData.expires_in) || 3600;
    const expiresAt = new Date(Date.now() + expiresInSeconds * 1000);

    return {
      organizationId: pending.organizationId,
      userId: pending.userId,
      clientId: pending.clientId,
      did,
      handle,
      serviceUrl: pdsUrl,
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token,
      expiresAt,
      oauth: {
        issuer: pending.issuer,
        tokenEndpoint: pending.tokenEndpoint,
        clientId: pending.clientIdValue,
        dpopPrivateJwk: pending.dpopPrivateJwk,
        dpopPublicJwk: pending.dpopPublicJwk,
        scope: tokenData.scope || pending.scope,
      },
    };
  }

  /**
   * Refresh an AT Protocol OAuth token using the account's session-bound DPoP key.
   */
  async refreshOAuthToken(account: SocialAccount): Promise<TokenRefreshResult> {
    const oauth = account.metadata?.oauth as BlueskyOAuthMetadata | undefined;
    if (!oauth?.tokenEndpoint || !oauth?.dpopPrivateJwk || !oauth?.dpopPublicJwk || !oauth?.issuer) {
      throw new Error('Bluesky OAuth metadata is incomplete. Please reconnect your Bluesky account.');
    }
    if (!account.refreshToken) {
      throw new Error('No refresh token available for Bluesky account. Please reconnect.');
    }

    const confidentialKey = this.getConfidentialKey();
    const isLoopbackClient = oauth.clientId.startsWith('http://localhost');
    const isConfidential = !isLoopbackClient && Boolean(confidentialKey);

    try {
      const tokenData = await this.postToAuthServer<{
        access_token: string;
        refresh_token?: string;
        expires_in?: number;
      }>({
        url: oauth.tokenEndpoint,
        issuer: oauth.issuer,
        clientId: oauth.clientId,
        isConfidential,
        dpopPrivateJwk: oauth.dpopPrivateJwk,
        dpopPublicJwk: oauth.dpopPublicJwk,
        buildBody: () =>
          new URLSearchParams({
            grant_type: 'refresh_token',
            refresh_token: account.refreshToken!,
            client_id: oauth.clientId,
          }),
      });

      const expiresInSeconds = Number(tokenData.expires_in) || 3600;
      return {
        accessToken: tokenData.access_token,
        refreshToken: tokenData.refresh_token || account.refreshToken,
        expiresAt: new Date(Date.now() + expiresInSeconds * 1000),
      };
    } catch (error) {
      const apiError = extractApiError(error, 'bluesky');
      this.logger.error(`Bluesky OAuth token refresh failed: ${apiError.message}`);
      throw new Error(apiError.message);
    }
  }

  /**
   * Execute a DPoP-authenticated HTTP request against a user's PDS resource server,
   * automatically retrying once if the PDS issues a fresh `DPoP-Nonce` challenge.
   */
  async requestWithDpop<T = any>(
    oauth: Pick<BlueskyOAuthMetadata, 'dpopPrivateJwk' | 'dpopPublicJwk'>,
    accessToken: string,
    config: AxiosRequestConfig & { url: string; method?: string },
  ): Promise<AxiosResponse<T>> {
    const method = (config.method || 'GET').toUpperCase();
    const origin = new URL(config.url).origin;
    const ath = this.computeAccessTokenHash(accessToken);

    const send = async (nonce?: string) => {
      const dpopProof = this.signDpopProof({
        method,
        url: config.url,
        privateJwk: oauth.dpopPrivateJwk,
        publicJwk: oauth.dpopPublicJwk,
        nonce,
        ath,
      });

      const response = await axios.request<T>({
        ...config,
        // The PDS host comes from the user's DID document: never let it point inward.
        ...publicFetchOptions(config.url),
        method,
        headers: {
          ...(config.headers || {}),
          Authorization: `DPoP ${accessToken}`,
          DPoP: dpopProof,
        },
      });

      const nextNonce = this.extractDpopNonce(response.headers);
      if (nextNonce) {
        this.dpopNonces.set(origin, nextNonce);
      }

      return response;
    };

    try {
      return await send(this.dpopNonces.get(origin));
    } catch (error: any) {
      const retryNonce = this.extractNonceChallenge(error, 'resource');
      if (retryNonce) {
        this.dpopNonces.set(origin, retryNonce);
        return await send(retryNonce);
      }
      throw error;
    }
  }

  /**
   * Send a form-encoded POST to an AT Protocol Authorization Server endpoint (PAR or Token)
   * with DPoP + optional `private_key_jwt` client assertion and automatic nonce retry.
   */
  private async postToAuthServer<T>(opts: {
    url: string;
    issuer: string;
    clientId: string;
    isConfidential: boolean;
    dpopPrivateJwk: EcPrivateJwk;
    dpopPublicJwk: EcPublicJwk;
    buildBody: () => URLSearchParams;
  }): Promise<T> {
    const origin = new URL(opts.url).origin;

    const send = async (nonce?: string): Promise<T> => {
      const body = opts.buildBody();
      if (opts.isConfidential) {
        const key = this.getConfidentialKey();
        if (key) {
          body.set('client_assertion_type', CLIENT_ASSERTION_TYPE);
          body.set(
            'client_assertion',
            this.signClientAssertion({
              clientId: opts.clientId,
              issuer: opts.issuer,
              privateJwk: key.privateJwk,
              kid: key.kid,
            }),
          );
        }
      }

      const dpopProof = this.signDpopProof({
        method: 'POST',
        url: opts.url,
        privateJwk: opts.dpopPrivateJwk,
        publicJwk: opts.dpopPublicJwk,
        nonce,
      });

      const response = await axios.post<T>(opts.url, body.toString(), {
        ...publicFetchOptions(opts.url),
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          DPoP: dpopProof,
        },
      });

      const nextNonce = this.extractDpopNonce(response.headers);
      if (nextNonce) {
        this.dpopNonces.set(origin, nextNonce);
      }

      return response.data;
    };

    try {
      return await send(this.dpopNonces.get(origin));
    } catch (error: any) {
      const retryNonce = this.extractNonceChallenge(error, 'auth_server');
      if (retryNonce) {
        this.dpopNonces.set(origin, retryNonce);
        return await send(retryNonce);
      }
      const apiError = extractApiError(error, 'bluesky');
      throw new BadRequestException(`Bluesky OAuth failed: ${apiError.message}`);
    }
  }

  private async resolveEntryServer(
    handleOrPds?: string,
  ): Promise<{ entryUrl: string; loginHint?: string }> {
    const defaultService = (this.env('BLUESKY_SERVICE_URL') || DEFAULT_BLUESKY_SERVICE_URL).replace(
      /\/+$/,
      '',
    );
    const input = (handleOrPds || '').trim();
    if (!input) {
      return { entryUrl: defaultService };
    }

    if (/^https?:\/\//i.test(input)) {
      const parsed = new URL(input);
      if (parsed.protocol !== 'https:') {
        throw new BadRequestException('Custom Bluesky PDS URL must use https://');
      }
      return { entryUrl: parsed.origin };
    }

    const handle = input.replace(/^@/, '').toLowerCase();
    const publicApi = (this.env('BLUESKY_PUBLIC_API_URL') || DEFAULT_PUBLIC_API_URL).replace(
      /\/+$/,
      '',
    );

    try {
      const resolved = await axios.get<{ did?: string }>(
        `${publicApi}/xrpc/com.atproto.identity.resolveHandle`,
        { params: { handle } },
      );
      const did = resolved.data?.did;
      if (did) {
        const { pdsUrl } = await this.resolveDidIdentity(did);
        return { entryUrl: pdsUrl, loginHint: handle };
      }
    } catch (error: any) {
      this.logger.warn(
        `Could not resolve Bluesky handle "${handle}" before OAuth; falling back to ${defaultService}: ${error?.message || error}`,
      );
    }

    return { entryUrl: defaultService, loginHint: handle };
  }

  private async discoverAuthorizationServer(entryUrl: string): Promise<AuthServerMetadata> {
    const base = entryUrl.replace(/\/+$/, '');
    let authServerOrigin = base;

    try {
      const protectedResource = await axios.get<{ authorization_servers?: string[] }>(
        `${base}/.well-known/oauth-protected-resource`,
        publicFetchOptions(base),
      );
      const discovered = protectedResource.data?.authorization_servers?.[0];
      if (discovered) {
        authServerOrigin = discovered.replace(/\/+$/, '');
      }
    } catch {
      // Entryways like https://bsky.social serve oauth-authorization-server directly.
    }

    if (!/^https:\/\//i.test(authServerOrigin)) {
      throw new BadRequestException('Bluesky authorization server must use https://');
    }
    const metaResponse = await axios.get<AuthServerMetadata>(
      `${authServerOrigin}/.well-known/oauth-authorization-server`,
      publicFetchOptions(authServerOrigin),
    );
    const meta = metaResponse.data;

    if (!meta?.issuer || !meta.authorization_endpoint || !meta.token_endpoint) {
      throw new BadRequestException(
        `Invalid OAuth authorization server metadata from ${authServerOrigin}`,
      );
    }

    if (meta.issuer.replace(/\/+$/, '') !== authServerOrigin) {
      throw new BadRequestException(
        `Bluesky authorization server issuer mismatch (${meta.issuer} !== ${authServerOrigin})`,
      );
    }

    return meta;
  }

  async resolveDidIdentity(did: string): Promise<{ pdsUrl: string; handle?: string }> {
    let didDocUrl: string;
    if (did.startsWith('did:plc:')) {
      const plc = (this.env('BLUESKY_PLC_DIRECTORY_URL') || DEFAULT_PLC_DIRECTORY_URL).replace(
        /\/+$/,
        '',
      );
      didDocUrl = `${plc}/${encodeURIComponent(did)}`;
    } else if (did.startsWith('did:web:')) {
      const host = decodeURIComponent(did.slice('did:web:'.length));
      if (!host || host.includes('/') || host.includes('@')) {
        throw new BadRequestException(`Unsupported Bluesky DID: ${did}`);
      }
      didDocUrl = `https://${host}/.well-known/did.json`;
    } else {
      throw new BadRequestException(`Unsupported Bluesky DID method: ${did}`);
    }

    const response = await axios.get<{
      alsoKnownAs?: string[];
      service?: Array<{ id?: string; type?: string; serviceEndpoint?: string }>;
    }>(didDocUrl, publicFetchOptions(didDocUrl));

    const doc = response.data || {};
    const pdsService = (doc.service || []).find(
      (svc) =>
        svc.id === '#atproto_pds' ||
        svc.id?.endsWith('#atproto_pds') ||
        svc.type === 'AtprotoPersonalDataServer',
    );
    const pdsUrl = pdsService?.serviceEndpoint?.replace(/\/+$/, '');
    if (!pdsUrl || !pdsUrl.startsWith('https://')) {
      throw new BadRequestException(`Could not resolve PDS endpoint for Bluesky DID ${did}`);
    }

    const aka = (doc.alsoKnownAs || []).find((entry) => entry.startsWith('at://'));
    const handle = aka ? aka.slice('at://'.length) : undefined;

    return { pdsUrl, handle };
  }

  private async verifyPdsTrustsIssuer(pdsUrl: string, issuer: string): Promise<void> {
    const response = await axios.get<{ authorization_servers?: string[] }>(
      `${pdsUrl.replace(/\/+$/, '')}/.well-known/oauth-protected-resource`,
      publicFetchOptions(pdsUrl),
    );
    const normalizedIssuer = issuer.replace(/\/+$/, '');
    const servers = (response.data?.authorization_servers || []).map((s) => s.replace(/\/+$/, ''));

    if (!servers.includes(normalizedIssuer)) {
      throw new BadRequestException(
        `Bluesky PDS (${pdsUrl}) does not authorize issuer (${normalizedIssuer}).`,
      );
    }
  }

  generateEcKeyPair(): { privateJwk: EcPrivateJwk; publicJwk: EcPublicJwk } {
    const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const exported = privateKey.export({ format: 'jwk' }) as unknown as EcPrivateJwk;
    return {
      privateJwk: {
        kty: 'EC',
        crv: 'P-256',
        x: exported.x,
        y: exported.y,
        d: exported.d,
      },
      publicJwk: {
        kty: 'EC',
        crv: 'P-256',
        x: exported.x,
        y: exported.y,
      },
    };
  }

  signDpopProof(opts: {
    method: string;
    url: string;
    privateJwk: EcPrivateJwk;
    publicJwk: EcPublicJwk;
    nonce?: string;
    ath?: string;
  }): string {
    const parsedUrl = new URL(opts.url);
    const htu = `${parsedUrl.origin}${parsedUrl.pathname}`;
    const now = Math.floor(Date.now() / 1000);

    const header = {
      typ: 'dpop+jwt',
      alg: 'ES256',
      jwk: {
        kty: opts.publicJwk.kty,
        crv: opts.publicJwk.crv,
        x: opts.publicJwk.x,
        y: opts.publicJwk.y,
      },
    };

    const payload: Record<string, any> = {
      jti: crypto.randomBytes(16).toString('base64url'),
      htm: opts.method.toUpperCase(),
      htu,
      iat: now,
      exp: now + 60,
    };

    if (opts.nonce) {
      payload.nonce = opts.nonce;
    }
    if (opts.ath) {
      payload.ath = opts.ath;
    }

    return this.signEs256Jwt(header, payload, opts.privateJwk);
  }

  signClientAssertion(opts: {
    clientId: string;
    issuer: string;
    privateJwk: EcPrivateJwk;
    kid: string;
  }): string {
    const now = Math.floor(Date.now() / 1000);
    const header = {
      alg: 'ES256',
      kid: opts.kid,
    };
    const payload = {
      iss: opts.clientId,
      sub: opts.clientId,
      aud: opts.issuer,
      jti: crypto.randomBytes(16).toString('base64url'),
      iat: now,
      exp: now + 60,
    };

    return this.signEs256Jwt(header, payload, opts.privateJwk);
  }

  private signEs256Jwt(
    header: Record<string, any>,
    payload: Record<string, any>,
    privateJwk: EcPrivateJwk,
  ): string {
    const encodedHeader = Buffer.from(JSON.stringify(header)).toString('base64url');
    const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const signingInput = `${encodedHeader}.${encodedPayload}`;

    const keyObject = crypto.createPrivateKey({
      key: privateJwk as unknown as crypto.JsonWebKey,
      format: 'jwk',
    });
    const signature = crypto.sign('sha256', Buffer.from(signingInput), {
      key: keyObject,
      dsaEncoding: 'ieee-p1363',
    });

    return `${signingInput}.${signature.toString('base64url')}`;
  }

  computeAccessTokenHash(accessToken: string): string {
    return crypto.createHash('sha256').update(accessToken, 'ascii').digest('base64url');
  }

  private computeJwkThumbprint(jwk: EcPublicJwk): string {
    // RFC 7638 canonical JSON order for EC keys: crv, kty, x, y.
    const canonical = JSON.stringify({
      crv: jwk.crv,
      kty: jwk.kty,
      x: jwk.x,
      y: jwk.y,
    });
    return crypto.createHash('sha256').update(canonical, 'utf8').digest('base64url');
  }

  private extractDpopNonce(headers?: Record<string, any>): string | undefined {
    if (!headers) return undefined;
    const raw = headers['dpop-nonce'] ?? headers['DPoP-Nonce'];
    return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
  }

  private extractNonceChallenge(
    error: any,
    serverType: 'auth_server' | 'resource',
  ): string | undefined {
    const response = error?.response;
    if (!response) return undefined;

    const nonce = this.extractDpopNonce(response.headers);
    if (!nonce) return undefined;

    if (serverType === 'auth_server') {
      if (response.status === 400 && response.data?.error === 'use_dpop_nonce') {
        return nonce;
      }
      return undefined;
    }

    if (response.status === 401) {
      const wwwAuth = String(
        response.headers?.['www-authenticate'] ?? response.headers?.['WWW-Authenticate'] ?? '',
      );
      if (response.data?.error === 'use_dpop_nonce' || /use_dpop_nonce/i.test(wwwAuth)) {
        return nonce;
      }
    }

    return undefined;
  }

  private pruneExpiredStates(): void {
    const cutoff = Date.now() - PENDING_STATE_TTL_MS;
    for (const [key, entry] of this.pendingStates.entries()) {
      if (entry.createdAt < cutoff) {
        this.pendingStates.delete(key);
      }
    }
  }
}
