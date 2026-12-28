pub mod dto;
pub mod handlers;
pub mod model;
pub mod repo;
pub mod service;

pub use dto::*;
pub use model::*;

use axum::{
    routing::{delete, get, post},
    Router,
};

use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        // Public & signed-in invitation answering endpoints (invitations.controller.ts)
        .route("/invitations", get(handlers::list_mine))
        .route("/invitations/{token}", get(handlers::preview))
        .route("/invitations/{token}/accept", post(handlers::accept))
        .route(
            "/invitations/{token}/accept-new",
            post(handlers::accept_as_new_user),
        )
        .route("/invitations/{token}/reject", post(handlers::reject))
        // Uses {token} parameter name at this path depth to match sibling routes cleanly.
        .route(
            "/invitations/{token}/respond",
            post(handlers::respond_as_user),
        )
        // Team invitation management endpoints (users.controller.ts)
        .route("/users/invite", post(handlers::invite_user))
        .route("/users/invitations", get(handlers::list_org_invitations))
        .route(
            "/users/invitations/{membership_id}/resend",
            post(handlers::resend_invitation),
        )
        .route(
            "/users/invitations/{membership_id}",
            delete(handlers::cancel_invitation),
        )
}
