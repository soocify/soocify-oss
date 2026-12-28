use axum::{routing::get, Router};

use crate::state::AppState;

pub mod dto;
pub mod handlers;
pub mod model;
pub mod repo;
pub mod service;

pub use dto::*;
pub use model::*;
pub use service::*;

pub fn router() -> Router<AppState> {
    Router::new().route("/mcp", get(handlers::describe).post(handlers::handle_rpc))
}
