use std::{collections::HashSet, env};

use axum::{
    body::Bytes,
    extract::{Path, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use base64::{
    engine::general_purpose::{STANDARD as BASE64_STD, URL_SAFE_NO_PAD},
    Engine as _,
};
use chrono::{DateTime, TimeZone, Utc};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Sha256;
use sqlx::PgPool;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    auth::random_hex,
    error::{AppError, AppResult},
    response::ApiResponse,
    state::AppState,
};

type HmacSha256 = Hmac<Sha256>;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/webhooks/meta", get(verify_meta).post(receive_meta))
        .route(
            "/webhooks/threads",
            get(verify_threads).post(receive_threads),
        )
        .route("/webhooks/threads/uninstall", post(threads_uninstall))
        .route("/webhooks/threads/delete", post(threads_delete))
        .route("/webhooks/data-deletion/{code}", get(deletion_status))
        .route("/webhooks/x", get(crc_x).post(receive_x))
        .route(
            "/webhooks/linkedin",
            get(verify_linkedin).post(receive_linkedin),
        )
        .route("/webhooks/tiktok", post(receive_tiktok))
        .route(
            "/webhooks/youtube",
            get(verify_youtube).post(receive_youtube),
        )
}

// ---------------------------------------------------------------------------
// DTOs & Models
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct HubVerifyQuery {
    #[serde(rename = "hub.mode")]
    pub mode: Option<String>,
    #[serde(rename = "hub.verify_token")]
    pub verify_token: Option<String>,
    #[serde(rename = "hub.challenge")]
    pub challenge: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct XCrcQuery {
    pub crc_token: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct LinkedInChallengeQuery {
    #[serde(rename = "challengeCode")]
    pub challenge_code: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct WebhookAckView {
    pub received: bool,
}

#[derive(Debug, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct DataDeletionStatusView {
    pub code: String,
    pub platform: String,
    pub status: String,
    pub requested_at: DateTime<Utc>,
    pub completed_at: DateTime<Utc>,
}

#[derive(Debug, Clone)]
pub struct MetaSignedRequest {
    pub user_id: String,
    pub algorithm: Option<String>,
    pub issued_at: Option<i64>,
}

#[derive(Debug, sqlx::FromRow)]
struct AccountLookupRow {
    id: Uuid,
    organization_id: Uuid,
    platform: String,
    account_id: String,
    account_name: String,
}

struct InboundThread {
    channel: &'static str,
    external_id: String,
    participant_external_id: Option<String>,
    participant_name: Option<String>,
    subject: Option<String>,
    permalink_url: Option<String>,
    metadata: Value,
    messages: Vec<InboundMessage>,
}

struct InboundMessage {
    external_id: String,
    text: String,
    author_external_id: Option<String>,
    author_name: Option<String>,
    from_me: bool,
    media_urls: Vec<String>,
    parent_external_id: Option<String>,
    sent_at: DateTime<Utc>,
    metadata: Value,
}

// ---------------------------------------------------------------------------
// Crypto / Signature Verification Helpers
// ---------------------------------------------------------------------------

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

/// Verifies `X-Hub-Signature-256: sha256=<hex>` in constant time.
pub fn verify_hmac_sha256_hex(secret: &str, raw_body: &[u8], signature: Option<&str>) -> bool {
    if secret.is_empty() {
        return false;
    }
    let Some(sig) = signature else {
        return false;
    };
    let Some(hex_part) = sig.strip_prefix("sha256=") else {
        return false;
    };
    let Ok(received) = hex::decode(hex_part.trim()) else {
        return false;
    };
    let mut mac =
        HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key length");
    mac.update(raw_body);
    let expected = mac.finalize().into_bytes();
    constant_time_eq(&expected, &received)
}

/// Verifies Meta webhook signature against any configured Meta app secret.
pub fn verify_meta_signature(secrets: &[String], raw_body: &[u8], signature: Option<&str>) -> bool {
    if secrets.is_empty() {
        return false;
    }
    secrets
        .iter()
        .any(|secret| verify_hmac_sha256_hex(secret, raw_body, signature))
}

/// Computes X Account Activity CRC `response_token`: `sha256=<base64(HMAC-SHA256(secret, crc_token))>`.
pub fn compute_x_crc_response(secret: &str, crc_token: &str) -> Option<String> {
    if secret.is_empty() || crc_token.is_empty() {
        return None;
    }
    let mut mac =
        HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key length");
    mac.update(crc_token.as_bytes());
    let digest = mac.finalize().into_bytes();
    Some(format!("sha256={}", BASE64_STD.encode(digest)))
}

/// Verifies `x-twitter-webhooks-signature: sha256=<base64>` in constant time.
pub fn verify_x_signature(secret: &str, raw_body: &[u8], signature: Option<&str>) -> bool {
    if secret.is_empty() {
        return false;
    }
    let Some(sig) = signature else {
        return false;
    };
    if !sig.starts_with("sha256=") {
        return false;
    }
    let mut mac =
        HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key length");
    mac.update(raw_body);
    let expected = format!("sha256={}", BASE64_STD.encode(mac.finalize().into_bytes()));
    constant_time_eq(expected.as_bytes(), sig.as_bytes())
}

/// Verifies Meta `signed_request` (`base64url(sig).base64url(json_payload)`) for Threads callbacks.
pub fn parse_meta_signed_request(
    secret: &str,
    signed_request: &str,
) -> Result<MetaSignedRequest, AppError> {
    if secret.is_empty() {
        return Err(AppError::bad_request("Threads is not configured"));
    }
    let (encoded_sig, encoded_payload) = signed_request
        .split_once('.')
        .ok_or_else(|| AppError::bad_request("Invalid signed_request"))?;
    if encoded_sig.is_empty() || encoded_payload.is_empty() {
        return Err(AppError::bad_request("Invalid signed_request"));
    }

    let received = URL_SAFE_NO_PAD
        .decode(encoded_sig.trim_end_matches('='))
        .map_err(|_| AppError::bad_request("Invalid signed_request"))?;
    let mut mac =
        HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key length");
    mac.update(encoded_payload.as_bytes());
    let expected = mac.finalize().into_bytes();

    if !constant_time_eq(&expected, &received) {
        return Err(AppError::bad_request("Invalid signature"));
    }

    let payload_bytes = URL_SAFE_NO_PAD
        .decode(encoded_payload.trim_end_matches('='))
        .map_err(|_| AppError::bad_request("Invalid signed_request"))?;
    let payload: Value = serde_json::from_slice(&payload_bytes)
        .map_err(|_| AppError::bad_request("Invalid signed_request"))?;

    if let Some(alg) = payload.get("algorithm").and_then(Value::as_str) {
        if !alg.eq_ignore_ascii_case("HMAC-SHA256") {
            return Err(AppError::bad_request("Unexpected algorithm"));
        }
    }

    let user_id = payload
        .get("user_id")
        .and_then(|v| {
            v.as_str()
                .map(str::to_string)
                .or_else(|| v.as_i64().map(|n| n.to_string()))
        })
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("Missing user_id"))?;

    Ok(MetaSignedRequest {
        user_id,
        algorithm: payload
            .get("algorithm")
            .and_then(Value::as_str)
            .map(str::to_string),
        issued_at: payload.get("issued_at").and_then(Value::as_i64),
    })
}

/// Computes LinkedIn webhook challenge response (`hex(HMAC-SHA256(secret, challengeCode))`).
pub fn compute_linkedin_challenge_response(secret: &str, challenge_code: &str) -> Option<String> {
    if secret.is_empty() || challenge_code.is_empty() {
        return None;
    }
    let mut mac =
        HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key length");
    mac.update(challenge_code.as_bytes());
    Some(hex::encode(mac.finalize().into_bytes()))
}

/// Verifies LinkedIn `X-LI-Signature: hmacsha256=<hex>`.
pub fn verify_linkedin_signature(secret: &str, raw_body: &[u8], signature: Option<&str>) -> bool {
    if secret.is_empty() {
        return false;
    }
    let Some(sig) = signature else {
        return false;
    };
    let hex_part = sig
        .strip_prefix("hmacsha256=")
        .or_else(|| sig.strip_prefix("sha256="))
        .unwrap_or(sig);
    let Ok(received) = hex::decode(hex_part.trim()) else {
        return false;
    };
    let mut mac =
        HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key length");
    mac.update(raw_body);
    let expected = mac.finalize().into_bytes();
    constant_time_eq(&expected, &received)
}

/// Verifies TikTok webhook signature (`t=<ts>,s=<hex>` over `<ts>.<raw_body>`, or `sha256=<hex>`).
pub fn verify_tiktok_signature(secret: &str, raw_body: &[u8], signature: Option<&str>) -> bool {
    if secret.is_empty() {
        return false;
    }
    let Some(sig) = signature else {
        return false;
    };
    if sig.starts_with("sha256=") {
        return verify_hmac_sha256_hex(secret, raw_body, Some(sig));
    }

    let mut ts: Option<&str> = None;
    let mut sig_hex: Option<&str> = None;
    for part in sig.split(',') {
        if let Some((k, v)) = part.trim().split_once('=') {
            match k.trim() {
                "t" => ts = Some(v.trim()),
                "s" => sig_hex = Some(v.trim()),
                _ => {}
            }
        }
    }
    let (Some(ts), Some(sig_hex)) = (ts, sig_hex) else {
        return false;
    };
    let Ok(received) = hex::decode(sig_hex) else {
        return false;
    };
    let mut mac =
        HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key length");
    mac.update(ts.as_bytes());
    mac.update(b".");
    mac.update(raw_body);
    let expected = mac.finalize().into_bytes();
    constant_time_eq(&expected, &received)
}

fn env_non_empty(key: &str) -> Option<String> {
    env::var(key)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

fn header_str<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name).and_then(|v| v.to_str().ok())
}

