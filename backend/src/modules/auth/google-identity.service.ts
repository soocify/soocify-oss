import { Injectable, Logger, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { createPublicKey, createVerify, KeyObject } from 'crypto';

/** What Soocify takes from a Google account. */
export interface GoogleProfile {
  sub: string;
  email: string;
  firstName: string;
  lastName: string;
  avatarUrl: string | null;
  locale: string | null;
}

const GOOGLE_CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_ISSUERS = ['accounts.google.com', 'https://accounts.google.com'];

/**
 * Checks a "Sign in with Google" ID token: Google's signature (RS256, against
 * Google's published keys), that it was issued for Soocify's client id, that it
 * has not expired, and that Google has verified the email address.
 *
 * Done here with Node's crypto rather than a library, so there is no new
 * dependency; Google's keys are cached for as long as Google says they are good.
 */
@Injectable()
export class GoogleIdentityService {
  private readonly logger = new Logger(GoogleIdentityService.name);
  private keys = new Map<string, KeyObject>();
  private keysExpireAt = 0;

  constructor(private readonly config: ConfigService) {}

  /** The OAuth client id the frontend's Google button uses. */
  clientId(): string | null {
    return (
      this.config.get<string>('GOOGLE_SIGNIN_CLIENT_ID') ||
      this.config.get<string>('GOOGLE_CLIENT_ID') ||
      null
    );
  }

  async verify(credential: string): Promise<GoogleProfile> {
    const clientId = this.clientId();
    if (!clientId) throw new ServiceUnavailableException('Google sign-in is not set up.');

    const parts = (credential || '').split('.');
    if (parts.length !== 3) throw new UnauthorizedException('Google sign-in failed. Please try again.');
    const [rawHeader, rawPayload, rawSignature] = parts;

    let header: any;
    let payload: any;
    try {
      header = JSON.parse(Buffer.from(rawHeader, 'base64url').toString('utf8'));
      payload = JSON.parse(Buffer.from(rawPayload, 'base64url').toString('utf8'));
    } catch {
      throw new UnauthorizedException('Google sign-in failed. Please try again.');
    }

    if (header?.alg !== 'RS256' || !header?.kid) {
      throw new UnauthorizedException('Google sign-in failed. Please try again.');
    }

    const key = await this.key(header.kid);
    const valid = createVerify('RSA-SHA256')
      .update(`${rawHeader}.${rawPayload}`)
      .verify(key, Buffer.from(rawSignature, 'base64url'));
    if (!valid) throw new UnauthorizedException('Google sign-in failed. Please try again.');

    const now = Math.floor(Date.now() / 1000);
    const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!GOOGLE_ISSUERS.includes(payload.iss) || !audiences.includes(clientId)) {
      throw new UnauthorizedException('Google sign-in failed. Please try again.');
    }
    // A minute of leeway for clock drift between Google and this server.
    if (typeof payload.exp !== 'number' || payload.exp < now - 60) {
      throw new UnauthorizedException('That Google sign-in has expired. Please try again.');
    }
    if (!payload.email || payload.email_verified !== true) {
      throw new UnauthorizedException('Your Google account email is not verified.');
    }

    const email = String(payload.email).trim().toLowerCase();
    const fallbackFirst = email.split('@')[0];
    return {
      sub: String(payload.sub),
      email,
      firstName: String(payload.given_name || payload.name || fallbackFirst).trim().slice(0, 100),
      lastName: String(payload.family_name || '').trim().slice(0, 100),
      avatarUrl: typeof payload.picture === 'string' ? largerGooglePicture(payload.picture) : null,
      locale: typeof payload.locale === 'string' ? payload.locale : null,
    };
  }

  private async key(kid: string): Promise<KeyObject> {
    if (Date.now() >= this.keysExpireAt || !this.keys.has(kid)) {
      await this.refreshKeys();
    }
    const key = this.keys.get(kid);
    if (!key) throw new UnauthorizedException('Google sign-in failed. Please try again.');
    return key;
  }

  private async refreshKeys(): Promise<void> {
    try {
      const response = await axios.get(GOOGLE_CERTS_URL, { timeout: 10000 });
      const next = new Map<string, KeyObject>();
      for (const jwk of response.data?.keys || []) {
        if (jwk?.kid && jwk?.kty === 'RSA') next.set(jwk.kid, createPublicKey({ key: jwk, format: 'jwk' }));
      }
      if (!next.size) throw new Error('no keys');
      this.keys = next;
      const maxAge = /max-age=(\d+)/.exec(String(response.headers?.['cache-control'] || ''))?.[1];
      this.keysExpireAt = Date.now() + Math.max(60, Number(maxAge || 3600)) * 1000;
    } catch (error: any) {
      this.logger.warn(`Could not load Google's sign-in keys: ${error?.message}`);
      if (!this.keys.size) throw new ServiceUnavailableException('Google sign-in is unavailable right now.');
    }
  }
}

/** Google hands out a 96px picture; ask for 256px, which stays sharp in the app. */
export function largerGooglePicture(url: string): string {
  return /=s\d+-c$/.test(url) ? url.replace(/=s\d+-c$/, '=s256-c') : url;
}
