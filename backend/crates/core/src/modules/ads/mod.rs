use axum::{
    routing::{delete, get, patch, post},
    Router,
};

use crate::state::AppState;

pub mod dto;
pub mod handlers;
pub mod meta;
pub mod model;
pub mod networks;
pub mod repo;
pub mod service;

pub use dto::*;
pub use model::*;
pub use service::*;

pub fn router() -> Router<AppState> {
    Router::new()
        // Real ad networks (see networks/mod.rs); same routes as soocify-backend.
        .route("/ads/platforms", get(networks::handlers::list_platforms))
        .route(
            "/ads/platforms/{platform}/connect",
            post(networks::handlers::connect),
        )
        .route(
            "/ads/platforms/{platform}",
            delete(networks::handlers::disconnect),
        )
        .route(
            "/ads/platforms/{platform}/accounts",
            get(networks::handlers::accounts),
        )
        .route(
            "/ads/platforms/{platform}/accounts/{account_id}/campaigns",
            get(networks::handlers::campaigns),
        )
        .route(
            "/ads/platforms/{platform}/accounts/{account_id}/locations",
            get(networks::handlers::locations),
        )
        .route(
            "/ads/platforms/{platform}/campaigns",
            post(networks::handlers::create_campaign),
        )
        .route(
            "/ads/platforms/{platform}/accounts/{account_id}/campaigns/{campaign_id}/launch",
            post(networks::handlers::launch),
        )
        .route(
            "/ads/platforms/{platform}/accounts/{account_id}/campaigns/{campaign_id}/pause",
            post(networks::handlers::pause),
        )
        .route(
            "/ads/platforms/{platform}/accounts/{account_id}/campaigns/{campaign_id}/budget",
            patch(networks::handlers::budget),
        )
        .route(
            "/ads/connect/{platform}/callback",
            get(networks::handlers::callback),
        )
        .route(
            "/ads/settings",
            get(networks::handlers::get_settings).patch(networks::handlers::update_settings),
        )
        .route("/ads/actions", get(networks::handlers::list_actions))
        // Meta, on the workspace's Facebook connection (see meta/).
        .route("/ads/targeting/search", get(meta::search_targeting))
        .route(
            "/ads/accounts/{account_id}/audiences",
            get(meta::list_audiences),
        )
        .route("/ads/accounts/{account_id}/pixels", get(meta::list_pixels))
        .route(
            "/ads/campaigns/{id}/launch",
            post(meta::launch_meta_campaign),
        )
        .route(
            "/ads/campaigns/{id}/status",
            patch(meta::set_meta_campaign_status),
        )
        .route(
            "/ads/campaigns/{id}/budget",
            patch(meta::update_meta_budget),
        )
        .route("/ads/insights/{id}", get(meta::get_meta_insights))
        .route("/ads/boost", post(meta::boost_post))
        .route("/ads/overview", get(handlers::overview))
        .route(
            "/ads/accounts",
            get(meta::list_accounts).post(handlers::create_account),
        )
        .route("/ads/accounts/{id}", delete(handlers::delete_account))
        .route(
            "/ads/campaigns",
            get(meta::list_campaigns).post(meta::create_meta_campaign),
        )
        .route(
            "/ads/campaigns/{id}",
            patch(handlers::update_campaign).delete(handlers::delete_campaign),
        )
}
