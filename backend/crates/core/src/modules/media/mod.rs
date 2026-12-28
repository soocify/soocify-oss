pub mod dto;
pub mod handlers;
pub mod model;
pub mod repo;
pub mod service;
pub mod video_assistant;
pub mod video_editor;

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
        .route("/media/storage", get(handlers::storage_summary))
        .route("/media/upload-mode", get(handlers::upload_mode))
        .route(
            "/media/library",
            get(handlers::list_library).patch(handlers::update_asset),
        )
        .route("/media/library/summary", get(handlers::library_summary))
        .route(
            "/media/library/collections",
            patch(handlers::rename_collection),
        )
        .route("/media/upload", post(handlers::upload_file))
        .route("/media/file", delete(handlers::delete_by_url))
        .route(
            "/media/files/{subdir}/{filename}",
            get(handlers::serve_local_file).delete(handlers::delete_local_file),
        )
        // Video editor, AI assistant, colour look & audio enhancement
        .route("/media/video/formats", get(handlers::video_formats))
        .route("/media/video/assistant", post(handlers::video_assistant))
        .route(
            "/media/video/assistant/report",
            post(handlers::video_assistant_report),
        )
        .route("/media/video/look", post(handlers::colour_look))
        .route("/media/audio/enhance", post(handlers::enhance_audio))
        .route("/media/video/render", post(handlers::render_video))
        .route("/media/video/trim", post(handlers::trim_video))
        .route("/media/video/cut", post(handlers::cut_video))
        .route("/media/video/cover", post(handlers::cover_frame))
        .route("/media/video/filmstrip", post(handlers::filmstrip))
}
