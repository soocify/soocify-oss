use axum::{
    extract::{Path, Query, State},
    routing::{get, patch, post},
    Json, Router,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    auth::AuthUser,
    error::{AppError, AppResult},
    response::ApiResponse,
    state::AppState,
};

pub const SUPPORTED_PLATFORMS: &[&str] = &[
    "facebook",
    "instagram",
    "twitter",
    "tiktok",
    "linkedin",
    "youtube",
    "threads",
    "bluesky",
    "mastodon",
    "pinterest",
    "google_business",
    "whatsapp",
    "discord",
];

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct SocialAccountView {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub client_id: Option<Uuid>,
    pub platform: String,
    pub account_name: String,
    pub account_id: String,
    pub profile_image_url: Option<String>,
    pub follower_count: i32,
    pub is_active: bool,
    pub last_synced_at: Option<DateTime<Utc>>,
    pub metadata: Option<Value>,
    pub needs_reconnect: bool,
    pub reconnect_reason: Option<String>,
    pub reconnect_since: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListSocialAccountsQuery {
    pub client_id: Option<Uuid>,
    pub platform: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConnectSocialAccountDto {
    pub platform: String,
    pub account_name: String,
    pub account_id: String,
    pub access_token: Option<String>,
    pub refresh_token: Option<String>,
    pub token_expires_at: Option<DateTime<Utc>>,
    pub profile_image_url: Option<String>,
    pub follower_count: Option<i32>,
    pub client_id: Option<Uuid>,
    pub metadata: Option<Value>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssignClientDto {
    pub client_id: Option<Uuid>,
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/social-accounts", get(list).post(connect))
        .route("/social-accounts/platforms", get(list_platforms))
        .route(
            "/social-accounts/platforms/compatibility",
            get(platform_compatibility),
        )
        .route("/social-accounts/client/{client_id}", get(list_by_client))
        .route("/social-accounts/{id}", get(get_one).delete(disconnect))
        .route("/social-accounts/{id}/client", patch(assign_client))
        .route("/social-accounts/{id}/validate", post(validate_account))
}

pub async fn list_platforms() -> ApiResponse<Vec<Value>> {
    let items = SUPPORTED_PLATFORMS
        .iter()
        .map(|p| {
            serde_json::json!({
                "id": p,
                "name": p,
                "supported": true,
            })
        })
        .collect();
    ApiResponse::ok(items)
}

pub async fn platform_compatibility() -> ApiResponse<Value> {
    ApiResponse::ok(serde_json::json!({
        "facebook": { "text": true, "image": true, "video": true, "carousel": true, "story": true, "reel": true, "maxChars": 63206 },
        "instagram": { "text": false, "image": true, "video": true, "carousel": true, "story": true, "reel": true, "maxChars": 2200 },
        "twitter": { "text": true, "image": true, "video": true, "carousel": true, "story": false, "reel": false, "maxChars": 280 },
        "linkedin": { "text": true, "image": true, "video": true, "carousel": true, "story": false, "reel": false, "maxChars": 3000 },
        "tiktok": { "text": false, "image": true, "video": true, "carousel": true, "story": false, "reel": true, "maxChars": 2200 },
        "youtube": { "text": false, "image": false, "video": true, "carousel": false, "story": false, "reel": true, "maxChars": 5000 },
        "threads": { "text": true, "image": true, "video": true, "carousel": true, "story": false, "reel": false, "maxChars": 500 },
        "bluesky": { "text": true, "image": true, "video": true, "carousel": true, "story": false, "reel": false, "maxChars": 300 },
        "mastodon": { "text": true, "image": true, "video": true, "carousel": true, "story": false, "reel": false, "maxChars": 500 },
        "pinterest": { "text": false, "image": true, "video": true, "carousel": false, "story": false, "reel": false, "maxChars": 500 },
        "google_business": { "text": true, "image": true, "video": false, "carousel": false, "story": false, "reel": false, "maxChars": 1500 },
        "whatsapp": { "text": true, "image": true, "video": true, "carousel": false, "story": false, "reel": false, "maxChars": 4096 },
        "discord": { "text": true, "image": true, "video": true, "carousel": false, "story": false, "reel": false, "maxChars": 2000 },
    }))
}

pub async fn list(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<ListSocialAccountsQuery>,
) -> AppResult<ApiResponse<Vec<SocialAccountView>>> {
    auth.require_permission(&state.db, "social_accounts", "read")
        .await?;

    let rows: Vec<SocialAccountView> = sqlx::query_as(
        r#"
        SELECT id, organization_id, client_id, platform::text AS platform, account_name, account_id,
               profile_image_url, follower_count, is_active, last_synced_at, metadata,
               needs_reconnect, reconnect_reason, reconnect_since, created_at, updated_at
          FROM social_accounts
         WHERE organization_id = $1
           AND ($2::uuid IS NULL OR client_id = $2)
           AND ($3::text IS NULL OR platform::text = $3)
         ORDER BY created_at DESC
        "#,
    )
    .bind(auth.organization_id)
    .bind(query.client_id)
    .bind(
        query
            .platform
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty()),
    )
    .fetch_all(&state.db)
    .await?;

    Ok(ApiResponse::ok(rows))
}

pub async fn list_by_client(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(client_id): Path<Uuid>,
) -> AppResult<ApiResponse<Vec<SocialAccountView>>> {
    auth.require_permission(&state.db, "social_accounts", "read")
        .await?;

    let rows: Vec<SocialAccountView> = sqlx::query_as(
        r#"
        SELECT id, organization_id, client_id, platform::text AS platform, account_name, account_id,
               profile_image_url, follower_count, is_active, last_synced_at, metadata,
               needs_reconnect, reconnect_reason, reconnect_since, created_at, updated_at
          FROM social_accounts
         WHERE organization_id = $1 AND client_id = $2
         ORDER BY created_at DESC
        "#,
    )
    .bind(auth.organization_id)
    .bind(client_id)
    .fetch_all(&state.db)
    .await?;

    Ok(ApiResponse::ok(rows))
}

pub async fn get_one(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<SocialAccountView>> {
    auth.require_permission(&state.db, "social_accounts", "read")
        .await?;

    let row: SocialAccountView = sqlx::query_as(
        r#"
        SELECT id, organization_id, client_id, platform::text AS platform, account_name, account_id,
               profile_image_url, follower_count, is_active, last_synced_at, metadata,
               needs_reconnect, reconnect_reason, reconnect_since, created_at, updated_at
          FROM social_accounts
         WHERE id = $1 AND organization_id = $2
         LIMIT 1
        "#,
    )
    .bind(id)
    .bind(auth.organization_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::not_found("Social account not found"))?;

    Ok(ApiResponse::ok(row))
}

pub async fn connect(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<ConnectSocialAccountDto>,
) -> AppResult<ApiResponse<SocialAccountView>> {
    auth.require_permission(&state.db, "social_accounts", "write")
        .await?;

    let platform = body.platform.trim().to_ascii_lowercase();
    if !SUPPORTED_PLATFORMS.contains(&platform.as_str()) {
        return Err(AppError::bad_request(format!(
            "Unsupported platform: {platform}"
        )));
    }
    let account_name = body.account_name.trim();
    let account_id = body.account_id.trim();
    if account_name.is_empty() || account_id.is_empty() {
        return Err(AppError::bad_request(
            "accountName and accountId are required",
        ));
    }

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
            COALESCE($10, 0), true, COALESCE($11, '{}'::jsonb), false, NULL, NULL
        )
        ON CONFLICT (organization_id, platform, account_id) DO UPDATE SET
            client_id = COALESCE(EXCLUDED.client_id, social_accounts.client_id),
            account_name = EXCLUDED.account_name,
            access_token = COALESCE(EXCLUDED.access_token, social_accounts.access_token),
            refresh_token = COALESCE(EXCLUDED.refresh_token, social_accounts.refresh_token),
            token_expires_at = COALESCE(EXCLUDED.token_expires_at, social_accounts.token_expires_at),
            profile_image_url = COALESCE(EXCLUDED.profile_image_url, social_accounts.profile_image_url),
            follower_count = COALESCE(EXCLUDED.follower_count, social_accounts.follower_count),
            metadata = COALESCE(EXCLUDED.metadata, social_accounts.metadata),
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
    .bind(auth.organization_id)
    .bind(body.client_id)
    .bind(&platform)
    .bind(account_name)
    .bind(account_id)
    .bind(body.access_token)
    .bind(body.refresh_token)
    .bind(body.token_expires_at)
    .bind(body.profile_image_url)
    .bind(body.follower_count)
    .bind(body.metadata)
    .fetch_one(&state.db)
    .await?;

    state.emit_org_changed(auth.organization_id, &["social-accounts"]);
    Ok(ApiResponse::created(row))
}

pub async fn assign_client(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(body): Json<AssignClientDto>,
) -> AppResult<ApiResponse<SocialAccountView>> {
    auth.require_permission(&state.db, "social_accounts", "update")
        .await?;

    let row: SocialAccountView = sqlx::query_as(
        r#"
        UPDATE social_accounts
           SET client_id = $3, updated_at = NOW()
         WHERE id = $1 AND organization_id = $2
        RETURNING id, organization_id, client_id, platform::text AS platform, account_name, account_id,
                  profile_image_url, follower_count, is_active, last_synced_at, metadata,
                  needs_reconnect, reconnect_reason, reconnect_since, created_at, updated_at
        "#,
    )
    .bind(id)
    .bind(auth.organization_id)
    .bind(body.client_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::not_found("Social account not found"))?;

    state.emit_org_changed(auth.organization_id, &["social-accounts"]);
    Ok(ApiResponse::ok(row))
}

pub async fn validate_account(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "social_accounts", "read")
        .await?;

    let row: Option<(Option<String>, Option<DateTime<Utc>>, bool)> = sqlx::query_as(
        "SELECT access_token, token_expires_at, needs_reconnect FROM social_accounts WHERE id = $1 AND organization_id = $2 LIMIT 1",
    )
    .bind(id)
    .bind(auth.organization_id)
    .fetch_optional(&state.db)
    .await?;

    let (token, expires_at, needs_reconnect) =
        row.ok_or_else(|| AppError::not_found("Social account not found"))?;
    let expired = expires_at.map(|e| e <= Utc::now()).unwrap_or(false);
    let valid =
        token.as_deref().map(|t| !t.is_empty()).unwrap_or(false) && !expired && !needs_reconnect;

    Ok(ApiResponse::ok(serde_json::json!({
        "valid": valid,
        "expired": expired,
        "needsReconnect": needs_reconnect,
    })))
}

pub async fn disconnect(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Option<()>>> {
    auth.require_permission(&state.db, "social_accounts", "delete")
        .await?;

    let res = sqlx::query("DELETE FROM social_accounts WHERE id = $1 AND organization_id = $2")
        .bind(id)
        .bind(auth.organization_id)
        .execute(&state.db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::not_found("Social account not found"));
    }

    state.emit_org_changed(auth.organization_id, &["social-accounts"]);
    Ok(ApiResponse::message("Social account disconnected"))
}
