use axum::{
    body::Bytes,
    extract::{Path, Query, State},
    Json,
};
use serde_json::Value;
use uuid::Uuid;

use crate::{
    auth::AuthUser,
    error::{AppError, AppResult},
    response::ApiResponse,
    state::AppState,
};

use super::{
    dto::{
        AssignThreadDto, InboxMessageView, InboxThreadDetailView, InboxThreadView,
        ListThreadsQuery, PlatformCapabilityView, ReplyThreadDto, SetAiPausedDto,
        SetThreadStatusDto, SyncInboxDto,
    },
    service,
};

pub async fn list_threads(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<ListThreadsQuery>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "inbox", "read").await?;
    let payload = service::list_threads(&state.db, auth.organization_id, auth.id, query).await?;
    Ok(ApiResponse::ok(payload))
}

pub async fn get_thread(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<InboxThreadDetailView>> {
    auth.require_permission(&state.db, "inbox", "read").await?;
    let detail = service::get_thread(&state.db, auth.organization_id, id).await?;
    Ok(ApiResponse::ok(detail))
}

pub async fn reply_thread(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(body): Json<ReplyThreadDto>,
) -> AppResult<ApiResponse<InboxMessageView>> {
    auth.require_permission(&state.db, "inbox", "reply").await?;
    let message = service::reply_thread(
        &state.db,
        auth.organization_id,
        auth.id,
        &auth.first_name,
        &auth.last_name,
        &auth.email,
        id,
        body,
    )
    .await?;
    state.emit_org_changed(auth.organization_id, &["inbox"]);
    Ok(ApiResponse::created(message))
}

pub async fn mark_read(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "inbox", "read").await?;
    let payload = service::mark_read(&state.db, auth.organization_id, id).await?;
    state.emit_org_changed(auth.organization_id, &["inbox"]);
    Ok(ApiResponse::ok(payload))
}

pub async fn set_status(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(body): Json<SetThreadStatusDto>,
) -> AppResult<ApiResponse<InboxThreadView>> {
    auth.require_permission(&state.db, "inbox", "manage")
        .await?;
    let view = service::set_status(&state.db, auth.organization_id, id, body).await?;
    state.emit_org_changed(auth.organization_id, &["inbox"]);
    Ok(ApiResponse::ok(view))
}

pub async fn assign_thread(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(body): Json<AssignThreadDto>,
) -> AppResult<ApiResponse<InboxThreadView>> {
    auth.require_permission(&state.db, "inbox", "manage")
        .await?;
    let view = service::assign_thread(&state.db, auth.organization_id, id, body).await?;
    state.emit_org_changed(auth.organization_id, &["inbox"]);
    Ok(ApiResponse::ok(view))
}

pub async fn set_ai_paused(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    body: Bytes,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "inbox", "reply").await?;
    let dto: SetAiPausedDto = if body.is_empty() {
        SetAiPausedDto::default()
    } else {
        serde_json::from_slice(&body)
            .map_err(|_| AppError::bad_request("Invalid JSON request body"))?
    };
    let payload = service::set_ai_paused(&state.db, auth.organization_id, id, dto).await?;
    state.emit_org_changed(auth.organization_id, &["inbox"]);
    Ok(ApiResponse::ok(payload))
}

pub async fn delete_failed_message(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "inbox", "reply").await?;
    let payload = service::delete_failed_message(&state.db, auth.organization_id, id).await?;
    state.emit_org_changed(auth.organization_id, &["inbox"]);
    Ok(ApiResponse::ok(payload))
}

pub async fn unread_count(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "inbox", "read").await?;
    let payload = service::unread_count(&state.db, auth.organization_id).await?;
    Ok(ApiResponse::ok(payload))
}

pub async fn capabilities(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<PlatformCapabilityView>>> {
    auth.require_permission(&state.db, "inbox", "read").await?;
    Ok(ApiResponse::ok(service::capabilities()))
}

pub async fn delivery_status(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<Value>>> {
    auth.require_permission(&state.db, "inbox", "read").await?;
    let out = service::delivery_status(&state.db, auth.organization_id).await?;
    Ok(ApiResponse::ok(out))
}

pub async fn sync_inbox(
    auth: AuthUser,
    State(state): State<AppState>,
    body: Bytes,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "inbox", "manage")
        .await?;
    let dto: SyncInboxDto = if body.is_empty() {
        SyncInboxDto::default()
    } else {
        serde_json::from_slice(&body)
            .map_err(|_| AppError::bad_request("Invalid JSON request body"))?
    };
    let payload = service::sync_inbox(&state.db, auth.organization_id, dto).await?;
    state.emit_org_changed(auth.organization_id, &["inbox"]);
    Ok(ApiResponse::ok(payload))
}
