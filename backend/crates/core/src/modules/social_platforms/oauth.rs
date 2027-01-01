use axum::{
    extract::{Path, Query, State},
    response::Redirect,
    routing::{get, post},
    Json, Router,
};
use base64::{
    engine::general_purpose::{STANDARD as B64_STANDARD, URL_SAFE_NO_PAD as B64_URL},
    Engine as _,
};
use chrono::{DateTime, Duration, Utc};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::{
    discord::DISCORD_API_URL,
    google_business::{GOOGLE_BUSINESS_INFO_URL, GOOGLE_OAUTH_TOKEN_URL},
    mastodon::safe_instance_url,
    meta::{
        FACEBOOK_GRAPH_URL, INSTAGRAM_GRAPH_URL, INSTAGRAM_LONG_LIVED_TOKEN_URL,
        INSTAGRAM_TOKEN_URL, THREADS_GRAPH_URL, THREADS_OAUTH_URL,
    },
    tiktok::TIKTOK_API_URL,
    types::{platform_http_client, validate_public_url},
    whatsapp::WHATSAPP_GRAPH_URL,
};
use crate::{
    auth::AuthUser,
    crypto::{decrypt_token, encrypt_metadata_secrets, encrypt_token},
    error::{AppError, AppResult},
    modules::social_accounts::SocialAccountView,
    response::ApiResponse,
    state::AppState,
};

type HmacSha256 = Hmac<Sha256>;

/// Default validity window for signed OAuth `state` tokens (15 minutes).
pub const OAUTH_STATE_TTL_SECS: i64 = 15 * 60;

const STATE_SIGNING_DOMAIN: &[u8] = b"soocify-oauth-state-v1:";
const DEFAULT_BLUESKY_PDS: &str = "https://bsky.social";
const DEFAULT_MASTODON_INSTANCE: &str = "https://mastodon.social";
const DEFAULT_PINTEREST_API_URL: &str = "https://api.pinterest.com/v5";
const TWITTER_API_V2_URL: &str = "https://api.twitter.com/2";
const LINKEDIN_OAUTH_TOKEN_URL: &str = "https://www.linkedin.com/oauth/v2/accessToken";
const LINKEDIN_USERINFO_URL: &str = "https://api.linkedin.com/v2/userinfo";
const YOUTUBE_API_URL: &str = "https://www.googleapis.com/youtube/v3";
const GOOGLE_USERINFO_URL: &str = "https://www.googleapis.com/oauth2/v2/userinfo";
const GOOGLE_BUSINESS_ACCOUNTS_URL: &str = "https://mybusinessaccountmanagement.googleapis.com/v1";

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

/// Browser OAuth connect/callback routes and direct credential connect endpoints
/// for all 13 supported social platforms.
///
/// Note: `{id}` is used for the dynamic path segment to match existing
/// `/social-accounts/{id}/*` routes in `social_accounts::router()` and
/// `social_platforms::router()` so Axum's `matchit` router merges them without
/// parameter-name conflicts; handlers extract the platform slug via `Path<String>`.
pub fn oauth_router() -> Router<AppState> {
    Router::new()
        .route(
            "/social-accounts/platforms/scopes",
            get(handle_platform_scopes),
        )
        .route("/social-accounts/{id}/auth-url", get(handle_auth_url))
        .route("/social-accounts/{id}/callback", get(handle_callback))
        .route(
            "/social-accounts/bluesky/connect",
            post(handle_connect_bluesky),
        )
        .route(
            "/social-accounts/whatsapp/connect",
            post(handle_connect_whatsapp),
        )
        .route(
            "/social-accounts/instagram/via-facebook",
            get(handle_list_instagram_via_facebook).post(handle_connect_instagram_via_facebook),
        )
}

async fn handle_platform_scopes(_auth: AuthUser) -> ApiResponse<Value> {
    ApiResponse::ok(json!({
        "facebook": [
            "pages_show_list",
            "pages_read_engagement",
            "pages_manage_posts",
            "pages_manage_metadata",
            "read_insights",
            "public_profile"
        ],
        "instagram": [
            "instagram_business_basic",
            "instagram_business_content_publish",
            "instagram_business_manage_messages",
            "instagram_business_manage_comments",
            "instagram_business_manage_insights"
        ],
        "threads": [
            "threads_basic",
            "threads_content_publish",
            "threads_manage_replies",
            "threads_manage_insights"
        ],
        "twitter": [
            "tweet.read",
            "tweet.write",
            "users.read",
            "media.write",
            "offline.access"
        ],
        "linkedin": [
            "openid",
            "profile",
            "email",
            "w_member_social"
        ],
        "tiktok": [
            "user.info.basic",
            "user.info.profile",
            "user.info.stats",
            "video.publish",
            "video.upload",
            "video.list"
        ],
        "youtube": [
            "https://www.googleapis.com/auth/youtube.upload",
            "https://www.googleapis.com/auth/youtube.readonly",
            "https://www.googleapis.com/auth/youtube.force-ssl"
        ],
        "pinterest": [
            "boards:read",
            "boards:write",
            "pins:read",
            "pins:write",
            "user_accounts:read"
        ],
        "mastodon": ["read", "write", "push"],
        "google_business": [
            "https://www.googleapis.com/auth/business.manage",
            "openid",
            "profile",
            "email"
        ],
        "discord": ["identify", "guilds", "bot"],
        "bluesky": [],
        "whatsapp": []
    }))
}

