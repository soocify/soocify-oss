use axum::{
    extract::{Path, Query, State},
    Json,
};
use serde_json::Value;
use uuid::Uuid;

use crate::{auth::AuthUser, error::AppResult, response::ApiResponse, state::AppState};

use super::{
    dto::{
        ComparisonQuery, CompetitorAccountView, CompetitorPostsQuery, CreateCompetitorDto,
        ListCompetitorsQuery, TimeseriesQuery,
    },
    service,
};

#[utoipa::path(
    get,
    path = "/api/v1/competitors/platforms",
    tag = "competitors",
    responses((status = 200, description = "Supported competitor tracking platforms and connection status"))
)]
pub async fn get_platforms(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "competitors", "read")
        .await?;
    let payload = service::get_platforms(&state.db, auth.organization_id).await?;
    Ok(ApiResponse::ok(payload))
}

#[utoipa::path(
    get,
    path = "/api/v1/competitors",
    tag = "competitors",
    responses((status = 200, description = "List tracked competitors"))
)]
pub async fn list(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<ListCompetitorsQuery>,
) -> AppResult<ApiResponse<Vec<CompetitorAccountView>>> {
    auth.require_permission(&state.db, "competitors", "read")
        .await?;
    let rows = service::list_competitors(&state.db, auth.organization_id, &query).await?;
    Ok(ApiResponse::ok(rows))
}

#[utoipa::path(
    post,
    path = "/api/v1/competitors",
    tag = "competitors",
    request_body = CreateCompetitorDto,
    responses((status = 201, description = "Competitor tracked", body = CompetitorAccountView))
)]
pub async fn create(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<CreateCompetitorDto>,
) -> AppResult<ApiResponse<CompetitorAccountView>> {
    auth.require_permission(&state.db, "competitors", "write")
        .await?;
    let row = service::create_competitor(&state, auth.organization_id, body).await?;
    Ok(ApiResponse::created(row))
}

#[utoipa::path(
    delete,
    path = "/api/v1/competitors/{id}",
    tag = "competitors",
    responses((status = 200, description = "Competitor removed"))
)]
pub async fn remove(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Option<()>>> {
    auth.require_permission(&state.db, "competitors", "delete")
        .await?;
    service::remove_competitor(&state, auth.organization_id, id).await?;
    Ok(ApiResponse::message("Competitor removed"))
}

#[utoipa::path(
    get,
    path = "/api/v1/competitors/comparison",
    tag = "competitors",
    responses((status = 200, description = "Side-by-side comparison of own accounts against tracked competitors"))
)]
pub async fn get_comparison(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<ComparisonQuery>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "competitors", "read")
        .await?;
    let payload = service::get_comparison(&state.db, auth.organization_id, &query).await?;
    Ok(ApiResponse::ok(payload))
}

#[utoipa::path(
    get,
    path = "/api/v1/competitors/timeseries",
    tag = "competitors",
    responses((status = 200, description = "Engagement timeseries for own accounts and tracked competitors"))
)]
pub async fn get_timeseries(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<TimeseriesQuery>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "competitors", "read")
        .await?;
    let payload = service::get_timeseries(&state.db, auth.organization_id, &query).await?;
    Ok(ApiResponse::ok(payload))
}

#[utoipa::path(
    get,
    path = "/api/v1/competitors/{id}/posts",
    tag = "competitors",
    responses((status = 200, description = "Posts captured for a tracked competitor"))
)]
pub async fn get_posts(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Query(query): Query<CompetitorPostsQuery>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "competitors", "read")
        .await?;
    let payload = service::get_posts(&state.db, auth.organization_id, id, query.days).await?;
    Ok(ApiResponse::ok(payload))
}
