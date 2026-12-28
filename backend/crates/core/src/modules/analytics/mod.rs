pub mod dto;
pub mod handlers;
pub mod model;
pub mod repo;
pub mod service;

pub use dto::*;
pub use model::*;
pub use service::*;

use axum::{routing::get, Router};

use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/analytics", get(handlers::get_analytics))
        .route("/analytics/dashboard", get(handlers::get_dashboard))
        .route("/analytics/retention", get(handlers::get_retention))
        .route(
            "/analytics/metric-support",
            get(handlers::get_metric_support),
        )
        .route("/analytics/insights", get(handlers::get_insights))
        .route(
            "/analytics/posts/{post_id}",
            get(handlers::get_post_analytics),
        )
        .route(
            "/analytics/social-accounts/{social_account_id}",
            get(handlers::get_social_account_analytics),
        )
        .route(
            "/analytics/client/{client_id}",
            get(handlers::get_client_analytics),
        )
}