// ---------------------------------------------------------------------------
// DTOs & Signed OAuth State Types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthStatePayload {
    pub organization_id: Uuid,
    pub user_id: Uuid,
    pub platform: String,
    pub client_id: Option<Uuid>,
    pub redirect_uri: String,
    pub code_verifier: Option<String>,
    pub instance_url: Option<String>,
    pub nonce: String,
    pub iat: i64,
    pub exp: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthUrlQuery {
    #[serde(alias = "client_id")]
    pub client_id: Option<Uuid>,
    #[serde(alias = "instance_url")]
    pub instance_url: Option<String>,
    #[serde(alias = "redirect_uri")]
    pub redirect_uri: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthUrlResponse {
    pub url: String,
    pub state: String,
    pub platform: String,
    pub pkce_required: bool,
}

#[derive(Debug, Deserialize)]
pub struct OAuthCallbackQuery {
    pub code: Option<String>,
    pub state: Option<String>,
    pub error: Option<String>,
    pub error_description: Option<String>,
    pub guild_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectBlueskyDto {
    #[serde(alias = "identifier")]
    pub handle: String,
    #[serde(alias = "password", alias = "app_password")]
    pub app_password: String,
    #[serde(alias = "serviceUrl", alias = "pds_url", alias = "service_url")]
    pub pds_url: Option<String>,
    #[serde(alias = "client_id")]
    pub client_id: Option<Uuid>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectWhatsAppDto {
    #[serde(alias = "phone_number_id")]
    pub phone_number_id: String,
    #[serde(alias = "waba_id")]
    pub waba_id: Option<String>,
    #[serde(alias = "access_token")]
    pub access_token: String,
    #[serde(alias = "account_name")]
    pub account_name: Option<String>,
    #[serde(alias = "default_recipient")]
    pub default_recipient: Option<String>,
    #[serde(alias = "client_id")]
    pub client_id: Option<Uuid>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstagramViaFacebookEntry {
    pub page_id: String,
    pub page_name: String,
    pub instagram_id: String,
    pub username: String,
    pub name: String,
    pub profile_image_url: Option<String>,
    pub follower_count: i32,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectInstagramViaFacebookDto {
    #[serde(alias = "page_id")]
    pub page_id: String,
    #[serde(alias = "client_id")]
    pub client_id: Option<Uuid>,
}

#[derive(Debug)]
struct OAuthClientCredentials {
    client_id: String,
    client_secret: String,
}

#[derive(Debug)]
struct TokenExchangeResult {
    access_token: String,
    refresh_token: Option<String>,
    expires_at: Option<DateTime<Utc>>,
}

#[derive(Debug)]
struct ConnectedAccountData {
    account_id: String,
    account_name: String,
    access_token: String,
    refresh_token: Option<String>,
    token_expires_at: Option<DateTime<Utc>>,
    profile_image_url: Option<String>,
    follower_count: i32,
    metadata: Value,
}

// ---------------------------------------------------------------------------
// Pure Helpers (Tested)
// ---------------------------------------------------------------------------

/// Signs an [`OAuthStatePayload`] using HMAC-SHA256 into `{b64url(payload)}.{b64url(mac)}`.
pub fn sign_oauth_state(secret: &str, payload: &OAuthStatePayload) -> AppResult<String> {
    if secret.trim().is_empty() {
        return Err(AppError::Internal(anyhow::anyhow!(
            "OAuth state signing secret must not be empty"
        )));
    }

    let json_bytes = serde_json::to_vec(payload)
        .map_err(|e| AppError::Internal(anyhow::anyhow!("Failed to serialize OAuth state: {e}")))?;
    let encoded_payload = B64_URL.encode(json_bytes);

    let mut mac = <HmacSha256 as Mac>::new_from_slice(secret.as_bytes())
        .map_err(|e| AppError::Internal(anyhow::anyhow!("Failed to initialize HMAC: {e}")))?;
    mac.update(STATE_SIGNING_DOMAIN);
    mac.update(encoded_payload.as_bytes());
    let tag = mac.finalize().into_bytes();
    let encoded_sig = B64_URL.encode(tag);

    Ok(format!("{encoded_payload}.{encoded_sig}"))
}

/// Verifies a signed OAuth `state` token in constant time and enforces expiration against `now_secs`.
pub fn verify_oauth_state(
    secret: &str,
    token: &str,
    now_secs: i64,
) -> AppResult<OAuthStatePayload> {
    if secret.trim().is_empty() {
        return Err(AppError::Internal(anyhow::anyhow!(
            "OAuth state signing secret must not be empty"
        )));
    }

    let mut parts = token.trim().split('.');
    let (Some(encoded_payload), Some(encoded_sig), None) =
        (parts.next(), parts.next(), parts.next())
    else {
        return Err(AppError::unauthorized("Malformed OAuth state parameter"));
    };

    if encoded_payload.is_empty() || encoded_sig.is_empty() {
        return Err(AppError::unauthorized("Malformed OAuth state parameter"));
    }

    let provided_sig = B64_URL
        .decode(encoded_sig)
        .map_err(|_| AppError::unauthorized("Invalid OAuth state signature encoding"))?;

    let mut mac = <HmacSha256 as Mac>::new_from_slice(secret.as_bytes())
        .map_err(|e| AppError::Internal(anyhow::anyhow!("Failed to initialize HMAC: {e}")))?;
    mac.update(STATE_SIGNING_DOMAIN);
    mac.update(encoded_payload.as_bytes());
    mac.verify_slice(&provided_sig)
        .map_err(|_| AppError::unauthorized("Invalid OAuth state signature"))?;

    let payload_bytes = B64_URL
        .decode(encoded_payload)
        .map_err(|_| AppError::bad_request("Invalid OAuth state payload encoding"))?;
    let payload: OAuthStatePayload = serde_json::from_slice(&payload_bytes)
        .map_err(|_| AppError::bad_request("Malformed OAuth state payload"))?;

    if now_secs > payload.exp {
        return Err(AppError::unauthorized(
            "OAuth authorization state has expired. Please try connecting again.",
        ));
    }
    if payload.iat > now_secs + 60 {
        return Err(AppError::unauthorized(
            "OAuth authorization state timestamp is invalid.",
        ));
    }

    Ok(payload)
}

/// Computes the RFC 7636 PKCE S256 `code_challenge = BASE64URL-ENCODE(SHA256(ASCII(verifier)))`.
pub fn pkce_s256_challenge(verifier: &str) -> String {
    let digest = Sha256::digest(verifier.as_bytes());
    B64_URL.encode(digest)
}

/// Generates a cryptographically random 43-character RFC 7636 PKCE `code_verifier`.
fn generate_pkce_verifier() -> String {
    let mut bytes = [0u8; 32];
    rand::fill(&mut bytes[..]);
    B64_URL.encode(bytes)
}

fn generate_nonce() -> String {
    let mut bytes = [0u8; 16];
    rand::fill(&mut bytes[..]);
    hex::encode(bytes)
}

fn normalize_platform(raw: &str) -> String {
    let lower = raw.trim().to_ascii_lowercase();
    if lower == "x" {
        "twitter".to_string()
    } else {
        lower
    }
}

fn platform_requires_pkce(platform: &str) -> bool {
    matches!(platform, "twitter" | "tiktok")
}

fn validate_redirect_uri(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::bad_request("redirect_uri must not be empty"));
    }
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|_| AppError::bad_request(format!("Invalid redirect_uri: {trimmed}")))?;
    match parsed.scheme() {
        "https" | "http" => Ok(parsed.to_string()),
        _ => Err(AppError::bad_request(
            "redirect_uri must use http:// or https://",
        )),
    }
}

/// Constructs the OAuth 2.0 authorization URL for a supported browser-OAuth social platform.
///
/// Validates PKCE requirements for Twitter/X and TikTok, and applies SSRF validation to
/// Mastodon instance URLs via [`safe_instance_url`].
pub fn build_authorize_url(
    platform: &str,
    client_id: &str,
    redirect_uri: &str,
    state: &str,
    code_challenge: Option<&str>,
    instance_url: Option<&str>,
) -> AppResult<String> {
    let normalized = normalize_platform(platform);
    let client_id = client_id.trim();
    let state = state.trim();
    if client_id.is_empty() {
        return Err(AppError::bad_request("OAuth client_id must not be empty"));
    }
    if state.is_empty() {
        return Err(AppError::bad_request("OAuth state must not be empty"));
    }
    let validated_redirect = validate_redirect_uri(redirect_uri)?;

    let challenge = code_challenge.map(str::trim).filter(|s| !s.is_empty());

    if platform_requires_pkce(&normalized) && challenge.is_none() {
        return Err(AppError::bad_request(format!(
            "Platform '{normalized}' requires a PKCE code_challenge"
        )));
    }

    let (base_url, mut params): (String, Vec<(&str, String)>) = match normalized.as_str() {
        "facebook" => (
            "https://www.facebook.com/v21.0/dialog/oauth".to_string(),
            vec![
                ("client_id", client_id.to_string()),
                ("redirect_uri", validated_redirect),
                ("state", state.to_string()),
                ("response_type", "code".to_string()),
                (
                    "scope",
                    facebook_scopes(),
                ),
            ],
        ),
        // Instagram API with Instagram Login: the instagram_business_* scopes replace the
        // Facebook Login instagram_* scopes, which Meta no longer approves for new apps.
        // Accounts reached through a Facebook Page connect via `/instagram/via-facebook`.
        "instagram" => (
            "https://www.instagram.com/oauth/authorize".to_string(),
            vec![
                ("client_id", client_id.to_string()),
                ("redirect_uri", validated_redirect),
                ("state", state.to_string()),
                ("response_type", "code".to_string()),
                (
                    "scope",
                    "instagram_business_basic,instagram_business_content_publish,instagram_business_manage_messages,instagram_business_manage_comments,instagram_business_manage_insights".to_string(),
                ),
            ],
        ),
        "threads" => (
            "https://threads.net/oauth/authorize".to_string(),
            vec![
                ("client_id", client_id.to_string()),
                ("redirect_uri", validated_redirect),
                ("state", state.to_string()),
                ("response_type", "code".to_string()),
                (
                    "scope",
                    "threads_basic,threads_content_publish,threads_manage_replies,threads_manage_insights".to_string(),
                ),
            ],
        ),
        "twitter" => (
            "https://x.com/i/oauth2/authorize".to_string(),
            vec![
                ("response_type", "code".to_string()),
                ("client_id", client_id.to_string()),
                ("redirect_uri", validated_redirect),
                (
                    "scope",
                    "tweet.read tweet.write users.read media.write offline.access".to_string(),
                ),
                ("state", state.to_string()),
            ],
        ),
        "linkedin" => (
            "https://www.linkedin.com/oauth/v2/authorization".to_string(),
            vec![
                ("response_type", "code".to_string()),
                ("client_id", client_id.to_string()),
                ("redirect_uri", validated_redirect),
                ("state", state.to_string()),
                ("scope", "openid profile email w_member_social".to_string()),
            ],
        ),
        "tiktok" => (
            "https://www.tiktok.com/v2/auth/authorize/".to_string(),
            vec![
                ("client_key", client_id.to_string()),
                ("response_type", "code".to_string()),
                (
                    "scope",
                    "user.info.basic,user.info.profile,user.info.stats,video.publish,video.upload,video.list".to_string(),
                ),
                ("redirect_uri", validated_redirect),
                ("state", state.to_string()),
            ],
        ),
        "youtube" => (
            "https://accounts.google.com/o/oauth2/v2/auth".to_string(),
            vec![
                ("client_id", client_id.to_string()),
                ("redirect_uri", validated_redirect),
                ("response_type", "code".to_string()),
                (
                    "scope",
                    "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/youtube.force-ssl".to_string(),
                ),
                ("access_type", "offline".to_string()),
                ("prompt", "consent".to_string()),
                ("include_granted_scopes", "true".to_string()),
                ("state", state.to_string()),
            ],
        ),
        "pinterest" => (
            "https://www.pinterest.com/oauth/".to_string(),
            vec![
                ("client_id", client_id.to_string()),
                ("redirect_uri", validated_redirect),
                ("response_type", "code".to_string()),
                (
                    "scope",
                    "boards:read,boards:write,pins:read,pins:write,user_accounts:read".to_string(),
                ),
                ("state", state.to_string()),
            ],
        ),
        "mastodon" => {
            let raw_instance = instance_url
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(DEFAULT_MASTODON_INSTANCE);
            let origin = safe_instance_url(raw_instance)?;
            (
                format!("{origin}/oauth/authorize"),
                vec![
                    ("client_id", client_id.to_string()),
                    ("redirect_uri", validated_redirect),
                    ("response_type", "code".to_string()),
                    ("scope", "read write push".to_string()),
                    ("state", state.to_string()),
                ],
            )
        }
        "google_business" => (
            "https://accounts.google.com/o/oauth2/v2/auth".to_string(),
            vec![
                ("client_id", client_id.to_string()),
                ("redirect_uri", validated_redirect),
                ("response_type", "code".to_string()),
                (
                    "scope",
                    "https://www.googleapis.com/auth/business.manage openid profile email"
                        .to_string(),
                ),
                ("access_type", "offline".to_string()),
                ("prompt", "consent".to_string()),
                ("include_granted_scopes", "true".to_string()),
                ("state", state.to_string()),
            ],
        ),
        "discord" => (
            "https://discord.com/oauth2/authorize".to_string(),
            vec![
                ("client_id", client_id.to_string()),
                ("redirect_uri", validated_redirect),
                ("response_type", "code".to_string()),
                ("scope", "identify guilds bot".to_string()),
                ("permissions", "117760".to_string()),
                ("state", state.to_string()),
            ],
        ),
        "bluesky" => {
            return Err(AppError::bad_request(
                "Bluesky uses handle + app password authentication. Use POST /social-accounts/bluesky/connect.",
            ));
        }
        "whatsapp" => {
            return Err(AppError::bad_request(
                "WhatsApp Business uses Cloud API credentials. Use POST /social-accounts/whatsapp/connect.",
            ));
        }
        other => {
            return Err(AppError::bad_request(format!(
                "Unsupported OAuth platform: {other}"
            )));
        }
    };

    if platform_requires_pkce(&normalized) {
        if let Some(c) = challenge {
            params.push(("code_challenge", c.to_string()));
            params.push(("code_challenge_method", "S256".to_string()));
        }
    }

    let url = reqwest::Url::parse_with_params(&base_url, &params).map_err(|e| {
        AppError::Internal(anyhow::anyhow!(
            "Failed to construct OAuth authorize URL for {normalized}: {e}"
        ))
    })?;

    Ok(url.to_string())
}

// ---------------------------------------------------------------------------
// Environment Credential Lookup
// ---------------------------------------------------------------------------

fn env_non_empty(key: &str) -> Option<String> {
    std::env::var(key)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

fn first_env(keys: &[&str]) -> Option<String> {
    keys.iter().find_map(|k| env_non_empty(k))
}

fn oauth_state_secret(state: &AppState) -> String {
    env_non_empty("OAUTH_STATE_SECRET").unwrap_or_else(|| state.config.jwt_secret.clone())
}

fn resolve_platform_credentials(
    platform: &str,
    require_secret: bool,
) -> AppResult<OAuthClientCredentials> {
    let (id_vars, secret_vars, allow_empty_secret): (&[&str], &[&str], bool) = match platform {
        "facebook" => (
            &["META_APP_ID", "FACEBOOK_APP_ID"],
            &["META_APP_SECRET", "FACEBOOK_APP_SECRET"],
            false,
        ),
        // Instagram Login uses the separate Instagram app ID and secret (App Dashboard ->
        // Instagram -> API setup with Instagram login), never the Facebook app's, so
        // there is deliberately no META_/FACEBOOK_ fallback here.
        "instagram" => (
            &["INSTAGRAM_APP_ID", "INSTAGRAM_CLIENT_ID"],
            &["INSTAGRAM_APP_SECRET", "INSTAGRAM_CLIENT_SECRET"],
            false,
        ),
        "threads" => (
            &["THREADS_APP_ID", "META_APP_ID", "FACEBOOK_APP_ID"],
            &[
                "THREADS_APP_SECRET",
                "META_APP_SECRET",
                "FACEBOOK_APP_SECRET",
            ],
            false,
        ),
        "twitter" => (
            &["TWITTER_CLIENT_ID"],
            &["TWITTER_CLIENT_SECRET"],
            true, // Public PKCE OAuth 2.0 Twitter apps may omit client_secret
        ),
        "linkedin" => (&["LINKEDIN_CLIENT_ID"], &["LINKEDIN_CLIENT_SECRET"], false),
        "tiktok" => (
            &["TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_ID"],
            &["TIKTOK_CLIENT_SECRET"],
            false,
        ),
        "youtube" => (
            &["GOOGLE_CLIENT_ID", "YOUTUBE_CLIENT_ID"],
            &["GOOGLE_CLIENT_SECRET", "YOUTUBE_CLIENT_SECRET"],
            false,
        ),
        "pinterest" => (
            &["PINTEREST_APP_ID", "PINTEREST_CLIENT_ID"],
            &["PINTEREST_APP_SECRET", "PINTEREST_CLIENT_SECRET"],
            false,
        ),
        "mastodon" => (&["MASTODON_CLIENT_ID"], &["MASTODON_CLIENT_SECRET"], false),
        "google_business" => (
            &["GOOGLE_CLIENT_ID", "GOOGLE_BUSINESS_CLIENT_ID"],
            &["GOOGLE_CLIENT_SECRET", "GOOGLE_BUSINESS_CLIENT_SECRET"],
            false,
        ),
        "discord" => (&["DISCORD_CLIENT_ID"], &["DISCORD_CLIENT_SECRET"], false),
        "bluesky" => {
            return Err(AppError::bad_request(
                "Bluesky uses handle + app password authentication. Use POST /social-accounts/bluesky/connect.",
            ));
        }
        "whatsapp" => {
            return Err(AppError::bad_request(
                "WhatsApp Business uses Cloud API credentials. Use POST /social-accounts/whatsapp/connect.",
            ));
        }
        other => {
            return Err(AppError::bad_request(format!(
                "Unsupported OAuth platform: {other}"
            )));
        }
    };

    let client_id = first_env(id_vars).ok_or_else(|| {
        AppError::bad_request(format!(
            "OAuth is not configured for {platform}. Set {} in the server environment.",
            id_vars.join(" or ")
        ))
    })?;

    let client_secret = first_env(secret_vars).unwrap_or_default();
    if require_secret && !allow_empty_secret && client_secret.is_empty() {
        return Err(AppError::bad_request(format!(
            "OAuth client secret is not configured for {platform}. Set {} in the server environment.",
            secret_vars.join(" or ")
        )));
    }

    Ok(OAuthClientCredentials {
        client_id,
        client_secret,
    })
}

fn default_callback_uri(state: &AppState, platform: &str) -> String {
    let api_url = state.config.api_url.trim_end_matches('/');
    let api_prefix = state.config.api_prefix.trim_matches('/');
    if api_prefix.is_empty() {
        format!("{api_url}/social-accounts/{platform}/callback")
    } else {
        format!("{api_url}/{api_prefix}/social-accounts/{platform}/callback")
    }
}

fn frontend_success_redirect(state: &AppState, platform: &str) -> Redirect {
    let base = state.config.frontend_url.trim_end_matches('/');
    let url = format!(
        "{base}/social-accounts?connected={}",
        urlencoding::encode(platform)
    );
    Redirect::temporary(&url)
}

fn frontend_error_redirect(state: &AppState, platform: &str, message: &str) -> Redirect {
    let base = state.config.frontend_url.trim_end_matches('/');
    let clipped: String = message.trim().chars().take(300).collect();
    let url = format!(
        "{base}/social-accounts?error={}&platform={}",
        urlencoding::encode(&clipped),
        urlencoding::encode(platform)
    );
    Redirect::temporary(&url)
}

// ---------------------------------------------------------------------------
// Route Handlers
// ---------------------------------------------------------------------------

/// `GET /social-accounts/{platform}/auth-url`
async fn handle_auth_url(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(raw_platform): Path<String>,
    Query(query): Query<AuthUrlQuery>,
) -> AppResult<ApiResponse<AuthUrlResponse>> {
    auth.require_permission(&state.db, "social_accounts", "write")
        .await?;

    let platform = normalize_platform(&raw_platform);
    let creds = resolve_platform_credentials(&platform, false)?;

    if let Some(cid) = query.client_id {
        ensure_client_in_org(&state.db, auth.organization_id, cid).await?;
    }

    let redirect_uri = match query
        .redirect_uri
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(custom) => validate_redirect_uri(custom)?,
        None => default_callback_uri(&state, &platform),
    };

    let instance_url = if platform == "mastodon" {
        let raw_inst = query
            .instance_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| env_non_empty("MASTODON_INSTANCE_URL"))
            .unwrap_or_else(|| DEFAULT_MASTODON_INSTANCE.to_string());
        Some(safe_instance_url(&raw_inst)?)
    } else {
        None
    };

    let pkce_required = platform_requires_pkce(&platform);
    let code_verifier = if pkce_required {
        Some(generate_pkce_verifier())
    } else {
        None
    };
    let code_challenge = code_verifier.as_deref().map(pkce_s256_challenge);

    let now = Utc::now().timestamp();
    let payload = OAuthStatePayload {
        organization_id: auth.organization_id,
        user_id: auth.id,
        platform: platform.clone(),
        client_id: query.client_id,
        redirect_uri: redirect_uri.clone(),
        code_verifier,
        instance_url: instance_url.clone(),
        nonce: generate_nonce(),
        iat: now,
        exp: now + OAUTH_STATE_TTL_SECS,
    };

    let signed_state = sign_oauth_state(&oauth_state_secret(&state), &payload)?;
    let url = build_authorize_url(
        &platform,
        &creds.client_id,
        &redirect_uri,
        &signed_state,
        code_challenge.as_deref(),
        instance_url.as_deref(),
    )?;

    Ok(ApiResponse::ok(AuthUrlResponse {
        url,
        state: signed_state,
        platform,
        pkce_required,
    }))
}

/// `GET /social-accounts/{platform}/callback`
async fn handle_callback(
    State(state): State<AppState>,
    Path(raw_platform): Path<String>,
    Query(query): Query<OAuthCallbackQuery>,
) -> Redirect {
    let platform = normalize_platform(&raw_platform);

    if let Some(err_code) = query
        .error
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let detail = query
            .error_description
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|d| format!("{err_code}: {d}"))
            .unwrap_or_else(|| err_code.to_string());
        return frontend_error_redirect(&state, &platform, &detail);
    }

    match process_oauth_callback(&state, &platform, &query).await {
        Ok(()) => frontend_success_redirect(&state, &platform),
        Err(err) => {
            tracing::warn!(platform = %platform, error = %err, "Social OAuth callback failed");
            frontend_error_redirect(&state, &platform, &err.to_string())
        }
    }
}

