use axum::{
    body::Body,
    extract::{Multipart, Path, Query, State},
    http::{header, StatusCode},
    response::Response,
    Json,
};
use serde_json::Value;

use crate::{
    auth::AuthUser,
    error::{AppError, AppResult},
    response::ApiResponse,
    state::AppState,
};

use super::{
    dto::{
        AssistantReply, AudioEnhanceRequestDto, AudioEnhanceResponse, ColourLook,
        ColourLookRequestDto, CoverFrameRequestDto, CutVideoRequestDto, DeleteByUrlQuery,
        FilmstripRequestDto, LibraryQuery, MediaAssetView, RenameCollectionDto,
        RenderVideoRequestDto, RenderVideoResponse, RenderedVariantView, TrimVideoRequestDto,
        UpdateAssetDto, VideoAssistantReportDto, VideoAssistantReportResponse,
        VideoAssistantRequestDto, VideoFormatView,
    },
    model::MediaOwner,
    service, video_assistant, video_editor,
};

pub async fn storage_summary(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Value>> {
    let summary = service::storage_summary(&state.db, auth.organization_id).await?;
    Ok(ApiResponse::ok(summary))
}

pub async fn upload_mode(_auth: AuthUser) -> ApiResponse<Value> {
    ApiResponse::ok(service::upload_mode())
}

pub async fn list_library(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<LibraryQuery>,
) -> AppResult<ApiResponse<Vec<MediaAssetView>>> {
    let rows = service::list_library(&state.db, auth.organization_id, &query).await?;
    Ok(ApiResponse::ok(rows))
}

pub async fn library_summary(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Value>> {
    let payload = service::library_summary(&state.db, auth.organization_id).await?;
    Ok(ApiResponse::ok(payload))
}

pub async fn update_asset(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<UpdateAssetDto>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    let updated = service::update_assets(&state.db, auth.organization_id, body).await?;
    Ok(ApiResponse::ok(updated))
}

pub async fn rename_collection(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<RenameCollectionDto>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    let res = service::rename_collection(&state.db, auth.organization_id, body).await?;
    Ok(ApiResponse::ok(res))
}

pub async fn upload_file(
    auth: AuthUser,
    State(state): State<AppState>,
    mut multipart: Multipart,
) -> AppResult<ApiResponse<MediaAssetView>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    let mut file_payload: Option<(String, Option<String>, Vec<u8>)> = None;
    let mut collection: Option<String> = None;

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::bad_request(format!("Invalid multipart payload: {e}")))?
    {
        if field.name() == Some("collection") {
            if let Ok(text) = field.text().await {
                let trimmed = text.trim();
                if !trimmed.is_empty() {
                    collection = Some(trimmed.to_string());
                }
            }
            continue;
        }
        if file_payload.is_none() {
            let orig_name = field.file_name().unwrap_or("upload.bin").to_string();
            let mime = field.content_type().map(str::to_string);
            let bytes = field
                .bytes()
                .await
                .map_err(|e| AppError::bad_request(format!("Could not read uploaded file: {e}")))?;
            file_payload = Some((orig_name, mime, bytes.to_vec()));
        }
    }

    let Some((orig_name, mime, bytes)) = file_payload else {
        return Err(AppError::bad_request(
            "No file field provided in multipart body",
        ));
    };

    let owner = MediaOwner::upload(auth.organization_id, auth.id, collection);
    let stored =
        service::save_media_bytes(&state, Some(&owner), &orig_name, mime.as_deref(), &bytes)
            .await?;
    let asset = stored
        .asset
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("Uploaded asset was not persisted")))?;

    Ok(ApiResponse::created(asset))
}

pub async fn serve_local_file(
    Path((subdir, filename)): Path<(String, String)>,
) -> Result<Response, AppError> {
    let (data, content_type) = service::read_local_file(&subdir, &filename).await?;

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::CACHE_CONTROL, "public, max-age=31536000, immutable")
        .body(Body::from(data))
        .map_err(|e| AppError::Internal(e.into()))
}

