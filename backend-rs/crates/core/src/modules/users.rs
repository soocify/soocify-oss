use axum::{
    extract::{Path, State},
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

#[derive(Debug, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UserListItem {
    pub id: Uuid,
    pub email: String,
    pub first_name: String,
    pub last_name: String,
    pub avatar_url: Option<String>,
    pub role: String,
    pub role_id: Option<Uuid>,
    pub is_active: bool,
    pub is_verified: bool,
    pub last_login_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProfileDto {
    pub first_name: Option<String>,
    pub last_name: Option<String>,
    pub avatar_url: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateMemberDto {
    pub first_name: Option<String>,
    pub last_name: Option<String>,
    pub role: Option<String>,
    pub role_id: Option<Uuid>,
    pub is_active: Option<bool>,
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/users", get(list_users))
        .route("/users/me", patch(update_me))
        .route("/users/{id}", patch(update_member).delete(remove_member))
}

pub async fn list_users(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<UserListItem>>> {
    let rows: Vec<UserListItem> = sqlx::query_as(
        r#"
        SELECT
            u.id,
            u.email,
            u.first_name,
            u.last_name,
            u.avatar_url,
            m.role::text AS role,
            m.role_id,
            (u.is_active AND m.is_active) AS is_active,
            u.is_verified,
            u.last_login_at,
            u.created_at
        FROM organization_members m
        JOIN users u ON u.id = m.user_id
        WHERE m.organization_id = $1
          AND m.status = 'accepted'
          AND u.is_deleted = false
        ORDER BY u.created_at ASC
        "#,
    )
    .bind(auth.organization_id)
    .fetch_all(&state.db)
    .await?;

    Ok(ApiResponse::ok(rows))
}

pub async fn update_me(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<UpdateProfileDto>,
) -> AppResult<ApiResponse<UserListItem>> {
    let row: UserListItem = sqlx::query_as(
        r#"
        UPDATE users
           SET first_name = COALESCE($2, first_name),
               last_name = COALESCE($3, last_name),
               avatar_url = COALESCE($4, avatar_url),
               updated_at = NOW()
         WHERE id = $1
        RETURNING id, email, first_name, last_name, avatar_url,
                  $5::text AS role, $6::uuid AS role_id,
                  is_active, is_verified, last_login_at, created_at
        "#,
    )
    .bind(auth.id)
    .bind(body.first_name)
    .bind(body.last_name)
    .bind(body.avatar_url)
    .bind(&auth.role)
    .bind(auth.role_id)
    .fetch_one(&state.db)
    .await?;

    state.emit_org_changed(auth.organization_id, &["users"]);
    Ok(ApiResponse::ok(row))
}

pub async fn update_member(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdateMemberDto>,
) -> AppResult<ApiResponse<UserListItem>> {
    auth.require_permission(&state.db, "users", "update")
        .await?;

    let mut tx = state.db.begin().await?;

    if body.first_name.is_some() || body.last_name.is_some() {
        sqlx::query(
            r#"
            UPDATE users
               SET first_name = COALESCE($2, first_name),
                   last_name = COALESCE($3, last_name),
                   updated_at = NOW()
             WHERE id = $1
            "#,
        )
        .bind(id)
        .bind(&body.first_name)
        .bind(&body.last_name)
        .execute(&mut *tx)
        .await?;
    }

    if body.role.is_some() || body.role_id.is_some() || body.is_active.is_some() {
        let res = sqlx::query(
            r#"
            UPDATE organization_members
               SET role = COALESCE($3::users_role_enum, role),
                   role_id = COALESCE($4, role_id),
                   is_active = COALESCE($5, is_active),
                   updated_at = NOW()
             WHERE user_id = $1 AND organization_id = $2
            "#,
        )
        .bind(id)
        .bind(auth.organization_id)
        .bind(&body.role)
        .bind(body.role_id)
        .bind(body.is_active)
        .execute(&mut *tx)
        .await?;

        if res.rows_affected() == 0 {
            return Err(AppError::not_found("Member not found in this organization"));
        }

        sqlx::query("UPDATE users SET permissions_version = permissions_version + 1 WHERE id = $1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }

    let row: UserListItem = sqlx::query_as(
        r#"
        SELECT
            u.id, u.email, u.first_name, u.last_name, u.avatar_url,
            m.role::text AS role, m.role_id,
            (u.is_active AND m.is_active) AS is_active,
            u.is_verified, u.last_login_at, u.created_at
        FROM organization_members m
        JOIN users u ON u.id = m.user_id
        WHERE m.user_id = $1 AND m.organization_id = $2
        LIMIT 1
        "#,
    )
    .bind(id)
    .bind(auth.organization_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::not_found("Member not found"))?;

    tx.commit().await?;
    state.emit_org_changed(auth.organization_id, &["users", "permissions"]);
    Ok(ApiResponse::ok(row))
}

pub async fn remove_member(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Option<()>>> {
    auth.require_permission(&state.db, "users", "delete")
        .await?;
    if id == auth.id {
        return Err(AppError::bad_request("You cannot remove your own account"));
    }

    let res =
        sqlx::query("DELETE FROM organization_members WHERE user_id = $1 AND organization_id = $2")
            .bind(id)
            .bind(auth.organization_id)
            .execute(&state.db)
            .await?;

    if res.rows_affected() == 0 {
        return Err(AppError::not_found("Member not found in this organization"));
    }

    state.emit_org_changed(auth.organization_id, &["users"]);
    Ok(ApiResponse::message("Member removed from organization"))
}
