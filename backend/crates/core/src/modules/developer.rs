use std::time::Duration;

use axum::{
    extract::{Path, State},
    routing::{delete, get, post},
    Json, Router,
};
use chrono::{DateTime, Utc};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    auth::{random_hex, AuthUser},
    error::{AppError, AppResult},
    response::ApiResponse,
    state::AppState,
};

type HmacSha256 = Hmac<Sha256>;

/// Events a webhook endpoint can subscribe to (`*` subscribes to all of them).
pub const WEBHOOK_EVENTS: &[&str] = &[
    "post.published",
    "post.failed",
    "post.scheduled",
    "inbox.message",
    "feed.imported",
    "link.clicked",
];

const MAX_WEBHOOK_FAILURES: i32 = 10;

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiKeyView {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub created_by_id: Option<Uuid>,
    pub name: String,
    pub key_prefix: String,
    pub scopes: Vec<String>,
    pub last_used_at: Option<DateTime<Utc>>,
    pub expires_at: Option<DateTime<Utc>>,
    pub revoked_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreatedApiKeyView {
    #[serde(flatten)]
    pub api_key: ApiKeyView,
    pub key: String,
    pub warning: String,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateApiKeyDto {
    pub name: String,
    pub scopes: Option<Vec<String>>,
    pub expires_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct WebhookView {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub created_by_id: Option<Uuid>,
    pub url: String,
    pub description: Option<String>,
    pub secret: String,
    pub events: Vec<String>,
    pub is_active: bool,
    pub last_triggered_at: Option<DateTime<Utc>>,
    pub last_status_code: Option<i32>,
    pub failure_count: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateWebhookDto {
    pub url: String,
    pub events: Option<Vec<String>>,
    pub description: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct WebhookTestResult {
    pub success: bool,
    pub status_code: Option<u16>,
    pub message: String,
    pub signature: String,
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/developer/events", get(list_events))
        .route("/developer/keys", get(list_keys).post(create_key))
        .route("/developer/keys/{id}", delete(revoke_key))
        .route(
            "/developer/webhooks",
            get(list_webhooks).post(create_webhook),
        )
        .route("/developer/webhooks/{id}/test", post(test_webhook))
        .route("/developer/webhooks/{id}", delete(delete_webhook))
}

pub fn sha256_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    hex::encode(hasher.finalize())
}

pub fn hmac_sha256_hex(secret: &str, payload: &str) -> String {
    let mut mac =
        HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC accepts keys of any length");
    mac.update(payload.as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

async fn require_developer_access(
    auth: &AuthUser,
    db: &sqlx::PgPool,
    write: bool,
) -> AppResult<()> {
    let dev_action = if write { "manage" } else { "read" };
    if auth
        .require_permission(db, "developer", dev_action)
        .await
        .is_ok()
    {
        return Ok(());
    }
    let settings_action = if write { "update" } else { "read" };
    auth.require_permission(db, "settings", settings_action)
        .await
}

pub async fn list_events(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Value>> {
    require_developer_access(&auth, &state.db, false).await?;
    Ok(ApiResponse::ok(json!({
        "events": WEBHOOK_EVENTS,
    })))
}

pub async fn list_keys(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<ApiKeyView>>> {
    require_developer_access(&auth, &state.db, false).await?;

    let rows: Vec<ApiKeyView> = sqlx::query_as(
        r#"
        SELECT id, organization_id, created_by_id, name, key_prefix, scopes,
               last_used_at, expires_at, revoked_at, created_at, updated_at
          FROM api_keys
         WHERE organization_id = $1 AND revoked_at IS NULL
         ORDER BY created_at DESC
        "#,
    )
    .bind(auth.organization_id)
    .fetch_all(&state.db)
    .await?;

    Ok(ApiResponse::ok(rows))
}

pub async fn create_key(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<CreateApiKeyDto>,
) -> AppResult<ApiResponse<CreatedApiKeyView>> {
    require_developer_access(&auth, &state.db, true).await?;

    let name = body.name.trim();
    if name.is_empty() {
        return Err(AppError::bad_request(
            "Give the API key a name so you know what to revoke later.",
        ));
    }

    let scopes = match body.scopes {
        Some(list) if !list.is_empty() => list
            .into_iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>(),
        _ => vec!["posts:read".to_string()],
    };
    let scopes = if scopes.is_empty() {
        vec!["posts:read".to_string()]
    } else {
        scopes
    };

    let plaintext = format!("sk_live_{}", random_hex(24));
    let key_prefix = plaintext.chars().take(16).collect::<String>();
    let key_hash = sha256_hex(&plaintext);

    let row: ApiKeyView = sqlx::query_as(
        r#"
        INSERT INTO api_keys (
            organization_id, created_by_id, name, key_prefix, key_hash, scopes, expires_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING id, organization_id, created_by_id, name, key_prefix, scopes,
                  last_used_at, expires_at, revoked_at, created_at, updated_at
        "#,
    )
    .bind(auth.organization_id)
    .bind(auth.id)
    .bind(name)
    .bind(&key_prefix)
    .bind(&key_hash)
    .bind(&scopes)
    .bind(body.expires_at)
    .fetch_one(&state.db)
    .await?;

    state.emit_org_changed(auth.organization_id, &["developer"]);
    Ok(ApiResponse::created(CreatedApiKeyView {
        api_key: row,
        key: plaintext,
        warning: "Copy this key now. It is stored hashed and cannot be shown again.".to_string(),
    }))
}

pub async fn revoke_key(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Option<()>>> {
    require_developer_access(&auth, &state.db, true).await?;

    let res = sqlx::query(
        r#"
        UPDATE api_keys
           SET revoked_at = NOW(), is_active = false, updated_at = NOW()
         WHERE id = $1 AND organization_id = $2 AND revoked_at IS NULL
        "#,
    )
    .bind(id)
    .bind(auth.organization_id)
    .execute(&state.db)
    .await?;

    if res.rows_affected() == 0 {
        return Err(AppError::not_found("API key not found"));
    }

    let _ = sqlx::query(
        r#"
        UPDATE mcp_oauth_tokens
           SET revoked_at = NOW(), updated_at = NOW()
         WHERE api_key_id = $1 AND revoked_at IS NULL
        "#,
    )
    .bind(id)
    .execute(&state.db)
    .await;

    state.emit_org_changed(auth.organization_id, &["developer"]);
    Ok(ApiResponse::message(
        "Key revoked. Anything using it stops working immediately.",
    ))
}

pub async fn list_webhooks(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<WebhookView>>> {
    require_developer_access(&auth, &state.db, false).await?;

    let rows: Vec<WebhookView> = sqlx::query_as(
        r#"
        SELECT id, organization_id, created_by_id, url, description, secret, events,
               is_active, last_triggered_at, last_status_code, failure_count,
               created_at, updated_at
          FROM webhooks
         WHERE organization_id = $1
         ORDER BY created_at DESC
        "#,
    )
    .bind(auth.organization_id)
    .fetch_all(&state.db)
    .await?;

    Ok(ApiResponse::ok(rows))
}

pub async fn create_webhook(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<CreateWebhookDto>,
) -> AppResult<ApiResponse<WebhookView>> {
    require_developer_access(&auth, &state.db, true).await?;

    let url = body.url.trim();
    let is_https = url.starts_with("https://");
    let is_local_dev = !state.config.is_production()
        && (url.starts_with("http://localhost") || url.starts_with("http://127.0.0.1"));

    if !(is_https || is_local_dev) {
        return Err(AppError::bad_request(
            "A webhook URL must use https:// so event payloads are encrypted in transit.",
        ));
    }

    let events = match body.events {
        Some(list) if !list.is_empty() => {
            let unknown: Vec<&str> = list
                .iter()
                .map(String::as_str)
                .filter(|e| *e != "*" && !WEBHOOK_EVENTS.contains(e))
                .collect();
            if !unknown.is_empty() {
                return Err(AppError::bad_request(format!(
                    "Unknown webhook events: {}. Known events are: {}",
                    unknown.join(", "),
                    WEBHOOK_EVENTS.join(", ")
                )));
            }
            list
        }
        _ => vec!["*".to_string()],
    };

    let secret = format!("whsec_{}", random_hex(24));

    let row: WebhookView = sqlx::query_as(
        r#"
        INSERT INTO webhooks (
            organization_id, created_by_id, url, description, secret, events
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id, organization_id, created_by_id, url, description, secret, events,
                  is_active, last_triggered_at, last_status_code, failure_count,
                  created_at, updated_at
        "#,
    )
    .bind(auth.organization_id)
    .bind(auth.id)
    .bind(url)
    .bind(body.description)
    .bind(&secret)
    .bind(&events)
    .fetch_one(&state.db)
    .await?;

    state.emit_org_changed(auth.organization_id, &["developer"]);
    Ok(ApiResponse::created(row))
}

pub async fn test_webhook(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<WebhookTestResult>> {
    require_developer_access(&auth, &state.db, true).await?;

    let webhook: WebhookView = sqlx::query_as(
        r#"
        SELECT id, organization_id, created_by_id, url, description, secret, events,
               is_active, last_triggered_at, last_status_code, failure_count,
               created_at, updated_at
          FROM webhooks
         WHERE id = $1 AND organization_id = $2
         LIMIT 1
        "#,
    )
    .bind(id)
    .bind(auth.organization_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::not_found("Webhook endpoint not found"))?;

    let event = "post.published";
    let payload_body = serde_json::to_string(&json!({
        "event": event,
        "organizationId": webhook.organization_id,
        "sentAt": Utc::now().to_rfc3339(),
        "data": {
            "test": true,
            "message": "This is a test delivery from Soocify."
        }
    }))
    .map_err(|e| AppError::Internal(e.into()))?;

    let sig_hex = hmac_sha256_hex(&webhook.secret, &payload_body);
    let signature_header = format!("sha256={sig_hex}");

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| AppError::Internal(e.into()))?;

    let send_res = client
        .post(&webhook.url)
        .header("Content-Type", "application/json")
        .header("X-Soocify-Event", event)
        .header("X-Soocify-Signature", &signature_header)
        .body(payload_body)
        .send()
        .await;

    let (delivered, status_code, message) = match send_res {
        Ok(resp) => {
            let code = resp.status().as_u16();
            if resp.status().is_success() {
                (true, Some(code), "Delivered".to_string())
            } else {
                (
                    false,
                    Some(code),
                    format!("The endpoint responded with HTTP {code}"),
                )
            }
        }
        Err(err) => (false, None, format!("Delivery failed: {err}")),
    };

    let status_i32 = status_code.map(|c| c as i32);
    if delivered {
        let _ = sqlx::query(
            r#"
            UPDATE webhooks
               SET last_triggered_at = NOW(),
                   last_status_code = $2,
                   failure_count = 0,
                   updated_at = NOW()
             WHERE id = $1
            "#,
        )
        .bind(webhook.id)
        .bind(status_i32)
        .execute(&state.db)
        .await;
    } else {
        let next_failures = webhook.failure_count + 1;
        let still_active = next_failures < MAX_WEBHOOK_FAILURES;
        let _ = sqlx::query(
            r#"
            UPDATE webhooks
               SET last_triggered_at = NOW(),
                   last_status_code = $2,
                   failure_count = $3,
                   is_active = $4,
                   updated_at = NOW()
             WHERE id = $1
            "#,
        )
        .bind(webhook.id)
        .bind(status_i32)
        .bind(next_failures)
        .bind(still_active)
        .execute(&state.db)
        .await;
    }

    Ok(ApiResponse::ok(WebhookTestResult {
        success: delivered,
        status_code,
        message,
        signature: signature_header,
    }))
}

pub async fn delete_webhook(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Option<()>>> {
    require_developer_access(&auth, &state.db, true).await?;

    let res = sqlx::query("DELETE FROM webhooks WHERE id = $1 AND organization_id = $2")
        .bind(id)
        .bind(auth.organization_id)
        .execute(&state.db)
        .await?;

    if res.rows_affected() == 0 {
        return Err(AppError::not_found("Webhook endpoint not found"));
    }

    state.emit_org_changed(auth.organization_id, &["developer"]);
    Ok(ApiResponse::message("Webhook endpoint removed"))
}
