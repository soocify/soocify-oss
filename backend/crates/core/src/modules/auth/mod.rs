pub mod dto;
pub mod handlers;
pub mod model;
pub mod repo;
pub mod service;

pub use dto::*;
pub use handlers::*;
pub use model::*;
pub use service::validate_oss_account_type;

use axum::{
    routing::{delete, get, post},
    Router,
};

use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/auth/setup-status", get(handlers::setup_status))
        .route("/auth/register", post(handlers::register))
        .route("/auth/login", post(handlers::login))
        .route("/auth/logout", post(handlers::logout))
        .route("/auth/refresh", post(handlers::refresh))
        .route("/auth/change-password", post(handlers::change_password))
        .route("/auth/me", get(handlers::get_me))
        .route("/auth/organizations", get(handlers::list_organizations))
        .route(
            "/auth/switch-organization",
            post(handlers::switch_organization),
        )
        .route("/auth/check-slug", get(handlers::check_slug))
        .route("/auth/google/config", get(handlers::google_config))
        .route(
            "/auth/security-settings",
            get(handlers::get_security_settings).patch(handlers::update_security_settings),
        )
        .route("/auth/sessions", get(handlers::list_sessions))
        .route(
            "/auth/sessions/others",
            delete(handlers::revoke_other_sessions),
        )
        .route("/auth/sessions/{id}", delete(handlers::revoke_session))
}