async fn process_oauth_callback(
    state: &AppState,
    platform: &str,
    query: &OAuthCallbackQuery,
) -> AppResult<()> {
    let state_token = query
        .state
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("Missing OAuth state parameter"))?;
    let code = query
        .code
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("Missing OAuth authorization code"))?;

    let now = Utc::now().timestamp();
    let payload = verify_oauth_state(&oauth_state_secret(state), state_token, now)?;
    if payload.platform != platform {
        return Err(AppError::unauthorized(
            "OAuth state platform does not match callback platform",
        ));
    }

    let creds = resolve_platform_credentials(platform, true)?;
    let http = platform_http_client()?;

    let tokens = exchange_oauth_code(&http, platform, &creds, code, &payload).await?;
    let connected =
        fetch_connected_account(&http, platform, tokens, &payload, query.guild_id.as_deref())
            .await?;

    let _ = upsert_social_account(
        &state.db,
        payload.organization_id,
        payload.client_id,
        platform,
        connected,
    )
    .await?;

    state.emit_org_changed(payload.organization_id, &["social-accounts"]);
    Ok(())
}

/// `POST /social-accounts/bluesky/connect`
async fn handle_connect_bluesky(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<ConnectBlueskyDto>,
) -> AppResult<ApiResponse<SocialAccountView>> {
    auth.require_permission(&state.db, "social_accounts", "write")
        .await?;

    let handle = body.handle.trim().trim_start_matches('@');
    let app_password = body.app_password.trim();
    if handle.is_empty() || app_password.is_empty() {
        return Err(AppError::bad_request(
            "Bluesky handle and appPassword are required.",
        ));
    }

    if let Some(cid) = body.client_id {
        ensure_client_in_org(&state.db, auth.organization_id, cid).await?;
    }

    let raw_pds = body
        .pds_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| env_non_empty("BLUESKY_SERVICE_URL"))
        .unwrap_or_else(|| DEFAULT_BLUESKY_PDS.to_string());
    let pds_origin = normalize_https_origin(&raw_pds, "Bluesky PDS URL")?;

    let http = platform_http_client()?;
    let resp = http
        .post(format!(
            "{pds_origin}/xrpc/com.atproto.server.createSession"
        ))
        .json(&json!({
            "identifier": handle,
            "password": app_password,
        }))
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Bluesky authentication failed: {e}")))?;

    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| AppError::bad_request(format!("Failed to read Bluesky response: {e}")))?;
    let session: Value = serde_json::from_str(&text).unwrap_or_else(|_| json!({ "raw": text }));

    if !status.is_success() {
        let msg = session
            .get("message")
            .or_else(|| session.get("error"))
            .and_then(Value::as_str)
            .unwrap_or("Invalid Bluesky handle or app password");
        return Err(AppError::bad_request(format!(
            "Bluesky login failed [HTTP {}]: {msg}",
            status.as_u16()
        )));
    }

    let did = session
        .get("did")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("Bluesky session response missing DID"))?
        .to_string();
    let resolved_handle = session
        .get("handle")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or(handle)
        .to_string();
    let access_jwt = session
        .get("accessJwt")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("Bluesky session response missing accessJwt"))?
        .to_string();
    let refresh_jwt = session
        .get("refreshJwt")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    // Best-effort profile lookup for display name, avatar, and follower count
    let mut display_name = resolved_handle.clone();
    let mut profile_image_url: Option<String> = None;
    let mut follower_count = 0_i32;

    if let Ok(profile_resp) = http
        .get(format!("{pds_origin}/xrpc/app.bsky.actor.getProfile"))
        .bearer_auth(&access_jwt)
        .query(&[("actor", did.as_str())])
        .send()
        .await
    {
        if profile_resp.status().is_success() {
            if let Ok(profile) = profile_resp.json::<Value>().await {
                if let Some(name) = profile
                    .get("displayName")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    display_name = name.to_string();
                }
                profile_image_url = profile
                    .get("avatar")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                follower_count = profile
                    .get("followersCount")
                    .and_then(Value::as_i64)
                    .and_then(|v| i32::try_from(v).ok())
                    .unwrap_or(0);
            }
        }
    }

    let metadata = json!({
        "handle": resolved_handle,
        "did": did,
        "pdsUrl": pds_origin,
        "appPassword": app_password,
    });

    let mut row = upsert_social_account(
        &state.db,
        auth.organization_id,
        body.client_id,
        "bluesky",
        ConnectedAccountData {
            account_id: did,
            account_name: display_name,
            access_token: access_jwt,
            refresh_token: refresh_jwt,
            token_expires_at: Some(Utc::now() + Duration::hours(2)),
            profile_image_url,
            follower_count,
            metadata,
        },
    )
    .await?;

    redact_metadata_secrets(&mut row.metadata);
    state.emit_org_changed(auth.organization_id, &["social-accounts"]);
    Ok(ApiResponse::created(row))
}

/// `POST /social-accounts/whatsapp/connect`
async fn handle_connect_whatsapp(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<ConnectWhatsAppDto>,
) -> AppResult<ApiResponse<SocialAccountView>> {
    auth.require_permission(&state.db, "social_accounts", "write")
        .await?;

    let phone_number_id = body.phone_number_id.trim();
    let access_token = body.access_token.trim();
    if phone_number_id.is_empty() || access_token.is_empty() {
        return Err(AppError::bad_request(
            "phoneNumberId and accessToken are required.",
        ));
    }
    if !phone_number_id.bytes().all(|b| b.is_ascii_digit()) {
        return Err(AppError::bad_request(
            "phoneNumberId must contain only digits.",
        ));
    }

    if let Some(cid) = body.client_id {
        ensure_client_in_org(&state.db, auth.organization_id, cid).await?;
    }

    let http = platform_http_client()?;
    let resp = http
        .get(format!("{WHATSAPP_GRAPH_URL}/{phone_number_id}"))
        .query(&[
            (
                "fields",
                "id,display_phone_number,verified_name,quality_rating,messaging_limit_tier",
            ),
            ("access_token", access_token),
        ])
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("WhatsApp Graph API validation failed: {e}")))?;

    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| AppError::bad_request(format!("Failed to read WhatsApp response: {e}")))?;
    let info: Value = serde_json::from_str(&text).unwrap_or_else(|_| json!({ "raw": text }));

    if !status.is_success() || info.get("error").is_some() {
        let msg = info
            .pointer("/error/error_user_msg")
            .or_else(|| info.pointer("/error/message"))
            .and_then(Value::as_str)
            .unwrap_or("WhatsApp Cloud API credentials could not be verified");
        return Err(AppError::bad_request(format!(
            "WhatsApp validation failed [HTTP {}]: {msg}",
            status.as_u16()
        )));
    }

    let verified_name = info
        .get("verified_name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let display_phone = info
        .get("display_phone_number")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let account_name = body
        .account_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| verified_name.clone())
        .or_else(|| display_phone.clone())
        .unwrap_or_else(|| format!("WhatsApp ({phone_number_id})"));

    let mut meta = serde_json::Map::new();
    meta.insert(
        "phoneNumberId".to_string(),
        Value::String(phone_number_id.to_string()),
    );
    if let Some(waba_id) = body
        .waba_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        meta.insert("wabaId".to_string(), Value::String(waba_id.to_string()));
    }
    if let Some(name) = verified_name {
        meta.insert("verifiedName".to_string(), Value::String(name));
    }
    if let Some(phone) = display_phone {
        meta.insert("displayPhoneNumber".to_string(), Value::String(phone));
    }
    if let Some(rating) = info.get("quality_rating").and_then(Value::as_str) {
        meta.insert(
            "qualityRating".to_string(),
            Value::String(rating.to_string()),
        );
    }
    if let Some(tier) = info.get("messaging_limit_tier").and_then(Value::as_str) {
        meta.insert(
            "messagingLimitTier".to_string(),
            Value::String(tier.to_string()),
        );
    }
    if let Some(recipient) = body
        .default_recipient
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        meta.insert(
            "defaultRecipient".to_string(),
            Value::String(recipient.to_string()),
        );
    }

    let row = upsert_social_account(
        &state.db,
        auth.organization_id,
        body.client_id,
        "whatsapp",
        ConnectedAccountData {
            account_id: phone_number_id.to_string(),
            account_name,
            access_token: access_token.to_string(),
            refresh_token: None,
            token_expires_at: None,
            profile_image_url: None,
            follower_count: 0,
            metadata: Value::Object(meta),
        },
    )
    .await?;

    state.emit_org_changed(auth.organization_id, &["social-accounts"]);
    Ok(ApiResponse::created(row))
}

