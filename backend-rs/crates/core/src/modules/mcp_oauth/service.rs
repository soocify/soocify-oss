use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use chrono::{Duration, Utc};
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use uuid::Uuid;

use crate::{
    auth::random_hex,
    config::AppConfig,
    error::{AppError, AppResult},
};

use super::{
    dto::{
        ApproveAuthorizeDto, ApproveAuthorizeResponse, AuthorizationServerMetadata,
        AuthorizeInfoView, ProtectedResourceMetadata, RegisterClientDto, RegisteredClientResponse,
        TokenRequestDto, TokenResponse,
    },
    model::{OAuthError, RegisteredClientInfo, SignedClientPayload, SignedCodePayload},
    repo,
};

type HmacSha256 = Hmac<Sha256>;

pub const OAUTH_SCOPES: &[&str] = &["*"];
const CODE_TTL_SECONDS: i64 = 300;

const SCOPE_SUMMARY: &[&str] = &[
    "Full access to this workspace through Soocify's AI tools",
    "Read your connected accounts, posts, analytics, competitors and ad results",
    "Write drafts, plan the calendar, manage queues and schedule posts to go out",
    "Generate captions, images and videos, spending your AI credits",
    "Build, launch and change budgets of ads, within your ad spend limits",
    "Upload images, videos and slides to your media library, using your storage",
];

// ---------------------------------------------------------------------------
// Discovery metadata (RFC 9728 & RFC 8414)
// ---------------------------------------------------------------------------

pub fn issuer(config: &AppConfig) -> String {
    config.api_url.trim_end_matches('/').to_string()
}

pub fn api_base(config: &AppConfig) -> String {
    let prefix = config.api_prefix.trim_matches('/');
    format!("{}/{prefix}", issuer(config))
}

pub fn protected_resource_metadata(config: &AppConfig) -> ProtectedResourceMetadata {
    ProtectedResourceMetadata {
        resource: format!("{}/mcp", api_base(config)),
        authorization_servers: vec![issuer(config)],
        scopes_supported: OAUTH_SCOPES.iter().map(|s| (*s).to_string()).collect(),
        bearer_methods_supported: vec!["header".to_string()],
        resource_name: "Soocify".to_string(),
    }
}

pub fn authorization_server_metadata(config: &AppConfig) -> AuthorizationServerMetadata {
    let frontend = config.frontend_url.trim_end_matches('/');
    let base = api_base(config);
    AuthorizationServerMetadata {
        issuer: issuer(config),
        authorization_endpoint: format!("{frontend}/oauth/authorize"),
        token_endpoint: format!("{base}/oauth/token"),
        registration_endpoint: format!("{base}/oauth/register"),
        response_types_supported: vec!["code".to_string()],
        grant_types_supported: vec!["authorization_code".to_string()],
        code_challenge_methods_supported: vec!["S256".to_string()],
        token_endpoint_auth_methods_supported: vec!["none".to_string()],
        scopes_supported: OAUTH_SCOPES.iter().map(|s| (*s).to_string()).collect(),
    }
}

// ---------------------------------------------------------------------------
// PKCE S256 & URI helpers
// ---------------------------------------------------------------------------

/// Computes `BASE64URL-ENCODE(SHA256(ASCII(verifier)))` per RFC 7636 §4.2.
pub fn compute_pkce_s256(verifier: &str) -> String {
    let digest = Sha256::digest(verifier.as_bytes());
    URL_SAFE_NO_PAD.encode(digest)
}

/// Verifies a PKCE S256 `code_verifier` against `expected_challenge` in constant time.
pub fn verify_pkce_s256(verifier: &str, expected_challenge: &str) -> bool {
    if verifier.is_empty() || expected_challenge.is_empty() {
        return false;
    }
    let computed = compute_pkce_s256(verifier);
    constant_time_eq(computed.as_bytes(), expected_challenge.as_bytes())
}

pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn is_acceptable_redirect_uri(uri: &str) -> bool {
    let trimmed = uri.trim();
    if trimmed.is_empty() || trimmed.contains('#') {
        return false;
    }
    if let Some(rest) = trimmed.strip_prefix("https://") {
        let host = extract_host(rest);
        return !host.is_empty();
    }
    if let Some(rest) = trimmed.strip_prefix("http://") {
        let host = extract_host_without_port(rest);
        return matches!(host, "localhost" | "127.0.0.1" | "[::1]");
    }
    false
}

fn extract_host(after_scheme: &str) -> &str {
    after_scheme
        .split(['/', '?', '#'])
        .next()
        .unwrap_or("")
        .trim()
}

