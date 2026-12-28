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

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/ai/chat/conversations",
            get(handlers::list_conversations).post(handlers::create_conversation),
        )
        .route(
            "/ai/chat/conversations/{id}",
            get(handlers::get_transcript).delete(handlers::delete_conversation),
        )
        .route("/ai/chat/messages", post(handlers::send_message))
        .route(
            "/ai/chat/actions/{id}/confirm",
            post(handlers::confirm_action),
        )
        .route(
            "/ai/chat/actions/{id}/always-allow",
            post(handlers::always_allow_action),
        )
        .route(
            "/ai/chat/actions/{id}/reject",
            post(handlers::reject_action),
        )
}
