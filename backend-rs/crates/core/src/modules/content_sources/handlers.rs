use axum::{
    extract::{Path, Query, State},
    Json,
};
use uuid::Uuid;

use crate::{auth::AuthUser, error::AppResult, response::ApiResponse, state::AppState};

use super::{
    dto::{
        ConvertItemResponse, CreateFeedDto, CreateFeedResponse, CreateHashtagsDto,
        HashtagCollectionView, HashtagSearchResponse, ImportFeedResponse, ListHashtagsQuery,
        RssFeedItemView, RssFeedView, SearchHashtagsQuery, UpdateFeedDto, UpdateHashtagsDto,
        UseHashtagsResponse,
    },
    service,
};

// ---------------------------------------------------------------------------
// Hashtag collections
// ---------------------------------------------------------------------------

#[utoipa::path(
    get,
    path = "/api/v1/content-sources/hashtags",
    tag = "content-sources",
    responses((status = 200, description = "Saved hashtag sets, most used first", body = Vec<HashtagCollectionView>))
)]
pub async fn list_hashtags(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<ListHashtagsQuery>,
) -> AppResult<ApiResponse<Vec<HashtagCollectionView>>> {
    auth.require_permission(&state.db, "hashtags", "read")
        .await?;
    let rows = service::list_hashtags(&state.db, auth.organization_id, query.client_id).await?;
    Ok(ApiResponse::ok(rows))
}

#[utoipa::path(
    get,
    path = "/api/v1/content-sources/hashtags/search",
    tag = "content-sources",
    responses((status = 200, description = "Search saved, post, and related hashtags", body = HashtagSearchResponse))
)]
pub async fn search_hashtags(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<SearchHashtagsQuery>,
) -> AppResult<ApiResponse<HashtagSearchResponse>> {
    auth.require_permission(&state.db, "hashtags", "read")
        .await?;
    let result = service::search_hashtags(
        &state.db,
        auth.organization_id,
        query.q.as_deref().unwrap_or(""),
        query.platform.as_deref(),
    )
    .await?;
    Ok(ApiResponse::ok(result))
}

#[utoipa::path(
    post,
    path = "/api/v1/content-sources/hashtags",
    tag = "content-sources",
    request_body = CreateHashtagsDto,
    responses((status = 201, description = "Hashtag set saved", body = HashtagCollectionView))
)]
pub async fn create_hashtags(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<CreateHashtagsDto>,
) -> AppResult<ApiResponse<HashtagCollectionView>> {
    auth.require_permission(&state.db, "hashtags", "write")
        .await?;
    let view = service::create_hashtags(&state, auth.organization_id, body).await?;
    Ok(ApiResponse::created(view))
}

#[utoipa::path(
    patch,
    path = "/api/v1/content-sources/hashtags/{id}",
    tag = "content-sources",
    request_body = UpdateHashtagsDto,
    responses((status = 200, description = "Hashtag set updated", body = HashtagCollectionView))
)]
pub async fn update_hashtags(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdateHashtagsDto>,
) -> AppResult<ApiResponse<HashtagCollectionView>> {
    auth.require_permission(&state.db, "hashtags", "update")
        .await?;
    let view = service::update_hashtags(&state, auth.organization_id, id, body).await?;
    Ok(ApiResponse::ok(view))
}

#[utoipa::path(
    delete,
    path = "/api/v1/content-sources/hashtags/{id}",
    tag = "content-sources",
    responses((status = 200, description = "Hashtag set deleted"))
)]
pub async fn remove_hashtags(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Option<()>>> {
    auth.require_permission(&state.db, "hashtags", "delete")
        .await?;
    service::remove_hashtags(&state, auth.organization_id, id).await?;
    Ok(ApiResponse::message("Hashtag set deleted"))
}

#[utoipa::path(
    post,
    path = "/api/v1/content-sources/hashtags/{id}/use",
    tag = "content-sources",
    responses((status = 200, description = "Record hashtag set use", body = UseHashtagsResponse))
)]
pub async fn use_hashtags(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<UseHashtagsResponse>> {
    auth.require_permission(&state.db, "hashtags", "read")
        .await?;
    let result = service::record_hashtag_use(&state.db, auth.organization_id, id).await?;
    Ok(ApiResponse::ok(result))
}

// ---------------------------------------------------------------------------
// RSS / Atom feeds & items
// ---------------------------------------------------------------------------

#[utoipa::path(
    get,
    path = "/api/v1/content-sources/feeds",
    tag = "content-sources",
    responses((status = 200, description = "Connected feeds and item counts", body = Vec<RssFeedView>))
)]
pub async fn list_feeds(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<RssFeedView>>> {
    auth.require_permission(&state.db, "feeds", "read").await?;
    let feeds = service::list_feeds(&state.db, auth.organization_id).await?;
    Ok(ApiResponse::ok(feeds))
}

#[utoipa::path(
    post,
    path = "/api/v1/content-sources/feeds",
    tag = "content-sources",
    request_body = CreateFeedDto,
    responses((status = 201, description = "Feed connected", body = CreateFeedResponse))
)]
pub async fn create_feed(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<CreateFeedDto>,
) -> AppResult<ApiResponse<CreateFeedResponse>> {
    auth.require_permission(&state.db, "feeds", "write").await?;
    let result = service::create_feed(&state, auth.organization_id, body).await?;
    Ok(ApiResponse::created(result))
}

