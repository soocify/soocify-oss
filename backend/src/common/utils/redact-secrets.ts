/**
 * Strip credentials from anything about to leave the server: HTTP responses,
 * MCP tool results, realtime events.
 *
 * Two kinds of field:
 * - Always secret, wherever they appear: password hashes, 2FA secrets, reset
 *   tokens, API key hashes, private keys.
 * - Secret on a connected account: `accessToken` and `refreshToken` are the
 *   platform credentials there, but the very same names carry the user's own
 *   session in a login response, which must keep them. So they are removed
 *   only from objects shaped like a social account or ad connection (which
 *   have a `platform` field), along with any token-like key in their metadata.
 */

const ALWAYS_SECRET = new Set([
  'password',
  'passwordHash',
  'password_hash',
  'appPassword',
  'app_password',
  'dpopPrivateJwk',
  'stripeSecretKey',
  'apiSecret',
  'privateKey',
  'clientSecret',
  'client_secret',
  'twoFactorSecret',
  'two_factor_secret',
  'twoFactorRecoveryCodes',
  'two_factor_recovery_codes',
  'verificationToken',
  'verification_token',
  'resetToken',
  'reset_token',
  'keyHash',
  'key_hash',
  'tokenSecret',
  'token_secret',
  'tempAccessToken',
  'loadedAccessToken',
  'stripeCustomerId',
]);

const ACCOUNT_SECRET = new Set(['accessToken', 'refreshToken', 'access_token', 'refresh_token', 'idToken', 'id_token']);

/** In a connected account's metadata: anything that looks like a credential. */
const METADATA_SECRET = /token|secret|password|jwk|private|cookie|session|credential/i;

/** A social account or ad connection: the objects that hold platform credentials. */
function isConnection(value: Record<string, unknown>): boolean {
  return 'platform' in value && ('accessToken' in value || 'refreshToken' in value || 'access_token' in value);
}

export function isAlwaysSecretKey(key: string): boolean {
  return ALWAYS_SECRET.has(key);
}

/** Whether `key` on `owner` must not be sent. */
export function isSecretKey(key: string, owner: Record<string, unknown>): boolean {
  if (ALWAYS_SECRET.has(key)) return true;
  return ACCOUNT_SECRET.has(key) && isConnection(owner);
}

function cleanMetadata(metadata: unknown, seen: WeakSet<object>): unknown {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return redactSecrets(metadata, seen);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(metadata as Record<string, unknown>)) {
    if (METADATA_SECRET.test(key)) continue;
    out[key] = redactSecrets(value, seen);
  }
  return out;
}

/**
 * A copy of `value` with credentials removed. Dates and other non-plain values
 * are returned as they are; cycles are cut rather than followed.
 */
export function redactSecrets<T>(value: T, seen: WeakSet<object> = new WeakSet()): T {
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (value instanceof Date || Buffer.isBuffer(value)) return value;
  if (seen.has(value as object)) return undefined as T;
  seen.add(value as object);

  if (Array.isArray(value)) {
    const items = value.map((item) => redactSecrets(item, seen));
    seen.delete(value as object);
    return items as T;
  }

  const source = value as Record<string, unknown>;
  // Something exotic with no own fields (a class wrapping a value): leave it alone.
  if (Object.keys(source).length === 0 && source.constructor && source.constructor !== Object) {
    seen.delete(value as object);
    return value;
  }
  const connection = isConnection(source);
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(source)) {
    if (ALWAYS_SECRET.has(key)) continue;
    if (connection && ACCOUNT_SECRET.has(key)) continue;
    out[key] = connection && key === 'metadata' ? cleanMetadata(source[key], seen) : redactSecrets(source[key], seen);
  }
  seen.delete(value as object);
  return out as T;
}
