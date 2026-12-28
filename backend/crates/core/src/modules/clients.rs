use axum::{
    extract::{Path, State},
    routing::{get, post},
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
    modules::permissions::slugify,
    response::ApiResponse,
    state::AppState,
};

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ClientView {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub name: String,
    pub slug: String,
    pub email: Option<String>,
    pub phone: Option<String>,
    pub company_name: Option<String>,
    pub industry: Option<String>,
    pub website: Option<String>,
    pub logo_url: Option<String>,
    pub address: Option<String>,
    pub city: Option<String>,
    pub state: Option<String>,
    pub zip_code: Option<String>,
    pub country: Option<String>,
    pub pan_or_vat_number: Option<String>,
    pub is_active: bool,
    pub notes: Option<String>,
    pub metadata: Option<Value>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateClientDto {
    pub name: String,
    pub slug: Option<String>,
    pub email: Option<String>,
    pub phone: Option<String>,
    pub company_name: Option<String>,
    pub industry: Option<String>,
    pub website: Option<String>,
    pub logo_url: Option<String>,
    pub address: Option<String>,
    pub city: Option<String>,
    pub state: Option<String>,
    pub zip_code: Option<String>,
    pub country: Option<String>,
    pub pan_or_vat_number: Option<String>,
    pub notes: Option<String>,
    pub metadata: Option<Value>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UpdateClientDto {
    pub name: Option<String>,
    pub email: Option<String>,
    pub phone: Option<String>,
    pub company_name: Option<String>,
    pub industry: Option<String>,
    pub website: Option<String>,
    pub logo_url: Option<String>,
    pub address: Option<String>,
    pub city: Option<String>,
    pub state: Option<String>,
    pub zip_code: Option<String>,
    pub country: Option<String>,
    pub pan_or_vat_number: Option<String>,
    pub is_active: Option<bool>,
    pub notes: Option<String>,
    pub metadata: Option<Value>,
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/clients", get(list).post(create))
        .route("/clients/slug/{slug}", get(get_by_slug))
        .route("/clients/{id}", get(get_one).patch(update).delete(remove))
        .route("/clients/{id}/activate", post(activate))
        .route("/clients/{id}/deactivate", post(deactivate))
}

pub async fn list(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<ClientView>>> {
    auth.require_permission(&state.db, "clients", "read")
        .await?;
    let rows: Vec<ClientView> = sqlx::query_as(
        r#"
        SELECT id, organization_id, name, slug, email, phone, company_name, industry, website,
               logo_url, address, city, state, zip_code, country, pan_or_vat_number,
               is_active, notes, metadata, created_at, updated_at
          FROM clients
         WHERE organization_id = $1
         ORDER BY created_at DESC
        "#,
    )
    .bind(auth.organization_id)
    .fetch_all(&state.db)
    .await?;
    Ok(ApiResponse::ok(rows))
}

pub async fn get_one(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<ClientView>> {
    auth.require_permission(&state.db, "clients", "read")
        .await?;
    let row: ClientView = sqlx::query_as(
        r#"
        SELECT id, organization_id, name, slug, email, phone, company_name, industry, website,
               logo_url, address, city, state, zip_code, country, pan_or_vat_number,
               is_active, notes, metadata, created_at, updated_at
          FROM clients
         WHERE id = $1 AND organization_id = $2
         LIMIT 1
        "#,
    )
    .bind(id)
    .bind(auth.organization_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::not_found("Client not found"))?;
    Ok(ApiResponse::ok(row))
}

pub async fn get_by_slug(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(slug): Path<String>,
) -> AppResult<ApiResponse<ClientView>> {
    auth.require_permission(&state.db, "clients", "read")
        .await?;
    let row: ClientView = sqlx::query_as(
        r#"
        SELECT id, organization_id, name, slug, email, phone, company_name, industry, website,
               logo_url, address, city, state, zip_code, country, pan_or_vat_number,
               is_active, notes, metadata, created_at, updated_at
          FROM clients
         WHERE LOWER(slug) = LOWER($1) AND organization_id = $2
         LIMIT 1
        "#,
    )
    .bind(slug.trim())
    .bind(auth.organization_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::not_found("Client not found"))?;
    Ok(ApiResponse::ok(row))
}

pub async fn create(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<CreateClientDto>,
) -> AppResult<ApiResponse<ClientView>> {
    auth.require_permission(&state.db, "clients", "write")
        .await?;
    let name = body.name.trim();
    if name.is_empty() {
        return Err(AppError::bad_request("Client name is required"));
    }

    let base_slug = body
        .slug
        .as_deref()
        .map(slugify)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| slugify(name));
    let slug = if base_slug.is_empty() {
        format!("client-{}", &Uuid::new_v4().simple().to_string()[..8])
    } else {
        base_slug
    };

    let row: ClientView = sqlx::query_as(
        r#"
        INSERT INTO clients (
            organization_id, name, slug, email, phone, company_name, industry, website,
            logo_url, address, city, state, zip_code, country, pan_or_vat_number, notes, metadata
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, COALESCE($17, '{}'::jsonb))
        RETURNING id, organization_id, name, slug, email, phone, company_name, industry, website,
                  logo_url, address, city, state, zip_code, country, pan_or_vat_number,
                  is_active, notes, metadata, created_at, updated_at
        "#,
    )
    .bind(auth.organization_id)
    .bind(name)
    .bind(&slug)
    .bind(body.email)
    .bind(body.phone)
    .bind(body.company_name)
    .bind(body.industry)
    .bind(body.website)
    .bind(body.logo_url)
    .bind(body.address)
    .bind(body.city)
    .bind(body.state)
    .bind(body.zip_code)
    .bind(body.country)
    .bind(body.pan_or_vat_number)
    .bind(body.notes)
    .bind(body.metadata)
    .fetch_one(&state.db)
    .await?;

    state.emit_org_changed(auth.organization_id, &["clients"]);
    Ok(ApiResponse::created(row))
}

pub async fn update(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdateClientDto>,
) -> AppResult<ApiResponse<ClientView>> {
    auth.require_permission(&state.db, "clients", "update")
        .await?;
    let row: ClientView = sqlx::query_as(
        r#"
        UPDATE clients
           SET name = COALESCE($3, name),
               email = COALESCE($4, email),
               phone = COALESCE($5, phone),
               company_name = COALESCE($6, company_name),
               industry = COALESCE($7, industry),
               website = COALESCE($8, website),
               logo_url = COALESCE($9, logo_url),
               address = COALESCE($10, address),
               city = COALESCE($11, city),
               state = COALESCE($12, state),
               zip_code = COALESCE($13, zip_code),
               country = COALESCE($14, country),
               pan_or_vat_number = COALESCE($15, pan_or_vat_number),
               is_active = COALESCE($16, is_active),
               notes = COALESCE($17, notes),
               metadata = COALESCE($18, metadata),
               updated_at = NOW()
         WHERE id = $1 AND organization_id = $2
        RETURNING id, organization_id, name, slug, email, phone, company_name, industry, website,
                  logo_url, address, city, state, zip_code, country, pan_or_vat_number,
                  is_active, notes, metadata, created_at, updated_at
        "#,
    )
    .bind(id)
    .bind(auth.organization_id)
    .bind(body.name)
    .bind(body.email)
    .bind(body.phone)
    .bind(body.company_name)
    .bind(body.industry)
    .bind(body.website)
    .bind(body.logo_url)
    .bind(body.address)
    .bind(body.city)
    .bind(body.state)
    .bind(body.zip_code)
    .bind(body.country)
    .bind(body.pan_or_vat_number)
    .bind(body.is_active)
    .bind(body.notes)
    .bind(body.metadata)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::not_found("Client not found"))?;

    state.emit_org_changed(auth.organization_id, &["clients"]);
    Ok(ApiResponse::ok(row))
}

pub async fn remove(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Option<()>>> {
    auth.require_permission(&state.db, "clients", "delete")
        .await?;
    let res = sqlx::query("DELETE FROM clients WHERE id = $1 AND organization_id = $2")
        .bind(id)
        .bind(auth.organization_id)
        .execute(&state.db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::not_found("Client not found"));
    }
    state.emit_org_changed(auth.organization_id, &["clients"]);
    Ok(ApiResponse::message("Client deleted"))
}

pub async fn activate(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<ClientView>> {
    set_active(auth, state, id, true).await
}

pub async fn deactivate(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<ClientView>> {
    set_active(auth, state, id, false).await
}

async fn set_active(
    auth: AuthUser,
    state: AppState,
    id: Uuid,
    active: bool,
) -> AppResult<ApiResponse<ClientView>> {
    auth.require_permission(&state.db, "clients", "update")
        .await?;
    let row: ClientView = sqlx::query_as(
        r#"
        UPDATE clients
           SET is_active = $3, updated_at = NOW()
         WHERE id = $1 AND organization_id = $2
        RETURNING id, organization_id, name, slug, email, phone, company_name, industry, website,
                  logo_url, address, city, state, zip_code, country, pan_or_vat_number,
                  is_active, notes, metadata, created_at, updated_at
        "#,
    )
    .bind(id)
    .bind(auth.organization_id)
    .bind(active)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::not_found("Client not found"))?;

    state.emit_org_changed(auth.organization_id, &["clients"]);
    Ok(ApiResponse::ok(row))
}
