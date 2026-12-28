import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { DeveloperService } from '../developer/developer.service';
import { Organization } from '../organizations/entities/organization.entity';

/**
 * What a connection made by signing in may do: everything a key can.
 *
 * The person approving is an admin who could mint a `*` key on the Developer
 * page anyway, and asked for assistants to have full access. Ad spending is
 * still bounded by the workspace's ad spend limits, which AdsService enforces.
 */
export const OAUTH_SCOPES = ['*'];

/** The same, in words, for the consent screen. */
const SCOPE_SUMMARY = [
  'Full access to this workspace through Soocify\'s AI tools',
  'Read your connected accounts, posts, analytics, competitors and ad results',
  'Write drafts, plan the calendar, manage queues and schedule posts to go out',
  'Generate captions, images and videos, spending your AI credits',
  'Build, launch and change budgets of ads, within your ad spend limits',
  'Upload images, videos and slides to your media library, using your storage',
];

interface RegisteredClient {
  name: string;
  redirectUris: string[];
}

interface CodePayload {
  /** Hash of the client_id the code was issued to. */
  c: string;
  ru: string;
  cc: string;
  o: string;
  u: string;
  /** One-time nonce. */
  j: string;
}

/**
 * OAuth 2.1 for the MCP server: what lets claude.ai, ChatGPT and other
 * connector UIs connect with a "Sign in to Soocify" button instead of a pasted
 * key.
 *
 * Deliberately thin. The access token it hands out IS an ordinary API key,
 * minted with the scopes above and named after the client — so the MCP guard,
 * scope checks, last-used stamp and the Developer page's revoke button all work
 * on it unchanged. Revoking it there is how a person disconnects an assistant.
 *
 * Clients and authorization codes are stateless: both are signed with a key
 * derived from JWT_SECRET, so there is no table to migrate and nothing to clean
 * up. A code lives five minutes, is bound to its client, redirect URI and PKCE
 * challenge, and is refused a second time by this process.
 */
@Injectable()
export class OAuthService {
  private static readonly CODE_TTL_SECONDS = 300;

  /** Codes already exchanged, until they would have expired anyway. */
  private readonly usedCodes = new Map<string, number>();

  constructor(
    private readonly config: ConfigService,
    private readonly developerService: DeveloperService,
    @InjectRepository(Organization)
    private readonly organizationRepository: Repository<Organization>,
  ) {}

  // ---- URLs ----------------------------------------------------------------

  /** The API's public origin, e.g. https://api.soocify.com. */
  issuer(): string {
    return String(this.config.get('API_URL', 'http://localhost:3001')).replace(/\/+$/, '');
  }

  private frontendUrl(): string {
    return String(this.config.get('FRONTEND_URL', 'http://localhost:3000')).replace(/\/+$/, '');
  }

  private apiBase(): string {
    const prefix = String(this.config.get('API_PREFIX', 'api/v1')).replace(/^\/+|\/+$/g, '');
    return `${this.issuer()}/${prefix}`;
  }

  resourceUrl(): string {
    return `${this.apiBase()}/mcp`;
  }

  resourceMetadataUrl(): string {
    return `${this.issuer()}/.well-known/oauth-protected-resource`;
  }

  // ---- discovery -----------------------------------------------------------

  protectedResourceMetadata() {
    return {
      resource: this.resourceUrl(),
      authorization_servers: [this.issuer()],
      scopes_supported: OAUTH_SCOPES,
      bearer_methods_supported: ['header'],
      resource_name: 'Soocify',
    };
  }

