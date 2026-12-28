use axum::{
    extract::{Path, State},
    routing::{get, patch},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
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
pub struct AccountTypeView {
    pub id: Uuid,
    pub key: String,
    pub label: String,
    pub description: Option<String>,
    pub is_active: bool,
    pub is_system: bool,
    pub is_selectable_on_signup: bool,
    pub requires_approval: bool,
    pub allows_clients: bool,
    pub manages_organization: bool,
    pub default_plan_slug: Option<String>,
    pub default_max_clients: i32,
    pub sort_order: i32,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateAccountTypeDto {
    pub key: String,
    pub label: String,
    pub description: Option<String>,
    pub is_selectable_on_signup: Option<bool>,
    pub requires_approval: Option<bool>,
    pub allows_clients: Option<bool>,
    pub manages_organization: Option<bool>,
    pub sort_order: Option<i32>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAccountTypeDto {
    pub label: Option<String>,
    pub description: Option<String>,
    pub is_active: Option<bool>,
    pub is_selectable_on_signup: Option<bool>,
    pub requires_approval: Option<bool>,
    pub allows_clients: Option<bool>,
    pub manages_organization: Option<bool>,
    pub sort_order: Option<i32>,
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/account-types", get(list_public).post(create))
        .route("/account-types/all", get(list_all))
        .route("/account-types/{id}", patch(update).delete(remove))
}

pub async fn describe(db: &PgPool, key: &str) -> Option<AccountTypeView> {
    sqlx::query_as(
        r#"
        SELECT id, key, label, description, is_active, is_system, is_selectable_on_signup,
               requires_approval, allows_clients, manages_organization, default_plan_slug,
               default_max_clients, sort_order
          FROM account_types
         WHERE key = $1
         LIMIT 1
        "#,
    )
    .bind(key)
    .fetch_optional(db)
    .await
    .ok()
    .flatten()
}

pub async fn list_public(
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<AccountTypeView>>> {
    let rows: Vec<AccountTypeView> = sqlx::query_as(
        r#"
        SELECT id, key, label, description, is_active, is_system, is_selectable_on_signup,
               requires_approval, allows_clients, manages_organization, default_plan_slug,
               default_max_clients, sort_order
          FROM account_types
         WHERE is_active = true
           AND is_selectable_on_signup = true
           AND key IN ('company', 'agency')
         ORDER BY sort_order ASC, label ASC
        "#,
    )
    .fetch_all(&state.db)
    .await?;

    Ok(ApiResponse::ok(rows))
}

pub async fn list_all(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<AccountTypeView>>> {
    auth.require_roles(&["super_admin"])?;
    let rows: Vec<AccountTypeView> = sqlx::query_as(
        r#"
        SELECT id, key, label, description, is_active, is_system, is_selectable_on_signup,
               requires_approval, allows_clients, manages_organization, default_plan_slug,
               default_max_clients, sort_order
          FROM account_types
         ORDER BY sort_order ASC, label ASC
        "#,
    )
    .fetch_all(&state.db)
    .await?;
    Ok(ApiResponse::ok(rows))
}

pub async fn create(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<CreateAccountTypeDto>,
) -> AppResult<ApiResponse<AccountTypeView>> {
    auth.require_roles(&["super_admin"])?;
    let key = body.key.trim().to_ascii_lowercase();
    let label = body.label.trim().to_string();
    if key.is_empty() || label.is_empty() {
        return Err(AppError::bad_request("key and label are required"));
    }

    let row: AccountTypeView = sqlx::query_as(
        r#"
        INSERT INTO account_types
            (key, label, description, is_selectable_on_signup, requires_approval, allows_clients, manages_organization, sort_order)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING id, key, label, description, is_active, is_system, is_selectable_on_signup,
                  requires_approval, allows_clients, manages_organization, default_plan_slug,
                  default_max_clients, sort_order
        "#,
    )
    .bind(&key)
    .bind(&label)
    .bind(body.description)
    .bind(body.is_selectable_on_signup.unwrap_or(true))
    .bind(body.requires_approval.unwrap_or(false))
    .bind(body.allows_clients.unwrap_or(false))
    .bind(body.manages_organization.unwrap_or(true))
    .bind(body.sort_order.unwrap_or(100))
    .fetch_one(&state.db)
    .await?;

    Ok(ApiResponse::created(row))
}

pub async fn update(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdateAccountTypeDto>,
) -> AppResult<ApiResponse<AccountTypeView>> {
    auth.require_roles(&["super_admin"])?;
    let row: Option<AccountTypeView> = sqlx::query_as(
        r#"
        UPDATE account_types
           SET label = COALESCE($2, label),
               description = COALESCE($3, description),
               is_active = COALESCE($4, is_active),
               is_selectable_on_signup = COALESCE($5, is_selectable_on_signup),
               requires_approval = COALESCE($6, requires_approval),
               allows_clients = COALESCE($7, allows_clients),
               manages_organization = COALESCE($8, manages_organization),
               sort_order = COALESCE($9, sort_order),
               updated_at = NOW()
         WHERE id = $1
        RETURNING id, key, label, description, is_active, is_system, is_selectable_on_signup,
                  requires_approval, allows_clients, manages_organization, default_plan_slug,
                  default_max_clients, sort_order
        "#,
    )
    .bind(id)
    .bind(body.label)
    .bind(body.description)
    .bind(body.is_active)
    .bind(body.is_selectable_on_signup)
    .bind(body.requires_approval)
    .bind(body.allows_clients)
    .bind(body.manages_organization)
    .bind(body.sort_order)
    .fetch_optional(&state.db)
    .await?;

    let row = row.ok_or_else(|| AppError::not_found("Account type not found"))?;
    Ok(ApiResponse::ok(row))
}

pub async fn remove(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Option<()>>> {
    auth.require_roles(&["super_admin"])?;
    let res = sqlx::query("DELETE FROM account_types WHERE id = $1 AND is_system = false")
        .bind(id)
        .execute(&state.db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::bad_request(
            "Account type not found or is a protected system type",
        ));
    }
    Ok(ApiResponse::message("Account type deleted"))
}