#[derive(Debug, sqlx::FromRow)]
struct ConnectedFacebookPageRow {
    account_id: String,
    account_name: String,
    access_token: Option<String>,
    refresh_token: Option<String>,
    token_expires_at: Option<DateTime<Utc>>,
    client_id: Option<Uuid>,
    metadata: Option<Value>,
}

fn resolve_facebook_page_id(account_id: &str, metadata: Option<&Value>) -> String {
    metadata
        .and_then(|m| m.get("pageId"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(account_id)
        .to_string()
}

fn is_valid_facebook_page_id(page_id: &str) -> bool {
    !page_id.is_empty()
        && page_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn parse_instagram_business_account(
    page_id: &str,
    page_name: &str,
    graph_response: &Value,
) -> Option<InstagramViaFacebookEntry> {
    let ig = graph_response.get("instagram_business_account")?;
    let instagram_id = ig
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?
        .to_string();
    let username = ig
        .get("username")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&instagram_id)
        .to_string();
    let name = ig
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&username)
        .to_string();
    let profile_image_url = ig
        .get("profile_picture_url")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let follower_count = ig
        .get("followers_count")
        .and_then(Value::as_i64)
        .and_then(|v| i32::try_from(v).ok())
        .unwrap_or(0);

    Some(InstagramViaFacebookEntry {
        page_id: page_id.to_string(),
        page_name: page_name.to_string(),
        instagram_id,
        username,
        name,
        profile_image_url,
        follower_count,
    })
}

/// `GET /social-accounts/instagram/via-facebook`
async fn handle_list_instagram_via_facebook(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<InstagramViaFacebookEntry>>> {
    auth.require_permission(&state.db, "social_accounts", "read")
        .await?;

    let pages: Vec<ConnectedFacebookPageRow> = sqlx::query_as(
        r#"
        SELECT account_id, account_name, access_token, refresh_token, token_expires_at, client_id, metadata
        FROM social_accounts
        WHERE organization_id = $1
          AND platform = 'facebook'::social_accounts_platform_enum
          AND is_active = true
          AND access_token IS NOT NULL
        ORDER BY created_at ASC
        "#,
    )
    .bind(auth.organization_id)
    .fetch_all(&state.db)
    .await?;

    if pages.is_empty() {
        return Ok(ApiResponse::ok(Vec::new()));
    }

    let http = platform_http_client()?;
    let mut entries = Vec::new();
    let mut seen_ig_ids = std::collections::HashSet::new();

    for page in pages {
        let Some(raw_token) = page.access_token.as_deref() else {
            continue;
        };
        let page_token = decrypt_token(raw_token);
        if page_token.trim().is_empty() {
            continue;
        }
        let page_id = resolve_facebook_page_id(&page.account_id, page.metadata.as_ref());
        if !is_valid_facebook_page_id(&page_id) {
            continue;
        }

        // With a Page access token, /me is that Page: no Page id in the URL.
        let graph_res = get_json_checked(
            "instagram",
            http.get(format!("{FACEBOOK_GRAPH_URL}/me")).query(&[
                (
                    "fields",
                    "instagram_business_account{id,username,name,profile_picture_url,followers_count}",
                ),
                ("access_token", page_token.as_str()),
            ]),
        )
        .await;

        match graph_res {
            Ok(data) => {
                if let Some(entry) =
                    parse_instagram_business_account(&page_id, &page.account_name, &data)
                {
                    if seen_ig_ids.insert(entry.instagram_id.clone()) {
                        entries.push(entry);
                    }
                }
            }
            Err(err) => {
                tracing::debug!(
                    page_id = %page_id,
                    error = %err,
                    "skipping facebook page without readable linked instagram account"
                );
            }
        }
    }

    Ok(ApiResponse::ok(entries))
}

/// `POST /social-accounts/instagram/via-facebook`
async fn handle_connect_instagram_via_facebook(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<ConnectInstagramViaFacebookDto>,
) -> AppResult<ApiResponse<SocialAccountView>> {
    auth.require_permission(&state.db, "social_accounts", "write")
        .await?;

    let requested_page_id = body.page_id.trim();
    if !is_valid_facebook_page_id(requested_page_id) {
        return Err(AppError::bad_request("A valid pageId is required."));
    }

    if let Some(cid) = body.client_id {
        ensure_client_in_org(&state.db, auth.organization_id, cid).await?;
    }

    let page: Option<ConnectedFacebookPageRow> = sqlx::query_as(
        r#"
        SELECT account_id, account_name, access_token, refresh_token, token_expires_at, client_id, metadata
        FROM social_accounts
        WHERE organization_id = $1
          AND platform = 'facebook'::social_accounts_platform_enum
          AND is_active = true
          AND access_token IS NOT NULL
          AND (account_id = $2 OR metadata->>'pageId' = $2)
        LIMIT 1
        "#,
    )
    .bind(auth.organization_id)
    .bind(requested_page_id)
    .fetch_optional(&state.db)
    .await?;

    let page = page.ok_or_else(|| {
        AppError::not_found("Connected Facebook Page not found in this organization.")
    })?;

    let page_token = page
        .access_token
        .as_deref()
        .map(decrypt_token)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| AppError::bad_request("Connected Facebook Page has no access token."))?;
    let refresh_token = page.refresh_token.as_deref().map(decrypt_token);
    let page_id = resolve_facebook_page_id(&page.account_id, page.metadata.as_ref());

    let http = platform_http_client()?;
    // With a Page access token, /me is that Page: no Page id in the URL.
    let data = get_json_checked(
        "instagram",
        http.get(format!("{FACEBOOK_GRAPH_URL}/me")).query(&[
            (
                "fields",
                "id,name,instagram_business_account{id,username,name,profile_picture_url,followers_count}",
            ),
            ("access_token", page_token.as_str()),
        ]),
    )
    .await?;

    let entry =
        parse_instagram_business_account(&page_id, &page.account_name, &data).ok_or_else(|| {
            AppError::bad_request(
                "This Facebook Page does not have an Instagram professional account linked to it.",
            )
        })?;

    let mut row = upsert_social_account(
        &state.db,
        auth.organization_id,
        body.client_id.or(page.client_id),
        "instagram",
        ConnectedAccountData {
            account_id: entry.instagram_id,
            account_name: entry.name,
            access_token: page_token,
            refresh_token,
            token_expires_at: page.token_expires_at,
            profile_image_url: entry.profile_image_url,
            follower_count: entry.follower_count,
            metadata: json!({
                "connectedVia": "facebook_page",
                "pageId": entry.page_id,
                "pageName": entry.page_name,
                "username": entry.username,
            }),
        },
    )
    .await?;

    redact_metadata_secrets(&mut row.metadata);
    state.emit_org_changed(auth.organization_id, &["social-accounts"]);
    Ok(ApiResponse::created(row))
}

// ---------------------------------------------------------------------------
// OAuth Code Exchange & Profile Fetch per Platform
// ---------------------------------------------------------------------------

fn encode_form(pairs: &[(&str, &str)]) -> String {
    pairs
        .iter()
        .map(|(k, v)| format!("{}={}", urlencoding::encode(k), urlencoding::encode(v)))
        .collect::<Vec<_>>()
        .join("&")
}

fn extract_oauth_error(platform: &str, status: reqwest::StatusCode, body: &str) -> AppError {
    if let Ok(parsed) = serde_json::from_str::<Value>(body) {
        let msg = parsed
            .pointer("/error/error_user_msg")
            .or_else(|| parsed.pointer("/error/message"))
            .or_else(|| parsed.get("error_description"))
            .or_else(|| parsed.get("message"))
            .or_else(|| parsed.get("detail"))
            .or_else(|| parsed.get("error"))
            .and_then(Value::as_str);
        if let Some(detail) = msg {
            return AppError::bad_request(format!(
                "{platform} OAuth error [HTTP {}]: {detail}",
                status.as_u16()
            ));
        }
    }
    let preview: String = body.trim().chars().take(200).collect();
    if preview.is_empty() {
        AppError::bad_request(format!(
            "{platform} OAuth request failed (HTTP {})",
            status.as_u16()
        ))
    } else {
        AppError::bad_request(format!(
            "{platform} OAuth error [HTTP {}]: {preview}",
            status.as_u16()
        ))
    }
}

fn parse_token_response(
    platform: &str,
    status: reqwest::StatusCode,
    body: &str,
) -> AppResult<TokenExchangeResult> {
    if !status.is_success() {
        return Err(extract_oauth_error(platform, status, body));
    }

    let data: Value = serde_json::from_str(body)
        .map_err(|e| AppError::bad_request(format!("Invalid {platform} token JSON: {e}")))?;

    if data.get("error").is_some()
        && data
            .pointer("/error/code")
            .and_then(Value::as_str)
            .is_none_or(|c| !c.eq_ignore_ascii_case("ok"))
    {
        return Err(extract_oauth_error(platform, status, body));
    }

    let access_token = data
        .get("access_token")
        .or_else(|| data.pointer("/data/access_token"))
        .or_else(|| data.pointer("/data/0/access_token"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            AppError::bad_request(format!(
                "{platform} token exchange response missing access_token"
            ))
        })?
        .to_string();

    let refresh_token = data
        .get("refresh_token")
        .or_else(|| data.pointer("/data/refresh_token"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let expires_in = data
        .get("expires_in")
        .or_else(|| data.pointer("/data/expires_in"))
        .and_then(|v| {
            v.as_i64()
                .or_else(|| v.as_str().and_then(|s| s.parse::<i64>().ok()))
        });

    let expires_at = expires_in
        .filter(|&secs| secs > 0)
        .map(|secs| Utc::now() + Duration::seconds(secs));

    Ok(TokenExchangeResult {
        access_token,
        refresh_token,
        expires_at,
    })
}

async fn post_form_token_exchange(
    http: &reqwest::Client,
    platform: &str,
    url: &str,
    pairs: &[(&str, &str)],
    basic_auth: Option<(&str, &str)>,
) -> AppResult<TokenExchangeResult> {
    let mut req = http
        .post(url)
        .header(
            reqwest::header::CONTENT_TYPE,
            "application/x-www-form-urlencoded",
        )
        .header(reqwest::header::ACCEPT, "application/json")
        .body(encode_form(pairs));

    if let Some((user, pass)) = basic_auth {
        let encoded = B64_STANDARD.encode(format!("{user}:{pass}"));
        req = req.header(reqwest::header::AUTHORIZATION, format!("Basic {encoded}"));
    }

    let resp = req
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("{platform} token exchange failed: {e}")))?;

    let status = resp.status();
    let body = resp
        .text()
        .await
        .map_err(|e| AppError::bad_request(format!("Failed to read {platform} token body: {e}")))?;

    parse_token_response(platform, status, &body)
}

async fn exchange_oauth_code(
    http: &reqwest::Client,
    platform: &str,
    creds: &OAuthClientCredentials,
    code: &str,
    payload: &OAuthStatePayload,
) -> AppResult<TokenExchangeResult> {
    match platform {
        "instagram" => {
            let short = post_form_token_exchange(
                http,
                platform,
                INSTAGRAM_TOKEN_URL,
                &[
                    ("client_id", creds.client_id.as_str()),
                    ("client_secret", creds.client_secret.as_str()),
                    ("grant_type", "authorization_code"),
                    ("redirect_uri", payload.redirect_uri.as_str()),
                    ("code", code),
                ],
                None,
            )
            .await?;

            // Best-effort upgrade to a long-lived token (60 days, refreshable).
            if let Ok(resp) = http
                .get(INSTAGRAM_LONG_LIVED_TOKEN_URL)
                .query(&[
                    ("grant_type", "ig_exchange_token"),
                    ("client_secret", creds.client_secret.as_str()),
                    ("access_token", short.access_token.as_str()),
                ])
                .send()
                .await
            {
                let status = resp.status();
                if let Ok(text) = resp.text().await {
                    if let Ok(long_lived) = parse_token_response(platform, status, &text) {
                        return Ok(long_lived);
                    }
                }
            }

            Ok(short)
        }
        "facebook" => {
            let short = post_form_token_exchange(
                http,
                platform,
                &format!("{FACEBOOK_GRAPH_URL}/oauth/access_token"),
                &[
                    ("client_id", creds.client_id.as_str()),
                    ("client_secret", creds.client_secret.as_str()),
                    ("redirect_uri", payload.redirect_uri.as_str()),
                    ("code", code),
                ],
                None,
            )
            .await?;

            // Best-effort upgrade to long-lived user token (60 days)
            if let Ok(resp) = http
                .get(format!("{FACEBOOK_GRAPH_URL}/oauth/access_token"))
                .query(&[
                    ("grant_type", "fb_exchange_token"),
                    ("client_id", creds.client_id.as_str()),
                    ("client_secret", creds.client_secret.as_str()),
                    ("fb_exchange_token", short.access_token.as_str()),
                ])
                .send()
                .await
            {
                let status = resp.status();
                if let Ok(text) = resp.text().await {
                    if let Ok(long_lived) = parse_token_response(platform, status, &text) {
                        return Ok(long_lived);
                    }
                }
            }

            Ok(short)
        }
        "threads" => {
            let short = post_form_token_exchange(
                http,
                "threads",
                &format!("{THREADS_OAUTH_URL}/oauth/access_token"),
                &[
                    ("client_id", creds.client_id.as_str()),
                    ("client_secret", creds.client_secret.as_str()),
                    ("grant_type", "authorization_code"),
                    ("redirect_uri", payload.redirect_uri.as_str()),
                    ("code", code),
                ],
                None,
            )
            .await?;

            // Best-effort upgrade to long-lived Threads token (60 days)
            if let Ok(resp) = http
                .get(format!("{THREADS_OAUTH_URL}/access_token"))
                .query(&[
                    ("grant_type", "th_exchange_token"),
                    ("client_secret", creds.client_secret.as_str()),
                    ("access_token", short.access_token.as_str()),
                ])
                .send()
                .await
            {
                let status = resp.status();
                if let Ok(text) = resp.text().await {
                    if let Ok(long_lived) = parse_token_response("threads", status, &text) {
                        return Ok(long_lived);
                    }
                }
            }

            Ok(short)
        }
        "twitter" => {
            let verifier = payload
                .code_verifier
                .as_deref()
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    AppError::bad_request("Missing PKCE code_verifier in Twitter OAuth state")
                })?;
            let basic = if creds.client_secret.is_empty() {
                None
            } else {
                Some((creds.client_id.as_str(), creds.client_secret.as_str()))
            };
            post_form_token_exchange(
                http,
                "twitter",
                &format!("{TWITTER_API_V2_URL}/oauth2/token"),
                &[
                    ("grant_type", "authorization_code"),
                    ("code", code),
                    ("redirect_uri", payload.redirect_uri.as_str()),
                    ("client_id", creds.client_id.as_str()),
                    ("code_verifier", verifier),
                ],
                basic,
            )
            .await
        }
        "linkedin" => {
            post_form_token_exchange(
                http,
                "linkedin",
                LINKEDIN_OAUTH_TOKEN_URL,
                &[
                    ("grant_type", "authorization_code"),
                    ("code", code),
                    ("redirect_uri", payload.redirect_uri.as_str()),
                    ("client_id", creds.client_id.as_str()),
                    ("client_secret", creds.client_secret.as_str()),
                ],
                None,
            )
            .await
        }
        "tiktok" => {
            let verifier = payload
                .code_verifier
                .as_deref()
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    AppError::bad_request("Missing PKCE code_verifier in TikTok OAuth state")
                })?;
            post_form_token_exchange(
                http,
                "tiktok",
                &format!("{TIKTOK_API_URL}/oauth/token/"),
                &[
                    ("client_key", creds.client_id.as_str()),
                    ("client_secret", creds.client_secret.as_str()),
                    ("code", code),
                    ("grant_type", "authorization_code"),
                    ("redirect_uri", payload.redirect_uri.as_str()),
                    ("code_verifier", verifier),
                ],
                None,
            )
            .await
        }
        "youtube" | "google_business" => {
            post_form_token_exchange(
                http,
                platform,
                GOOGLE_OAUTH_TOKEN_URL,
                &[
                    ("grant_type", "authorization_code"),
                    ("code", code),
                    ("redirect_uri", payload.redirect_uri.as_str()),
                    ("client_id", creds.client_id.as_str()),
                    ("client_secret", creds.client_secret.as_str()),
                ],
                None,
            )
            .await
        }
        "pinterest" => {
            let api_base = env_non_empty("PINTEREST_API_URL")
                .map(|s| s.trim_end_matches('/').to_string())
                .unwrap_or_else(|| DEFAULT_PINTEREST_API_URL.to_string());
            post_form_token_exchange(
                http,
                "pinterest",
                &format!("{api_base}/oauth/token"),
                &[
                    ("grant_type", "authorization_code"),
                    ("code", code),
                    ("redirect_uri", payload.redirect_uri.as_str()),
                ],
                Some((creds.client_id.as_str(), creds.client_secret.as_str())),
            )
            .await
        }
        "mastodon" => {
            let raw_inst = payload
                .instance_url
                .as_deref()
                .unwrap_or(DEFAULT_MASTODON_INSTANCE);
            let origin = safe_instance_url(raw_inst)?;
            post_form_token_exchange(
                http,
                "mastodon",
                &format!("{origin}/oauth/token"),
                &[
                    ("grant_type", "authorization_code"),
                    ("code", code),
                    ("client_id", creds.client_id.as_str()),
                    ("client_secret", creds.client_secret.as_str()),
                    ("redirect_uri", payload.redirect_uri.as_str()),
                    ("scope", "read write push"),
                ],
                None,
            )
            .await
        }
        "discord" => {
            post_form_token_exchange(
                http,
                "discord",
                &format!("{DISCORD_API_URL}/oauth2/token"),
                &[
                    ("grant_type", "authorization_code"),
                    ("code", code),
                    ("redirect_uri", payload.redirect_uri.as_str()),
                    ("client_id", creds.client_id.as_str()),
                    ("client_secret", creds.client_secret.as_str()),
                ],
                None,
            )
            .await
        }
        other => Err(AppError::bad_request(format!(
            "Unsupported OAuth platform: {other}"
        ))),
    }
}

