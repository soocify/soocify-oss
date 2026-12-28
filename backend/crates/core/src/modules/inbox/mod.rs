pub mod dto;
pub mod handlers;
pub mod model;
pub mod repo;
pub mod service;

pub use dto::*;
pub use model::*;
pub use service::*;

use axum::{
    routing::{delete, get, patch, post},
    Router,
};

use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/inbox/threads", get(handlers::list_threads))
        .route("/inbox/threads/{id}", get(handlers::get_thread))
        .route("/inbox/threads/{id}/reply", post(handlers::reply_thread))
        .route("/inbox/threads/{id}/read", patch(handlers::mark_read))
        .route("/inbox/threads/{id}/status", patch(handlers::set_status))
        .route("/inbox/threads/{id}/assign", patch(handlers::assign_thread))
        .route(
            "/inbox/threads/{id}/ai-paused",
            patch(handlers::set_ai_paused).post(handlers::set_ai_paused),
        )
        .route(
            "/inbox/messages/{id}",
            delete(handlers::delete_failed_message),
        )
        .route("/inbox/unread-count", get(handlers::unread_count))
        .route("/inbox/unread", get(handlers::unread_count))
        .route("/inbox/capabilities", get(handlers::capabilities))
        .route("/inbox/delivery", get(handlers::delivery_status))
        .route("/inbox/sync", post(handlers::sync_inbox))
}
