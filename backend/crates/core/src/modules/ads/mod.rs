use axum::{
    routing::{delete, get, patch},
    Router,
};

use crate::state::AppState;

pub mod dto;
pub mod handlers;
pub mod model;
pub mod networks;
pub mod repo;
pub mod service;

pub use dto::*;
pub use model::*;
pub use service::*;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/ads/platforms", get(handlers::list_platforms))
        .route("/ads/overview", get(handlers::overview))
        .route(
            "/ads/accounts",
            get(handlers::list_accounts).post(handlers::create_account),
        )
        .route("/ads/accounts/{id}", delete(handlers::delete_account))
        .route(
            "/ads/campaigns",
            get(handlers::list_campaigns).post(handlers::create_campaign),
        )
        .route(
            "/ads/campaigns/{id}",
            patch(handlers::update_campaign).delete(handlers::delete_campaign),
        )
}