async fn get_json_checked(platform: &str, req: reqwest::RequestBuilder) -> AppResult<Value> {
    let resp = req
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("{platform} profile fetch failed: {e}")))?;
    let status = resp.status();
    let body = resp.text().await.map_err(|e| {
        AppError::bad_request(format!("Failed to read {platform} profile response: {e}"))
    })?;
    if !status.is_success() {
        return Err(extract_oauth_error(platform, status, &body));
    }
    serde_json::from_str(&body)
        .map_err(|e| AppError::bad_request(format!("Invalid {platform} profile JSON: {e}")))
}

async fn fetch_connected_account(
    http: &reqwest::Client,
    platform: &str,
    tokens: TokenExchangeResult,
    payload: &OAuthStatePayload,
    discord_guild_id: Option<&str>,
) -> AppResult<ConnectedAccountData> {
    match platform {
        "facebook" => fetch_facebook_account(http, tokens).await,
        "instagram" => fetch_instagram_account(http, tokens).await,
        "threads" => fetch_threads_account(http, tokens).await,
        "twitter" => fetch_twitter_account(http, tokens).await,
        "linkedin" => fetch_linkedin_account(http, tokens).await,
        "tiktok" => fetch_tiktok_account(http, tokens).await,
        "youtube" => fetch_youtube_account(http, tokens).await,
        "pinterest" => fetch_pinterest_account(http, tokens).await,
        "mastodon" => fetch_mastodon_account(http, tokens, payload.instance_url.as_deref()).await,
        "google_business" => fetch_google_business_account(http, tokens).await,
        "discord" => fetch_discord_account(http, tokens, discord_guild_id).await,
        other => Err(AppError::bad_request(format!(
            "Unsupported OAuth platform: {other}"
        ))),
    }
}

async fn fetch_facebook_account(
    http: &reqwest::Client,
    tokens: TokenExchangeResult,
) -> AppResult<ConnectedAccountData> {
    // Prefer the first managed Facebook Page so page publishing works immediately
    let pages_data = get_json_checked(
        "facebook",
        http.get(format!("{FACEBOOK_GRAPH_URL}/me/accounts"))
            .query(&[
                (
                    "fields",
                    "id,name,access_token,picture.type(large),fan_count,followers_count",
                ),
                ("access_token", tokens.access_token.as_str()),
            ]),
    )
    .await
    .ok();

    if let Some(page) = pages_data
        .as_ref()
        .and_then(|d| d.get("data"))
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
    {
        if let (Some(page_id), Some(page_name)) = (
            page.get("id").and_then(Value::as_str),
            page.get("name").and_then(Value::as_str),
        ) {
            let page_token = page
                .get("access_token")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or(&tokens.access_token)
                .to_string();
            let picture = page
                .pointer("/picture/data/url")
                .and_then(Value::as_str)
                .map(str::to_string);
            let followers = page
                .get("followers_count")
                .or_else(|| page.get("fan_count"))
                .and_then(Value::as_i64)
                .and_then(|v| i32::try_from(v).ok())
                .unwrap_or(0);

            return Ok(ConnectedAccountData {
                account_id: page_id.to_string(),
                account_name: page_name.to_string(),
                access_token: page_token,
                refresh_token: tokens.refresh_token,
                token_expires_at: tokens.expires_at,
                profile_image_url: picture,
                follower_count: followers,
                metadata: json!({
                    "pageId": page_id,
                    "userAccessToken": tokens.access_token,
                }),
            });
        }
    }

    let me = get_json_checked(
        "facebook",
        http.get(format!("{FACEBOOK_GRAPH_URL}/me")).query(&[
            ("fields", "id,name,picture.type(large)"),
            ("access_token", tokens.access_token.as_str()),
        ]),
    )
    .await?;

    let account_id = me
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::bad_request("Facebook profile response missing id"))?
        .to_string();
    let account_name = me
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or(&account_id)
        .to_string();
    let picture = me
        .pointer("/picture/data/url")
        .and_then(Value::as_str)
        .map(str::to_string);

    Ok(ConnectedAccountData {
        account_id,
        account_name,
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        token_expires_at: tokens.expires_at,
        profile_image_url: picture,
        follower_count: 0,
        metadata: json!({}),
    })
}

