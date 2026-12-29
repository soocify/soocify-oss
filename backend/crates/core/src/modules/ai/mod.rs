use axum::{
    routing::{get, post, put},
    Router,
};

use crate::state::AppState;

pub mod dto;
pub mod handlers;
pub mod model;
pub mod providers;
pub mod repo;
pub mod service;

pub use dto::*;
pub use model::*;
pub use service::*;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/ai/status", get(handlers::status))
        .route(
            "/ai/providers",
            get(handlers::get_providers).put(handlers::update_providers),
        )
        .route(
            "/ai/profile",
            get(handlers::get_profile).put(handlers::update_profile),
        )
        .route(
            "/ai/templates",
            get(handlers::list_templates).post(handlers::create_template),
        )
        .route(
            "/ai/templates/{id}",
            put(handlers::update_template).delete(handlers::delete_template),
        )
        .route("/ai/generate", post(handlers::generate))
        .route("/ai/generations", get(handlers::list_generations))
        .route("/ai/generations/{id}", get(handlers::get_generation))
        .route("/ai/usage", get(handlers::usage))
        .route("/ai/credits", get(handlers::credits))
}
