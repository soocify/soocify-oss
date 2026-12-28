pub mod dto;
pub mod handlers;
pub mod model;
pub mod repo;
pub mod service;

pub use dto::*;
pub use model::*;
pub use service::*;

use axum::{
    routing::{delete, get},
    Router,
};

use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/competitors", get(handlers::list).post(handlers::create))
        .route("/competitors/platforms", get(handlers::get_platforms))
        .route("/competitors/comparison", get(handlers::get_comparison))
        .route("/competitors/timeseries", get(handlers::get_timeseries))
        .route("/competitors/{id}", delete(handlers::remove))
        .route("/competitors/{id}/posts", get(handlers::get_posts))
}
