pub mod bluesky;
pub mod discord;
pub mod google_business;
pub mod linkedin;
pub mod mastodon;
pub mod meta;
pub mod oauth;
pub mod pinterest;
pub mod publisher;
pub mod tiktok;
pub mod token_refresh;
pub mod twitter;
pub mod types;
pub mod whatsapp;
pub mod youtube;

pub use publisher::{
    delete_published_post, edit_published_post, publish_post, PlatformPublishResult,
    PublishPostSummary,
};
pub use types::{
    AccountCredentials, ExternalPostItem, PlatformAccountMetrics, PublishOutcome, PublishPayload,
    TokenRefreshOutcome,
};

use axum::{
    extract::{Path, State},
    routing::{patch, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::PgPool;
use uuid::Uuid;

use crate::{
    auth::AuthUser,
    error::{AppError, AppResult},
    modules::sync_logs::{record_sync_log, RecordSyncLogInput},
    response::ApiResponse,
    state::AppState,
    storage::MediaStorageBackend,
};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/posts/{post_id}/publish", post(handle_publish_post))
        .route(
            "/posts/{post_id}/published",
            patch(handle_edit_published).delete(handle_delete_published),
        )
        .route("/social-accounts/{id}/sync", post(handle_sync_account))
        .route("/media/presign", post(handle_presign_upload))
        .route("/media/confirm", post(handle_confirm_upload))
        .merge(oauth::oauth_router())
}

/// Dispatches a publish operation to the concrete platform adapter.
pub async fn dispatch_publish(
    client: &reqwest::Client,
    account: &AccountCredentials,
    payload: &PublishPayload,
) -> AppResult<PublishOutcome> {
    match account.platform.to_ascii_lowercase().as_str() {
        "facebook" => meta::publish_facebook(client, account, payload).await,
        "instagram" => meta::publish_instagram(client, account, payload).await,
        "threads" => meta::publish_threads(client, account, payload).await,
        "twitter" | "x" => twitter::publish(client, account, payload).await,
        "linkedin" => linkedin::publish(client, account, payload).await,
        "tiktok" => tiktok::publish(client, account, payload).await,
        "youtube" => youtube::publish(client, account, payload).await,
        "pinterest" => pinterest::publish(client, account, payload).await,
        "bluesky" => bluesky::publish(client, account, payload).await,
        "mastodon" => mastodon::publish(client, account, payload).await,
        "google_business" => google_business::publish(client, account, payload).await,
        "whatsapp" => whatsapp::publish(client, account, payload).await,
        "discord" => discord::publish(client, account, payload).await,
        other => Err(AppError::bad_request(format!(
            "Unsupported publishing platform: {other}"
        ))),
    }
}

/// Dispatches an edit of an already-published post to platforms that support editing.
pub async fn dispatch_edit(
    client: &reqwest::Client,
    account: &AccountCredentials,
    external_post_id: &str,
    content: &str,
    _title: Option<&str>,
) -> AppResult<Value> {
    match account.platform.to_ascii_lowercase().as_str() {
        "facebook" => meta::edit_facebook_post(client, account, external_post_id, content).await,
        "linkedin" => linkedin::edit_post(client, account, external_post_id, content).await,
        "mastodon" => mastodon::edit_post(client, account, external_post_id, content).await,
        "youtube" => youtube::edit_post(client, account, external_post_id, content).await,
        "discord" => discord::edit_post(client, account, external_post_id, content).await,
        other => Err(AppError::bad_request(format!(
            "Editing published posts is not supported on {other}."
        ))),
    }
}

/// Dispatches a delete of an already-published post.
pub async fn dispatch_delete(
    client: &reqwest::Client,
    account: &AccountCredentials,
    external_post_id: &str,
) -> AppResult<()> {
    match account.platform.to_ascii_lowercase().as_str() {
        "facebook" => meta::delete_facebook_post(client, account, external_post_id).await,
        "instagram" => meta::delete_instagram_post(client, account, external_post_id).await,
        "twitter" | "x" => twitter::delete_post(client, account, external_post_id).await,
        "linkedin" => linkedin::delete_post(client, account, external_post_id).await,
        "youtube" => youtube::delete_post(client, account, external_post_id).await,
        "pinterest" => pinterest::delete_post(client, account, external_post_id).await,
        "bluesky" => bluesky::delete_post(client, account, external_post_id).await,
        "mastodon" => mastodon::delete_post(client, account, external_post_id).await,
        "google_business" => google_business::delete_post(client, account, external_post_id).await,
        "discord" => discord::delete_post(client, account, external_post_id).await,
        other => Err(AppError::bad_request(format!(
            "Deleting published posts is not supported on {other}."
        ))),
    }
}

/// Dispatches OAuth token refresh for platforms supporting refresh tokens.
pub async fn dispatch_refresh_token(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<TokenRefreshOutcome> {
    match account.platform.to_ascii_lowercase().as_str() {
        "twitter" | "x" => twitter::refresh_token(client, account).await,
        "linkedin" => linkedin::refresh_token(client, account).await,
        "youtube" => youtube::refresh_token(client, account).await,
        "pinterest" => pinterest::refresh_token(client, account).await,
        "bluesky" => bluesky::refresh_token(client, account).await,
        "instagram" => meta::refresh_instagram_token(client, account).await,
        "threads" => meta::refresh_threads_token(client, account).await,
        "tiktok" => tiktok::refresh_token(client, account).await,
        "google_business" => google_business::refresh_token(client, account).await,
        other => Err(AppError::bad_request(format!(
            "Token refresh is not supported on {other}."
        ))),
    }
}

/// Dispatches account metrics sync to the appropriate platform adapter.
pub async fn dispatch_fetch_metrics(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<PlatformAccountMetrics> {
    match account.platform.to_ascii_lowercase().as_str() {
        "facebook" => meta::fetch_facebook_metrics(client, account).await,
        "instagram" => meta::fetch_instagram_metrics(client, account).await,
        "threads" => meta::fetch_threads_metrics(client, account).await,
        "twitter" | "x" => twitter::fetch_metrics(client, account).await,
        "linkedin" => linkedin::fetch_metrics(client, account).await,
        "tiktok" => tiktok::fetch_metrics(client, account).await,
        "youtube" => youtube::fetch_metrics(client, account).await,
        "pinterest" => pinterest::fetch_metrics(client, account).await,
        "bluesky" => bluesky::fetch_metrics(client, account).await,
        "mastodon" => mastodon::fetch_metrics(client, account).await,
        "google_business" => google_business::fetch_metrics(client, account).await,
        "whatsapp" => whatsapp::fetch_metrics(client, account).await,
        "discord" => discord::fetch_metrics(client, account).await,
        other => Err(AppError::bad_request(format!(
            "Metrics sync is not supported on {other}."
        ))),
    }
}

/// Refreshes all active social accounts whose access tokens expire within the next 2 hours.
pub async fn refresh_expiring_tokens(db: &PgPool) -> AppResult<usize> {
    let accounts = token_refresh::find_expiring_accounts(db, 120).await?;
    let client = types::platform_http_client()?;
    let mut refreshed = 0usize;

    for acct in accounts {
        let acct_id = acct.id;
        let org_id = acct.organization_id;
        let platform = acct.platform.clone();
        let res = token_refresh::with_account_refresh_lock(acct_id, || async {
            let fresh = token_refresh::load_account_credentials(db, acct_id).await?;
            if !token_refresh::is_token_expiring_soon(fresh.token_expires_at, 7200) {
                return Ok::<bool, AppError>(false);
            }
            match dispatch_refresh_token(&client, &fresh).await {
                Ok(outcome) => {
                    token_refresh::persist_refreshed_token(db, acct_id, &outcome).await?;
                    let _ = record_sync_log(
                        db,
                        RecordSyncLogInput {
                            organization_id: org_id,
                            social_account_id: Some(acct_id),
                            platform: platform.clone(),
                            operation: "token_refresh".to_string(),
                            channel: None,
                            status: "ok".to_string(),
                            items: 1,
                            error_message: None,
                            error_code: None,
                            error_subcode: None,
                            trigger: "system".to_string(),
                            triggered_by_user_id: None,
                            duration_ms: None,
                        },
                    )
                    .await;
                    Ok(true)
                }
                Err(err) => {
                    let msg = err.to_string();
                    let _ = token_refresh::mark_needs_reconnect(db, acct_id, &msg).await;
                    let _ = record_sync_log(
                        db,
                        RecordSyncLogInput {
                            organization_id: org_id,
                            social_account_id: Some(acct_id),
                            platform: platform.clone(),
                            operation: "token_refresh".to_string(),
                            channel: None,
                            status: "failed".to_string(),
                            items: 0,
                            error_message: Some(msg),
                            error_code: None,
                            error_subcode: None,
                            trigger: "system".to_string(),
                            triggered_by_user_id: None,
                            duration_ms: None,
                        },
                    )
                    .await;
                    Ok(false)
                }
            }
        })
        .await;

        if matches!(res, Ok(true)) {
            refreshed += 1;
        }
    }

    Ok(refreshed)
}

/// Syncs metrics and inserts daily `account_snapshots` for all active social accounts.
pub async fn sync_all_active_metrics(db: &PgPool) -> AppResult<usize> {
    let rows: Vec<AccountCredentials> = sqlx::query_as(
        r#"
        SELECT id, organization_id, platform::text AS platform, account_id, account_name,
               access_token, refresh_token, token_expires_at, metadata, is_active, needs_reconnect
          FROM social_accounts
         WHERE is_active = true
           AND needs_reconnect = false
         ORDER BY COALESCE(last_synced_at, to_timestamp(0)) ASC
         LIMIT 200
        "#,
    )
    .fetch_all(db)
    .await?;

    let client = types::platform_http_client()?;
    let mut synced = 0usize;

    for mut acct in rows {
        acct.access_token = acct
            .access_token
            .as_deref()
            .map(crate::crypto::decrypt_token);
        acct.refresh_token = acct
            .refresh_token
            .as_deref()
            .map(crate::crypto::decrypt_token);
        acct.metadata = acct
            .metadata
            .as_ref()
            .map(crate::crypto::decrypt_metadata_secrets);

        match sync_single_account(db, &client, &acct, "system", None).await {
            Ok(_) => synced += 1,
            Err(err) => {
                tracing::warn!(
                    social_account_id = %acct.id,
                    platform = %acct.platform,
                    error = %err,
                    "Periodic social account metrics sync failed"
                );
            }
        }
    }

    Ok(synced)
}

async fn sync_single_account(
    db: &PgPool,
    client: &reqwest::Client,
    account: &AccountCredentials,
    trigger: &str,
    triggered_by: Option<Uuid>,
) -> AppResult<PlatformAccountMetrics> {
    let started = std::time::Instant::now();
    match dispatch_fetch_metrics(client, account).await {
        Ok(metrics) => {
            let duration_ms = started.elapsed().as_millis().min(i32::MAX as u128) as i32;
            let _ = sqlx::query(
                r#"
                UPDATE social_accounts
                   SET follower_count = $2,
                       last_synced_at = NOW(),
                       updated_at = NOW()
                 WHERE id = $1
                "#,
            )
            .bind(account.id)
            .bind(metrics.follower_count)
            .execute(db)
            .await;

            let _ = sqlx::query(
                r#"
                INSERT INTO account_snapshots (
                    organization_id, social_account_id, snapshot_date,
                    followers, following, posts_count, impressions, reach, engagement_rate, raw_metrics
                )
                VALUES ($1, $2, CURRENT_DATE, $3, $4, $5, $6, $7, $8, $9)
                ON CONFLICT (social_account_id, snapshot_date)
                DO UPDATE SET
                    followers = EXCLUDED.followers,
                    following = EXCLUDED.following,
                    posts_count = EXCLUDED.posts_count,
                    impressions = EXCLUDED.impressions,
                    reach = EXCLUDED.reach,
                    engagement_rate = EXCLUDED.engagement_rate,
                    raw_metrics = EXCLUDED.raw_metrics
                "#,
            )
            .bind(account.organization_id)
            .bind(account.id)
            .bind(metrics.follower_count)
            .bind(metrics.following_count)
            .bind(metrics.posts_count)
            .bind(metrics.impressions)
            .bind(metrics.reach)
            .bind(metrics.engagement_rate)
            .bind(&metrics.raw)
            .execute(db)
            .await;

            let _ = record_sync_log(
                db,
                RecordSyncLogInput {
                    organization_id: account.organization_id,
                    social_account_id: Some(account.id),
                    platform: account.platform.clone(),
                    operation: "metrics_sync".to_string(),
                    channel: None,
                    status: "ok".to_string(),
                    items: 1,
                    error_message: None,
                    error_code: None,
                    error_subcode: None,
                    trigger: trigger.to_string(),
                    triggered_by_user_id: triggered_by,
                    duration_ms: Some(duration_ms),
                },
            )
            .await;

            Ok(metrics)
        }
        Err(err) => {
            let duration_ms = started.elapsed().as_millis().min(i32::MAX as u128) as i32;
            let _ = record_sync_log(
                db,
                RecordSyncLogInput {
                    organization_id: account.organization_id,
                    social_account_id: Some(account.id),
                    platform: account.platform.clone(),
                    operation: "metrics_sync".to_string(),
                    channel: None,
                    status: "failed".to_string(),
                    items: 0,
                    error_message: Some(err.to_string()),
                    error_code: None,
                    error_subcode: None,
                    trigger: trigger.to_string(),
                    triggered_by_user_id: triggered_by,
                    duration_ms: Some(duration_ms),
                },
            )
            .await;
            Err(err)
        }
    }
}

// ---------------------------------------------------------------------------
// HTTP Handlers
// ---------------------------------------------------------------------------

async fn handle_publish_post(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(post_id): Path<Uuid>,
) -> AppResult<ApiResponse<PublishPostSummary>> {
    auth.require_permission(&state.db, "posts", "publish")
        .await?;
    let summary = publisher::publish_post(&state, post_id, auth.organization_id).await?;
    Ok(ApiResponse::ok(summary))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EditPublishedDto {
    content: String,
    title: Option<String>,
}

async fn handle_edit_published(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(post_id): Path<Uuid>,
    Json(body): Json<EditPublishedDto>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "posts", "update")
        .await?;
    let res = publisher::edit_published_post(
        &state,
        post_id,
        auth.organization_id,
        &body.content,
        body.title.as_deref(),
    )
    .await?;
    Ok(ApiResponse::ok(res))
}

async fn handle_delete_published(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(post_id): Path<Uuid>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "posts", "delete")
        .await?;
    let res = publisher::delete_published_post(&state, post_id, auth.organization_id).await?;
    Ok(ApiResponse::ok(res))
}

async fn handle_sync_account(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<PlatformAccountMetrics>> {
    auth.require_permission(&state.db, "social_accounts", "update")
        .await?;
    let account = token_refresh::load_account_credentials(&state.db, id).await?;
    if account.organization_id != auth.organization_id {
        return Err(AppError::not_found("Social account not found"));
    }
    let client = types::platform_http_client()?;
    let metrics =
        sync_single_account(&state.db, &client, &account, "manual", Some(auth.id)).await?;
    state.emit_org_changed(auth.organization_id, &["social-accounts", "analytics"]);
    Ok(ApiResponse::ok(metrics))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PresignUploadDto {
    filename: String,
    mime_type: String,
    size_bytes: Option<u64>,
    #[serde(default)]
    collection: Option<String>,
}

async fn handle_presign_upload(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<PresignUploadDto>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    let storage = MediaStorageBackend::from_env();
    if !storage.is_direct_upload_enabled() {
        return Err(AppError::bad_request(
            "Direct object storage uploads are not configured; use POST /media/upload.",
        ));
    }

    let subdir = if body.mime_type.starts_with("video/") {
        "videos"
    } else if body.mime_type.starts_with("audio/") {
        "audio"
    } else {
        "images"
    };
    let ext = body
        .filename
        .rsplit('.')
        .next()
        .filter(|e| e.len() <= 10 && e.chars().all(|c| c.is_ascii_alphanumeric()))
        .unwrap_or("bin")
        .to_ascii_lowercase();
    let key = format!("{subdir}/{}.{ext}", Uuid::new_v4());
    let presigned = storage.presign_put(&key, &body.mime_type, 900, body.size_bytes)?;

    Ok(ApiResponse::ok(json!({
        "uploadUrl": presigned.upload_url,
        "key": presigned.key,
        "publicUrl": presigned.public_url,
        "expiresInSeconds": presigned.expires_in_seconds,
        "headers": presigned.headers,
        "collection": body.collection,
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConfirmUploadDto {
    key: String,
    filename: String,
    mime_type: Option<String>,
    collection: Option<String>,
    tags: Option<Vec<String>>,
}

async fn handle_confirm_upload(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<ConfirmUploadDto>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    let storage = MediaStorageBackend::from_env();
    let head = storage
        .head_object(&body.key)
        .await?
        .ok_or_else(|| AppError::bad_request("Uploaded object was not found in storage."))?;

    let mime = body
        .mime_type
        .or(head.mime_type)
        .unwrap_or_else(|| "application/octet-stream".to_string());
    let media_type = if mime.starts_with("video/") {
        "video"
    } else if mime.starts_with("audio/") {
        "audio"
    } else if mime.starts_with("image/") {
        "image"
    } else {
        "document"
    };
    let url = storage.public_url_for(&body.key);

    let asset_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO media_assets (
            organization_id, uploaded_by, name, url, storage_key,
            mime_type, media_type, size_bytes, collection, tags
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        RETURNING id
        "#,
    )
    .bind(auth.organization_id)
    .bind(auth.id)
    .bind(&body.filename)
    .bind(&url)
    .bind(&body.key)
    .bind(&mime)
    .bind(media_type)
    .bind(head.size as i64)
    .bind(body.collection.as_deref())
    .bind(body.tags.unwrap_or_default())
    .fetch_one(&state.db)
    .await?;

    state.emit_org_changed(auth.organization_id, &["media"]);
    Ok(ApiResponse::created(json!({
        "id": asset_id,
        "url": url,
        "key": body.key,
        "sizeBytes": head.size,
        "mimeType": mime,
        "mediaType": media_type,
    })))
}
