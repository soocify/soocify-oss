use axum::{
    extract::{Path, Query, State},
    routing::{get, patch},
    Json, Router,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    auth::AuthUser,
    error::{AppError, AppResult},
    response::ApiResponse,
    state::AppState,
};

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct SocialSetView {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub client_id: Option<Uuid>,
    pub name: String,
    pub color: String,
    pub emoji: Option<String>,
    pub account_ids: Vec<Uuid>,
    pub sort_order: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListSocialSetsQuery {
    pub client_id: Option<Uuid>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateSocialSetDto {
    pub name: String,
    pub client_id: Option<Uuid>,
    pub color: Option<String>,
    pub emoji: Option<String>,
    pub account_ids: Option<Vec<Uuid>>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UpdateSocialSetDto {
    pub name: Option<String>,
    pub color: Option<String>,
    pub emoji: Option<String>,
    pub account_ids: Option<Vec<Uuid>>,
    pub sort_order: Option<i32>,
}

#[derive(Debug, Deserialize)]
pub struct ReorderDto {
    pub ids: Vec<Uuid>,
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/social-sets", get(list).post(create))
        .route("/social-sets/order", patch(reorder))
        .route("/social-sets/{id}", patch(update).delete(remove))
}

pub async fn list(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<ListSocialSetsQuery>,
) -> AppResult<ApiResponse<Vec<SocialSetView>>> {
    let rows: Vec<SocialSetView> = if let Some(cid) = query.client_id {
        sqlx::query_as(
            r#"
            SELECT id, organization_id, client_id, name, color, emoji, account_ids, sort_order, created_at, updated_at
              FROM social_sets
             WHERE organization_id = $1 AND client_id = $2
             ORDER BY sort_order ASC, created_at ASC
            "#,
        )
        .bind(auth.organization_id)
        .bind(cid)
        .fetch_all(&state.db)
        .await?
    } else {
        sqlx::query_as(
            r#"
            SELECT id, organization_id, client_id, name, color, emoji, account_ids, sort_order, created_at, updated_at
              FROM social_sets
             WHERE organization_id = $1 AND client_id IS NULL
             ORDER BY sort_order ASC, created_at ASC
            "#,
        )
        .bind(auth.organization_id)
        .fetch_all(&state.db)
        .await?
    };
    Ok(ApiResponse::ok(rows))
}

pub async fn create(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<CreateSocialSetDto>,
) -> AppResult<ApiResponse<SocialSetView>> {
    let name = body.name.trim();
    if name.is_empty() {
        return Err(AppError::bad_request("Set name is required"));
    }

    let row: SocialSetView = sqlx::query_as(
        r#"
        INSERT INTO social_sets (organization_id, client_id, name, color, emoji, account_ids, created_by_id)
        VALUES ($1, $2, $3, COALESCE($4, '#F97316'), $5, COALESCE($6, '{}'), $7)
        RETURNING id, organization_id, client_id, name, color, emoji, account_ids, sort_order, created_at, updated_at
        "#,
    )
    .bind(auth.organization_id)
    .bind(body.client_id)
    .bind(name)
    .bind(body.color)
    .bind(body.emoji)
    .bind(body.account_ids)
    .bind(auth.id)
    .fetch_one(&state.db)
    .await?;

    state.emit_org_changed(auth.organization_id, &["social-sets"]);
    Ok(ApiResponse::created(row))
}

pub async fn update(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdateSocialSetDto>,
) -> AppResult<ApiResponse<SocialSetView>> {
    let row: SocialSetView = sqlx::query_as(
        r#"
        UPDATE social_sets
           SET name = COALESCE($3, name),
               color = COALESCE($4, color),
               emoji = COALESCE($5, emoji),
               account_ids = COALESCE($6, account_ids),
               sort_order = COALESCE($7, sort_order),
               updated_at = NOW()
         WHERE id = $1 AND organization_id = $2
        RETURNING id, organization_id, client_id, name, color, emoji, account_ids, sort_order, created_at, updated_at
        "#,
    )
    .bind(id)
    .bind(auth.organization_id)
    .bind(body.name)
    .bind(body.color)
    .bind(body.emoji)
    .bind(body.account_ids)
    .bind(body.sort_order)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::not_found("Social set not found"))?;

    state.emit_org_changed(auth.organization_id, &["social-sets"]);
    Ok(ApiResponse::ok(row))
}

pub async fn reorder(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<ReorderDto>,
) -> AppResult<ApiResponse<Option<()>>> {
    let mut tx = state.db.begin().await?;
    for (idx, id) in body.ids.iter().enumerate() {
        sqlx::query("UPDATE social_sets SET sort_order = $1, updated_at = NOW() WHERE id = $2 AND organization_id = $3")
            .bind(idx as i32)
            .bind(id)
            .bind(auth.organization_id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    state.emit_org_changed(auth.organization_id, &["social-sets"]);
    Ok(ApiResponse::message("Order updated"))
}

pub async fn remove(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Option<()>>> {
    let res = sqlx::query("DELETE FROM social_sets WHERE id = $1 AND organization_id = $2")
        .bind(id)
        .bind(auth.organization_id)
        .execute(&state.db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::not_found("Social set not found"));
    }
    state.emit_org_changed(auth.organization_id, &["social-sets"]);
    Ok(ApiResponse::message("Social set deleted"))
}
