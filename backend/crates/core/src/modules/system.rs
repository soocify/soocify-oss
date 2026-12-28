use axum::{extract::State, routing::get, Router};
use chrono::Utc;
use serde::Serialize;
use utoipa::ToSchema;

use crate::{response::ApiResponse, state::AppState};

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct HealthResponse {
    pub status: String,
    pub database: bool,
    pub uptime_seconds: u64,
    pub checked_at: String,
    pub runtime: &'static str,
}

pub fn router() -> Router<AppState> {
    Router::new().route("/system/health", get(health))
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
