import { createHash } from 'crypto';

/**
 * Sessions are stored by a SHA-256 digest of their tokens, never the tokens
 * themselves, so a copy of `user_sessions` cannot be replayed as bearer tokens.
 * SHA-256 rather than bcrypt: the token is a signed JWT with plenty of entropy and
 * has to be looked up directly on every request.
 */
export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * What to match a presented token against: its digest, plus the raw value for rows
 * written before tokens were hashed (upgraded to the digest on first use).
 */
export function sessionTokenCandidates(token: string): string[] {
  return [hashSessionToken(token), token];
}
