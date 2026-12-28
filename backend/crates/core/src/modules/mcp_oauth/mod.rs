use axum::{
    routing::{get, post},
    Router,
};

use crate::state::AppState;

pub mod dto;
pub mod handlers;
pub mod model;
pub mod repo;
pub mod service;

pub use dto::*;
pub use model::*;

/// Routes mounted under `/{api_prefix}` (e.g. `/api/v1/oauth/...`).
pub fn router() -> Router<AppState> {
    Router::new()
        .route("/oauth/register", post(handlers::register))
        .route("/oauth/token", post(handlers::token))
        .route("/oauth/authorize-info", get(handlers::describe_authorize))
        .route("/oauth/authorize", post(handlers::approve_authorize))
}

/// Discovery routes mounted at the origin root (outside `/{api_prefix}`) per RFC 8414 & RFC 9728.
pub fn public_well_known_router() -> Router<AppState> {
    Router::new()
        .route(
            "/.well-known/oauth-protected-resource",
            get(handlers::protected_resource),
        )
        .route(
            "/.well-known/oauth-protected-resource/{*rest}",
            get(handlers::protected_resource),
        )
        .route(
            "/.well-known/oauth-authorization-server",
            get(handlers::authorization_server),
        )
        .route(
            "/.well-known/oauth-authorization-server/{*rest}",
            get(handlers::authorization_server),
        )
        .route(
            "/.well-known/openid-configuration",
            get(handlers::authorization_server),
        )
        .route("/favicon.ico", get(handlers::favicon))
}