pub async fn delete_local_file(
    auth: AuthUser,
    State(state): State<AppState>,
    Path((subdir, filename)): Path<(String, String)>,
) -> AppResult<ApiResponse<Option<()>>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    service::delete_local_file(&state, auth.organization_id, &subdir, &filename).await?;
    Ok(ApiResponse::message("File deleted"))
}

pub async fn delete_by_url(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<DeleteByUrlQuery>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    let payload = service::delete_by_url(&state, auth.organization_id, &query.url).await?;
    Ok(ApiResponse::ok(payload))
}

// ---------------------------------------------------------------------------
// Video editor AI assistant, colour look, audio enhancement & video render
// ---------------------------------------------------------------------------

pub async fn video_formats(_auth: AuthUser) -> ApiResponse<Vec<VideoFormatView>> {
    ApiResponse::ok(video_editor::video_formats())
}

pub async fn video_assistant(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<VideoAssistantRequestDto>,
) -> AppResult<ApiResponse<AssistantReply>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    let reply = video_assistant::plan(&body.instruction, body.context.as_ref()).await?;
    Ok(ApiResponse::ok(reply))
}

pub async fn video_assistant_report(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<VideoAssistantReportDto>,
) -> AppResult<ApiResponse<VideoAssistantReportResponse>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    let res = video_assistant::report_assistant_reply(&state, auth.organization_id, auth.id, body);
    Ok(ApiResponse::ok(res))
}

pub async fn colour_look(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<ColourLookRequestDto>,
) -> AppResult<ApiResponse<ColourLook>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    let look = video_assistant::colour_look(&body.prompt).await?;
    Ok(ApiResponse::ok(look))
}

pub async fn enhance_audio(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<AudioEnhanceRequestDto>,
) -> AppResult<ApiResponse<AudioEnhanceResponse>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    let owner = MediaOwner::upload(
        auth.organization_id,
        auth.id,
        Some("Video projects".to_string()),
    );
    let result = video_editor::enhance_audio(&state, &body.url, &body.mode, Some(&owner)).await?;
    Ok(ApiResponse::ok(result))
}

pub async fn render_video(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<RenderVideoRequestDto>,
) -> AppResult<ApiResponse<RenderVideoResponse>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    let project = body
        .project
        .ok_or_else(|| AppError::bad_request("The timeline is empty."))?;
    let collection = body
        .collection
        .filter(|s| !s.trim().is_empty())
        .or_else(|| Some("Edited videos".to_string()));
    let owner = MediaOwner::upload(auth.organization_id, auth.id, collection);
    let result = video_editor::render_project(&state, project, Some(&owner)).await?;
    Ok(ApiResponse::ok(result))
}

pub async fn trim_video(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<TrimVideoRequestDto>,
) -> AppResult<ApiResponse<RenderedVariantView>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    let result = video_editor::trim_video(&state, body, None).await?;
    Ok(ApiResponse::ok(result))
}

pub async fn cut_video(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<CutVideoRequestDto>,
) -> AppResult<ApiResponse<RenderVideoResponse>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    let owner = MediaOwner::upload(auth.organization_id, auth.id, body.collection);
    let result =
        video_editor::cut_video(&state, &body.source_url, &body.keep, Some(&owner)).await?;
    Ok(ApiResponse::ok(result))
}

pub async fn cover_frame(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<CoverFrameRequestDto>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    let result =
        video_editor::cover_frame(&state, &body.source_url, body.at_seconds.unwrap_or(0.0)).await?;
    Ok(ApiResponse::ok(result))
}

pub async fn filmstrip(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<FilmstripRequestDto>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    let result = video_editor::filmstrip(&state, &body.source_url, body.count.unwrap_or(8)).await?;
    Ok(ApiResponse::ok(result))
}
