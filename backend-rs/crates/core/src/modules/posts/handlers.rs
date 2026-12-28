use axum::{
    extract::{Path, Query, State},
    Json,
};
use serde_json::Value;
use uuid::Uuid;

use crate::{auth::AuthUser, error::AppResult, response::ApiResponse, state::AppState};

use super::{
    dto::{
        CreateContentPlanDto, CreatePostDto, ListPostsQuery, PostWithRelations, RejectDto,
        SchedulePostDto, ScheduledQuery, UpdateContentPlanDto, UpdatePostDto,
    },
    model::ContentPlanView,
    service,
};

#[utoipa::path(
    get,
    path = "/api/v1/posts",
    tag = "posts",
    responses((status = 200, description = "List posts"))
)]
pub async fn list_posts(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<ListPostsQuery>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "posts", "read").await?;
    let data = service::list_posts(&state.db, auth.organization_id, query).await?;
    Ok(ApiResponse::ok(data))
}

pub async fn get_post(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(post_id): Path<Uuid>,
) -> AppResult<ApiResponse<PostWithRelations>> {
    auth.require_permission(&state.db, "posts", "read").await?;
    let post = service::get_post(&state.db, auth.organization_id, post_id).await?;
    Ok(ApiResponse::ok(post))
}

#[utoipa::path(
    post,
    path = "/api/v1/posts",
    tag = "posts",
    request_body = CreatePostDto,
    responses((status = 201, description = "Draft post created"))
)]
pub async fn create_post(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<CreatePostDto>,
) -> AppResult<ApiResponse<PostWithRelations>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    let post = service::create_post(&state.db, auth.organization_id, auth.id, body).await?;
    state.emit_org_changed(auth.organization_id, &["posts"]);
    Ok(ApiResponse::created(post))
}

#[utoipa::path(
    post,
    path = "/api/v1/posts/schedule",
    tag = "posts",
    request_body = SchedulePostDto,
    responses((status = 201, description = "Post scheduled"))
)]
pub async fn schedule_post(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<SchedulePostDto>,
) -> AppResult<ApiResponse<PostWithRelations>> {
    auth.require_permission(&state.db, "posts", "schedule")
        .await?;
    let post = service::schedule_post(&state.db, auth.organization_id, auth.id, body).await?;
    state.emit_org_changed(auth.organization_id, &["posts", "schedules"]);
    Ok(ApiResponse::created(post))
}

pub async fn list_scheduled(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<ScheduledQuery>,
) -> AppResult<ApiResponse<Vec<Value>>> {
    auth.require_permission(&state.db, "posts", "read").await?;
    let out = service::list_scheduled(&state.db, auth.organization_id, query).await?;
    Ok(ApiResponse::ok(out))
}

pub async fn list_scheduled_by_client(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(client_id): Path<Uuid>,
    Query(query): Query<ScheduledQuery>,
) -> AppResult<ApiResponse<Vec<Value>>> {
    auth.require_permission(&state.db, "posts", "read").await?;
    let out = service::list_scheduled_by_client(&state.db, auth.organization_id, client_id, query)
        .await?;
    Ok(ApiResponse::ok(out))
}

pub async fn update_post(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(post_id): Path<Uuid>,
    Json(body): Json<UpdatePostDto>,
) -> AppResult<ApiResponse<PostWithRelations>> {
    auth.require_permission(&state.db, "posts", "update")
        .await?;
    let post = service::update_post(&state.db, auth.organization_id, post_id, body).await?;
    state.emit_org_changed(auth.organization_id, &["posts", "schedules"]);
    Ok(ApiResponse::ok(post))
}

pub async fn cancel_schedule(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(post_id): Path<Uuid>,
) -> AppResult<ApiResponse<Option<()>>> {
    auth.require_permission(&state.db, "posts", "schedule")
        .await?;
    service::cancel_schedule(&state.db, auth.organization_id, post_id).await?;
    state.emit_org_changed(auth.organization_id, &["posts", "schedules"]);
    Ok(ApiResponse::message(
        "Schedule cancelled; post reverted to draft",
    ))
}