// ---------------------------------------------------------------------------
// Meta Webhook Handlers (Facebook, Instagram, WhatsApp Cloud API)
// ---------------------------------------------------------------------------

pub async fn verify_meta(Query(q): Query<HubVerifyQuery>) -> Response {
    let expected = env_non_empty("META_WEBHOOK_VERIFY_TOKEN");
    if q.mode.as_deref() == Some("subscribe")
        && expected.is_some()
        && q.verify_token.as_deref() == expected.as_deref()
    {
        let challenge = q.challenge.unwrap_or_default();
        return (
            StatusCode::OK,
            [(header::CONTENT_TYPE, "text/plain; charset=utf-8")],
            challenge,
        )
            .into_response();
    }
    AppError::forbidden("Verification failed").into_response()
}

pub async fn receive_meta(
    State(state): State<AppState>,
    headers: HeaderMap,
    raw_body: Bytes,
) -> AppResult<ApiResponse<WebhookAckView>> {
    // Page/WhatsApp events are signed with the Facebook app secret; Instagram Login
    // events with the Instagram app secret (either env name).
    let secrets: Vec<String> = [
        "FACEBOOK_APP_SECRET",
        "META_APP_SECRET",
        "INSTAGRAM_APP_SECRET",
        "INSTAGRAM_CLIENT_SECRET",
    ]
    .into_iter()
    .filter_map(env_non_empty)
    .collect();

    let sig = header_str(&headers, "x-hub-signature-256");
    if !verify_meta_signature(&secrets, &raw_body, sig) {
        return Err(AppError::forbidden("Invalid signature"));
    }

    if let Ok(payload) = serde_json::from_slice::<Value>(&raw_body) {
        if let Err(err) = handle_meta_payload(&state, &payload).await {
            tracing::error!(error = %err, "Meta webhook handling failed");
        }
    }

    Ok(ApiResponse::ok(WebhookAckView { received: true }))
}

// ---------------------------------------------------------------------------
// Threads Webhook & Compliance Callbacks
// ---------------------------------------------------------------------------

pub async fn verify_threads(Query(q): Query<HubVerifyQuery>) -> Response {
    let expected = env_non_empty("THREADS_WEBHOOK_VERIFY_TOKEN")
        .or_else(|| env_non_empty("META_WEBHOOK_VERIFY_TOKEN"));
    if q.mode.as_deref() == Some("subscribe")
        && expected.is_some()
        && q.verify_token.as_deref() == expected.as_deref()
    {
        let challenge = q.challenge.unwrap_or_default();
        return (
            StatusCode::OK,
            [(header::CONTENT_TYPE, "text/plain; charset=utf-8")],
            challenge,
        )
            .into_response();
    }
    AppError::forbidden("Verification failed").into_response()
}

