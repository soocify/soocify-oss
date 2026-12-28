/**
 * Whether a field or setting name looks like it holds a credential. Matched
 * case-insensitively with separators removed, so MAIL_PASS, stripe_secret_key,
 * apiKey, X-Auth-Token and GEMINI_API_KEY are all caught.
 */
const SECRET_KEY = /pass|secret|token|key|credential|private|jwk|cookie|signature|otp/i;

export function isSecretLikeKey(key: string | undefined | null): boolean {
  if (!key) return false;
  return SECRET_KEY.test(String(key).replace(/[^a-z0-9]/gi, ''));
}
