pub mod dto;
pub mod handlers;
pub mod model;
pub mod repo;
pub mod service;

pub use dto::*;
pub use model::*;

use axum::{
    routing::{delete, get, patch, post},
    Router,
};

use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        // Hashtag collections
        .route(
            "/content-sources/hashtags",
            get(handlers::list_hashtags).post(handlers::create_hashtags),
        )
        .route(
            "/content-sources/hashtags/search",
            get(handlers::search_hashtags),
        )
        .route(
            "/content-sources/hashtags/{id}",
            patch(handlers::update_hashtags).delete(handlers::remove_hashtags),
        )
        .route(
            "/content-sources/hashtags/{id}/use",
            post(handlers::use_hashtags),
        )
        // RSS / Atom feeds & items
        .route(
            "/content-sources/feeds",
            get(handlers::list_feeds).post(handlers::create_feed),
        )
        .route(
            "/content-sources/feeds/{id}",
            patch(handlers::update_feed).delete(handlers::remove_feed),
        )
        .route(
            "/content-sources/feeds/{id}/import",
            post(handlers::import_now),
        )
        .route(
            "/content-sources/feeds/{id}/items",
            get(handlers::feed_items),
        )
        .route(
            "/content-sources/feeds/{id}/items/{item_id}",
            delete(handlers::dismiss_item),
        )
        .route(
            "/content-sources/feeds/{id}/items/{item_id}/convert",
            post(handlers::convert_item),
        )
}
