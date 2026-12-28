//! Wire-compatible AES-256-GCM synthetic-IV token encryption at rest.
//!
//! Matches NestJS `token-cipher.ts` byte-for-byte:
//! - Cipher: AES-256-GCM with 16-byte nonce (`AesGcm<Aes256, U16>`)
//! - Wire format: `{base64(iv)}:{base64(authTag)}:{base64(ciphertext)}`
//! - Synthetic IV: `HMAC-SHA256(SHA256("soocify-social-token-siv:" || enc_key), plaintext)[..16]`
//! - Legacy plaintext rows pass through untouched on decrypt; already-encrypted values are
//!   never double-wrapped on encrypt.

use std::sync::atomic::{AtomicBool, Ordering};

use aes_gcm::{
    aead::{generic_array::typenum::U16, Aead, KeyInit},
    aes::Aes256,
    AesGcm, Key, Nonce,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use hmac::{Hmac, Mac};
use serde_json::Value;
use sha2::{Digest, Sha256};

type Aes256Gcm16 = AesGcm<Aes256, U16>;
type HmacSha256 = Hmac<Sha256>;

const IV_LEN: usize = 16;
const TAG_LEN: usize = 16;
const METADATA_SECRET_KEYS: &[&str] = &["userAccessToken", "appPassword"];

static WARNED_MISSING_KEY: AtomicBool = AtomicBool::new(false);

struct CipherKeys {
    enc: [u8; 32],
    mac: [u8; 32],
}

fn derive_keys(raw_hex: &str) -> Option<CipherKeys> {
    let trimmed = raw_hex.trim();
    if trimmed.len() != 64 || !trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let bytes = hex::decode(trimmed).ok()?;
    let enc: [u8; 32] = bytes.try_into().ok()?;

    let mut hasher = Sha256::new();
    hasher.update(b"soocify-social-token-siv:");
    hasher.update(enc);
    let mac: [u8; 32] = hasher.finalize().into();

    Some(CipherKeys { enc, mac })
}

fn env_keys() -> Option<CipherKeys> {
    let raw = std::env::var("ENCRYPTION_KEY").unwrap_or_default();
    let derived = derive_keys(&raw);
    if derived.is_none() && !WARNED_MISSING_KEY.swap(true, Ordering::Relaxed) {
        tracing::warn!(
            "ENCRYPTION_KEY is missing or not 64 hex characters; social account tokens are stored in plaintext."
        );
    }
    derived
}

fn is_valid_b64_segment(s: &str) -> bool {
    !s.is_empty()
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/' || b == b'=')
}

/// Returns `true` if `value` matches the `{b64(16B iv)}:{b64(16B tag)}:{b64(data)}` wire shape.
pub fn looks_encrypted(value: &str) -> bool {
    let mut parts = value.split(':');
    let (Some(iv_s), Some(tag_s), Some(data_s), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return false;
    };
    if !is_valid_b64_segment(iv_s) || !is_valid_b64_segment(tag_s) || !is_valid_b64_segment(data_s)
    {
        return false;
    }
    matches!(B64.decode(iv_s), Ok(v) if v.len() == IV_LEN)
        && matches!(B64.decode(tag_s), Ok(v) if v.len() == TAG_LEN)
}

fn decrypt_inner(keys: &CipherKeys, value: &str) -> Option<String> {
    let mut parts = value.split(':');
    let (Some(iv_s), Some(tag_s), Some(data_s), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return None;
    };

    let iv = B64.decode(iv_s).ok()?;
    let tag = B64.decode(tag_s).ok()?;
    let data = B64.decode(data_s).ok()?;
    if iv.len() != IV_LEN || tag.len() != TAG_LEN {
        return None;
    }

    let mut combined = Vec::with_capacity(data.len() + tag.len());
    combined.extend_from_slice(&data);
    combined.extend_from_slice(&tag);

    let key = Key::<Aes256Gcm16>::from_slice(&keys.enc);
    let cipher = Aes256Gcm16::new(key);
    let nonce = Nonce::<U16>::from_slice(&iv);
    let plain = cipher.decrypt(nonce, combined.as_slice()).ok()?;
    String::from_utf8(plain).ok()
}

fn encrypt_inner(keys: &CipherKeys, plain: &str) -> Option<String> {
    if plain.is_empty() {
        return Some(String::new());
    }
    if looks_encrypted(plain) && decrypt_inner(keys, plain).is_some() {
        return Some(plain.to_string());
    }

    let mut mac = <HmacSha256 as Mac>::new_from_slice(&keys.mac).ok()?;
    mac.update(plain.as_bytes());
    let digest = mac.finalize().into_bytes();
    let iv = &digest[..IV_LEN];

    let key = Key::<Aes256Gcm16>::from_slice(&keys.enc);
    let cipher = Aes256Gcm16::new(key);
    let nonce = Nonce::<U16>::from_slice(iv);
    let sealed = cipher.encrypt(nonce, plain.as_bytes()).ok()?;
    if sealed.len() < TAG_LEN {
        return None;
    }

    let split_at = sealed.len() - TAG_LEN;
    let data = &sealed[..split_at];
    let tag = &sealed[split_at..];

    Some(format!(
        "{}:{}:{}",
        B64.encode(iv),
        B64.encode(tag),
        B64.encode(data)
    ))
}

/// Encrypts a plaintext token with an explicit 64-hex-char key.
pub fn encrypt_token_with_key(key_hex: &str, plain: &str) -> String {
    if plain.is_empty() {
        return String::new();
    }
    match derive_keys(key_hex).and_then(|k| encrypt_inner(&k, plain)) {
        Some(ct) => ct,
        None => plain.to_string(),
    }
}

/// Decrypts a stored token with an explicit 64-hex-char key (legacy plaintext passes through).
pub fn decrypt_token_with_key(key_hex: &str, stored: &str) -> String {
    if stored.is_empty() || !looks_encrypted(stored) {
        return stored.to_string();
    }
    match derive_keys(key_hex).and_then(|k| decrypt_inner(&k, stored)) {
        Some(pt) => pt,
        None => stored.to_string(),
    }
}

/// Encrypts a token using `ENCRYPTION_KEY` from the process environment.
pub fn encrypt_token(plain: &str) -> String {
    if plain.is_empty() {
        return String::new();
    }
    match env_keys().and_then(|k| encrypt_inner(&k, plain)) {
        Some(ct) => ct,
        None => plain.to_string(),
    }
}

/// Decrypts a token using `ENCRYPTION_KEY` from the process environment.
pub fn decrypt_token(stored: &str) -> String {
    if stored.is_empty() || !looks_encrypted(stored) {
        return stored.to_string();
    }
    match env_keys().and_then(|k| decrypt_inner(&k, stored)) {
        Some(pt) => pt,
        None => stored.to_string(),
    }
}

/// Encrypts sensitive secret keys inside `social_accounts.metadata` while leaving non-secret keys readable.
pub fn encrypt_metadata_secrets(value: &Value) -> Value {
    let Some(keys) = env_keys() else {
        return value.clone();
    };
    transform_metadata_secrets(value, &keys, true)
}

/// Decrypts sensitive secret keys inside `social_accounts.metadata`.
pub fn decrypt_metadata_secrets(value: &Value) -> Value {
    let Some(keys) = env_keys() else {
        return value.clone();
    };
    transform_metadata_secrets(value, &keys, false)
}

fn transform_metadata_secrets(value: &Value, keys: &CipherKeys, encrypt: bool) -> Value {
    let Some(obj) = value.as_object() else {
        return value.clone();
    };
    let mut out = obj.clone();
    for key in METADATA_SECRET_KEYS {
        if let Some(Value::String(s)) = out.get(*key) {
            let next = if encrypt {
                encrypt_inner(keys, s).unwrap_or_else(|| s.clone())
            } else if looks_encrypted(s) {
                decrypt_inner(keys, s).unwrap_or_else(|| s.clone())
            } else {
                s.clone()
            };
            out.insert((*key).to_string(), Value::String(next));
        }
    }

    if let Some(Value::Object(oauth_obj)) = out.get("oauth") {
        let mut oauth_copy = oauth_obj.clone();
        if let Some(jwk_val) = oauth_copy.get("dpopPrivateJwk") {
            if encrypt {
                if jwk_val.is_object() {
                    if let Ok(serialized) = serde_json::to_string(jwk_val) {
                        if let Some(ct) = encrypt_inner(keys, &serialized) {
                            oauth_copy.insert("dpopPrivateJwk".to_string(), Value::String(ct));
                        }
                    }
                }
            } else if let Value::String(s) = jwk_val {
                if looks_encrypted(s) {
                    if let Some(pt) = decrypt_inner(keys, s) {
                        if let Ok(parsed) = serde_json::from_str::<Value>(&pt) {
                            oauth_copy.insert("dpopPrivateJwk".to_string(), parsed);
                        }
                    }
                }
            }
        }
        out.insert("oauth".to_string(), Value::Object(oauth_copy));
    }

    Value::Object(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const TEST_KEY: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    #[test]
    fn roundtrips_and_is_deterministic_siv() {
        let pt = "oauth2-access-token-secret-12345";
        let ct1 = encrypt_token_with_key(TEST_KEY, pt);
        let ct2 = encrypt_token_with_key(TEST_KEY, pt);
        assert_eq!(
            ct1, ct2,
            "synthetic IV must produce deterministic ciphertext"
        );
        assert!(looks_encrypted(&ct1));
        assert_ne!(ct1, pt);
        assert_eq!(decrypt_token_with_key(TEST_KEY, &ct1), pt);
    }

    #[test]
    fn never_double_encrypts_and_passes_through_plaintext() {
        let pt = "legacy-plain-token";
        assert!(!looks_encrypted(pt));
        assert_eq!(decrypt_token_with_key(TEST_KEY, pt), pt);

        let ct = encrypt_token_with_key(TEST_KEY, pt);
        let ct_again = encrypt_token_with_key(TEST_KEY, &ct);
        assert_eq!(ct, ct_again);
    }

    #[test]
    fn transforms_metadata_secrets_without_touching_public_fields() {
        let keys = derive_keys(TEST_KEY).expect("valid key");
        let raw = json!({
            "facebookPageId": "123456",
            "userAccessToken": "meta-user-secret",
            "appPassword": "bsky-app-password",
            "oauth": { "dpopPrivateJwk": { "kty": "EC", "d": "secret-d" } }
        });

        let enc = transform_metadata_secrets(&raw, &keys, true);
        assert_eq!(enc["facebookPageId"], "123456");
        assert!(looks_encrypted(
            enc["userAccessToken"].as_str().expect("str")
        ));
        assert!(looks_encrypted(enc["appPassword"].as_str().expect("str")));
        assert!(looks_encrypted(
            enc["oauth"]["dpopPrivateJwk"].as_str().expect("str")
        ));

        let dec = transform_metadata_secrets(&enc, &keys, false);
        assert_eq!(dec, raw);
    }
}