pub async fn receive_threads(
    State(state): State<AppState>,
    headers: HeaderMap,
    raw_body: Bytes,
) -> AppResult<ApiResponse<WebhookAckView>> {
    let secret = env_non_empty("THREADS_APP_SECRET").unwrap_or_default();
    let sig = header_str(&headers, "x-hub-signature-256");
    if !verify_hmac_sha256_hex(&secret, &raw_body, sig) {
        return Err(AppError::forbidden("Invalid signature"));
    }

    if let Ok(payload) = serde_json::from_slice::<Value>(&raw_body) {
        let mut ids = HashSet::new();
        if let Some(tid) = payload.get("target_id").and_then(value_to_string) {
            ids.insert(tid);
        }
        if let Some(values) = payload.get("values").and_then(Value::as_array) {
            for v in values {
                let owner = v
                    .pointer("/value/root_post/owner_id")
                    .or_else(|| v.pointer("/value/owner_id"))
                    .and_then(value_to_string);
                if let Some(o) = owner {
                    ids.insert(o);
                }
            }
        }
        if let Some(entries) = payload.get("entry").and_then(Value::as_array) {
            for entry in entries {
                if let Some(id) = entry.get("id").and_then(value_to_string) {
                    ids.insert(id);
                }
            }
        }
        let _ = nudge_accounts(&state, "threads", &ids).await;
    }

    Ok(ApiResponse::ok(WebhookAckView { received: true }))
}

pub async fn threads_uninstall(
    State(state): State<AppState>,
    headers: HeaderMap,
    raw_body: Bytes,
) -> AppResult<ApiResponse<WebhookAckView>> {
    let signed_request = extract_signed_request(&headers, &raw_body)
        .ok_or_else(|| AppError::bad_request("Missing signed_request"))?;
    let secret = env_non_empty("THREADS_APP_SECRET").unwrap_or_default();
    let parsed = parse_meta_signed_request(&secret, &signed_request)?;

    sqlx::query(
        r#"
        UPDATE social_accounts
           SET access_token = '',
               refresh_token = NULL,
               needs_reconnect = true,
               reconnect_reason = 'Soocify was removed from this Threads account in Threads settings. Reconnect it to keep posting.',
               reconnect_since = COALESCE(reconnect_since, NOW()),
               updated_at = NOW()
         WHERE platform::text = 'threads' AND account_id = $1
        "#,
    )
    .bind(&parsed.user_id)
    .execute(&state.db)
    .await?;

    Ok(ApiResponse::ok(WebhookAckView { received: true }))
}

/// Returns raw JSON `{ url, confirmation_code }` without envelope as Meta requires.
pub async fn threads_delete(
    State(state): State<AppState>,
    headers: HeaderMap,
    raw_body: Bytes,
) -> AppResult<Json<Value>> {
    let signed_request = extract_signed_request(&headers, &raw_body)
        .ok_or_else(|| AppError::bad_request("Missing signed_request"))?;
    let secret = env_non_empty("THREADS_APP_SECRET").unwrap_or_default();
    let parsed = parse_meta_signed_request(&secret, &signed_request)?;

    let mut tx = state.db.begin().await?;
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM social_accounts WHERE platform::text = 'threads' AND account_id = $1",
    )
    .bind(&parsed.user_id)
    .fetch_all(&mut *tx)
    .await?;

    if !ids.is_empty() {
        sqlx::query("DELETE FROM inbox_threads WHERE social_account_id = ANY($1)")
            .bind(&ids)
            .execute(&mut *tx)
            .await?;

        sqlx::query(
            r#"
            UPDATE social_accounts
               SET access_token = '',
                   refresh_token = NULL,
                   account_name = 'Deleted Threads account',
                   profile_image_url = NULL,
                   metadata = '{}'::jsonb,
                   is_active = false,
                   needs_reconnect = true,
                   reconnect_reason = 'This Threads account asked for its data to be deleted.',
                   reconnect_since = COALESCE(reconnect_since, NOW()),
                   updated_at = NOW()
             WHERE id = ANY($1)
            "#,
        )
        .bind(&ids)
        .execute(&mut *tx)
        .await?;
    }

    let code = random_hex(9);
    sqlx::query(
        r#"
        INSERT INTO webhook_data_deletions (
            confirmation_code, platform, external_user_id, status, accounts_affected
        )
        VALUES ($1, 'threads', $2, 'completed', $3)
        "#,
    )
    .bind(&code)
    .bind(&parsed.user_id)
    .bind(ids.len() as i32)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    let frontend = state.config.frontend_url.trim_end_matches('/');
    Ok(Json(json!({
        "url": format!("{frontend}/data-deletion?code={code}"),
        "confirmation_code": code,
    })))
}

pub async fn deletion_status(
    State(state): State<AppState>,
    Path(code): Path<String>,
) -> AppResult<ApiResponse<DataDeletionStatusView>> {
    let valid_code = (6..=40).contains(&code.len())
        && code
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    if !valid_code {
        return Err(AppError::not_found("Unknown confirmation code"));
    }

    let row: Option<DataDeletionStatusView> = sqlx::query_as(
        r#"
        SELECT confirmation_code AS code, platform, status, requested_at, completed_at
          FROM webhook_data_deletions
         WHERE confirmation_code = $1
         LIMIT 1
        "#,
    )
    .bind(&code)
    .fetch_optional(&state.db)
    .await?;

    let row = row.ok_or_else(|| AppError::not_found("Unknown confirmation code"))?;
    Ok(ApiResponse::ok(row))
}

// ---------------------------------------------------------------------------
// X (Twitter) Account Activity Webhooks
// ---------------------------------------------------------------------------

/// Returns raw JSON `{ response_token: "sha256=..." }` as X expects.
pub async fn crc_x(Query(q): Query<XCrcQuery>) -> Response {
    let secret = env_non_empty("X_CONSUMER_SECRET").unwrap_or_default();
    let crc = q.crc_token.as_deref().unwrap_or("");
    match compute_x_crc_response(&secret, crc) {
        Some(token) => (StatusCode::OK, Json(json!({ "response_token": token }))).into_response(),
        None => AppError::forbidden("X webhooks are not configured").into_response(),
    }
}

