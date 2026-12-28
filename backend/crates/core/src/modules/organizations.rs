use axum::{
    extract::{Path, Query, State},
    routing::get,
    Json, Router,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::PgPool;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    auth::AuthUser,
    error::{AppError, AppResult},
    modules::account_types::{self, AccountTypeView},
    response::ApiResponse,
    state::AppState,
};

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct OrganizationRow {
    pub id: Uuid,
    pub name: String,
    pub slug: String,
    pub account_type: String,
    pub logo_url: Option<String>,
    pub description: Option<String>,
    pub language: Option<String>,
    pub website: Option<String>,
    pub company_name: Option<String>,
    pub industry: Option<String>,
    pub company_size: Option<String>,
    pub contact_email: Option<String>,
    pub contact_phone: Option<String>,
    pub country: Option<String>,
    pub timezone: String,
    pub is_active: bool,
    pub approval_status: String,
    pub rejection_reason: Option<String>,
    pub is_on_trial: bool,
    pub subscription_status: Option<String>,
    pub settings: Value,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct OrganizationView {
    #[serde(flatten)]
    pub org: OrganizationRow,
    pub account_type_definition: Option<AccountTypeView>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct MembershipView {
    pub organization_id: Uuid,
    pub organization_name: String,
    pub organization_slug: String,
    pub account_type: String,
    pub logo_url: Option<String>,
    pub role: String,
    pub role_id: Option<Uuid>,
    pub is_home: bool,
    pub is_current: bool,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct OrgMemberRow {
    pub id: Uuid,
    pub user_id: Option<Uuid>,
    pub email: Option<String>,
    pub first_name: Option<String>,
    pub last_name: Option<String>,
    pub avatar_url: Option<String>,
    pub role: String,
    pub role_id: Option<Uuid>,
    pub status: String,
    pub is_active: bool,
    pub joined_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckExistsQuery {
    pub name: Option<String>,
    pub slug: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateOrganizationDto {
    pub name: Option<String>,
    pub logo_url: Option<String>,
    pub description: Option<String>,
    pub language: Option<String>,
    pub website: Option<String>,
    pub company_name: Option<String>,
    pub industry: Option<String>,
    pub company_size: Option<String>,
    pub contact_email: Option<String>,
    pub contact_phone: Option<String>,
    pub country: Option<String>,
    pub timezone: Option<String>,
    pub settings: Option<Value>,
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/organizations/current",
            get(get_current).patch(update_current),
        )
        .route("/organizations/current/members", get(list_current_members))
        .route("/organizations/by-slug/{slug}", get(get_by_slug))
        .route("/organizations/check-exists", get(check_exists))
        .route("/organizations/{id}", get(get_by_id))
}

pub async fn fetch_org(db: &PgPool, org_id: Uuid) -> Result<OrganizationRow, AppError> {
    sqlx::query_as(
        r#"
        SELECT id, name, slug, account_type, logo_url, description, language, website,
               company_name, industry, company_size, contact_email, contact_phone,
               country, timezone, is_active, approval_status::text AS approval_status,
               rejection_reason, is_on_trial, subscription_status, settings,
               created_at, updated_at
          FROM organizations
         WHERE id = $1
         LIMIT 1
        "#,
    )
    .bind(org_id)
    .fetch_optional(db)
    .await?
    .ok_or_else(|| AppError::not_found("Organization not found"))
}

pub async fn list_memberships_for_user(
    db: &PgPool,
    user_id: Uuid,
    current_org_id: Uuid,
) -> Result<Vec<MembershipView>, AppError> {
    let rows: Vec<MembershipView> = sqlx::query_as(
        r#"
        SELECT
            o.id AS organization_id,
            o.name AS organization_name,
            o.slug AS organization_slug,
            o.account_type,
            o.logo_url,
            m.role::text AS role,
            m.role_id,
            (u.organization_id = o.id) AS is_home,
            (o.id = $2) AS is_current
        FROM organization_members m
        JOIN organizations o ON o.id = m.organization_id
        JOIN users u ON u.id = m.user_id
        WHERE m.user_id = $1
          AND m.is_active = true
          AND m.status = 'accepted'
          AND o.is_active = true
        ORDER BY (o.id = $2) DESC, o.name ASC
        "#,
    )
    .bind(user_id)
    .bind(current_org_id)
    .fetch_all(db)
    .await?;

    Ok(rows)
}

pub async fn get_current(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<OrganizationView>> {
    let org = fetch_org(&state.db, auth.organization_id).await?;
    let account_type_definition = account_types::describe(&state.db, &org.account_type).await;
    Ok(ApiResponse::ok(OrganizationView {
        org,
        account_type_definition,
    }))
}

pub async fn update_current(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<UpdateOrganizationDto>,
) -> AppResult<ApiResponse<OrganizationView>> {
    auth.require_roles(&["super_admin", "admin"])?;

    let org: OrganizationRow = sqlx::query_as(
        r#"
        UPDATE organizations
           SET name = COALESCE($2, name),
               logo_url = COALESCE($3, logo_url),
               description = COALESCE($4, description),
               language = COALESCE($5, language),
               website = COALESCE($6, website),
               company_name = COALESCE($7, company_name),
               industry = COALESCE($8, industry),
               company_size = COALESCE($9, company_size),
               contact_email = COALESCE($10, contact_email),
               contact_phone = COALESCE($11, contact_phone),
               country = COALESCE($12, country),
               timezone = COALESCE($13, timezone),
               settings = COALESCE($14, settings),
               updated_at = NOW()
         WHERE id = $1
        RETURNING id, name, slug, account_type, logo_url, description, language, website,
                  company_name, industry, company_size, contact_email, contact_phone,
                  country, timezone, is_active, approval_status::text AS approval_status,
                  rejection_reason, is_on_trial, subscription_status, settings,
                  created_at, updated_at
        "#,
    )
    .bind(auth.organization_id)
    .bind(body.name)
    .bind(body.logo_url)
    .bind(body.description)
    .bind(body.language)
    .bind(body.website)
    .bind(body.company_name)
    .bind(body.industry)
    .bind(body.company_size)
    .bind(body.contact_email)
    .bind(body.contact_phone)
    .bind(body.country)
    .bind(body.timezone)
    .bind(body.settings)
    .fetch_one(&state.db)
    .await?;

    state.emit_org_changed(auth.organization_id, &["organization"]);
    let account_type_definition = account_types::describe(&state.db, &org.account_type).await;
    Ok(ApiResponse::ok(OrganizationView {
        org,
        account_type_definition,
    }))
}

pub async fn list_current_members(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<OrgMemberRow>>> {
    let rows: Vec<OrgMemberRow> = sqlx::query_as(
        r#"
        SELECT
            m.id,
            m.user_id,
            COALESCE(u.email, m.invited_email) AS email,
            u.first_name,
            u.last_name,
            u.avatar_url,
            m.role::text AS role,
            m.role_id,
            m.status,
            m.is_active,
            m.joined_at
        FROM organization_members m
        LEFT JOIN users u ON u.id = m.user_id
        WHERE m.organization_id = $1
        ORDER BY m.created_at ASC
        "#,
    )
    .bind(auth.organization_id)
    .fetch_all(&state.db)
    .await?;

    Ok(ApiResponse::ok(rows))
}

pub async fn get_by_slug(
    State(state): State<AppState>,
    Path(slug): Path<String>,
) -> AppResult<ApiResponse<Value>> {
    let row: Option<(Uuid, String, String, Option<String>)> = sqlx::query_as(
        "SELECT id, name, slug, logo_url FROM organizations WHERE LOWER(slug) = LOWER($1) AND is_active = true LIMIT 1",
    )
    .bind(slug.trim())
    .fetch_optional(&state.db)
    .await?;

    let (id, name, slug, logo_url) =
        row.ok_or_else(|| AppError::not_found("Organization not found"))?;
    Ok(ApiResponse::ok(serde_json::json!({
        "id": id,
        "name": name,
        "slug": slug,
        "logoUrl": logo_url,
    })))
}

pub async fn check_exists(
    State(state): State<AppState>,
    Query(query): Query<CheckExistsQuery>,
) -> AppResult<ApiResponse<Value>> {
    let exists = if let Some(slug) = query
        .slug
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        sqlx::query_scalar::<_, i32>(
            "SELECT 1 FROM organizations WHERE LOWER(slug) = LOWER($1) LIMIT 1",
        )
        .bind(slug)
        .fetch_optional(&state.db)
        .await?
        .is_some()
    } else if let Some(name) = query
        .name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        sqlx::query_scalar::<_, i32>(
            "SELECT 1 FROM organizations WHERE LOWER(name) = LOWER($1) LIMIT 1",
        )
        .bind(name)
        .fetch_optional(&state.db)
        .await?
        .is_some()
    } else {
        false
    };

    Ok(ApiResponse::ok(serde_json::json!({ "exists": exists })))
}

pub async fn get_by_id(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<OrganizationView>> {
    if auth.organization_id != id && auth.role != "super_admin" {
        return Err(AppError::forbidden("Access denied to that organization"));
    }
    let org = fetch_org(&state.db, id).await?;
    let account_type_definition = account_types::describe(&state.db, &org.account_type).await;
    Ok(ApiResponse::ok(OrganizationView {
        org,
        account_type_definition,
    }))
}