async fn fetch_instagram_account(
    http: &reqwest::Client,
    tokens: TokenExchangeResult,
) -> AppResult<ConnectedAccountData> {
    // Instagram Login tokens act on the Instagram professional account itself, so the
    // profile comes from graph.instagram.com/me. `user_id` is the professional account
    // id the Graph and webhooks use; `id` is the app-scoped id.
    let me = get_json_checked(
        "instagram",
        http.get(format!("{INSTAGRAM_GRAPH_URL}/me")).query(&[
            (
                "fields",
                "user_id,id,username,name,account_type,profile_picture_url,followers_count",
            ),
            ("access_token", tokens.access_token.as_str()),
        ]),
    )
    .await?;
    let (account_id, account_name, profile_image_url, follower_count, metadata) =
        parse_instagram_login_profile(&me).ok_or_else(|| {
            AppError::bad_request(
                "Instagram did not return the account id. Use an Instagram Business or Creator account.",
            )
        })?;

    Ok(ConnectedAccountData {
        account_id,
        account_name,
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        token_expires_at: tokens.expires_at,
        profile_image_url,
        follower_count,
        metadata,
    })
}

/// Parses `graph.instagram.com/me` into (account id, display name, picture,
/// followers, metadata). `None` when the response carries no id at all.
fn parse_instagram_login_profile(
    me: &Value,
) -> Option<(String, String, Option<String>, i32, Value)> {
    let str_field = |k: &str| {
        me.get(k)
            .and_then(|v| {
                v.as_str()
                    .map(str::to_string)
                    .or_else(|| v.as_i64().map(|n| n.to_string()))
            })
            .filter(|s| !s.is_empty())
    };
    let account_id = str_field("user_id").or_else(|| str_field("id"))?;
    let username = str_field("username");
    let account_name = str_field("name")
        .or_else(|| username.clone())
        .unwrap_or_else(|| account_id.clone());
    let followers = me
        .get("followers_count")
        .and_then(Value::as_i64)
        .and_then(|v| i32::try_from(v).ok())
        .unwrap_or(0);
    Some((
        account_id,
        account_name,
        str_field("profile_picture_url"),
        followers,
        json!({
            "connectedVia": "instagram_login",
            "username": username.unwrap_or_default(),
            "accountType": str_field("account_type"),
            "appScopedId": str_field("id"),
        }),
    ))
}

async fn fetch_threads_account(
    http: &reqwest::Client,
    tokens: TokenExchangeResult,
) -> AppResult<ConnectedAccountData> {
    let me = get_json_checked(
        "threads",
        http.get(format!("{THREADS_GRAPH_URL}/me")).query(&[
            ("fields", "id,username,name,threads_profile_picture_url"),
            ("access_token", tokens.access_token.as_str()),
        ]),
    )
    .await?;

    let account_id = me
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::bad_request("Threads profile response missing id"))?
        .to_string();
    let username = me
        .get("username")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());
    let account_name = me
        .get("name")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .or(username)
        .unwrap_or(&account_id)
        .to_string();
    let picture = me
        .get("threads_profile_picture_url")
        .and_then(Value::as_str)
        .map(str::to_string);

    Ok(ConnectedAccountData {
        account_id,
        account_name,
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        token_expires_at: tokens.expires_at,
        profile_image_url: picture,
        follower_count: 0,
        metadata: json!({
            "username": username.unwrap_or_default(),
        }),
    })
}

async fn fetch_twitter_account(
    http: &reqwest::Client,
    tokens: TokenExchangeResult,
) -> AppResult<ConnectedAccountData> {
    let body = get_json_checked(
        "twitter",
        http.get(format!("{TWITTER_API_V2_URL}/users/me"))
            .bearer_auth(&tokens.access_token)
            .query(&[(
                "user.fields",
                "id,name,username,profile_image_url,public_metrics",
            )]),
    )
    .await?;

    let user = body.get("data").unwrap_or(&body);
    let account_id = user
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::bad_request("Twitter/X profile response missing data.id"))?
        .to_string();
    let username = user
        .get("username")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());
    let account_name = user
        .get("name")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .or(username)
        .unwrap_or(&account_id)
        .to_string();
    let picture = user
        .get("profile_image_url")
        .and_then(Value::as_str)
        .map(str::to_string);
    let followers = user
        .pointer("/public_metrics/followers_count")
        .and_then(Value::as_i64)
        .and_then(|v| i32::try_from(v).ok())
        .unwrap_or(0);

    Ok(ConnectedAccountData {
        account_id,
        account_name,
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        token_expires_at: tokens.expires_at,
        profile_image_url: picture,
        follower_count: followers,
        metadata: json!({
            "username": username.unwrap_or_default(),
        }),
    })
}

async fn fetch_linkedin_account(
    http: &reqwest::Client,
    tokens: TokenExchangeResult,
) -> AppResult<ConnectedAccountData> {
    let info = get_json_checked(
        "linkedin",
        http.get(LINKEDIN_USERINFO_URL)
            .bearer_auth(&tokens.access_token),
    )
    .await?;

    let sub = info
        .get("sub")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("LinkedIn userinfo response missing sub"))?
        .to_string();
    let name = info
        .get("name")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or(&sub)
        .to_string();
    let picture = info
        .get("picture")
        .and_then(Value::as_str)
        .map(str::to_string);
    let email = info
        .get("email")
        .and_then(Value::as_str)
        .unwrap_or_default();

    Ok(ConnectedAccountData {
        account_id: sub,
        account_name: name,
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        token_expires_at: tokens.expires_at,
        profile_image_url: picture,
        follower_count: 0,
        metadata: json!({
            "accountType": "personal",
            "email": email,
        }),
    })
}

async fn fetch_tiktok_account(
    http: &reqwest::Client,
    tokens: TokenExchangeResult,
) -> AppResult<ConnectedAccountData> {
    let body = get_json_checked(
        "tiktok",
        http.get(format!("{TIKTOK_API_URL}/user/info/"))
            .bearer_auth(&tokens.access_token)
            .query(&[(
                "fields",
                "open_id,union_id,avatar_url,display_name,username,follower_count",
            )]),
    )
    .await?;

    let user = body.pointer("/data/user").unwrap_or(&body);
    let account_id = user
        .get("open_id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("TikTok user info missing open_id"))?
        .to_string();
    let username = user
        .get("username")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());
    let account_name = user
        .get("display_name")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .or(username)
        .unwrap_or(&account_id)
        .to_string();
    let picture = user
        .get("avatar_url")
        .and_then(Value::as_str)
        .map(str::to_string);
    let followers = user
        .get("follower_count")
        .and_then(Value::as_i64)
        .and_then(|v| i32::try_from(v).ok())
        .unwrap_or(0);

    Ok(ConnectedAccountData {
        account_id,
        account_name,
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        token_expires_at: tokens.expires_at,
        profile_image_url: picture,
        follower_count: followers,
        metadata: json!({
            "username": username.unwrap_or_default(),
            "unionId": user.get("union_id").and_then(Value::as_str).unwrap_or_default(),
        }),
    })
}

async fn fetch_youtube_account(
    http: &reqwest::Client,
    tokens: TokenExchangeResult,
) -> AppResult<ConnectedAccountData> {
    let body = get_json_checked(
        "youtube",
        http.get(format!("{YOUTUBE_API_URL}/channels"))
            .bearer_auth(&tokens.access_token)
            .query(&[("part", "snippet,statistics"), ("mine", "true")]),
    )
    .await?;

    if let Some(channel) = body
        .get("items")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
    {
        if let Some(channel_id) = channel.get("id").and_then(Value::as_str) {
            let title = channel
                .pointer("/snippet/title")
                .and_then(Value::as_str)
                .unwrap_or(channel_id)
                .to_string();
            let picture = channel
                .pointer("/snippet/thumbnails/high/url")
                .or_else(|| channel.pointer("/snippet/thumbnails/medium/url"))
                .or_else(|| channel.pointer("/snippet/thumbnails/default/url"))
                .and_then(Value::as_str)
                .map(str::to_string);
            let subscribers = channel
                .pointer("/statistics/subscriberCount")
                .and_then(|v| {
                    v.as_i64()
                        .or_else(|| v.as_str().and_then(|s| s.parse::<i64>().ok()))
                })
                .and_then(|v| i32::try_from(v).ok())
                .unwrap_or(0);

            return Ok(ConnectedAccountData {
                account_id: channel_id.to_string(),
                account_name: title,
                access_token: tokens.access_token,
                refresh_token: tokens.refresh_token,
                token_expires_at: tokens.expires_at,
                profile_image_url: picture,
                follower_count: subscribers,
                metadata: json!({
                    "customUrl": channel.pointer("/snippet/customUrl").and_then(Value::as_str).unwrap_or_default(),
                }),
            });
        }
    }

    let userinfo = get_json_checked(
        "youtube",
        http.get(GOOGLE_USERINFO_URL)
            .bearer_auth(&tokens.access_token),
    )
    .await?;
    let account_id = userinfo
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::bad_request("No YouTube channel found for this Google account"))?
        .to_string();
    let account_name = userinfo
        .get("name")
        .or_else(|| userinfo.get("email"))
        .and_then(Value::as_str)
        .unwrap_or(&account_id)
        .to_string();
    let picture = userinfo
        .get("picture")
        .and_then(Value::as_str)
        .map(str::to_string);

    Ok(ConnectedAccountData {
        account_id,
        account_name,
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        token_expires_at: tokens.expires_at,
        profile_image_url: picture,
        follower_count: 0,
        metadata: json!({}),
    })
}

async fn fetch_pinterest_account(
    http: &reqwest::Client,
    tokens: TokenExchangeResult,
) -> AppResult<ConnectedAccountData> {
    let api_base = env_non_empty("PINTEREST_API_URL")
        .map(|s| s.trim_end_matches('/').to_string())
        .unwrap_or_else(|| DEFAULT_PINTEREST_API_URL.to_string());

    let user = get_json_checked(
        "pinterest",
        http.get(format!("{api_base}/user_account"))
            .bearer_auth(&tokens.access_token),
    )
    .await?;

    let username = user
        .get("username")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());
    let account_id = user
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .or(username)
        .ok_or_else(|| AppError::bad_request("Pinterest user account response missing id"))?
        .to_string();
    let account_name = user
        .get("business_name")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .or(username)
        .unwrap_or(&account_id)
        .to_string();
    let picture = user
        .get("profile_image")
        .and_then(Value::as_str)
        .map(str::to_string);
    let followers = user
        .get("follower_count")
        .and_then(Value::as_i64)
        .and_then(|v| i32::try_from(v).ok())
        .unwrap_or(0);

    Ok(ConnectedAccountData {
        account_id,
        account_name,
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        token_expires_at: tokens.expires_at,
        profile_image_url: picture,
        follower_count: followers,
        metadata: json!({
            "username": username.unwrap_or_default(),
            "accountType": user.get("account_type").and_then(Value::as_str).unwrap_or_default(),
        }),
    })
}