pub async fn receive_x(
    State(state): State<AppState>,
    headers: HeaderMap,
    raw_body: Bytes,
) -> AppResult<ApiResponse<WebhookAckView>> {
    let secret = env_non_empty("X_CONSUMER_SECRET").unwrap_or_default();
    let sig = header_str(&headers, "x-twitter-webhooks-signature");
    if !verify_x_signature(&secret, &raw_body, sig) {
        return Err(AppError::forbidden("Invalid signature"));
    }

    if let Ok(payload) = serde_json::from_slice::<Value>(&raw_body) {
        if let Some(for_user_id) = payload.get("for_user_id").and_then(value_to_string) {
            if let Ok(Some(account)) =
                find_account_by_external_id(&state.db, "twitter", &for_user_id).await
            {
                // Ingest direct_message_events if present
                if let Some(dm_events) = payload
                    .get("direct_message_events")
                    .and_then(Value::as_array)
                {
                    for ev in dm_events {
                        if let Some(thread) = parse_x_dm_event(ev, &account.account_id) {
                            let _ = ingest_thread(&state, &account, thread).await;
                        }
                    }
                }
                // Ingest tweet_create_events (replies/mentions) if present
                if let Some(tweets) = payload.get("tweet_create_events").and_then(Value::as_array) {
                    for tw in tweets {
                        if let Some(thread) = parse_x_tweet_event(tw, &account.account_id) {
                            let _ = ingest_thread(&state, &account, thread).await;
                        }
                    }
                }
                let mut ids = HashSet::new();
                ids.insert(for_user_id);
                let _ = nudge_accounts(&state, "twitter", &ids).await;
            }
        }
    }

    Ok(ApiResponse::ok(WebhookAckView { received: true }))
}

// ---------------------------------------------------------------------------
// LinkedIn, TikTok, and YouTube Webhooks
// ---------------------------------------------------------------------------

pub async fn verify_linkedin(Query(q): Query<LinkedInChallengeQuery>) -> Response {
    let secret = env_non_empty("LINKEDIN_CLIENT_SECRET").unwrap_or_default();
    let code = q.challenge_code.as_deref().unwrap_or("");
    match compute_linkedin_challenge_response(&secret, code) {
        Some(resp) => (
            StatusCode::OK,
            Json(json!({
                "challengeCode": code,
                "challengeResponse": resp,
            })),
        )
            .into_response(),
        None => AppError::forbidden("LinkedIn webhooks are not configured").into_response(),
    }
}

pub async fn receive_linkedin(
    State(state): State<AppState>,
    headers: HeaderMap,
    raw_body: Bytes,
) -> AppResult<ApiResponse<WebhookAckView>> {
    let secret = env_non_empty("LINKEDIN_CLIENT_SECRET").unwrap_or_default();
    let sig = header_str(&headers, "x-li-signature");
    if !verify_linkedin_signature(&secret, &raw_body, sig) {
        return Err(AppError::forbidden("Invalid signature"));
    }

    if let Ok(payload) = serde_json::from_slice::<Value>(&raw_body) {
        let mut ids = HashSet::new();
        for key in ["organizationId", "organization", "owner", "accountId"] {
            if let Some(id) = payload.get(key).and_then(value_to_string) {
                ids.insert(id);
            }
        }
        let _ = nudge_accounts(&state, "linkedin", &ids).await;
    }

    Ok(ApiResponse::ok(WebhookAckView { received: true }))
}

pub async fn receive_tiktok(
    State(state): State<AppState>,
    headers: HeaderMap,
    raw_body: Bytes,
) -> AppResult<ApiResponse<WebhookAckView>> {
    let secret = env_non_empty("TIKTOK_CLIENT_SECRET").unwrap_or_default();
    let sig = header_str(&headers, "tiktok-signature")
        .or_else(|| header_str(&headers, "x-tiktok-signature"));
    if !verify_tiktok_signature(&secret, &raw_body, sig) {
        return Err(AppError::forbidden("Invalid signature"));
    }

    if let Ok(payload) = serde_json::from_slice::<Value>(&raw_body) {
        let mut ids = HashSet::new();
        for ptr in ["/user_openid", "/open_id", "/content/open_id"] {
            if let Some(id) = payload.pointer(ptr).and_then(value_to_string) {
                ids.insert(id);
            }
        }
        let _ = nudge_accounts(&state, "tiktok", &ids).await;
    }

    Ok(ApiResponse::ok(WebhookAckView { received: true }))
}

pub async fn verify_youtube(Query(q): Query<HubVerifyQuery>) -> Response {
    let expected = env_non_empty("YOUTUBE_WEBHOOK_VERIFY_TOKEN");
    let token_ok = match expected.as_deref() {
        Some(exp) => q.verify_token.as_deref() == Some(exp),
        None => true,
    };

    if matches!(q.mode.as_deref(), Some("subscribe") | Some("unsubscribe")) && token_ok {
        let challenge = q.challenge.unwrap_or_default();
        return (
            StatusCode::OK,
            [(header::CONTENT_TYPE, "text/plain; charset=utf-8")],
            challenge,
        )
            .into_response();
    }
    AppError::forbidden("Verification failed").into_response()
}

pub async fn receive_youtube(
    State(state): State<AppState>,
    headers: HeaderMap,
    raw_body: Bytes,
) -> AppResult<ApiResponse<WebhookAckView>> {
    if let Some(secret) = env_non_empty("YOUTUBE_WEBHOOK_SECRET") {
        let sig = header_str(&headers, "x-hub-signature-256")
            .or_else(|| header_str(&headers, "x-hub-signature"));
        if !verify_hmac_sha256_hex(&secret, &raw_body, sig) {
            return Err(AppError::forbidden("Invalid signature"));
        }
    }

    // Extract channel ID from JSON or Atom XML (`<yt:channelId>...</yt:channelId>`)
    let mut ids = HashSet::new();
    if let Ok(payload) = serde_json::from_slice::<Value>(&raw_body) {
        if let Some(cid) = payload.get("channelId").and_then(value_to_string) {
            ids.insert(cid);
        }
    } else if let Ok(xml) = std::str::from_utf8(&raw_body) {
        if let Some(start) = xml.find("<yt:channelId>") {
            let rest = &xml[start + "<yt:channelId>".len()..];
            if let Some(end) = rest.find("</yt:channelId>") {
                let cid = rest[..end].trim();
                if !cid.is_empty() {
                    ids.insert(cid.to_string());
                }
            }
        }
    }

    if !ids.is_empty() {
        let _ = nudge_accounts(&state, "youtube", &ids).await;
    }

    Ok(ApiResponse::ok(WebhookAckView { received: true }))
}