fn extract_host_without_port(after_scheme: &str) -> &str {
    let authority = extract_host(after_scheme);
    if authority.starts_with('[') {
        if let Some(end) = authority.find(']') {
            return &authority[..=end];
        }
        return authority;
    }
    authority.split(':').next().unwrap_or("")
}

// ---------------------------------------------------------------------------
// Dynamic Client Registration (RFC 7591)
// ---------------------------------------------------------------------------

pub async fn register_client(
    db: &PgPool,
    config: &AppConfig,
    body: RegisterClientDto,
) -> Result<RegisteredClientResponse, OAuthError> {
    let redirect_uris = body.redirect_uris.unwrap_or_default();
    if redirect_uris.is_empty() || redirect_uris.len() > 10 {
        return Err(OAuthError::new(
            "invalid_redirect_uri",
            "redirect_uris must list 1 to 10 URIs.",
        ));
    }

    for uri in &redirect_uris {
        if !is_acceptable_redirect_uri(uri) {
            return Err(OAuthError::new(
                "invalid_redirect_uri",
                format!("Redirect URIs must be https, or http on localhost: {uri}"),
            ));
        }
    }

    let name: String = body
        .client_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("AI assistant")
        .chars()
        .take(80)
        .collect();

    let payload = SignedClientPayload {
        k: "client".to_string(),
        n: name.clone(),
        r: redirect_uris.clone(),
    };
    let client_id =
        sign_token(&config.jwt_secret, &payload).map_err(|e| OAuthError::new("server_error", e))?;

    let _ = repo::insert_client(db, &client_id, &name, &redirect_uris).await;

    Ok(RegisteredClientResponse {
        client_id,
        client_id_issued_at: Utc::now().timestamp(),
        client_name: name,
        redirect_uris,
        grant_types: vec!["authorization_code".to_string()],
        response_types: vec!["code".to_string()],
        token_endpoint_auth_method: "none".to_string(),
    })
}

// ---------------------------------------------------------------------------
// Consent Screen & Authorization Code Approval
// ---------------------------------------------------------------------------

pub async fn describe_request(
    db: &PgPool,
    config: &AppConfig,
    organization_id: Uuid,
    client_id: &str,
    redirect_uri: &str,
) -> AppResult<AuthorizeInfoView> {
    let client = validate_client_and_redirect(db, config, client_id, redirect_uri).await?;
    let org_name = repo::find_organization_name(db, organization_id)
        .await?
        .unwrap_or_else(|| "your workspace".to_string());

    let after_scheme = redirect_uri
        .split_once("://")
        .map(|(_, rest)| rest)
        .unwrap_or(redirect_uri);
    let redirect_host = extract_host(after_scheme).to_string();

    Ok(AuthorizeInfoView {
        client_name: client.name,
        redirect_host,
        redirect_uri: redirect_uri.to_string(),
        organization_name: org_name,
        permissions: SCOPE_SUMMARY.iter().map(|s| (*s).to_string()).collect(),
    })
}

pub async fn approve_request(
    db: &PgPool,
    config: &AppConfig,
    organization_id: Uuid,
    user_id: Uuid,
    input: ApproveAuthorizeDto,
) -> AppResult<ApproveAuthorizeResponse> {
    validate_client_and_redirect(db, config, &input.client_id, &input.redirect_uri).await?;

    let method = input
        .code_challenge_method
        .as_deref()
        .unwrap_or("S256")
        .trim();
    if method != "S256" || input.code_challenge.trim().is_empty() {
        return Err(AppError::bad_request(
            "A PKCE code_challenge with method S256 is required.",
        ));
    }

    let now = Utc::now();
    let expires_at = now + Duration::seconds(CODE_TTL_SECONDS);
    let nonce = random_hex(12);

    let payload = SignedCodePayload {
        k: "code".to_string(),
        c: digest_b64url(&input.client_id),
        ru: input.redirect_uri.clone(),
        cc: input.code_challenge.trim().to_string(),
        o: organization_id,
        u: user_id,
        j: nonce.clone(),
        exp: expires_at.timestamp(),
    };
    let code = sign_token(&config.jwt_secret, &payload)
        .map_err(|e| AppError::Internal(anyhow::anyhow!(e)))?;
    let code_hash = sha256_hex(&code);
    let scopes: Vec<String> = OAUTH_SCOPES.iter().map(|s| (*s).to_string()).collect();

    repo::insert_auth_code(
        db,
        &code_hash,
        &nonce,
        &input.client_id,
        organization_id,
        user_id,
        &input.redirect_uri,
        input.code_challenge.trim(),
        &scopes,
        expires_at,
    )
    .await?;

    let redirect_url = build_callback_url(
        &input.redirect_uri,
        &code,
        input.state.as_deref(),
        &issuer(config),
    );

    Ok(ApproveAuthorizeResponse { redirect_url })
}

