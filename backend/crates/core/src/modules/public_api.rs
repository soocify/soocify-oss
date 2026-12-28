use axum::{
    extract::{FromRequestParts, Path, Query, State},
    http::{header, request::Parts, HeaderName, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    auth::random_hex,
    error::{AppError, AppResult, ErrorEnvelope},
    response::ApiResponse,
    state::AppState,
};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/v1/ping", get(ping))
        .route("/v1/ai/generate", post(generate_content))
        .route("/v1/posts", get(list_posts).post(create_post))
        .route("/v1/categories", get(list_categories))
        .route("/v1/categories/{id}/posts", post(queue_post))
        .route("/v1/links", post(shorten_link))
        .route("/v1/accounts", get(list_accounts))
        .route("/v1/media", get(list_media))
        .route("/v1/analytics", get(get_analytics))
}

/// Authenticated API key context extracted from `Authorization: Bearer ...` or `X-API-Key`.
#[derive(Debug, Clone)]
pub struct ApiKeyAuth {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub created_by_id: Option<Uuid>,
    pub scopes: Vec<String>,
}

impl ApiKeyAuth {
    pub fn require_scope(&self, required: &str) -> AppResult<()> {
        if has_scope(&self.scopes, required) {
            Ok(())
        } else {
            Err(AppError::forbidden(format!(
                "This key does not have the \"{required}\" scope."
            )))
        }
    }
}

pub struct ApiKeyRejection {
    message: String,
    www_authenticate: Option<String>,
}

impl IntoResponse for ApiKeyRejection {
    fn into_response(self) -> Response {
        let mut resp = (
            StatusCode::UNAUTHORIZED,
            Json(ErrorEnvelope {
                success: false,
                data: None,
                message: self.message,
                status_code: StatusCode::UNAUTHORIZED.as_u16(),
            }),
        )
            .into_response();

        if let Some(challenge) = self.www_authenticate {
            if let Ok(val) = HeaderValue::from_str(&challenge) {
                resp.headers_mut().insert(header::WWW_AUTHENTICATE, val);
            }
        }
        resp
    }
}

#[derive(sqlx::FromRow)]
struct ApiKeyLookupRow {
    id: Uuid,
    organization_id: Uuid,
    created_by_id: Option<Uuid>,
    scopes: Vec<String>,
    expires_at: Option<DateTime<Utc>>,
}

impl FromRequestParts<AppState> for ApiKeyAuth {
    type Rejection = ApiKeyRejection;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let challenge = build_www_authenticate(&state.config.api_url);
        let raw_key = extract_api_key(parts).ok_or_else(|| ApiKeyRejection {
            message: "Send your API key as Authorization: Bearer sk_... or X-API-Key: sk_..."
                .to_string(),
            www_authenticate: challenge.clone(),
        })?;

        let key_hash = sha256_hex(&raw_key);
        let row: Option<ApiKeyLookupRow> = sqlx::query_as(
            r#"
            SELECT id, organization_id, created_by_id, scopes, expires_at
              FROM api_keys
             WHERE key_hash = $1
               AND revoked_at IS NULL
               AND COALESCE(is_active, true) = true
             LIMIT 1
            "#,
        )
        .bind(&key_hash)
        .fetch_optional(&state.db)
        .await
        .map_err(|_| ApiKeyRejection {
            message: "Failed to verify API key".to_string(),
            www_authenticate: challenge.clone(),
        })?;

        let row = row.ok_or_else(|| ApiKeyRejection {
            message: "That API key is not valid, has expired, or was revoked.".to_string(),
            www_authenticate: challenge.clone(),
        })?;

        if let Some(exp) = row.expires_at {
            if exp <= Utc::now() {
                return Err(ApiKeyRejection {
                    message: "That API key is not valid, has expired, or was revoked.".to_string(),
                    www_authenticate: challenge,
                });
            }
        }

        let _ = sqlx::query("UPDATE api_keys SET last_used_at = NOW() WHERE id = $1")
            .bind(row.id)
            .execute(&state.db)
            .await;

        Ok(Self {
            id: row.id,
            organization_id: row.organization_id,
            created_by_id: row.created_by_id,
            scopes: row.scopes,
        })
    }
}

