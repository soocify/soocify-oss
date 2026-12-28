pub mod dto;
pub mod handlers;
pub mod model;
pub mod repo;
pub mod service;

pub use dto::*;
pub use handlers::*;
pub use model::*;

use axum::{
    routing::{get, patch, post},
    Router,
};

use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        // Posts & scheduling (literal routes before :post_id)
        .route(
            "/posts",
            get(handlers::list_posts).post(handlers::create_post),
        )
        .route("/posts/scheduled", get(handlers::list_scheduled))
        .route(
            "/posts/scheduled/client/{client_id}",
            get(handlers::list_scheduled_by_client),
        )
        .route("/posts/schedule", post(handlers::schedule_post))
        .route(
            "/posts/scheduled/{post_id}",
            patch(handlers::update_post).delete(handlers::delete_post),
        )
        .route(
            "/posts/pending-approval/list",
            get(handlers::list_pending_approvals),
        )
        .route(
            "/posts/{post_id}",
            get(handlers::get_post)
                .patch(handlers::update_post)
                .delete(handlers::delete_post),
        )
        .route("/posts/{post_id}/cancel", post(handlers::cancel_schedule))
        .route(
            "/posts/{post_id}/submit-approval",
            post(handlers::submit_approval),
        )
        .route("/posts/{post_id}/approve", post(handlers::approve_post))
        .route("/posts/{post_id}/reject", post(handlers::reject_post))
        // Content plans
        .route(
            "/content-plans",
            get(handlers::list_plans).post(handlers::create_plan),
        )
        .route(
            "/content-plans/client/{client_id}",
            get(handlers::list_plans_by_client),
        )
        .route(
            "/content-plans/{plan_id}",
            patch(handlers::update_plan).delete(handlers::delete_plan),
        )
        .route(
            "/content-plans/{plan_id}/fulfill/{post_id}",
            post(handlers::fulfill_plan),
        )
}
