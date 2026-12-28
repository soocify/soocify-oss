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
        .route(
            "/inbox/leads",
            get(handlers::list_leads).post(handlers::create_lead),
        )
        .route(
            "/inbox/leads/settings",
            get(handlers::get_settings).patch(handlers::update_settings),
        )
        .route(
            "/inbox/leads/{id}",
            get(handlers::get_lead)
                .patch(handlers::update_lead)
                .delete(handlers::delete_lead),
        )
        .route("/inbox/leads/{id}/emails", get(handlers::lead_emails))
        .route("/inbox/leads/{id}/activity", get(handlers::lead_activity))
        .route(
            "/inbox/threads/{id}/lead",
            get(handlers::get_thread_lead).post(handlers::create_lead_from_thread),
        )
}