// ---------------------------------------------------------------------------
// Meta Payload Ingestion Logic
// ---------------------------------------------------------------------------

async fn handle_meta_payload(state: &AppState, payload: &Value) -> AppResult<()> {
    if payload.get("object").and_then(Value::as_str) == Some("whatsapp_business_account") {
        return handle_whatsapp_payload(state, payload).await;
    }

    let platform = if payload.get("object").and_then(Value::as_str) == Some("instagram") {
        "instagram"
    } else {
        "facebook"
    };

    let Some(entries) = payload.get("entry").and_then(Value::as_array) else {
        return Ok(());
    };

    for entry in entries {
        let Some(entry_id) = entry.get("id").and_then(value_to_string) else {
            continue;
        };
        let Some(account) = find_account_by_external_id(&state.db, platform, &entry_id).await?
        else {
            continue;
        };

        if let Some(changes) = entry.get("changes").and_then(Value::as_array) {
            for change in changes {
                if let Some(thread) = parse_meta_comment_change(change, &account.account_id) {
                    let _ = ingest_thread(state, &account, thread).await;
                }
            }
        }

        if let Some(messaging) = entry.get("messaging").and_then(Value::as_array) {
            for event in messaging {
                if let Some(thread) = parse_meta_dm_event(event, &account.account_id) {
                    let _ = ingest_thread(state, &account, thread).await;
                }
            }
        }
    }

    Ok(())
}

async fn handle_whatsapp_payload(state: &AppState, payload: &Value) -> AppResult<()> {
    let Some(entries) = payload.get("entry").and_then(Value::as_array) else {
        return Ok(());
    };

    for entry in entries {
        let Some(changes) = entry.get("changes").and_then(Value::as_array) else {
            continue;
        };
        for change in changes {
            let field = change.get("field").and_then(Value::as_str).unwrap_or("");
            let Some(value) = change.get("value") else {
                continue;
            };
            let Some(phone_number_id) = value
                .pointer("/metadata/phone_number_id")
                .and_then(value_to_string)
            else {
                continue;
            };
            let Some(account) =
                find_account_by_external_id(&state.db, "whatsapp", &phone_number_id).await?
            else {
                continue;
            };

            match field {
                "messages" => {
                    let Some(messages) = value.get("messages").and_then(Value::as_array) else {
                        continue;
                    };
                    for msg in messages {
                        let Some(from) = msg.get("from").and_then(value_to_string) else {
                            continue;
                        };
                        let Some(msg_id) = msg.get("id").and_then(value_to_string) else {
                            continue;
                        };
                        let name = find_whatsapp_contact_name(value, &from)
                            .unwrap_or_else(|| from.clone());
                        let thread = InboundThread {
                            channel: "dm",
                            external_id: from.clone(),
                            participant_external_id: Some(from.clone()),
                            participant_name: Some(name.clone()),
                            subject: None,
                            permalink_url: None,
                            metadata: json!({}),
                            messages: vec![InboundMessage {
                                external_id: msg_id,
                                text: whatsapp_message_text(msg),
                                author_external_id: Some(from),
                                author_name: Some(name),
                                from_me: false,
                                media_urls: Vec::new(),
                                parent_external_id: None,
                                sent_at: parse_unix_seconds(msg.get("timestamp")),
                                metadata: json!({ "type": msg.get("type") }),
                            }],
                        };
                        let _ = ingest_thread(state, &account, thread).await;
                    }
                }
                "smb_message_echoes" => {
                    let Some(echoes) = value.get("message_echoes").and_then(Value::as_array) else {
                        continue;
                    };
                    for echo in echoes {
                        let (Some(to), Some(echo_id)) = (
                            echo.get("to").and_then(value_to_string),
                            echo.get("id").and_then(value_to_string),
                        ) else {
                            continue;
                        };
                        let name = find_whatsapp_contact_name(value, &to);
                        let thread = InboundThread {
                            channel: "dm",
                            external_id: to.clone(),
                            participant_external_id: Some(to),
                            participant_name: name,
                            subject: None,
                            permalink_url: None,
                            metadata: json!({}),
                            messages: vec![InboundMessage {
                                external_id: echo_id,
                                text: whatsapp_message_text(echo),
                                author_external_id: Some(
                                    echo.get("from")
                                        .and_then(value_to_string)
                                        .unwrap_or_else(|| phone_number_id.clone()),
                                ),
                                author_name: Some(account.account_name.clone()),
                                from_me: true,
                                media_urls: Vec::new(),
                                parent_external_id: None,
                                sent_at: parse_unix_seconds(echo.get("timestamp")),
                                metadata: json!({
                                    "type": echo.get("type"),
                                    "source": "whatsapp_business_app"
                                }),
                            }],
                        };
                        let _ = ingest_thread(state, &account, thread).await;
                    }
                }
                _ => {}
            }
        }
    }

    Ok(())
}

fn find_whatsapp_contact_name(value: &Value, wa_id: &str) -> Option<String> {
    value
        .get("contacts")
        .and_then(Value::as_array)?
        .iter()
        .find(|c| c.get("wa_id").and_then(Value::as_str) == Some(wa_id))
        .and_then(|c| c.pointer("/profile/name"))
        .and_then(Value::as_str)
        .map(str::to_string)
}

fn whatsapp_message_text(message: &Value) -> String {
    let kind = message
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    match kind {
        "text" => message
            .pointer("/text/body")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        "button" => message
            .pointer("/button/text")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        "interactive" => message
            .pointer("/interactive/button_reply/title")
            .or_else(|| message.pointer("/interactive/list_reply/title"))
            .and_then(Value::as_str)
            .unwrap_or("[interactive reply]")
            .to_string(),
        "image" | "video" | "document" | "audio" => message
            .get(kind)
            .and_then(|v| v.get("caption"))
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| format!("[{kind}]")),
        "location" => {
            let label = message
                .pointer("/location/name")
                .and_then(value_to_string)
                .or_else(|| {
                    message
                        .pointer("/location/latitude")
                        .and_then(value_to_string)
                })
                .unwrap_or_else(|| "shared".to_string());
            format!("[location: {label}]")
        }
        other => format!("[{other}]"),
    }
}

