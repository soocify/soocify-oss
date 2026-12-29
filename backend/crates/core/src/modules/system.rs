use axum::{
    extract::State,
    http::{header, HeaderValue, StatusCode},
    response::IntoResponse,
    routing::get,
    Json, Router,
};
use chrono::Utc;
use serde::Serialize;
use utoipa::ToSchema;

use crate::{response::ApiResponse, state::AppState};

pub const API_VERSION: u32 = 1;
pub const DEFAULT_MIN_APP_VERSION: &str = "0.1.0";
pub const DEFAULT_PUSH_RELAY_URL: &str = "https://push.soocify.com";

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct HealthResponse {
    pub status: String,
    pub database: bool,
    pub uptime_seconds: u64,
    pub checked_at: String,
    pub runtime: &'static str,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct DiscoveryAuthCapabilities {
    pub oauth: bool,
    pub password: bool,
    pub google: bool,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct DiscoveryPushCapabilities {
    pub relay: Option<String>,
    pub unified_push: bool,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct DiscoveryDocument {
    pub name: String,
    pub api_url: String,
    pub socket_url: String,
    pub version: &'static str,
    pub api_version: u32,
    pub edition: String,
    pub min_app_version: String,
    pub auth: DiscoveryAuthCapabilities,
    pub push: DiscoveryPushCapabilities,
    pub features: Vec<&'static str>,
}

pub fn router() -> Router<AppState> {
    Router::new().route("/system/health", get(health))
}

/// Public discovery endpoint mounted at the server root (`GET /.well-known/soocify`).
pub fn public_well_known_router() -> Router<AppState> {
    Router::new().route("/.well-known/soocify", get(discovery))
}

/// Returns the public server discovery document used by Soocify desktop and mobile apps.
pub async fn discovery(State(state): State<AppState>) -> impl IntoResponse {
    let base = state.config.api_url.trim_end_matches('/');
    let prefix = state.config.api_prefix.trim_matches('/');
    let api_url = if prefix.is_empty() {
        base.to_string()
    } else {
        format!("{base}/{prefix}")
    };

    let name = std::env::var("SOOCIFY_SERVER_NAME")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Soocify".to_string());

    let edition = std::env::var("SOOCIFY_EDITION")
        .ok()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| s == "cloud" || s == "self-hosted")
        .unwrap_or_else(|| "self-hosted".to_string());

    let min_app_version = std::env::var("SOOCIFY_MIN_APP_VERSION")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_MIN_APP_VERSION.to_string());

    let push_relay = match std::env::var("SOOCIFY_PUSH_RELAY") {
        Ok(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("off") {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        Err(_) => Some(DEFAULT_PUSH_RELAY_URL.to_string()),
    };

    let doc = DiscoveryDocument {
        name,
        api_url,
        socket_url: base.to_string(),
        version: env!("CARGO_PKG_VERSION"),
        api_version: API_VERSION,
        edition,
        min_app_version,
        auth: DiscoveryAuthCapabilities {
            oauth: true,
            password: true,
            google: state.config.google_client_id.is_some(),
        },
        push: DiscoveryPushCapabilities {
            relay: push_relay,
            unified_push: true,
        },
        features: vec![
            "inbox",
            "ads",
            "ai",
            "video_editor",
            "mcp",
            "email_inbox",
            "discord",
            "links",
            "content_sources",
        ],
    };

    (
        StatusCode::OK,
        [(
            header::CACHE_CONTROL,
            HeaderValue::from_static("public, max-age=300"),
        )],
        Json(doc),
    )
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