// ---------------------------------------------------------------------------
// Token Exchange (RFC 6749 §4.1.3 + PKCE S256)
// ---------------------------------------------------------------------------

pub async fn exchange_token(
    db: &PgPool,
    config: &AppConfig,
    body: TokenRequestDto,
) -> Result<(TokenResponse, Uuid), OAuthError> {
    if body.grant_type.as_deref() != Some("authorization_code") {
        return Err(OAuthError::new(
            "unsupported_grant_type",
            "Only authorization_code is supported.",
        ));
    }

    let raw_code = body.code.as_deref().unwrap_or("").trim();
    let payload: SignedCodePayload = verify_token(&config.jwt_secret, raw_code)
        .filter(|p: &SignedCodePayload| p.k == "code" && p.exp >= Utc::now().timestamp())
        .ok_or_else(|| OAuthError::new("invalid_grant", "The code is invalid or has expired."))?;

    let client_id = body.client_id.as_deref().unwrap_or("");
    if client_id.is_empty() || digest_b64url(client_id) != payload.c {
        return Err(OAuthError::new(
            "invalid_grant",
            "The code was issued to a different client.",
        ));
    }

    if body.redirect_uri.as_deref().unwrap_or("") != payload.ru {
        return Err(OAuthError::new(
            "invalid_grant",
            "redirect_uri does not match the authorization request.",
        ));
    }

    let verifier = body.code_verifier.as_deref().unwrap_or("");
    if !verify_pkce_s256(verifier, &payload.cc) {
        return Err(OAuthError::new(
            "invalid_grant",
            "PKCE verification failed.",
        ));
    }

    // Enforce single-use in DB (if code row exists, atomically consume it).
    let exists_in_db = repo::has_code_nonce(db, &payload.j)
        .await
        .map_err(|_| OAuthError::new("server_error", "Database error verifying code."))?;
    if exists_in_db {
        let consumed = repo::consume_auth_code_by_nonce(db, &payload.j)
            .await
            .map_err(|_| OAuthError::new("server_error", "Database error consuming code."))?;
        if consumed.is_none() {
            return Err(OAuthError::new(
                "invalid_grant",
                "This code has already been used or has expired.",
            ));
        }
    }

    let client = read_client(db, config, client_id).await?;
    let today = Utc::now().format("%Y-%m-%d").to_string();
    let key_name: String = format!("{} (connected {today})", client.name)
        .chars()
        .take(120)
        .collect();
    let plaintext = format!("sk_live_{}", random_hex(24));
    let key_prefix: String = plaintext.chars().take(16).collect();
    let key_hash = sha256_hex(&plaintext);
    let scopes: Vec<String> = OAUTH_SCOPES.iter().map(|s| (*s).to_string()).collect();

    repo::mint_oauth_api_key(
        db,
        payload.o,
        payload.u,
        client_id,
        &client.name,
        &key_name,
        &key_prefix,
        &key_hash,
        &scopes,
    )
    .await
    .map_err(|_| OAuthError::new("server_error", "Failed to issue access token."))?;

    Ok((
        TokenResponse {
            access_token: plaintext,
            token_type: "Bearer".to_string(),
            scope: OAUTH_SCOPES.join(" "),
        },
        payload.o,
    ))
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

async fn validate_client_and_redirect(
    db: &PgPool,
    config: &AppConfig,
    client_id: &str,
    redirect_uri: &str,
) -> AppResult<RegisteredClientInfo> {
    let client = read_client(db, config, client_id).await.map_err(|_| {
        AppError::bad_request(
            "This connection request came from an unknown app. Start again from the app.",
        )
    })?;

    if redirect_uri.is_empty() || !client.redirect_uris.iter().any(|u| u == redirect_uri) {
        return Err(AppError::bad_request(
            "This connection request has a return address the app never registered.",
        ));
    }

    Ok(client)
}

async fn read_client(
    db: &PgPool,
    config: &AppConfig,
    client_id: &str,
) -> Result<RegisteredClientInfo, OAuthError> {
    if let Some(payload) = verify_token::<SignedClientPayload>(&config.jwt_secret, client_id) {
        if payload.k == "client" {
            return Ok(RegisteredClientInfo {
                name: payload.n,
                redirect_uris: payload.r,
            });
        }
    }

    if let Ok(Some(row)) = repo::find_client(db, client_id).await {
        return Ok(RegisteredClientInfo {
            name: row.client_name,
            redirect_uris: row.redirect_uris,
        });
    }

    Err(OAuthError::new(
        "invalid_client",
        "Unknown client. Register it again.",
    ))
}

fn derived_key(jwt_secret: &str) -> Vec<u8> {
    let mut mac =
        HmacSha256::new_from_slice(jwt_secret.as_bytes()).expect("HMAC accepts any key length");
    mac.update(b"soocify-mcp-oauth");
    mac.finalize().into_bytes().to_vec()
}

pub fn sign_token<T: serde::Serialize>(jwt_secret: &str, payload: &T) -> Result<String, String> {
    let json = serde_json::to_vec(payload).map_err(|e| format!("Serialize error: {e}"))?;
    let encoded = URL_SAFE_NO_PAD.encode(json);
    let key = derived_key(jwt_secret);
    let mut mac = HmacSha256::new_from_slice(&key).expect("HMAC accepts any key length");
    mac.update(encoded.as_bytes());
    let sig = URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());
    Ok(format!("{encoded}.{sig}"))
}

