use axum::{
    routing::{delete, get, patch, post, put},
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
        .route("/discord/status", get(handlers::status))
        .route("/discord/install-url", get(handlers::install_url))
        .route("/discord/callback", get(handlers::callback))
        .route("/discord/servers", get(handlers::servers))
        .route(
            "/discord/accounts/{id}/channels",
            get(handlers::channels).post(handlers::create_channel),
        )
        .route(
            "/discord/accounts/{id}/channel",
            patch(handlers::set_channel),
        )
        .route("/discord/accounts/{id}/stats", get(handlers::stats))
        .route(
            "/discord/accounts/{id}/messages",
            post(handlers::send_message),
        )
        .route(
            "/discord/accounts/{id}/channels/{channelId}/messages",
            get(handlers::recent_messages),
        )
        .route(
            "/discord/accounts/{id}/channels/{channelId}/messages/{messageId}",
            patch(handlers::edit_message).delete(handlers::delete_message),
        )
        .route(
            "/discord/accounts/{id}/channels/{channelId}/pins/{messageId}",
            put(handlers::pin_message).delete(handlers::unpin_message),
        )
        .route(
            "/discord/accounts/{id}/events",
            get(handlers::events).post(handlers::create_event),
        )
        .route(
            "/discord/accounts/{id}/events/{eventId}",
            delete(handlers::delete_event),
        )
        .route(
            "/discord/accounts/{id}/roles",
            get(handlers::roles).post(handlers::create_role),
        )
        .route(
            "/discord/accounts/{id}/roles/{roleId}",
            patch(handlers::update_role).delete(handlers::delete_role),
        )
        .route("/discord/accounts/{id}/members", get(handlers::members))
        .route(
            "/discord/accounts/{id}/moderation",
            post(handlers::moderate),
        )
        .route("/discord/accounts/{id}/structure", get(handlers::structure))
        .route(
            "/discord/accounts/{id}/channels/{channelId}",
            patch(handlers::update_channel).delete(handlers::delete_channel),
        )
        .route(
            "/discord/accounts/{id}/channels/{channelId}/access",
            put(handlers::channel_access),
        )
        .route("/discord/accounts/{id}/rules", post(handlers::post_rules))
        .route(
            "/discord/accounts/{id}/automod",
            get(handlers::automod_rules).post(handlers::create_automod_rule),
        )
        .route(
            "/discord/accounts/{id}/automod/{ruleId}",
            delete(handlers::delete_automod_rule),
        )
        .route(
            "/discord/accounts/{id}/server",
            patch(handlers::update_server),
        )
        .route(
            "/discord/accounts/{id}/invites",
            post(handlers::create_invite),
        )
}
