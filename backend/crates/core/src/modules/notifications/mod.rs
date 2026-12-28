pub mod ai_reply;
pub mod dto;
pub mod handlers;
pub mod model;
pub mod repo;
pub mod service;

pub use ai_reply::{
    notify_ai_assistant_reply, AiAssistantReplyInput, AiAssistantReplyOutcome, RenderedAiReplyEmail,
};
pub use dto::*;
pub use model::*;
pub use service::*;

use axum::{
    routing::{delete, get, post},
    Router,
};

use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        // In-app notifications (Phase 4 canonical routes + NestJS/frontend aliases)
        .route("/notifications", get(handlers::list_in_app))
        .route("/notifications/unread-count", get(handlers::unread_count))
        .route("/notifications/read-all", post(handlers::mark_all_read))
        .route(
            "/notifications/{id}/read",
            post(handlers::mark_read).patch(handlers::mark_read),
        )
        .route("/notifications/in-app", get(handlers::list_in_app))
        .route(
            "/notifications/in-app/read-all",
            post(handlers::mark_all_read),
        )
        .route(
            "/notifications/in-app/{id}/read",
            post(handlers::mark_read).patch(handlers::mark_read),
        )
        // User notification preferences (PATCH & PUT both supported)
        .route(
            "/notifications/preferences",
            get(handlers::get_preferences)
                .patch(handlers::update_preferences)
                .put(handlers::update_preferences),
        )
        // Push devices & status
        .route(
            "/notifications/devices",
            get(handlers::list_devices)
                .post(handlers::register_device)
                .delete(handlers::unregister_device),
        )
        .route(
            "/notifications/devices/{id}",
            delete(handlers::remove_device_by_id),
        )
        .route("/notifications/push/status", get(handlers::push_status))
        .route(
            "/notifications/ai-assistant-reply",
            post(handlers::ai_assistant_reply),
        )
}
