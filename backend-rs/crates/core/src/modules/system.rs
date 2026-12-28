use axum::{
    extract::{Query, State},
    routing::get,
    Router,
};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::{
    error::{AppError, AppResult},
    response::ApiResponse,
    state::AppState,
};

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct HealthResponse {
    pub status: String,
    pub database: bool,
    pub uptime_seconds: u64,
    pub checked_at: String,
    pub runtime: &'static str,
}

#[derive(Debug, Deserialize)]
pub struct KnownHostQuery {
    pub domain: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct KnownHostResponse {
    pub host: String,
    pub known: bool,
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/system/health", get(health))
        .route("/system/known-host", get(known_host))
}

#[utoipa::path(
    get,
    path = "/api/v1/system/health",
    tag = "System",
    responses((status = 200, description = "Service status", body = HealthResponse))
)]
pub async fn health(State(state): State<AppState>) -> ApiResponse<HealthResponse> {
    let database = sqlx::query_scalar::<_, i32>("SELECT 1")
        .fetch_one(&state.db)
        .await
        .is_ok();

    ApiResponse::ok(HealthResponse {
        status: if database { "operational" } else { "degraded" }.to_string(),
        database,
        uptime_seconds: state.started_at.elapsed().as_secs(),
        checked_at: Utc::now().to_rfc3339(),
        runtime: "rust",
    })
}

pub async fn known_host(
    State(state): State<AppState>,
    Query(query): Query<KnownHostQuery>,
) -> AppResult<ApiResponse<KnownHostResponse>> {
    let host = query.domain.unwrap_or_default().trim().to_ascii_lowercase();
    if host.is_empty() || !is_valid_hostname(&host) {
        return Err(AppError::not_found("Unknown host"));
    }

    let found: Option<(i32,)> = sqlx::query_as(
        r#"
        SELECT 1
          FROM organization_branding b
          JOIN organizations o ON o.id = b.organization_id
         WHERE LOWER(b.custom_domain) = $1
           AND b.custom_domain_verified = true
           AND o.is_active = true
         LIMIT 1
        "#,
    )
    .bind(&host)
    .fetch_optional(&state.db)
    .await?;

    if found.is_some() {
        Ok(ApiResponse::ok(KnownHostResponse { host, known: true }))
    } else {
        Err(AppError::not_found("Unknown host"))
    }
}

fn is_valid_hostname(host: &str) -> bool {
    if host.len() > 253 || !host.contains('.') {
        return false;
    }
    let parts: Vec<&str> = host.split('.').collect();
    if parts.last().map(|tld| tld.len() < 2).unwrap_or(true) {
        return false;
    }
    host.chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '.' || c == '-')
}