  authorizationServerMetadata() {
    return {
      issuer: this.issuer(),
      // The consent screen lives in the web app, where the person is signed in.
      authorization_endpoint: `${this.frontendUrl()}/oauth/authorize`,
      token_endpoint: `${this.apiBase()}/oauth/token`,
      registration_endpoint: `${this.apiBase()}/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: OAUTH_SCOPES,
    };
  }

  // ---- dynamic client registration ----------------------------------------

  register(body: any) {
    const redirectUris: unknown = body?.redirect_uris;
    if (!Array.isArray(redirectUris) || redirectUris.length === 0 || redirectUris.length > 10) {
      throw new OAuthError('invalid_redirect_uri', 'redirect_uris must list 1 to 10 URIs.');
    }
    for (const uri of redirectUris) {
      if (typeof uri !== 'string' || !this.isAcceptableRedirect(uri)) {
        throw new OAuthError(
          'invalid_redirect_uri',
          `Redirect URIs must be https, or http on localhost: ${String(uri)}`,
        );
      }
    }

    const name = String(body?.client_name || 'AI assistant').slice(0, 80);
    const clientId = this.sign({ k: 'client', n: name, r: redirectUris });

    return {
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: name,
      redirect_uris: redirectUris,
      grant_types: ['authorization_code'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
  }

  private isAcceptableRedirect(uri: string): boolean {
    try {
      const url = new URL(uri);
      if (url.hash) return false;
      if (url.protocol === 'https:') return true;
      return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    } catch {
      return false;
    }
  }

  private readClient(clientId: string): RegisteredClient {
    const payload = this.verify(clientId, 'client');
    if (!payload) throw new OAuthError('invalid_client', 'Unknown client. Register it again.');
    return { name: payload.n, redirectUris: payload.r };
  }

  // ---- the consent screen --------------------------------------------------

  /** What the consent screen shows. Also validates the request before anyone clicks. */
  async describeRequest(organizationId: string, clientId: string, redirectUri: string) {
    const client = this.validateRequest(clientId, redirectUri);
    const organization = await this.organizationRepository.findOne({
      where: { id: organizationId },
      select: ['id', 'name'],
    });

    return {
      clientName: client.name,
      redirectHost: new URL(redirectUri).host,
      redirectUri,
      organizationName: organization?.name ?? 'your workspace',
      permissions: SCOPE_SUMMARY,
    };
  }

  /** The person clicked Allow: issue a code and say where to send them. */
  approve(
    organizationId: string,
    userId: string,
    input: {
      client_id: string;
      redirect_uri: string;
      code_challenge: string;
      code_challenge_method?: string;
      state?: string;
    },
  ) {
    this.validateRequest(input.client_id, input.redirect_uri);

    if ((input.code_challenge_method || 'S256') !== 'S256' || !input.code_challenge) {
      throw new BadRequestException('A PKCE code_challenge with method S256 is required.');
    }

    const payload: CodePayload = {
      c: this.digest(input.client_id),
      ru: input.redirect_uri,
      cc: input.code_challenge,
      o: organizationId,
      u: userId,
      j: randomBytes(12).toString('base64url'),
    };
    const code = this.sign({ k: 'code', ...payload }, OAuthService.CODE_TTL_SECONDS);

    const target = new URL(input.redirect_uri);
    target.searchParams.set('code', code);
    if (input.state) target.searchParams.set('state', input.state);
    target.searchParams.set('iss', this.issuer());

    return { redirectUrl: target.toString() };
  }

  private validateRequest(clientId: string, redirectUri: string): RegisteredClient {
    let client: RegisteredClient;
    try {
      client = this.readClient(clientId);
    } catch {
      throw new BadRequestException('This connection request came from an unknown app. Start again from the app.');
    }
    if (!redirectUri || !client.redirectUris.includes(redirectUri)) {
      throw new BadRequestException('This connection request has a return address the app never registered.');
    }
    return client;
  }

  // ---- token ---------------------------------------------------------------

  async exchange(body: any) {
    if (body?.grant_type !== 'authorization_code') {
      throw new OAuthError('unsupported_grant_type', 'Only authorization_code is supported.');
    }

    const code = this.verify(String(body.code || ''), 'code') as (CodePayload & { exp: number }) | null;
    if (!code) throw new OAuthError('invalid_grant', 'The code is invalid or has expired.');

    this.forgetExpiredCodes();
    if (this.usedCodes.has(code.j)) {
      throw new OAuthError('invalid_grant', 'This code has already been used.');
    }

    const clientId = String(body.client_id || '');
    if (!clientId || this.digest(clientId) !== code.c) {
      throw new OAuthError('invalid_grant', 'The code was issued to a different client.');
    }
    if (String(body.redirect_uri || '') !== code.ru) {
      throw new OAuthError('invalid_grant', 'redirect_uri does not match the authorization request.');
    }

    const verifier = String(body.code_verifier || '');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    if (!verifier || !this.safeEqual(challenge, code.cc)) {
      throw new OAuthError('invalid_grant', 'PKCE verification failed.');
    }

    this.usedCodes.set(code.j, code.exp);

    const client = this.readClient(clientId);
    const today = new Date().toISOString().slice(0, 10);
    const minted = await this.developerService.createKey(
      code.o,
      { name: `${client.name} (connected ${today})`.slice(0, 120), scopes: OAUTH_SCOPES },
      code.u,
    );

    return {
      access_token: minted.key,
      token_type: 'Bearer',
      scope: OAUTH_SCOPES.join(' '),
    };
  }

  private forgetExpiredCodes() {
    const now = Math.floor(Date.now() / 1000);
    for (const [nonce, exp] of this.usedCodes) {
      if (exp < now) this.usedCodes.delete(nonce);
    }
  }

  // ---- signing -------------------------------------------------------------

  private secret(): Buffer {
    const base = this.config.get<string>('JWT_SECRET');
    if (!base) throw new Error('JWT_SECRET is not set; OAuth cannot sign anything.');
    return createHmac('sha256', base).update('soocify-mcp-oauth').digest();
  }

  private sign(payload: Record<string, unknown>, ttlSeconds?: number): string {
    const body = { ...payload, ...(ttlSeconds ? { exp: Math.floor(Date.now() / 1000) + ttlSeconds } : {}) };
    const encoded = Buffer.from(JSON.stringify(body)).toString('base64url');
    const mac = createHmac('sha256', this.secret()).update(encoded).digest('base64url');
    return `${encoded}.${mac}`;
  }

  private verify(token: string, kind: string): any | null {
    const [encoded, mac] = token.split('.');
    if (!encoded || !mac) return null;
    const expected = createHmac('sha256', this.secret()).update(encoded).digest('base64url');
    if (!this.safeEqual(mac, expected)) return null;
    try {
      const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
      if (payload.k !== kind) return null;
      if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) return null;
      return payload;
    } catch {
      return null;
    }
  }

  private digest(value: string): string {
    return createHash('sha256').update(value).digest('base64url');
  }

  private safeEqual(a: string, b: string): boolean {
    const left = Buffer.from(a);
    const right = Buffer.from(b);
    return left.length === right.length && timingSafeEqual(left, right);
  }
}

/** An error in the shape RFC 6749 says token and registration endpoints answer with. */
export class OAuthError extends Error {
  constructor(
    readonly code: string,
    readonly description: string,
  ) {
    super(description);
  }
}