pub async fn delete_post(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(post_id): Path<Uuid>,
) -> AppResult<ApiResponse<Option<()>>> {
    auth.require_permission(&state.db, "posts", "delete")
        .await?;
    service::delete_post(&state.db, auth.organization_id, post_id).await?;
    state.emit_org_changed(auth.organization_id, &["posts", "schedules"]);
    Ok(ApiResponse::message("Post deleted"))
}

pub async fn list_pending_approvals(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<PostWithRelations>>> {
    auth.require_permission(&state.db, "approvals", "read")
        .await?;
    let hydrated = service::list_pending_approvals(&state.db, auth.organization_id).await?;
    Ok(ApiResponse::ok(hydrated))
}

pub async fn submit_approval(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(post_id): Path<Uuid>,
) -> AppResult<ApiResponse<Option<()>>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    service::submit_approval(&state.db, auth.organization_id, post_id).await?;
    state.emit_org_changed(auth.organization_id, &["posts", "approvals"]);
    Ok(ApiResponse::message("Post submitted for approval"))
}

pub async fn approve_post(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(post_id): Path<Uuid>,
) -> AppResult<ApiResponse<Option<()>>> {
    auth.require_permission(&state.db, "posts", "approve")
        .await?;
    service::approve_post(&state.db, auth.organization_id, post_id).await?;
    state.emit_org_changed(auth.organization_id, &["posts", "approvals", "schedules"]);
    Ok(ApiResponse::message("Post approved"))
}

pub async fn reject_post(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(post_id): Path<Uuid>,
    Json(body): Json<RejectDto>,
) -> AppResult<ApiResponse<Option<()>>> {
    auth.require_permission(&state.db, "posts", "approve")
        .await?;
    service::reject_post(&state.db, auth.organization_id, post_id, body).await?;
    state.emit_org_changed(auth.organization_id, &["posts", "approvals"]);
    Ok(ApiResponse::message("Post rejected"))
}

// --- Content Plans ---

pub async fn list_plans(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<ContentPlanView>>> {
    auth.require_permission(&state.db, "calendar", "read")
        .await?;
    let rows = service::list_plans(&state.db, auth.organization_id).await?;
    Ok(ApiResponse::ok(rows))
}

pub async fn list_plans_by_client(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(client_id): Path<Uuid>,
) -> AppResult<ApiResponse<Vec<ContentPlanView>>> {
    auth.require_permission(&state.db, "calendar", "read")
        .await?;
    let rows = service::list_plans_by_client(&state.db, auth.organization_id, client_id).await?;
    Ok(ApiResponse::ok(rows))
}

pub async fn create_plan(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<CreateContentPlanDto>,
) -> AppResult<ApiResponse<ContentPlanView>> {
    auth.require_permission(&state.db, "calendar", "write")
        .await?;
    let row = service::create_plan(&state.db, auth.organization_id, auth.id, body).await?;
    state.emit_org_changed(auth.organization_id, &["content-plans"]);
    Ok(ApiResponse::created(row))
}

pub async fn update_plan(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(plan_id): Path<Uuid>,
    Json(body): Json<UpdateContentPlanDto>,
) -> AppResult<ApiResponse<ContentPlanView>> {
    auth.require_permission(&state.db, "calendar", "update")
        .await?;
    let row = service::update_plan(&state.db, auth.organization_id, plan_id, body).await?;
    state.emit_org_changed(auth.organization_id, &["content-plans"]);
    Ok(ApiResponse::ok(row))
}

pub async fn fulfill_plan(
    auth: AuthUser,
    State(state): State<AppState>,
    Path((plan_id, post_id)): Path<(Uuid, Uuid)>,
) -> AppResult<ApiResponse<ContentPlanView>> {
    auth.require_permission(&state.db, "calendar", "update")
        .await?;
    let row = service::fulfill_plan(&state.db, auth.organization_id, plan_id, post_id).await?;
    state.emit_org_changed(auth.organization_id, &["content-plans"]);
    Ok(ApiResponse::ok(row))
}

pub async fn delete_plan(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(plan_id): Path<Uuid>,
) -> AppResult<ApiResponse<Option<()>>> {
    auth.require_permission(&state.db, "calendar", "delete")
        .await?;
    service::delete_plan(&state.db, auth.organization_id, plan_id).await?;
    state.emit_org_changed(auth.organization_id, &["content-plans"]);
    Ok(ApiResponse::message("Content plan deleted"))
}
