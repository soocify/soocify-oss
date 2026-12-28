pub mod dto;
pub mod handlers;
pub mod imap_sync;
pub mod model;
pub mod repo;
pub mod service;

pub use dto::*;
pub use model::*;
pub use service::*;

use axum::{
    routing::{get, patch, post},
    Router,
};

use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/inbox/email/accounts",
            get(handlers::list_accounts).post(handlers::create_account),
        )
        .route(
            "/inbox/email/accounts/{id}",
            patch(handlers::update_account).delete(handlers::delete_account),
        )
        .route(
            "/inbox/email/accounts/{id}/sync",
            post(handlers::sync_account),
        )
        .route(
            "/inbox/email/oauth/{provider}/url",
            get(handlers::oauth_url),
        )
        .route(
            "/inbox/email/oauth/{provider}/callback",
            get(handlers::oauth_callback),
        )
        .route("/inbox/email/send", post(handlers::send_email))
}