fn parse_meta_comment_change(change: &Value, account_id: &str) -> Option<InboundThread> {
    let value = change.get("value")?;
    let field = change.get("field").and_then(Value::as_str).unwrap_or("");

    if field == "mention" || field == "mentions" {
        let post_id = value
            .get("media_id")
            .or_else(|| value.get("post_id"))
            .or_else(|| value.get("comment_id"))
            .or_else(|| value.get("id"))
            .and_then(value_to_string)?;
        let item_id = value
            .get("comment_id")
            .or_else(|| value.get("media_id"))
            .or_else(|| value.get("post_id"))
            .or_else(|| value.get("id"))
            .and_then(value_to_string)?;
        let author_id = value
            .get("sender_id")
            .or_else(|| value.pointer("/from/id"))
            .and_then(value_to_string);
        let author_name = value
            .get("sender_name")
            .or_else(|| value.pointer("/from/name"))
            .or_else(|| value.pointer("/from/username"))
            .and_then(Value::as_str)
            .unwrap_or("Social user")
            .to_string();
        let default_text = if field == "mentions" {
            "Mentioned your Instagram account"
        } else {
            "Mentioned your Page"
        };
        let text = value
            .get("message")
            .or_else(|| value.get("text"))
            .and_then(Value::as_str)
            .unwrap_or(default_text)
            .to_string();

        return Some(InboundThread {
            channel: "comment",
            external_id: post_id,
            participant_external_id: author_id.clone(),
            participant_name: Some(author_name.clone()),
            subject: Some(if field == "mentions" {
                "Instagram Mention".to_string()
            } else {
                "Page Mention".to_string()
            }),
            permalink_url: value
                .get("permalink_url")
                .and_then(Value::as_str)
                .map(str::to_string),
            metadata: json!({}),
            messages: vec![InboundMessage {
                external_id: item_id,
                text,
                from_me: author_id.as_deref() == Some(account_id),
                author_external_id: author_id,
                author_name: Some(author_name),
                media_urls: Vec::new(),
                parent_external_id: None,
                sent_at: parse_unix_seconds(value.get("created_time")),
                metadata: json!({}),
            }],
        });
    }

    let is_comment = field == "comments"
        || (field == "feed" && value.get("item").and_then(Value::as_str) == Some("comment"));
    if !is_comment {
        return None;
    }
    if let Some(verb) = value.get("verb").and_then(Value::as_str) {
        if verb != "add" {
            return None;
        }
    }

    let comment_id = value
        .get("comment_id")
        .or_else(|| value.get("id"))
        .and_then(value_to_string)?;
    let post_id = value
        .get("post_id")
        .or_else(|| value.pointer("/media/id"))
        .or_else(|| value.get("parent_id"))
        .and_then(value_to_string)?;

    let is_ig_comment = field == "comments" && value.pointer("/media/id").is_some();
    let parent_id = value.get("parent_id").and_then(value_to_string);
    let top_level_comment_id = match parent_id.as_deref() {
        Some(p) if p != post_id => p.to_string(),
        _ => comment_id.clone(),
    };
    let thread_external_id = if is_ig_comment {
        top_level_comment_id.clone()
    } else {
        post_id.clone()
    };

    let author_id = value.pointer("/from/id").and_then(value_to_string);
    let author_name = value
        .pointer("/from/name")
        .or_else(|| value.pointer("/from/username"))
        .and_then(Value::as_str)
        .map(str::to_string);

    let metadata = if is_ig_comment {
        json!({ "mediaId": post_id, "commentId": top_level_comment_id })
    } else {
        json!({})
    };

    Some(InboundThread {
        channel: "comment",
        external_id: thread_external_id,
        participant_external_id: author_id.clone(),
        participant_name: author_name.clone(),
        subject: None,
        permalink_url: value
            .get("permalink_url")
            .and_then(Value::as_str)
            .map(str::to_string),
        metadata,
        messages: vec![InboundMessage {
            external_id: comment_id,
            text: value
                .get("message")
                .or_else(|| value.get("text"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            from_me: author_id.as_deref() == Some(account_id),
            author_external_id: author_id,
            author_name,
            media_urls: Vec::new(),
            parent_external_id: parent_id.filter(|p| p != &post_id),
            sent_at: parse_unix_seconds(value.get("created_time")),
            metadata: json!({}),
        }],
    })
}

fn parse_meta_dm_event(event: &Value, account_id: &str) -> Option<InboundThread> {
    let message = event.get("message")?;
    let mid = message.get("mid").and_then(value_to_string)?;
    let sender_id = event.pointer("/sender/id").and_then(value_to_string);
    let recipient_id = event.pointer("/recipient/id").and_then(value_to_string);
    let from_me = sender_id.as_deref() == Some(account_id);
    let participant_id = if from_me {
        recipient_id?
    } else {
        sender_id.clone()?
    };

    let media_urls: Vec<String> = message
        .get("attachments")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|a| a.pointer("/payload/url").and_then(Value::as_str))
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();

    Some(InboundThread {
        channel: "dm",
        external_id: participant_id.clone(),
        participant_external_id: Some(participant_id),
        participant_name: None,
        subject: None,
        permalink_url: None,
        metadata: json!({}),
        messages: vec![InboundMessage {
            external_id: mid,
            text: message
                .get("text")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            author_external_id: sender_id,
            author_name: None,
            from_me,
            media_urls,
            parent_external_id: None,
            sent_at: parse_unix_millis(event.get("timestamp")),
            metadata: json!({}),
        }],
    })
}

fn parse_x_dm_event(ev: &Value, account_id: &str) -> Option<InboundThread> {
    let msg_id = ev.get("id").and_then(value_to_string)?;
    let sender_id = ev
        .pointer("/message_create/sender_id")
        .and_then(value_to_string)?;
    let recipient_id = ev
        .pointer("/message_create/target/recipient_id")
        .and_then(value_to_string);
    let from_me = sender_id == account_id;
    let participant_id = if from_me {
        recipient_id?
    } else {
        sender_id.clone()
    };
    let text = ev
        .pointer("/message_create/message_data/text")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    Some(InboundThread {
        channel: "dm",
        external_id: participant_id.clone(),
        participant_external_id: Some(participant_id),
        participant_name: None,
        subject: None,
        permalink_url: None,
        metadata: json!({}),
        messages: vec![InboundMessage {
            external_id: msg_id,
            text,
            author_external_id: Some(sender_id),
            author_name: None,
            from_me,
            media_urls: Vec::new(),
            parent_external_id: None,
            sent_at: parse_unix_millis(ev.get("created_timestamp")),
            metadata: json!({ "source": "x_webhook" }),
        }],
    })
}

fn parse_x_tweet_event(tw: &Value, account_id: &str) -> Option<InboundThread> {
    let tweet_id = tw
        .get("id_str")
        .or_else(|| tw.get("id"))
        .and_then(value_to_string)?;
    let author_id = tw.pointer("/user/id_str").and_then(value_to_string)?;
    let author_name = tw
        .pointer("/user/name")
        .or_else(|| tw.pointer("/user/screen_name"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let text = tw
        .get("text")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let thread_id = tw
        .get("in_reply_to_status_id_str")
        .and_then(value_to_string)
        .unwrap_or_else(|| tweet_id.clone());

    Some(InboundThread {
        channel: "comment",
        external_id: thread_id,
        participant_external_id: Some(author_id.clone()),
        participant_name: author_name.clone(),
        subject: Some("X Mention / Reply".to_string()),
        permalink_url: None,
        metadata: json!({}),
        messages: vec![InboundMessage {
            external_id: tweet_id,
            text,
            from_me: author_id == account_id,
            author_external_id: Some(author_id),
            author_name,
            media_urls: Vec::new(),
            parent_external_id: tw
                .get("in_reply_to_status_id_str")
                .and_then(value_to_string),
            sent_at: Utc::now(),
            metadata: json!({ "source": "x_webhook" }),
        }],
    })
}

// ---------------------------------------------------------------------------
// Database Ingestion Helpers
// ---------------------------------------------------------------------------

async fn find_account_by_external_id(
    db: &PgPool,
    platform: &str,
    external_id: &str,
) -> AppResult<Option<AccountLookupRow>> {
    let row = sqlx::query_as(
        r#"
        SELECT id, organization_id, platform::text AS platform, account_id, account_name
          FROM social_accounts
         WHERE platform::text = $1 AND account_id = $2 AND is_active = true
         LIMIT 1
        "#,
    )
    .bind(platform)
    .bind(external_id)
    .fetch_optional(db)
    .await?;
    Ok(row)
}

async fn nudge_accounts(
    state: &AppState,
    platform: &str,
    external_ids: &HashSet<String>,
) -> AppResult<()> {
    for ext_id in external_ids {
        if let Some(account) = find_account_by_external_id(&state.db, platform, ext_id).await? {
            let _ = sqlx::query("UPDATE social_accounts SET last_synced_at = NOW() WHERE id = $1")
                .bind(account.id)
                .execute(&state.db)
                .await;
            state.emit_org_changed(account.organization_id, &["inbox"]);
        }
    }
    Ok(())
}

async fn ingest_thread(
    state: &AppState,
    account: &AccountLookupRow,
    thread: InboundThread,
) -> AppResult<()> {
    if thread.messages.is_empty() {
        return Ok(());
    }

    let last_msg = thread
        .messages
        .iter()
        .max_by_key(|m| m.sent_at)
        .unwrap_or(&thread.messages[0]);
    let preview: String = last_msg.text.chars().take(240).collect();

    let mut tx = state.db.begin().await?;

    let thread_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO inbox_threads (
            organization_id, social_account_id, platform, channel, external_id,
            participant_external_id, participant_name, subject, permalink_url,
            status, unread_count, last_message_at, last_message_preview, metadata
        )
        VALUES (
            $1, $2, $3::social_accounts_platform_enum, $4::inbox_channel_enum, $5,
            $6, $7, $8, $9,
            'open'::inbox_thread_status_enum, 0, $10, $11, $12
        )
        ON CONFLICT (social_account_id, external_id) DO UPDATE SET
            participant_name = COALESCE(EXCLUDED.participant_name, inbox_threads.participant_name),
            permalink_url = COALESCE(EXCLUDED.permalink_url, inbox_threads.permalink_url),
            last_message_at = GREATEST(
                COALESCE(inbox_threads.last_message_at, EXCLUDED.last_message_at),
                EXCLUDED.last_message_at
            ),
            last_message_preview = EXCLUDED.last_message_preview,
            updated_at = NOW()
        RETURNING id
        "#,
    )
    .bind(account.organization_id)
    .bind(account.id)
    .bind(&account.platform)
    .bind(thread.channel)
    .bind(&thread.external_id)
    .bind(thread.participant_external_id.as_deref())
    .bind(thread.participant_name.as_deref())
    .bind(thread.subject.as_deref())
    .bind(thread.permalink_url.as_deref())
    .bind(last_msg.sent_at)
    .bind(&preview)
    .bind(&thread.metadata)
    .fetch_one(&mut *tx)
    .await?;

    let mut new_inbound = 0_i32;
    for msg in &thread.messages {
        let direction = if msg.from_me { "outbound" } else { "inbound" };
        let status = if msg.from_me { "sent" } else { "received" };
        let media_json = json!(msg.media_urls);

        let res = sqlx::query(
            r#"
            INSERT INTO inbox_messages (
                thread_id, organization_id, external_id, direction,
                author_name, author_external_id, text, media_urls,
                parent_external_id, status, sent_at, metadata
            )
            VALUES (
                $1, $2, $3, $4::inbox_message_direction_enum,
                $5, $6, $7, $8,
                $9, $10::inbox_message_status_enum, $11, $12
            )
            ON CONFLICT (thread_id, external_id) DO NOTHING
            "#,
        )
        .bind(thread_id)
        .bind(account.organization_id)
        .bind(&msg.external_id)
        .bind(direction)
        .bind(msg.author_name.as_deref())
        .bind(msg.author_external_id.as_deref())
        .bind(&msg.text)
        .bind(&media_json)
        .bind(msg.parent_external_id.as_deref())
        .bind(status)
        .bind(msg.sent_at)
        .bind(&msg.metadata)
        .execute(&mut *tx)
        .await?;

        if res.rows_affected() > 0 && !msg.from_me {
            new_inbound += 1;
        }
    }

    if new_inbound > 0 {
        sqlx::query(
            r#"
            UPDATE inbox_threads
               SET unread_count = unread_count + $2,
                   status = 'open'::inbox_thread_status_enum,
                   updated_at = NOW()
             WHERE id = $1
            "#,
        )
        .bind(thread_id)
        .bind(new_inbound)
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;
    state.emit_org_changed(account.organization_id, &["inbox"]);
    Ok(())
}

// ---------------------------------------------------------------------------
// Parsing Utilities
// ---------------------------------------------------------------------------

fn value_to_string(v: &Value) -> Option<String> {
    if let Some(s) = v.as_str() {
        if !s.is_empty() {
            return Some(s.to_string());
        }
    }
    if let Some(n) = v.as_i64() {
        return Some(n.to_string());
    }
    if let Some(n) = v.as_u64() {
        return Some(n.to_string());
    }
    None
}

fn parse_unix_seconds(val: Option<&Value>) -> DateTime<Utc> {
    val.and_then(|v| {
        v.as_i64()
            .or_else(|| v.as_str().and_then(|s| s.parse::<i64>().ok()))
    })
    .and_then(|sec| Utc.timestamp_opt(sec, 0).single())
    .unwrap_or_else(Utc::now)
}

fn parse_unix_millis(val: Option<&Value>) -> DateTime<Utc> {
    val.and_then(|v| {
        v.as_i64()
            .or_else(|| v.as_str().and_then(|s| s.parse::<i64>().ok()))
    })
    .and_then(|ms| Utc.timestamp_millis_opt(ms).single())
    .unwrap_or_else(Utc::now)
}

fn extract_signed_request(headers: &HeaderMap, raw_body: &Bytes) -> Option<String> {
    let ct = header_str(headers, "content-type")
        .unwrap_or("")
        .to_ascii_lowercase();
    if ct.contains("application/json") {
        if let Ok(v) = serde_json::from_slice::<Value>(raw_body) {
            return v
                .get("signed_request")
                .and_then(Value::as_str)
                .map(str::to_string);
        }
    }
    // Form-urlencoded fallback (`signed_request=...`)
    let raw = std::str::from_utf8(raw_body).ok()?;
    for pair in raw.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == "signed_request" {
                return Some(percent_decode(v));
            }
        }
    }
    serde_json::from_slice::<Value>(raw_body)
        .ok()?
        .get("signed_request")
        .and_then(Value::as_str)
        .map(str::to_string)
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' if i + 2 < bytes.len() => {
                if let (Some(h), Some(l)) = (hex_nibble(bytes[i + 1]), hex_nibble(bytes[i + 2])) {
                    out.push((h << 4) | l);
                    i += 3;
                } else {
                    out.push(bytes[i]);
                    i += 1;
                }
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
    use hmac::{Hmac, Mac};
    use sha2::Sha256;

    use super::{
        compute_linkedin_challenge_response, compute_x_crc_response, parse_meta_signed_request,
        verify_hmac_sha256_hex, verify_linkedin_signature, verify_meta_signature,
        verify_tiktok_signature, verify_x_signature,
    };

    type HmacSha256 = Hmac<Sha256>;

    #[test]
    fn verifies_meta_hmac_sha256_signature() {
        let secret = "meta_app_secret_123";
        let body = br#"{"object":"instagram","entry":[]}"#;

        let mut mac = HmacSha256::new_from_slice(secret.as_bytes()).unwrap();
        mac.update(body);
        let sig = format!("sha256={}", hex::encode(mac.finalize().into_bytes()));

        assert!(verify_hmac_sha256_hex(secret, body, Some(&sig)));
        assert!(verify_meta_signature(
            &[secret.to_string()],
            body,
            Some(&sig)
        ));
        assert!(!verify_hmac_sha256_hex("wrong_secret", body, Some(&sig)));
        assert!(!verify_hmac_sha256_hex(secret, b"tampered", Some(&sig)));
        assert!(!verify_hmac_sha256_hex(
            secret,
            body,
            Some("invalid_prefix")
        ));
        assert!(!verify_hmac_sha256_hex(secret, body, None));
    }

    #[test]
    fn verifies_x_crc_and_delivery_signature() {
        let secret = "x_consumer_secret";
        let crc = compute_x_crc_response(secret, "hello_crc").expect("crc computed");
        assert!(crc.starts_with("sha256="));
        assert!(verify_x_signature(secret, b"hello_crc", Some(&crc)));
        assert!(!verify_x_signature(secret, b"other", Some(&crc)));
    }

    #[test]
    fn parses_meta_signed_request_and_rejects_tampering() {
        let secret = "threads_secret";
        let payload = URL_SAFE_NO_PAD
            .encode(br#"{"user_id":"987654321","algorithm":"HMAC-SHA256","issued_at":1700000000}"#);
        let mut mac = HmacSha256::new_from_slice(secret.as_bytes()).unwrap();
        mac.update(payload.as_bytes());
        let sig = URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());
        let signed_request = format!("{sig}.{payload}");

        let parsed = parse_meta_signed_request(secret, &signed_request).expect("valid signature");
        assert_eq!(parsed.user_id, "987654321");

        assert!(parse_meta_signed_request("wrong_secret", &signed_request).is_err());
        assert!(parse_meta_signed_request(secret, "bad.payload").is_err());
    }

    #[test]
    fn verifies_linkedin_and_tiktok_signatures() {
        let li_secret = "li_secret";
        let challenge = compute_linkedin_challenge_response(li_secret, "code_abc").unwrap();
        assert_eq!(challenge.len(), 64);

        let li_sig = format!("hmacsha256={challenge}");
        assert!(verify_linkedin_signature(
            li_secret,
            b"code_abc",
            Some(&li_sig)
        ));
        assert!(!verify_linkedin_signature(
            li_secret,
            b"other",
            Some(&li_sig)
        ));

        let tt_secret = "tt_secret";
        let ts = "1700000000";
        let body = br#"{"event":"comment"}"#;
        let mut mac = HmacSha256::new_from_slice(tt_secret.as_bytes()).unwrap();
        mac.update(ts.as_bytes());
        mac.update(b".");
        mac.update(body);
        let tt_sig = format!("t={ts},s={}", hex::encode(mac.finalize().into_bytes()));
        assert!(verify_tiktok_signature(tt_secret, body, Some(&tt_sig)));
        assert!(!verify_tiktok_signature(
            tt_secret,
            b"tampered",
            Some(&tt_sig)
        ));
    }
}