fn build_www_authenticate(api_url: &str) -> Option<String> {
    let origin = api_url.trim().trim_end_matches('/');
    if origin.is_empty() {
        return None;
    }
    Some(format!(
        "Bearer resource_metadata=\"{origin}/.well-known/oauth-protected-resource\""
    ))
}

fn extract_api_key(parts: &Parts) -> Option<String> {
    if let Some(auth) = parts
        .headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
    {
        if let Some(token) = auth
            .strip_prefix("Bearer ")
            .or_else(|| auth.strip_prefix("bearer "))
        {
            let trimmed = token.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }

    let x_api_key = HeaderName::from_static("x-api-key");
    if let Some(val) = parts.headers.get(&x_api_key).and_then(|v| v.to_str().ok()) {
        let trimmed = val.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }

    None
}

pub fn sha256_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    hex::encode(hasher.finalize())
}

pub fn has_scope(granted: &[String], required: &str) -> bool {
    let resource = required.split(':').next().unwrap_or("");
    let wildcard_resource = format!("{resource}:*");
    granted
        .iter()
        .any(|s| s == required || s == &wildcard_resource || s == "*")
}

// ---------------------------------------------------------------------------
// DTOs & Views
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PublicPingView {
    pub ok: bool,
    pub organization_id: Uuid,
    pub scopes: Vec<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PublicListPostsQuery {
    pub status: Option<String>,
    pub limit: Option<i64>,
}

#[derive(Debug, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PublicPostView {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub title: Option<String>,
    pub content: Option<String>,
    pub content_type: String,
    pub status: String,
    pub media_urls: Option<Vec<String>>,
    pub link_url: Option<String>,
    pub first_comment: Option<String>,
    pub category_id: Option<Uuid>,
    pub queued_at: Option<DateTime<Utc>>,
    pub expires_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PublicCreatePostDto {
    pub content: String,
    pub title: Option<String>,
    pub media_urls: Option<Vec<String>>,
    pub link_url: Option<String>,
    pub first_comment: Option<String>,
    pub category_id: Option<Uuid>,
    pub social_account_ids: Option<Vec<Uuid>>,
}

#[derive(Debug, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PublicCategoryView {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub name: String,
    pub description: Option<String>,
    pub color: String,
    pub recycle: bool,
    pub is_active: bool,
    pub sort_order: i32,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PublicQueuePostDto {
    pub post_id: Uuid,
    pub expires_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PublicShortenLinkDto {
    pub url: String,
    pub label: Option<String>,
}

#[derive(Debug, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PublicShortLinkView {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub code: String,
    pub target_url: String,
    pub label: Option<String>,
    pub click_count: i32,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PublicGenerateDto {
    pub prompt: String,
    pub modality: Option<String>,
    pub platform: Option<String>,
    pub variants: Option<i32>,
    pub language: Option<String>,
    pub template_id: Option<Uuid>,
    pub model: Option<String>,
}

#[derive(Debug, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PublicGenerationView {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub modality: String,
    pub status: String,
    pub prompt: String,
    pub platform: Option<String>,
    pub model: Option<String>,
    pub outputs: Value,
    pub credits_spent: i32,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PublicAccountView {
    pub id: Uuid,
    pub platform: String,
    pub account_name: String,
    pub account_id: String,
    pub profile_image_url: Option<String>,
    pub follower_count: i32,
    pub is_active: bool,
    pub needs_reconnect: bool,
    pub last_synced_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PublicMediaQuery {
    pub limit: Option<i64>,
}

#[derive(Debug, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PublicMediaView {
    pub id: Uuid,
    pub url: String,
    pub size_bytes: i64,
    pub mime_type: Option<String>,
    pub source: String,
    pub name: Option<String>,
    pub collection: Option<String>,
    pub tags: Vec<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PublicAnalyticsQuery {
    pub days: Option<i32>,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PublicAnalyticsView {
    pub days: i32,
    pub total_followers: i64,
    pub total_impressions: i64,
    pub total_reach: i64,
    pub total_engagements: i64,
    pub published_posts: i64,
    pub scheduled_posts: i64,
    pub draft_posts: i64,
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

pub async fn ping(api_key: ApiKeyAuth) -> ApiResponse<PublicPingView> {
    ApiResponse::ok(PublicPingView {
        ok: true,
        organization_id: api_key.organization_id,
        scopes: api_key.scopes,
    })
}

pub async fn generate_content(
    api_key: ApiKeyAuth,
    State(state): State<AppState>,
    Json(body): Json<PublicGenerateDto>,
) -> AppResult<ApiResponse<PublicGenerationView>> {
    api_key.require_scope("ai:write")?;

    let prompt = body.prompt.trim();
    if prompt.is_empty() {
        return Err(AppError::bad_request("Prompt is required"));
    }
    if prompt.len() > 4000 {
        return Err(AppError::bad_request(
            "Prompt must be 4000 characters or fewer",
        ));
    }

    let modality = match body
        .modality
        .as_deref()
        .map(str::trim)
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("image") => "image",
        Some("video") => "video",
        Some("enhance") => "enhance",
        _ => "text",
    };

    let params = json!({
        "variants": body.variants.unwrap_or(1).clamp(1, 4),
        "language": body.language,
        "templateId": body.template_id,
        "source": "public_api",
    });

    let row: PublicGenerationView = sqlx::query_as(
        r#"
        INSERT INTO ai_generations (
            organization_id, user_id, modality, status, prompt, platform, model, params
        )
        VALUES ($1, $2, $3, 'pending', $4, $5, $6, $7)
        RETURNING id, organization_id, modality, status, prompt, platform, model,
                  outputs, credits_spent, created_at
        "#,
    )
    .bind(api_key.organization_id)
    .bind(api_key.created_by_id)
    .bind(modality)
    .bind(prompt)
    .bind(body.platform.as_deref())
    .bind(body.model.as_deref())
    .bind(&params)
    .fetch_one(&state.db)
    .await?;

    state.emit_org_changed(api_key.organization_id, &["ai"]);
    Ok(ApiResponse::created(row))
}

pub async fn list_posts(
    api_key: ApiKeyAuth,
    State(state): State<AppState>,
    Query(query): Query<PublicListPostsQuery>,
) -> AppResult<ApiResponse<Vec<PublicPostView>>> {
    api_key.require_scope("posts:read")?;

    let limit = query.limit.unwrap_or(50).clamp(1, 200);
    let status_filter: Option<&str> = match query.status.as_deref().map(str::trim) {
        Some("all") => None,
        Some(s) if !s.is_empty() => Some(s),
        _ => Some("scheduled"),
    };

    let rows: Vec<PublicPostView> = sqlx::query_as(
        r#"
        SELECT id, organization_id, title, content,
               content_type::text AS content_type,
               status::text AS status,
               media_urls, link_url, first_comment, category_id,
               queued_at, expires_at, created_at, updated_at
          FROM posts
         WHERE organization_id = $1
           AND ($2::text IS NULL OR status::text = $2)
         ORDER BY created_at DESC
         LIMIT $3
        "#,
    )
    .bind(api_key.organization_id)
    .bind(status_filter)
    .bind(limit)
    .fetch_all(&state.db)
    .await?;

    Ok(ApiResponse::ok(rows))
}

pub async fn create_post(
    api_key: ApiKeyAuth,
    State(state): State<AppState>,
    Json(body): Json<PublicCreatePostDto>,
) -> AppResult<ApiResponse<PublicPostView>> {
    api_key.require_scope("posts:write")?;

    let content = body.content.trim();
    if content.is_empty() {
        return Err(AppError::bad_request("Post content is required"));
    }

    let content_type = if body
        .media_urls
        .as_ref()
        .map(|v| !v.is_empty())
        .unwrap_or(false)
    {
        "image"
    } else {
        "text"
    };

    let title = body
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| content.chars().take(80).collect());

    let mut tx = state.db.begin().await?;

    let queued_at = body.category_id.map(|_| Utc::now());
    let post: PublicPostView = sqlx::query_as(
        r#"
        INSERT INTO posts (
            organization_id, created_by, title, content, content_type,
            media_urls, link_url, first_comment, status, category_id, queued_at
        )
        VALUES (
            $1, $2, $3, $4, $5::posts_content_type_enum,
            $6, $7, $8, 'draft'::posts_status_enum, $9, $10
        )
        RETURNING id, organization_id, title, content,
                  content_type::text AS content_type,
                  status::text AS status,
                  media_urls, link_url, first_comment, category_id,
                  queued_at, expires_at, created_at, updated_at
        "#,
    )
    .bind(api_key.organization_id)
    .bind(api_key.created_by_id)
    .bind(&title)
    .bind(content)
    .bind(content_type)
    .bind(&body.media_urls)
    .bind(body.link_url.as_deref())
    .bind(body.first_comment.as_deref())
    .bind(body.category_id)
    .bind(queued_at)
    .fetch_one(&mut *tx)
    .await?;

    if let Some(account_ids) = body.social_account_ids {
        for acc_id in account_ids {
            let belongs: Option<Uuid> = sqlx::query_scalar(
                "SELECT id FROM social_accounts WHERE id = $1 AND organization_id = $2 LIMIT 1",
            )
            .bind(acc_id)
            .bind(api_key.organization_id)
            .fetch_optional(&mut *tx)
            .await?;

            if belongs.is_some() {
                sqlx::query(
                    r#"
                    INSERT INTO post_platforms (post_id, social_account_id, publish_status)
                    VALUES ($1, $2, 'pending'::post_platforms_publish_status_enum)
                    ON CONFLICT (post_id, social_account_id) DO NOTHING
                    "#,
                )
                .bind(post.id)
                .bind(acc_id)
                .execute(&mut *tx)
                .await?;
            }
        }
    }

    tx.commit().await?;
    state.emit_org_changed(api_key.organization_id, &["posts"]);
    Ok(ApiResponse::created(post))
}

pub async fn list_categories(
    api_key: ApiKeyAuth,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<PublicCategoryView>>> {
    api_key.require_scope("categories:read")?;

    let rows: Vec<PublicCategoryView> = sqlx::query_as(
        r#"
        SELECT id, organization_id, name, description, color, recycle, is_active, sort_order, created_at
          FROM content_categories
         WHERE organization_id = $1
         ORDER BY sort_order ASC, created_at ASC
        "#,
    )
    .bind(api_key.organization_id)
    .fetch_all(&state.db)
    .await?;

    Ok(ApiResponse::ok(rows))
}

pub async fn queue_post(
    api_key: ApiKeyAuth,
    State(state): State<AppState>,
    Path(category_id): Path<Uuid>,
    Json(body): Json<PublicQueuePostDto>,
) -> AppResult<ApiResponse<PublicPostView>> {
    api_key.require_scope("categories:update")?;

    let cat_exists: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM content_categories WHERE id = $1 AND organization_id = $2 LIMIT 1",
    )
    .bind(category_id)
    .bind(api_key.organization_id)
    .fetch_optional(&state.db)
    .await?;

    if cat_exists.is_none() {
        return Err(AppError::not_found("Content category not found"));
    }

    let post: Option<PublicPostView> = sqlx::query_as(
        r#"
        UPDATE posts
           SET category_id = $1,
               queued_at = NOW(),
               expires_at = $2,
               updated_at = NOW()
         WHERE id = $3 AND organization_id = $4
        RETURNING id, organization_id, title, content,
                  content_type::text AS content_type,
                  status::text AS status,
                  media_urls, link_url, first_comment, category_id,
                  queued_at, expires_at, created_at, updated_at
        "#,
    )
    .bind(category_id)
    .bind(body.expires_at)
    .bind(body.post_id)
    .bind(api_key.organization_id)
    .fetch_optional(&state.db)
    .await?;

    let post = post.ok_or_else(|| AppError::not_found("Post not found"))?;
    state.emit_org_changed(api_key.organization_id, &["posts", "content_categories"]);
    Ok(ApiResponse::ok(post))
}

pub async fn shorten_link(
    api_key: ApiKeyAuth,
    State(state): State<AppState>,
    Json(body): Json<PublicShortenLinkDto>,
) -> AppResult<ApiResponse<PublicShortLinkView>> {
    api_key.require_scope("links:write")?;

    let target = body.url.trim();
    if !(target.starts_with("http://") || target.starts_with("https://")) {
        return Err(AppError::bad_request(
            "URL must start with http:// or https://",
        ));
    }

    let code = random_hex(4);
    let row: PublicShortLinkView = sqlx::query_as(
        r#"
        INSERT INTO short_links (organization_id, code, target_url, original_url, label, created_by_id)
        VALUES ($1, $2, $3, $3, $4, $5)
        RETURNING id, organization_id, code, target_url, label, click_count, created_at
        "#,
    )
    .bind(api_key.organization_id)
    .bind(&code)
    .bind(target)
    .bind(body.label.as_deref())
    .bind(api_key.created_by_id)
    .fetch_one(&state.db)
    .await?;

    Ok(ApiResponse::created(row))
}

pub async fn list_accounts(
    api_key: ApiKeyAuth,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<PublicAccountView>>> {
    api_key.require_scope("social_accounts:read")?;

    let rows: Vec<PublicAccountView> = sqlx::query_as(
        r#"
        SELECT id, platform::text AS platform, account_name, account_id,
               profile_image_url, follower_count, is_active, needs_reconnect, last_synced_at
          FROM social_accounts
         WHERE organization_id = $1
         ORDER BY created_at DESC
        "#,
    )
    .bind(api_key.organization_id)
    .fetch_all(&state.db)
    .await?;

    Ok(ApiResponse::ok(rows))
}

pub async fn list_media(
    api_key: ApiKeyAuth,
    State(state): State<AppState>,
    Query(query): Query<PublicMediaQuery>,
) -> AppResult<ApiResponse<Vec<PublicMediaView>>> {
    api_key.require_scope("media:read")?;

    let limit = query.limit.unwrap_or(50).clamp(1, 200);
    let rows: Vec<PublicMediaView> = sqlx::query_as(
        r#"
        SELECT id, url, size_bytes, mime_type, source, name, collection, tags, created_at
          FROM media_assets
         WHERE organization_id = $1
         ORDER BY created_at DESC
         LIMIT $2
        "#,
    )
    .bind(api_key.organization_id)
    .bind(limit)
    .fetch_all(&state.db)
    .await?;

    Ok(ApiResponse::ok(rows))
}

pub async fn get_analytics(
    api_key: ApiKeyAuth,
    State(state): State<AppState>,
    Query(query): Query<PublicAnalyticsQuery>,
) -> AppResult<ApiResponse<PublicAnalyticsView>> {
    api_key.require_scope("analytics:read")?;

    let days = query.days.unwrap_or(30).clamp(1, 365);

    let total_followers: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(follower_count), 0)::bigint FROM social_accounts WHERE organization_id = $1 AND is_active = true",
    )
    .bind(api_key.organization_id)
    .fetch_one(&state.db)
    .await?;

    let (total_impressions, total_reach, total_engagements): (i64, i64, i64) = sqlx::query_as(
        r#"
        SELECT COALESCE(SUM(impressions), 0)::bigint,
               COALESCE(SUM(reach), 0)::bigint,
               COALESCE(SUM(engagements), 0)::bigint
          FROM account_snapshots
         WHERE organization_id = $1
           AND snapshot_date >= CURRENT_DATE - ($2::int * INTERVAL '1 day')
        "#,
    )
    .bind(api_key.organization_id)
    .bind(days)
    .fetch_one(&state.db)
    .await?;

    let (published_posts, scheduled_posts, draft_posts): (i64, i64, i64) = sqlx::query_as(
        r#"
        SELECT
            COUNT(*) FILTER (WHERE status::text = 'published')::bigint,
            COUNT(*) FILTER (WHERE status::text = 'scheduled')::bigint,
            COUNT(*) FILTER (WHERE status::text = 'draft')::bigint
          FROM posts
         WHERE organization_id = $1
        "#,
    )
    .bind(api_key.organization_id)
    .fetch_one(&state.db)
    .await?;

    Ok(ApiResponse::ok(PublicAnalyticsView {
        days,
        total_followers,
        total_impressions,
        total_reach,
        total_engagements,
        published_posts,
        scheduled_posts,
        draft_posts,
    }))
}

#[cfg(test)]
mod tests {
    use super::{has_scope, sha256_hex};

    #[test]
    fn hashes_api_key_sha256() {
        let digest = sha256_hex("sk_live_test");
        assert_eq!(digest.len(), 64);
        assert_eq!(
            digest,
            "89b9c7386ff0a7338d41c4944a2a03d40dd334d0a0646c3fa8ce041b719ec5fb"
        );
    }

    #[test]
    fn checks_exact_resource_and_global_wildcards() {
        let scopes = vec!["posts:read".to_string(), "categories:*".to_string()];
        assert!(has_scope(&scopes, "posts:read"));
        assert!(!has_scope(&scopes, "posts:write"));
        assert!(has_scope(&scopes, "categories:update"));
        assert!(has_scope(&["*".to_string()], "analytics:read"));
    }
}
