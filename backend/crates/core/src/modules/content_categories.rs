use axum::{
    extract::{Path, Query, State},
    routing::get,
    Json, Router,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    auth::AuthUser,
    error::{AppError, AppResult},
    modules::posts::PostRow,
    response::ApiResponse,
    state::AppState,
};

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CategoryTimeSlotView {
    pub id: Uuid,
    pub category_id: Uuid,
    pub day_of_week: i32,
    pub time_of_day: String,
    pub is_active: bool,
    pub last_filled_for: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ContentCategoryRow {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub client_id: Option<Uuid>,
    pub name: String,
    pub description: Option<String>,
    pub color: String,
    pub recycle: bool,
    pub is_active: bool,
    pub sort_order: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentCategoryView {
    #[serde(flatten)]
    pub category: ContentCategoryRow,
    pub slots: Vec<CategoryTimeSlotView>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListCategoriesQuery {
    pub client_id: Option<Uuid>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct SlotInput {
    pub day_of_week: i32,
    pub time_of_day: String,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateCategoryDto {
    pub name: String,
    pub description: Option<String>,
    pub color: Option<String>,
    pub recycle: Option<bool>,
    pub client_id: Option<Uuid>,
    pub slots: Option<Vec<SlotInput>>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCategoryDto {
    pub name: Option<String>,
    pub description: Option<String>,
    pub color: Option<String>,
    pub recycle: Option<bool>,
    pub is_active: Option<bool>,
    pub sort_order: Option<i32>,
    pub slots: Option<Vec<SlotInput>>,
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/content-categories", get(list).post(create))
        .route(
            "/content-categories/{id}",
            get(get_one).patch(update).delete(remove),
        )
        .route("/content-categories/{id}/queue", get(list_queue))
}

pub async fn list(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<ListCategoriesQuery>,
) -> AppResult<ApiResponse<Vec<ContentCategoryView>>> {
    auth.require_permission(&state.db, "categories", "read")
        .await?;
    let rows: Vec<ContentCategoryRow> = sqlx::query_as(
        r#"
        SELECT id, organization_id, client_id, name, description, color, recycle, is_active, sort_order, created_at, updated_at
          FROM content_categories
         WHERE organization_id = $1
           AND ($2::uuid IS NULL OR client_id = $2)
         ORDER BY sort_order ASC, created_at ASC
        "#,
    )
    .bind(auth.organization_id)
    .bind(query.client_id)
    .fetch_all(&state.db)
    .await?;

    let hydrated = hydrate_categories(&state.db, rows).await?;
    Ok(ApiResponse::ok(hydrated))
}

pub async fn get_one(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<ContentCategoryView>> {
    auth.require_permission(&state.db, "categories", "read")
        .await?;
    let row: ContentCategoryRow = sqlx::query_as(
        r#"
        SELECT id, organization_id, client_id, name, description, color, recycle, is_active, sort_order, created_at, updated_at
          FROM content_categories
         WHERE id = $1 AND organization_id = $2
         LIMIT 1
        "#,
    )
    .bind(id)
    .bind(auth.organization_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::not_found("Category not found"))?;

    let mut list = hydrate_categories(&state.db, vec![row]).await?;
    Ok(ApiResponse::ok(list.remove(0)))
}

pub async fn create(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<CreateCategoryDto>,
) -> AppResult<ApiResponse<ContentCategoryView>> {
    auth.require_permission(&state.db, "categories", "write")
        .await?;
    let name = body.name.trim();
    if name.is_empty() {
        return Err(AppError::bad_request("Category name is required"));
    }

    let mut tx = state.db.begin().await?;
    let row: ContentCategoryRow = sqlx::query_as(
        r#"
        INSERT INTO content_categories (organization_id, client_id, name, description, color, recycle)
        VALUES ($1, $2, $3, $4, COALESCE($5, '#1976d2'), COALESCE($6, false))
        RETURNING id, organization_id, client_id, name, description, color, recycle, is_active, sort_order, created_at, updated_at
        "#,
    )
    .bind(auth.organization_id)
    .bind(body.client_id)
    .bind(name)
    .bind(body.description)
    .bind(body.color)
    .bind(body.recycle)
    .fetch_one(&mut *tx)
    .await?;

    if let Some(slots) = body.slots {
        for slot in slots {
            if !(0..=6).contains(&slot.day_of_week) {
                continue;
            }
            sqlx::query(
                r#"
                INSERT INTO category_time_slots (category_id, day_of_week, time_of_day)
                VALUES ($1, $2, $3)
                ON CONFLICT (category_id, day_of_week, time_of_day) DO NOTHING
                "#,
            )
            .bind(row.id)
            .bind(slot.day_of_week)
            .bind(slot.time_of_day.trim())
            .execute(&mut *tx)
            .await?;
        }
    }

    tx.commit().await?;
    state.emit_org_changed(auth.organization_id, &["categories"]);
    let mut list = hydrate_categories(&state.db, vec![row]).await?;
    Ok(ApiResponse::created(list.remove(0)))
}

pub async fn update(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdateCategoryDto>,
) -> AppResult<ApiResponse<ContentCategoryView>> {
    auth.require_permission(&state.db, "categories", "update")
        .await?;
    let mut tx = state.db.begin().await?;

    let row: ContentCategoryRow = sqlx::query_as(
        r#"
        UPDATE content_categories
           SET name = COALESCE($3, name),
               description = COALESCE($4, description),
               color = COALESCE($5, color),
               recycle = COALESCE($6, recycle),
               is_active = COALESCE($7, is_active),
               sort_order = COALESCE($8, sort_order),
               updated_at = NOW()
         WHERE id = $1 AND organization_id = $2
        RETURNING id, organization_id, client_id, name, description, color, recycle, is_active, sort_order, created_at, updated_at
        "#,
    )
    .bind(id)
    .bind(auth.organization_id)
    .bind(body.name)
    .bind(body.description)
    .bind(body.color)
    .bind(body.recycle)
    .bind(body.is_active)
    .bind(body.sort_order)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::not_found("Category not found"))?;

    if let Some(slots) = body.slots {
        sqlx::query("DELETE FROM category_time_slots WHERE category_id = $1")
            .bind(row.id)
            .execute(&mut *tx)
            .await?;
        for slot in slots {
            if !(0..=6).contains(&slot.day_of_week) {
                continue;
            }
            sqlx::query(
                r#"
                INSERT INTO category_time_slots (category_id, day_of_week, time_of_day)
                VALUES ($1, $2, $3)
                ON CONFLICT (category_id, day_of_week, time_of_day) DO NOTHING
                "#,
            )
            .bind(row.id)
            .bind(slot.day_of_week)
            .bind(slot.time_of_day.trim())
            .execute(&mut *tx)
            .await?;
        }
    }

    tx.commit().await?;
    state.emit_org_changed(auth.organization_id, &["categories"]);
    let mut list = hydrate_categories(&state.db, vec![row]).await?;
    Ok(ApiResponse::ok(list.remove(0)))
}

pub async fn remove(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Option<()>>> {
    auth.require_permission(&state.db, "categories", "delete")
        .await?;
    let res = sqlx::query("DELETE FROM content_categories WHERE id = $1 AND organization_id = $2")
        .bind(id)
        .bind(auth.organization_id)
        .execute(&state.db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::not_found("Category not found"));
    }
    state.emit_org_changed(auth.organization_id, &["categories"]);
    Ok(ApiResponse::message("Category deleted"))
}

pub async fn list_queue(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Vec<PostRow>>> {
    auth.require_permission(&state.db, "categories", "read")
        .await?;
    let rows: Vec<PostRow> = sqlx::query_as(
        r#"
        SELECT id, organization_id, client_id, created_by, title, content,
               content_type::text AS content_type, media_urls, hashtags, mentions, link_url,
               status::text AS status, is_template, template_name, category_id, first_comment,
               metadata, created_at, updated_at
          FROM posts
         WHERE organization_id = $1 AND category_id = $2
         ORDER BY queued_at ASC NULLS LAST, created_at ASC
        "#,
    )
    .bind(auth.organization_id)
    .bind(id)
    .fetch_all(&state.db)
    .await?;
    Ok(ApiResponse::ok(rows))
}

async fn hydrate_categories(
    db: &sqlx::PgPool,
    rows: Vec<ContentCategoryRow>,
) -> Result<Vec<ContentCategoryView>, AppError> {
    if rows.is_empty() {
        return Ok(Vec::new());
    }
    let ids: Vec<Uuid> = rows.iter().map(|c| c.id).collect();
    let slots: Vec<CategoryTimeSlotView> = sqlx::query_as(
        r#"
        SELECT id, category_id, day_of_week, time_of_day, is_active, last_filled_for
          FROM category_time_slots
         WHERE category_id = ANY($1)
         ORDER BY day_of_week ASC, time_of_day ASC
        "#,
    )
    .bind(&ids)
    .fetch_all(db)
    .await?;

    Ok(rows
        .into_iter()
        .map(|category| {
            let cid = category.id;
            let cat_slots = slots
                .iter()
                .filter(|s| s.category_id == cid)
                .cloned()
                .collect();
            ContentCategoryView {
                category,
                slots: cat_slots,
            }
        })
        .collect())
}
