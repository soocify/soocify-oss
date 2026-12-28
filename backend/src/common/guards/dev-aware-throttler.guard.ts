import { Injectable, ExecutionContext } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { createHmac, timingSafeEqual } from 'crypto';

/**
 * Rate limiting, off outside production.
 *
 * The limits exist for a real reason — login had no ceiling at all until the guard was
 * bound, which makes an online password guess as fast as the network allows. But the
 * same ceiling applied to a developer reloading a page is only an obstacle: one person
 * clicking through the app trips a 10-per-minute login limit in seconds, and the failure
 * looks like a bug rather than a policy.
 *
 * So the rule holds where attackers are and lifts where they are not. Deliberately keyed
 * on NODE_ENV rather than a bespoke flag: there is already one switch for "is this the
 * real thing", and adding a second invites the two to disagree.
 */
@Injectable()
export class DevAwareThrottlerGuard extends ThrottlerGuard {
  private readonly enabled = process.env.NODE_ENV === 'production';

  protected async shouldSkip(_context: ExecutionContext): Promise<boolean> {
    return !this.enabled;
  }

  /**
   * Who this request is counted against.
   *
   * The default is `req.ip`, and in production that was Cloudflare's edge
   * rather than the visitor: `user_activities` recorded 172.69.x and 172.68.x
   * against real sessions, and those are Cloudflare ranges. Every visitor
   * behind one edge therefore shared a single bucket, so an ordinary page load
   * — eight calls — spent everyone's allowance and the whole site answered 429.
   *
   * Two changes. A signed-in caller is counted as themselves, so one busy
   * account cannot exhaust anyone else's limit however the address resolves.
   * And an anonymous one is counted against X-Real-IP, which Caddy sets from
   * the client address it resolved via `trusted_proxies cloudflare`. Trusting
   * that header is sound here precisely because Caddy is the only thing that
   * can reach this service — the container publishes no port — and Caddy sets
   * the header itself on every proxied request rather than passing one on.
   *
   * The token is read, not verified: this only decides which counter to use.
   * A forged token still fails authentication a moment later, and the routes
   * where guessing is the attack — login, registration, password reset — carry
   * no token at all and stay counted by address.
   */
  protected async getTracker(req: Record<string, any>): Promise<string> {
    const user = this.callerId(req);
    if (user) return `user:${user}`;

    const header = req?.headers?.['x-real-ip'];
    const realIp = Array.isArray(header) ? header[0] : header;

    return `ip:${realIp || req?.ip || 'unknown'}`;
  }

  /**
   * The verified subject of the bearer token, if this request carries a valid HS256 JWT.
   *
   * Never trust an unverified JWT payload for rate-limit bucketing: unauthenticated
   * routes (login, register, forgot-password) ignore the Authorization header, so an
   * unverified `sub` claim lets callers rotate throttle buckets on every request or
   * exhaust a victim user's bucket.
   */
  private callerId(req: Record<string, any>): string | null {
    try {
      const header: string = req?.headers?.authorization ?? '';
      if (!header.startsWith('Bearer ')) return null;

      const parts = header.slice(7).split('.');
      if (parts.length !== 3) return null;
      const [encodedHeader, encodedPayload, encodedSig] = parts;
      if (!encodedHeader || !encodedPayload || !encodedSig) return null;

      const jwtHeader = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8'));
      if (jwtHeader?.alg !== 'HS256') return null;

      const secret = process.env.JWT_SECRET || (process.env.NODE_ENV === 'production' ? '' : 'super-secret-jwt-key');
      if (!secret) return null;

      const expectedSig = createHmac('sha256', secret)
        .update(`${encodedHeader}.${encodedPayload}`)
        .digest();
      const providedSig = Buffer.from(encodedSig, 'base64url');
      if (providedSig.length !== expectedSig.length || !timingSafeEqual(providedSig, expectedSig)) {
        return null;
      }

      const claims = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
      if (typeof claims?.exp === 'number' && claims.exp * 1000 < Date.now()) {
        return null;
      }
      const id = claims?.sub ?? claims?.userId ?? claims?.id;

      return typeof id === 'string' && id.length > 0 ? id : null;
    } catch {
      return null;
    }
  }
}
