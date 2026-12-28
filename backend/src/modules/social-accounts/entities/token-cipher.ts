import { createCipheriv, createDecipheriv, createHash, createHmac } from 'crypto';
import { ValueTransformer } from 'typeorm';

/**
 * Encryption at rest for social-account credentials.
 *
 * Same cipher and wire format as EncryptionService (AES-256-GCM, ENCRYPTION_KEY,
 * "iv:authTag:data" all base64), usable where Nest DI is not available: in a TypeORM
 * column transformer.
 *
 * Two properties matter here:
 *
 *  - Legacy rows are plaintext. A value that is not in the iv:tag:data shape, or that
 *    does not authenticate under the key, is returned as it is, so existing rows keep
 *    working before (and while) scripts/encrypt-social-tokens.ts rewrites them.
 *
 *  - The IV is synthetic (HMAC of the plaintext under a key derived from
 *    ENCRYPTION_KEY), so one plaintext always encrypts to the same ciphertext. TypeORM
 *    decides whether a column changed by comparing transformed values; with a random IV
 *    every save() would rewrite the token columns and could clobber a refresh token
 *    another worker had just rotated. Equal ciphertexts reveal only that two stored
 *    tokens are equal, and a GCM nonce is never reused across different plaintexts.
 *
 * Without ENCRYPTION_KEY (or with a malformed one) values are stored as plaintext and a
 * warning is logged once, rather than taking the API down.
 */

const IV_LENGTH = 16;
const TAG_LENGTH = 16;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;

let cachedRaw: string | undefined;
let cachedKeys: { enc: Buffer; mac: Buffer } | null = null;
let warned = false;

function keys(): { enc: Buffer; mac: Buffer } | null {
  const raw = (process.env.ENCRYPTION_KEY || '').trim();
  if (raw === cachedRaw) return cachedKeys;
  cachedRaw = raw;
  if (!/^[0-9a-f]{64}$/i.test(raw)) {
    cachedKeys = null;
    if (!warned) {
      warned = true;
      // eslint-disable-next-line no-console
      console.warn(
        '[TokenCipher] ENCRYPTION_KEY is missing or not 64 hex characters: social account tokens are being ' +
          'stored in PLAINTEXT. Set ENCRYPTION_KEY (node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))").',
      );
    }
    return null;
  }
  const enc = Buffer.from(raw, 'hex');
  const mac = createHash('sha256').update('soocify-social-token-siv:').update(enc).digest();
  cachedKeys = { enc, mac };
  return cachedKeys;
}

/** Whether a stored value has the iv:tag:data shape (not proof it decrypts). */
export function looksEncrypted(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const parts = value.split(':');
  if (parts.length !== 3 || !parts.every((p) => p.length > 0 && B64.test(p))) return false;
  return (
    Buffer.from(parts[0], 'base64').length === IV_LENGTH && Buffer.from(parts[1], 'base64').length === TAG_LENGTH
  );
}

export function encryptToken(plain: string | null | undefined): string | null | undefined {
  if (plain === null || plain === undefined || plain === '') return plain;
  if (typeof plain !== 'string') return plain;
  const k = keys();
  if (!k) return plain;
  // Already ours: never wrap twice.
  if (looksEncrypted(plain) && decryptWith(k, plain) !== undefined) return plain;
  const iv = createHmac('sha256', k.mac).update(plain, 'utf8').digest().subarray(0, IV_LENGTH);
  const cipher = createCipheriv('aes-256-gcm', k.enc, iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return `${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${data.toString('base64')}`;
}

function decryptWith(k: { enc: Buffer }, value: string): string | undefined {
  try {
    const [iv, tag, data] = value.split(':');
    const decipher = createDecipheriv('aes-256-gcm', k.enc, Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    return undefined;
  }
}

export function decryptToken(stored: string | null | undefined): string | null | undefined {
  if (stored === null || stored === undefined || stored === '') return stored;
  if (!looksEncrypted(stored)) return stored; // legacy plaintext
  const k = keys();
  if (!k) {
    // eslint-disable-next-line no-console
    console.error('[TokenCipher] Found an encrypted social account token but ENCRYPTION_KEY is not set.');
    return stored;
  }
  const plain = decryptWith(k, stored);
  return plain === undefined ? stored : plain;
}

/** Column transformer for token columns. */
export const tokenTransformer: ValueTransformer = {
  to: (value: string | null | undefined) => encryptToken(value),
  from: (value: string | null | undefined) => decryptToken(value),
};

/** Secrets that live inside social_accounts.metadata. */
const METADATA_SECRET_KEYS = ['userAccessToken', 'appPassword'] as const;

/**
 * jsonb transformer for metadata: encrypts the secret keys only, so every other key
 * stays readable to SQL (metadata->>'facebookPageId' and the like). The Bluesky DPoP
 * private key (metadata.oauth.dpopPrivateJwk, an object) is stored as an encrypted
 * JSON string.
 */
export const metadataTransformer: ValueTransformer = {
  to: (value: any) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    // Leave raw SQL expressions (FindOperator / () => string) alone.
    if (typeof value === 'function' || value.constructor?.name === 'FindOperator') return value;
    const out: Record<string, any> = { ...value };
    for (const key of METADATA_SECRET_KEYS) {
      if (typeof out[key] === 'string' && out[key]) out[key] = encryptToken(out[key]);
    }
    const jwk = out.oauth?.dpopPrivateJwk;
    if (jwk && typeof jwk === 'object' && keys()) {
      out.oauth = { ...out.oauth, dpopPrivateJwk: encryptToken(JSON.stringify(jwk)) };
    }
    return out;
  },
  from: (value: any) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    const out: Record<string, any> = { ...value };
    for (const key of METADATA_SECRET_KEYS) {
      if (typeof out[key] === 'string') out[key] = decryptToken(out[key]);
    }
    const jwk = out.oauth?.dpopPrivateJwk;
    if (typeof jwk === 'string' && looksEncrypted(jwk)) {
      const plain = decryptToken(jwk);
      try {
        out.oauth = { ...out.oauth, dpopPrivateJwk: JSON.parse(plain as string) };
      } catch {
        // Could not decrypt (wrong key): leave it as stored.
      }
    }
    return out;
  },
};

/** Test hook: forget the cached key so a changed ENCRYPTION_KEY is picked up. */
export function resetTokenCipherForTests(): void {
  cachedRaw = undefined;
  cachedKeys = null;
  warned = false;
}