async fn fetch_mastodon_account(
    http: &reqwest::Client,
    tokens: TokenExchangeResult,
    instance_url: Option<&str>,
) -> AppResult<ConnectedAccountData> {
    let origin = safe_instance_url(instance_url.unwrap_or(DEFAULT_MASTODON_INSTANCE))?;
    let acct = get_json_checked(
        "mastodon",
        http.get(format!("{origin}/api/v1/accounts/verify_credentials"))
            .bearer_auth(&tokens.access_token),
    )
    .await?;

    let account_id = acct
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("Mastodon verify_credentials response missing id"))?
        .to_string();
    let username = acct
        .get("acct")
        .or_else(|| acct.get("username"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());
    let account_name = acct
        .get("display_name")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .or(username)
        .unwrap_or(&account_id)
        .to_string();
    let picture = acct
        .get("avatar")
        .and_then(Value::as_str)
        .map(str::to_string);
    let followers = acct
        .get("followers_count")
        .and_then(Value::as_i64)
        .and_then(|v| i32::try_from(v).ok())
        .unwrap_or(0);

    Ok(ConnectedAccountData {
        account_id,
        account_name,
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        token_expires_at: tokens.expires_at,
        profile_image_url: picture,
        follower_count: followers,
        metadata: json!({
            "instanceUrl": origin,
            "username": username.unwrap_or_default(),
            "url": acct.get("url").and_then(Value::as_str).unwrap_or_default(),
        }),
    })
}

async fn fetch_google_business_account(
    http: &reqwest::Client,
    tokens: TokenExchangeResult,
) -> AppResult<ConnectedAccountData> {
    let accounts_resp = get_json_checked(
        "google_business",
        http.get(format!("{GOOGLE_BUSINESS_ACCOUNTS_URL}/accounts"))
            .bearer_auth(&tokens.access_token),
    )
    .await
    .ok();

    if let Some(acct) = accounts_resp
        .as_ref()
        .and_then(|d| d.get("accounts"))
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
    {
        if let Some(google_account_name) = acct.get("name").and_then(Value::as_str) {
            let locations_resp = get_json_checked(
                "google_business",
                http.get(format!(
                    "{GOOGLE_BUSINESS_INFO_URL}/{google_account_name}/locations"
                ))
                .bearer_auth(&tokens.access_token)
                .query(&[("readMask", "name,title")]),
            )
            .await
            .ok();

            if let Some(loc) = locations_resp
                .as_ref()
                .and_then(|d| d.get("locations"))
                .and_then(Value::as_array)
                .and_then(|arr| arr.first())
            {
                if let Some(loc_name) = loc.get("name").and_then(Value::as_str) {
                    let title = loc
                        .get("title")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .or_else(|| acct.get("accountName").and_then(Value::as_str))
                        .unwrap_or(loc_name)
                        .to_string();
                    let full_location = if loc_name.starts_with("accounts/") {
                        loc_name.to_string()
                    } else {
                        format!(
                            "{}/{}",
                            google_account_name.trim_end_matches('/'),
                            loc_name.trim_start_matches('/')
                        )
                    };

                    return Ok(ConnectedAccountData {
                        account_id: full_location.clone(),
                        account_name: title,
                        access_token: tokens.access_token,
                        refresh_token: tokens.refresh_token,
                        token_expires_at: tokens.expires_at,
                        profile_image_url: None,
                        follower_count: 0,
                        metadata: json!({
                            "googleAccountName": google_account_name,
                            "locationName": full_location,
                        }),
                    });
                }
            }

            let acct_title = acct
                .get("accountName")
                .and_then(Value::as_str)
                .unwrap_or(google_account_name)
                .to_string();

            return Ok(ConnectedAccountData {
                account_id: google_account_name.to_string(),
                account_name: acct_title,
                access_token: tokens.access_token,
                refresh_token: tokens.refresh_token,
                token_expires_at: tokens.expires_at,
                profile_image_url: None,
                follower_count: 0,
                metadata: json!({
                    "googleAccountName": google_account_name,
                }),
            });
        }
    }

    let userinfo = get_json_checked(
        "google_business",
        http.get(GOOGLE_USERINFO_URL)
            .bearer_auth(&tokens.access_token),
    )
    .await?;
    let account_id = userinfo
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            AppError::bad_request("Google Business Profile account could not be resolved")
        })?
        .to_string();
    let account_name = userinfo
        .get("name")
        .or_else(|| userinfo.get("email"))
        .and_then(Value::as_str)
        .unwrap_or(&account_id)
        .to_string();
    let picture = userinfo
        .get("picture")
        .and_then(Value::as_str)
        .map(str::to_string);

    Ok(ConnectedAccountData {
        account_id,
        account_name,
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        token_expires_at: tokens.expires_at,
        profile_image_url: picture,
        follower_count: 0,
        metadata: json!({}),
    })
}

async fn fetch_discord_account(
    http: &reqwest::Client,
    tokens: TokenExchangeResult,
    guild_id: Option<&str>,
) -> AppResult<ConnectedAccountData> {
    let user = get_json_checked(
        "discord",
        http.get(format!("{DISCORD_API_URL}/users/@me"))
            .bearer_auth(&tokens.access_token),
    )
    .await?;

    let user_id = user
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("Discord user response missing id"))?
        .to_string();
    let username = user
        .get("username")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());
    let account_name = user
        .get("global_name")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .or(username)
        .unwrap_or(&user_id)
        .to_string();
    let avatar = user
        .get("avatar")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(|hash| format!("https://cdn.discordapp.com/avatars/{user_id}/{hash}.png"));

    let mut meta = serde_json::Map::new();
    if let Some(uname) = username {
        meta.insert("username".to_string(), Value::String(uname.to_string()));
    }
    if let Some(gid) = guild_id.map(str::trim).filter(|s| !s.is_empty()) {
        meta.insert("guildId".to_string(), Value::String(gid.to_string()));
    }

    Ok(ConnectedAccountData {
        account_id: guild_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or(user_id),
        account_name,
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        token_expires_at: tokens.expires_at,
        profile_image_url: avatar,
        follower_count: 0,
        metadata: Value::Object(meta),
    })
}

// ---------------------------------------------------------------------------
// Database & Security Helpers
// ---------------------------------------------------------------------------

fn normalize_https_origin(raw: &str, label: &str) -> AppResult<String> {
    let validated = validate_public_url(raw, true)?;
    let parsed = reqwest::Url::parse(&validated)
        .map_err(|_| AppError::bad_request(format!("Invalid {label}")))?;
    let host = parsed
        .host_str()
        .ok_or_else(|| AppError::bad_request(format!("{label} must include a host")))?;
    match parsed.port() {
        Some(port) => Ok(format!("https://{host}:{port}")),
        None => Ok(format!("https://{host}")),
    }
}

async fn ensure_client_in_org(
    db: &sqlx::PgPool,
    organization_id: Uuid,
    client_id: Uuid,
) -> AppResult<()> {
    let exists: Option<(Uuid,)> =
        sqlx::query_as("SELECT id FROM clients WHERE id = $1 AND organization_id = $2 LIMIT 1")
            .bind(client_id)
            .bind(organization_id)
            .fetch_optional(db)
            .await?;

    if exists.is_none() {
        return Err(AppError::bad_request(
            "Specified client was not found in this organization.",
        ));
    }
    Ok(())
}

async fn upsert_social_account(
    db: &sqlx::PgPool,
    organization_id: Uuid,
    client_id: Option<Uuid>,
    platform: &str,
    data: ConnectedAccountData,
) -> AppResult<SocialAccountView> {
    let encrypted_access = encrypt_token(&data.access_token);
    let encrypted_refresh = data.refresh_token.as_deref().map(encrypt_token);
    let encrypted_metadata = encrypt_metadata_secrets(&data.metadata);

    let row: SocialAccountView = sqlx::query_as(
        r#"
        INSERT INTO social_accounts (
            organization_id, client_id, platform, account_name, account_id,
            access_token, refresh_token, token_expires_at, profile_image_url,
            follower_count, is_active, metadata, needs_reconnect, reconnect_reason, reconnect_since
        )
        VALUES (
            $1, $2, $3::social_accounts_platform_enum, $4, $5,
            $6, $7, $8, $9,
            $10, true, $11, false, NULL, NULL
        )
        ON CONFLICT (organization_id, platform, account_id) DO UPDATE SET
            client_id = COALESCE(EXCLUDED.client_id, social_accounts.client_id),
            account_name = EXCLUDED.account_name,
            access_token = EXCLUDED.access_token,
            refresh_token = COALESCE(EXCLUDED.refresh_token, social_accounts.refresh_token),
            token_expires_at = EXCLUDED.token_expires_at,
            profile_image_url = COALESCE(EXCLUDED.profile_image_url, social_accounts.profile_image_url),
            follower_count = CASE
                WHEN EXCLUDED.follower_count > 0 THEN EXCLUDED.follower_count
                ELSE social_accounts.follower_count
            END,
            metadata = COALESCE(social_accounts.metadata, '{}'::jsonb) || EXCLUDED.metadata,
            is_active = true,
            needs_reconnect = false,
            reconnect_reason = NULL,
            reconnect_since = NULL,
            updated_at = NOW()
        RETURNING id, organization_id, client_id, platform::text AS platform, account_name, account_id,
                  profile_image_url, follower_count, is_active, last_synced_at, metadata,
                  needs_reconnect, reconnect_reason, reconnect_since, created_at, updated_at
        "#,
    )
    .bind(organization_id)
    .bind(client_id)
    .bind(platform)
    .bind(data.account_name)
    .bind(data.account_id)
    .bind(encrypted_access)
    .bind(encrypted_refresh)
    .bind(data.token_expires_at)
    .bind(data.profile_image_url)
    .bind(data.follower_count)
    .bind(encrypted_metadata)
    .fetch_one(db)
    .await?;

    Ok(row)
}

fn redact_metadata_secrets(metadata: &mut Option<Value>) {
    if let Some(Value::Object(map)) = metadata {
        map.remove("appPassword");
        map.remove("userAccessToken");
    }
}

// ---------------------------------------------------------------------------
// Unit Tests
// ---------------------------------------------------------------------------

