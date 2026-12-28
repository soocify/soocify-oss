use axum::{
    extract::{Path, State},
    response::Redirect,
    routing::{delete, get},
    Json, Router,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    auth::{random_hex, AuthUser},
    error::{AppError, AppResult},
    response::ApiResponse,
    state::AppState,
};

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ShortLinkView {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub code: String,
    pub target_url: String,
    pub original_url: Option<String>,
    pub post_id: Option<Uuid>,
    pub label: Option<String>,
    pub click_count: i32,
    pub last_clicked_at: Option<DateTime<Utc>>,
    pub is_active: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct LinkSettingsView {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub auto_shorten: bool,
    pub auto_utm: bool,
    pub utm_source: Option<String>,
    pub utm_medium: Option<String>,
    pub utm_campaign: Option<String>,
    pub utm_content: Option<String>,
    pub utm_term: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateShortLinkDto {
    pub target_url: String,
    pub code: Option<String>,
    pub label: Option<String>,
    pub post_id: Option<Uuid>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UpdateLinkSettingsDto {
    pub auto_shorten: Option<bool>,
    pub auto_utm: Option<bool>,
    pub utm_source: Option<String>,
    pub utm_medium: Option<String>,
    pub utm_campaign: Option<String>,
    pub utm_content: Option<String>,
    pub utm_term: Option<String>,
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/links", get(list).post(create))
        .route(
            "/links/settings/current",
            get(get_settings).patch(update_settings),
        )
        .route("/links/{id}", delete(remove))
}

/// Root-mounted short-link redirector (`/s/:code`).
pub fn public_redirect_router() -> Router<AppState> {
    Router::new().route("/s/{code}", get(resolve_redirect))
}

pub async fn list(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<ShortLinkView>>> {
    let rows: Vec<ShortLinkView> = sqlx::query_as(
        r#"
        SELECT id, organization_id, code, target_url, original_url, post_id, label,
               click_count, last_clicked_at, is_active, created_at
          FROM short_links
         WHERE organization_id = $1
         ORDER BY created_at DESC
         LIMIT 200
        "#,
    )
    .bind(auth.organization_id)
    .fetch_all(&state.db)
    .await?;
    Ok(ApiResponse::ok(rows))
}

pub async fn create(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<CreateShortLinkDto>,
) -> AppResult<ApiResponse<ShortLinkView>> {
    let target = body.target_url.trim();
    if !(target.starts_with("http://") || target.starts_with("https://")) {
        return Err(AppError::bad_request(
            "URL must start with http:// or https://",
        ));
    }

    let code = body
        .code
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| random_hex(4));

    let row: ShortLinkView = sqlx::query_as(
        r#"
        INSERT INTO short_links (organization_id, code, target_url, original_url, post_id, label, created_by_id)
        VALUES ($1, $2, $3, $3, $4, $5, $6)
        RETURNING id, organization_id, code, target_url, original_url, post_id, label,
                  click_count, last_clicked_at, is_active, created_at
        "#,
    )
    .bind(auth.organization_id)
    .bind(&code)
    .bind(target)
    .bind(body.post_id)
    .bind(body.label)
    .bind(auth.id)
    .fetch_one(&state.db)
    .await?;

    Ok(ApiResponse::created(row))
}

pub async fn remove(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Option<()>>> {
    let res = sqlx::query("DELETE FROM short_links WHERE id = $1 AND organization_id = $2")
        .bind(id)
        .bind(auth.organization_id)
        .execute(&state.db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::not_found("Short link not found"));
    }
    Ok(ApiResponse::message("Short link deleted"))
}

pub async fn get_settings(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Option<LinkSettingsView>>> {
    let row: Option<LinkSettingsView> = sqlx::query_as(
        r#"
        SELECT id, organization_id, auto_shorten, auto_utm, utm_source, utm_medium, utm_campaign, utm_content, utm_term
          FROM link_settings
         WHERE organization_id = $1
         LIMIT 1
        "#,
    )
    .bind(auth.organization_id)
    .fetch_optional(&state.db)
    .await?;
    Ok(ApiResponse::ok(row))
}

pub async fn update_settings(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<UpdateLinkSettingsDto>,
) -> AppResult<ApiResponse<LinkSettingsView>> {
    let row: LinkSettingsView = sqlx::query_as(
        r#"
        INSERT INTO link_settings (organization_id, auto_shorten, auto_utm, utm_source, utm_medium, utm_campaign, utm_content, utm_term)
        VALUES ($1, COALESCE($2, false), COALESCE($3, false), $4, $5, $6, $7, $8)
        ON CONFLICT (organization_id) DO UPDATE SET
            auto_shorten = COALESCE($2, link_settings.auto_shorten),
            auto_utm = COALESCE($3, link_settings.auto_utm),
            utm_source = COALESCE($4, link_settings.utm_source),
            utm_medium = COALESCE($5, link_settings.utm_medium),
            utm_campaign = COALESCE($6, link_settings.utm_campaign),
            utm_content = COALESCE($7, link_settings.utm_content),
            utm_term = COALESCE($8, link_settings.utm_term),
            updated_at = NOW()
        RETURNING id, organization_id, auto_shorten, auto_utm, utm_source, utm_medium, utm_campaign, utm_content, utm_term
        "#,
    )
    .bind(auth.organization_id)
    .bind(body.auto_shorten)
    .bind(body.auto_utm)
    .bind(body.utm_source)
    .bind(body.utm_medium)
    .bind(body.utm_campaign)
    .bind(body.utm_content)
    .bind(body.utm_term)
    .fetch_one(&state.db)
    .await?;

    Ok(ApiResponse::ok(row))
}

pub async fn resolve_redirect(
    State(state): State<AppState>,
    Path(code): Path<String>,
) -> Result<Redirect, AppError> {
    let target: Option<String> = sqlx::query_scalar(
        r#"
        UPDATE short_links
           SET click_count = click_count + 1, last_clicked_at = NOW()
         WHERE code = $1 AND is_active = true
        RETURNING target_url
        "#,
    )
    .bind(code.trim())
    .fetch_optional(&state.db)
    .await?;

    let target = target.ok_or_else(|| AppError::not_found("Link not found"))?;
    Ok(Redirect::temporary(&target))
}