pub fn verify_token<T: serde::de::DeserializeOwned>(jwt_secret: &str, token: &str) -> Option<T> {
    let (encoded, sig) = token.split_once('.')?;
    if encoded.is_empty() || sig.is_empty() {
        return None;
    }
    let key = derived_key(jwt_secret);
    let mut mac = HmacSha256::new_from_slice(&key).expect("HMAC accepts any key length");
    mac.update(encoded.as_bytes());
    let expected = URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());
    if !constant_time_eq(sig.as_bytes(), expected.as_bytes()) {
        return None;
    }
    let raw = URL_SAFE_NO_PAD.decode(encoded).ok()?;
    serde_json::from_slice(&raw).ok()
}

fn digest_b64url(value: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(value.as_bytes()))
}

fn sha256_hex(value: &str) -> String {
    hex::encode(Sha256::digest(value.as_bytes()))
}

fn build_callback_url(redirect_uri: &str, code: &str, state: Option<&str>, issuer: &str) -> String {
    let sep = if redirect_uri.contains('?') { "&" } else { "?" };
    let mut out = format!("{redirect_uri}{sep}code={}", percent_encode(code));
    if let Some(st) = state.filter(|s| !s.is_empty()) {
        out.push_str("&state=");
        out.push_str(&percent_encode(st));
    }
    out.push_str("&iss=");
    out.push_str(&percent_encode(issuer));
    out
}

fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{
        compute_pkce_s256, is_acceptable_redirect_uri, sign_token, verify_pkce_s256, verify_token,
    };
    use crate::modules::mcp_oauth::model::SignedClientPayload;

    #[test]
    fn verifies_rfc7636_pkce_s256_vector() {
        // RFC 7636 Appendix B test vector
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        let expected_challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

        assert_eq!(compute_pkce_s256(verifier), expected_challenge);
        assert!(verify_pkce_s256(verifier, expected_challenge));
        assert!(!verify_pkce_s256("wrong-verifier", expected_challenge));
        assert!(!verify_pkce_s256("", expected_challenge));
        assert!(!verify_pkce_s256(verifier, ""));
    }

    #[test]
    fn validates_redirect_uris() {
        assert!(is_acceptable_redirect_uri(
            "https://claude.ai/api/mcp/auth_callback"
        ));
        assert!(is_acceptable_redirect_uri("http://localhost:8080/callback"));
        assert!(is_acceptable_redirect_uri("http://127.0.0.1:9000/cb"));
        assert!(is_acceptable_redirect_uri("http://[::1]:3000/cb"));
        assert!(!is_acceptable_redirect_uri("http://example.com/callback"));
        assert!(!is_acceptable_redirect_uri(
            "https://example.com/callback#frag"
        ));
        assert!(!is_acceptable_redirect_uri("javascript:alert(1)"));
    }

    #[test]
    fn signs_and_verifies_client_tokens() {
        let secret = "test-jwt-secret";
        let payload = SignedClientPayload {
            k: "client".to_string(),
            n: "Claude".to_string(),
            r: vec!["https://claude.ai/callback".to_string()],
        };
        let token = sign_token(secret, &payload).expect("signing succeeds");
        let parsed: SignedClientPayload =
            verify_token(secret, &token).expect("verification succeeds");
        assert_eq!(parsed.n, "Claude");
        assert_eq!(parsed.r, vec!["https://claude.ai/callback".to_string()]);

        // Tampering fails verification
        let tampered = format!("{token}x");
        assert!(verify_token::<SignedClientPayload>(secret, &tampered).is_none());
        assert!(verify_token::<SignedClientPayload>("wrong-secret", &token).is_none());
    }
}