/// Facebook Page scopes, plus the Marketing API ones when `META_ADS_ENABLED` is on.
/// Off by default: asking for permissions Meta has not approved for the app breaks
/// the Facebook sign-in for everyone who is not an app tester.
fn facebook_scopes() -> String {
    let mut scopes = String::from(
        "pages_show_list,pages_read_engagement,pages_manage_posts,pages_manage_metadata,read_insights,public_profile",
    );
    let ads = std::env::var("META_ADS_ENABLED").unwrap_or_default();
    if matches!(
        ads.trim().to_ascii_lowercase().as_str(),
        "1" | "true" | "yes"
    ) {
        scopes.push_str(",ads_read,ads_management");
    }
    scopes
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_state_payload(iat: i64, exp: i64) -> OAuthStatePayload {
        OAuthStatePayload {
            organization_id: Uuid::new_v4(),
            user_id: Uuid::new_v4(),
            platform: "twitter".to_string(),
            client_id: Some(Uuid::new_v4()),
            redirect_uri: "https://api.example.com/api/v1/social-accounts/twitter/callback"
                .to_string(),
            code_verifier: Some("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk".to_string()),
            instance_url: None,
            nonce: "0123456789abcdef".to_string(),
            iat,
            exp,
        }
    }

    #[test]
    fn oauth_state_sign_and_verify_roundtrip() {
        let secret = "super-secret-oauth-signing-key";
        let payload = sample_state_payload(1_700_000_000, 1_700_000_900);

        let token = sign_oauth_state(secret, &payload).expect("sign state");
        assert!(token.contains('.'));

        let verified = verify_oauth_state(secret, &token, 1_700_000_100).expect("verify state");
        assert_eq!(verified, payload);

        // Exact exp boundary is still valid
        let at_boundary =
            verify_oauth_state(secret, &token, 1_700_000_900).expect("valid at exp boundary");
        assert_eq!(at_boundary, payload);
    }

    #[test]
    fn oauth_state_rejects_expired_token() {
        let secret = "super-secret-oauth-signing-key";
        let payload = sample_state_payload(1_700_000_000, 1_700_000_900);
        let token = sign_oauth_state(secret, &payload).expect("sign state");

        let err = verify_oauth_state(secret, &token, 1_700_000_901).unwrap_err();
        assert!(
            err.to_string().to_ascii_lowercase().contains("expired"),
            "unexpected error: {err}"
        );
    }

    #[test]
    fn oauth_state_rejects_tampering_wrong_secret_and_malformed_tokens() {
        let secret = "super-secret-oauth-signing-key";
        let payload = sample_state_payload(1_700_000_000, 1_700_000_900);
        let token = sign_oauth_state(secret, &payload).expect("sign state");

        // Wrong secret
        assert!(verify_oauth_state("different-secret", &token, 1_700_000_100).is_err());

        // Tampered payload
        let (p_part, s_part) = token.split_once('.').expect("dot separator");
        let mut tampered_payload = sample_state_payload(1_700_000_000, 1_700_000_900);
        tampered_payload.platform = "facebook".to_string();
        let forged_p = B64_URL.encode(serde_json::to_vec(&tampered_payload).unwrap());
        assert!(
            verify_oauth_state(secret, &format!("{forged_p}.{s_part}"), 1_700_000_100).is_err()
        );

        // Tampered signature
        let flipped_sig = if let Some(rest) = s_part.strip_prefix('A') {
            format!("B{rest}")
        } else {
            format!("A{}", &s_part[1..])
        };
        assert!(
            verify_oauth_state(secret, &format!("{p_part}.{flipped_sig}"), 1_700_000_100).is_err()
        );

        // Malformed shapes
        assert!(verify_oauth_state(secret, "no-dot-here", 1_700_000_100).is_err());
        assert!(verify_oauth_state(secret, "a.b.c", 1_700_000_100).is_err());
        assert!(verify_oauth_state(secret, ".onlysig", 1_700_000_100).is_err());
        assert!(verify_oauth_state(secret, "onlypayload.", 1_700_000_100).is_err());
    }

    #[test]
    fn pkce_s256_matches_rfc7636_appendix_b_vector() {
        // RFC 7636 Appendix B test vector
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        let expected = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
        assert_eq!(pkce_s256_challenge(verifier), expected);

        let generated = generate_pkce_verifier();
        assert_eq!(generated.len(), 43);
        assert!(generated
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'));
    }

    #[test]
    fn parses_instagram_login_profile_and_prefers_professional_user_id() {
        let me = json!({
            "user_id": "17841400000000001",
            "id": "26000000000000001",
            "username": "soocify",
            "name": "Soocify",
            "account_type": "BUSINESS",
            "profile_picture_url": "https://cdn.example/p.jpg",
            "followers_count": 42
        });
        let (id, name, pic, followers, meta) = parse_instagram_login_profile(&me).unwrap();
        assert_eq!(id, "17841400000000001");
        assert_eq!(name, "Soocify");
        assert_eq!(pic.as_deref(), Some("https://cdn.example/p.jpg"));
        assert_eq!(followers, 42);
        assert_eq!(meta["connectedVia"], "instagram_login");
        assert_eq!(meta["username"], "soocify");

        let (id, name, ..) =
            parse_instagram_login_profile(&json!({"id": 99, "username": "u"})).unwrap();
        assert_eq!((id.as_str(), name.as_str()), ("99", "u"));
        assert!(parse_instagram_login_profile(&json!({"username": "x"})).is_none());
    }

    #[test]
    fn instagram_authorize_url_requests_only_instagram_business_scopes() {
        let url = build_authorize_url(
            "instagram",
            "ig-app-id",
            "https://api.example.com/api/v1/social-accounts/instagram/callback",
            "signed.state",
            None,
            None,
        )
        .unwrap();
        assert!(url.starts_with("https://www.instagram.com/oauth/authorize?"));
        assert!(url.contains("instagram_business_manage_comments"));
        assert!(!url.contains("instagram_manage_comments"));
        assert!(!url.contains("pages_show_list"));
    }

    #[test]
    fn parses_instagram_wrapped_token_response() {
        let ok = parse_token_response(
            "instagram",
            reqwest::StatusCode::OK,
            r#"{"data":[{"access_token":"IGAA-short","user_id":"1784","permissions":"instagram_business_basic"}]}"#,
        )
        .unwrap();
        assert_eq!(ok.access_token, "IGAA-short");
    }

    #[test]
    fn build_authorize_url_generates_valid_urls_for_all_oauth_platforms() {
        let redirect = "https://api.example.com/api/v1/social-accounts/cb";
        let state = "signed.state";
        let challenge = pkce_s256_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk");

        let cases: &[(&str, &str, Option<&str>, Option<&str>)] = &[
            ("facebook", "www.facebook.com", None, None),
            ("instagram", "www.instagram.com", None, None),
            ("threads", "threads.net", None, None),
            ("twitter", "x.com", Some(challenge.as_str()), None),
            ("x", "x.com", Some(challenge.as_str()), None),
            ("linkedin", "www.linkedin.com", None, None),
            ("tiktok", "www.tiktok.com", Some(challenge.as_str()), None),
            ("youtube", "accounts.google.com", None, None),
            ("pinterest", "www.pinterest.com", None, None),
            (
                "mastodon",
                "fosstodon.org",
                None,
                Some("https://fosstodon.org"),
            ),
            ("google_business", "accounts.google.com", None, None),
            ("discord", "discord.com", None, None),
        ];

        for &(platform, expected_host, ch, inst) in cases {
            let built = build_authorize_url(platform, "cid-123", redirect, state, ch, inst)
                .unwrap_or_else(|e| panic!("platform {platform} failed: {e}"));
            let parsed = reqwest::Url::parse(&built).expect("valid url");
            assert_eq!(
                parsed.host_str(),
                Some(expected_host),
                "platform={platform}"
            );

            let pairs: std::collections::HashMap<String, String> =
                parsed.query_pairs().into_owned().collect();
            assert_eq!(pairs.get("state").map(String::as_str), Some(state));
            assert_eq!(
                pairs.get("redirect_uri").map(String::as_str),
                Some(redirect)
            );
            assert_eq!(pairs.get("response_type").map(String::as_str), Some("code"));

            if platform == "tiktok" {
                assert_eq!(pairs.get("client_key").map(String::as_str), Some("cid-123"));
                assert_eq!(
                    pairs.get("code_challenge").map(String::as_str),
                    Some(challenge.as_str())
                );
                assert_eq!(
                    pairs.get("code_challenge_method").map(String::as_str),
                    Some("S256")
                );
            } else {
                assert_eq!(pairs.get("client_id").map(String::as_str), Some("cid-123"));
            }

            if platform == "twitter" || platform == "x" {
                assert_eq!(
                    pairs.get("code_challenge").map(String::as_str),
                    Some(challenge.as_str())
                );
                assert_eq!(
                    pairs.get("code_challenge_method").map(String::as_str),
                    Some("S256")
                );
            }

            if platform == "youtube" || platform == "google_business" {
                assert_eq!(
                    pairs.get("access_type").map(String::as_str),
                    Some("offline")
                );
                assert_eq!(pairs.get("prompt").map(String::as_str), Some("consent"));
            }
        }
    }

    #[test]
    fn build_authorize_url_enforces_pkce_and_rejects_non_oauth_platforms() {
        let redirect = "https://api.example.com/callback";
        assert!(build_authorize_url("twitter", "cid", redirect, "st", None, None).is_err());
        assert!(build_authorize_url("tiktok", "cid", redirect, "st", Some("  "), None).is_err());
        assert!(build_authorize_url("bluesky", "cid", redirect, "st", None, None).is_err());
        assert!(build_authorize_url("whatsapp", "cid", redirect, "st", None, None).is_err());
        assert!(build_authorize_url("unknown_net", "cid", redirect, "st", None, None).is_err());
    }

    #[test]
    fn build_authorize_url_blocks_mastodon_ssrf_vectors() {
        let redirect = "https://api.example.com/callback";
        let blocked = [
            "http://mastodon.social",
            "https://localhost",
            "https://127.0.0.1",
            "https://169.254.169.254",
            "https://10.0.0.1",
            "https://192.168.1.5",
            "https://[::1]",
            "https://user:pass@mastodon.social",
            "https://internal.local",
        ];

        for bad in blocked {
            let res = build_authorize_url("mastodon", "cid", redirect, "st", None, Some(bad));
            assert!(res.is_err(), "expected SSRF rejection for {bad}");
        }

        let ok = build_authorize_url(
            "mastodon",
            "cid",
            redirect,
            "st",
            None,
            Some("https://mastodon.social/extra/path"),
        )
        .expect("public https mastodon instance");
        assert!(ok.starts_with("https://mastodon.social/oauth/authorize?"));
    }

    #[test]
    fn parse_token_response_handles_standard_tiktok_and_error_payloads() {
        let std_tok = parse_token_response(
            "twitter",
            reqwest::StatusCode::OK,
            r#"{"access_token":"at_1","refresh_token":"rt_1","expires_in":7200}"#,
        )
        .expect("standard token");
        assert_eq!(std_tok.access_token, "at_1");
        assert_eq!(std_tok.refresh_token.as_deref(), Some("rt_1"));
        assert!(std_tok.expires_at.is_some());

        let tt_tok = parse_token_response(
            "tiktok",
            reqwest::StatusCode::OK,
            r#"{"data":{"access_token":"tt_at","refresh_token":"tt_rt","expires_in":86400},"error":{"code":"ok","message":""}}"#,
        )
        .expect("tiktok nested token");
        assert_eq!(tt_tok.access_token, "tt_at");
        assert_eq!(tt_tok.refresh_token.as_deref(), Some("tt_rt"));

        assert!(parse_token_response(
            "tiktok",
            reqwest::StatusCode::OK,
            r#"{"error":{"code":"invalid_grant","message":"Expired code"}}"#,
        )
        .is_err());

        assert!(parse_token_response(
            "linkedin",
            reqwest::StatusCode::BAD_REQUEST,
            r#"{"error":"invalid_grant","error_description":"Code expired"}"#,
        )
        .is_err());
    }

    #[test]
    fn oauth_router_merges_with_social_accounts_without_conflict() {
        let _merged: Router<AppState> = Router::new()
            .merge(crate::modules::social_accounts::router())
            .merge(oauth_router());
    }

    #[test]
    fn parse_instagram_business_account_extracts_linked_account() {
        let payload = json!({
            "id": "123456",
            "instagram_business_account": {
                "id": "17841400001",
                "username": "acme_ig",
                "name": "Acme Official",
                "profile_picture_url": "https://cdn.example.com/ig.jpg",
                "followers_count": 4200
            }
        });
        let entry = parse_instagram_business_account("123456", "Acme Page", &payload)
            .expect("should parse linked instagram account");
        assert_eq!(entry.page_id, "123456");
        assert_eq!(entry.page_name, "Acme Page");
        assert_eq!(entry.instagram_id, "17841400001");
        assert_eq!(entry.username, "acme_ig");
        assert_eq!(entry.name, "Acme Official");
        assert_eq!(
            entry.profile_image_url.as_deref(),
            Some("https://cdn.example.com/ig.jpg")
        );
        assert_eq!(entry.follower_count, 4200);

        let without_ig = json!({ "id": "123456" });
        assert!(parse_instagram_business_account("123456", "Acme Page", &without_ig).is_none());
    }
}