#[utoipa::path(
    patch,
    path = "/api/v1/content-sources/feeds/{id}",
    tag = "content-sources",
    request_body = UpdateFeedDto,
    responses((status = 200, description = "Feed updated", body = RssFeedView))
)]
pub async fn update_feed(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdateFeedDto>,
) -> AppResult<ApiResponse<RssFeedView>> {
    auth.require_permission(&state.db, "feeds", "update")
        .await?;
    let view = service::update_feed(&state, auth.organization_id, id, body).await?;
    Ok(ApiResponse::ok(view))
}

#[utoipa::path(
    delete,
    path = "/api/v1/content-sources/feeds/{id}",
    tag = "content-sources",
    responses((status = 200, description = "Feed disconnected"))
)]
pub async fn remove_feed(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Option<()>>> {
    auth.require_permission(&state.db, "feeds", "delete")
        .await?;
    service::remove_feed(&state, auth.organization_id, id).await?;
    Ok(ApiResponse::message(
        "Feed disconnected. Posts it already created are untouched.",
    ))
}

#[utoipa::path(
    post,
    path = "/api/v1/content-sources/feeds/{id}/import",
    tag = "content-sources",
    responses((status = 200, description = "Feed checked and new items imported", body = ImportFeedResponse))
)]
pub async fn import_now(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<ImportFeedResponse>> {
    auth.require_permission(&state.db, "feeds", "update")
        .await?;
    let result = service::import_now(&state, auth.organization_id, id).await?;
    Ok(ApiResponse::ok(result))
}

#[utoipa::path(
    get,
    path = "/api/v1/content-sources/feeds/{id}/items",
    tag = "content-sources",
    responses((status = 200, description = "Items imported from this feed", body = Vec<RssFeedItemView>))
)]
pub async fn feed_items(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Vec<RssFeedItemView>>> {
    auth.require_permission(&state.db, "feeds", "read").await?;
    let items = service::feed_items(&state.db, auth.organization_id, id).await?;
    Ok(ApiResponse::ok(items))
}

#[utoipa::path(
    delete,
    path = "/api/v1/content-sources/feeds/{id}/items/{item_id}",
    tag = "content-sources",
    responses((status = 200, description = "Feed item dismissed"))
)]
pub async fn dismiss_item(
    auth: AuthUser,
    State(state): State<AppState>,
    Path((id, item_id)): Path<(Uuid, Uuid)>,
) -> AppResult<ApiResponse<Option<()>>> {
    auth.require_permission(&state.db, "feeds", "update")
        .await?;
    service::dismiss_item(&state, auth.organization_id, id, item_id).await?;
    Ok(ApiResponse::message("Feed item dismissed"))
}

#[utoipa::path(
    post,
    path = "/api/v1/content-sources/feeds/{id}/items/{item_id}/convert",
    tag = "content-sources",
    responses((status = 200, description = "Feed item converted into a draft post", body = ConvertItemResponse))
)]
pub async fn convert_item(
    auth: AuthUser,
    State(state): State<AppState>,
    Path((id, item_id)): Path<(Uuid, Uuid)>,
) -> AppResult<ApiResponse<ConvertItemResponse>> {
    auth.require_permission(&state.db, "feeds", "update")
        .await?;
    let result = service::convert_item(&state, auth.organization_id, id, item_id).await?;
    Ok(ApiResponse::ok(result))
}
