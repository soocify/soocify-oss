use axum::extract::{Path, Query, State};
use serde_json::Value;
use uuid::Uuid;

use crate::{auth::AuthUser, error::AppResult, response::ApiResponse, state::AppState};

use super::{
    dto::{AnalyticsRangeQuery, ContentInsightView, DashboardQuery, InsightsQuery},
    service,
};

#[utoipa::path(
    get,
    path = "/api/v1/analytics/retention",
    tag = "analytics",
    responses((status = 200, description = "Analytics retention window for this workspace"))
)]
pub async fn get_retention(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "analytics", "read")
        .await?;
    Ok(ApiResponse::ok(service::retention_window()))
}

#[utoipa::path(
    get,
    path = "/api/v1/analytics/metric-support",
    tag = "analytics",
    responses((status = 200, description = "Per-platform unsupported metric explanations"))
)]
pub async fn get_metric_support(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "analytics", "read")
        .await?;
    Ok(ApiResponse::ok(service::metric_support()))
}

#[utoipa::path(
    get,
    path = "/api/v1/analytics/dashboard",
    tag = "analytics",
    responses((status = 200, description = "Dashboard overview statistics, recent posts, and upcoming schedules"))
)]
pub async fn get_dashboard(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<DashboardQuery>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "analytics", "read")
        .await?;
    let payload = service::get_dashboard(&state.db, auth.organization_id, query.client_id).await?;
    Ok(ApiResponse::ok(payload))
}

#[utoipa::path(
    get,
    path = "/api/v1/analytics",
    tag = "analytics",
    responses((status = 200, description = "Aggregated analytics summary, timeseries, and post breakdown"))
)]
pub async fn get_analytics(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<AnalyticsRangeQuery>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "analytics", "read")
        .await?;
    let payload = service::get_analytics(&state.db, auth.organization_id, &query).await?;
    Ok(ApiResponse::ok(payload))
}

#[utoipa::path(
    get,
    path = "/api/v1/analytics/client/{client_id}",
    tag = "analytics",
    responses((status = 200, description = "Client-scoped analytics summary, timeseries, and posts"))
)]
pub async fn get_client_analytics(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(client_id): Path<Uuid>,
    Query(query): Query<AnalyticsRangeQuery>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "analytics", "read")
        .await?;
    let payload =
        service::get_client_analytics(&state.db, auth.organization_id, client_id, &query).await?;
    Ok(ApiResponse::ok(payload))
}

#[utoipa::path(
    get,
    path = "/api/v1/analytics/posts/{post_id}",
    tag = "analytics",
    responses((status = 200, description = "Per-post analytics breakdown"))
)]
pub async fn get_post_analytics(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(post_id): Path<Uuid>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "analytics", "read")
        .await?;
    let payload = service::get_post_analytics(&state.db, auth.organization_id, post_id).await?;
    Ok(ApiResponse::ok(payload))
}

#[utoipa::path(
    get,
    path = "/api/v1/analytics/social-accounts/{social_account_id}",
    tag = "analytics",
    responses((status = 200, description = "Per-social-account analytics, snapshots timeseries, and posts"))
)]
pub async fn get_social_account_analytics(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(social_account_id): Path<Uuid>,
    Query(query): Query<AnalyticsRangeQuery>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "analytics", "read")
        .await?;
    let payload = service::get_social_account_analytics(
        &state.db,
        auth.organization_id,
        social_account_id,
        &query,
    )
    .await?;
    Ok(ApiResponse::ok(payload))
}

#[utoipa::path(
    get,
    path = "/api/v1/analytics/insights",
    tag = "analytics",
    responses((status = 200, description = "Data-driven content performance insights"))
)]
pub async fn get_insights(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<InsightsQuery>,
) -> AppResult<ApiResponse<Vec<ContentInsightView>>> {
    auth.require_permission(&state.db, "analytics", "read")
        .await?;
    let insights = service::get_insights(&state.db, auth.organization_id, query.days).await?;
    Ok(ApiResponse::ok(insights))
}
