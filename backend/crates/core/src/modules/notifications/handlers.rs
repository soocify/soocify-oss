use axum::{
    extract::{Path, Query, State},
    Json,
};
use serde_json::Value;
use uuid::Uuid;

use crate::{auth::AuthUser, error::AppResult, response::ApiResponse, state::AppState};

use super::{
    ai_reply::{self, AiAssistantReplyInput, AiAssistantReplyOutcome},
    dto::{
        AiAssistantReplyDto, ListNotificationsQuery, NotificationDeviceView,
        NotificationPreferences, RegisterDeviceDto, UnregisterDeviceDto,
        UpdateNotificationPreferencesDto,
    },
    service,
};

#[utoipa::path(
    get,
    path = "/api/v1/notifications/in-app",
    tag = "notifications",
    responses((status = 200, description = "Paginated in-app notifications with unread count"))
)]
pub async fn list_in_app(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<ListNotificationsQuery>,
) -> AppResult<ApiResponse<Value>> {
    let payload = service::list_in_app(&state.db, auth.id, auth.organization_id, &query).await?;
    Ok(ApiResponse::ok(payload))
}

pub async fn unread_count(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Value>> {
    let payload = service::unread_count(&state.db, auth.id, auth.organization_id).await?;
    Ok(ApiResponse::ok(payload))
}

#[utoipa::path(
    post,
    path = "/api/v1/notifications/in-app/{id}/read",
    tag = "notifications",
    responses((status = 200, description = "Notification marked as read"))
)]
pub async fn mark_read(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Value>> {
    let payload = service::mark_read(&state, auth.id, auth.organization_id, id).await?;
    Ok(ApiResponse::ok(payload))
}

#[utoipa::path(
    post,
    path = "/api/v1/notifications/in-app/read-all",
    tag = "notifications",
    responses((status = 200, description = "All in-app notifications marked as read"))
)]
pub async fn mark_all_read(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Value>> {
    let payload = service::mark_all_read(&state, auth.id, auth.organization_id).await?;
    Ok(ApiResponse::ok(payload))
}

#[utoipa::path(
    get,
    path = "/api/v1/notifications/preferences",
    tag = "notifications",
    responses((status = 200, description = "Current user's notification preferences", body = NotificationPreferences))
)]
pub async fn get_preferences(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<NotificationPreferences>> {
    let prefs = service::get_preferences(&state.db, auth.id).await?;
    Ok(ApiResponse::ok(prefs))
}

#[utoipa::path(
    patch,
    path = "/api/v1/notifications/preferences",
    tag = "notifications",
    request_body = UpdateNotificationPreferencesDto,
    responses((status = 200, description = "Updated notification preferences", body = NotificationPreferences))
)]
pub async fn update_preferences(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<UpdateNotificationPreferencesDto>,
) -> AppResult<ApiResponse<NotificationPreferences>> {
    let prefs = service::update_preferences(&state.db, auth.id, body).await?;
    Ok(ApiResponse::ok(prefs))
}

#[utoipa::path(
    get,
    path = "/api/v1/notifications/devices",
    tag = "notifications",
    responses((status = 200, description = "Active push notification devices for the current user"))
)]
pub async fn list_devices(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<NotificationDeviceView>>> {
    let rows = service::list_devices(&state.db, auth.id).await?;
    Ok(ApiResponse::ok(rows))
}

#[utoipa::path(
    post,
    path = "/api/v1/notifications/devices",
    tag = "notifications",
    request_body = RegisterDeviceDto,
    responses((status = 201, description = "Device registered for push notifications", body = NotificationDeviceView))
)]
pub async fn register_device(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<RegisterDeviceDto>,
) -> AppResult<ApiResponse<NotificationDeviceView>> {
    let row = service::register_device(&state.db, auth.id, auth.organization_id, body).await?;
    Ok(ApiResponse::created(row))
}

#[utoipa::path(
    delete,
    path = "/api/v1/notifications/devices",
    tag = "notifications",
    responses((status = 200, description = "Device unregistered from push notifications"))
)]
pub async fn unregister_device(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<UnregisterDeviceDto>,
    body: String,
) -> AppResult<ApiResponse<Value>> {
    let payload = service::unregister_device(&state.db, auth.id, query, &body).await?;
    Ok(ApiResponse::ok(payload))
}

pub async fn remove_device_by_id(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Value>> {
    let payload = service::remove_device_by_id(&state.db, auth.id, id).await?;
    Ok(ApiResponse::ok(payload))
}

#[utoipa::path(
    get,
    path = "/api/v1/notifications/push/status",
    tag = "notifications",
    responses((status = 200, description = "Push notification configuration status"))
)]
pub async fn push_status(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Value>> {
    let payload = service::push_status(&state.db, auth.id).await?;
    Ok(ApiResponse::ok(payload))
}

#[utoipa::path(
    post,
    path = "/api/v1/notifications/ai-assistant-reply",
    tag = "notifications",
    request_body = AiAssistantReplyDto,
    responses((status = 200, description = "AI assistant reply notification dispatched"))
)]
pub async fn ai_assistant_reply(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<AiAssistantReplyDto>,
) -> AppResult<ApiResponse<AiAssistantReplyOutcome>> {
    let input = AiAssistantReplyInput {
        organization_id: auth.organization_id,
        user_id: auth.id,
        request: body.request,
        reply: body.reply,
        done: body.done,
        failed: body.failed,
        status: body.status.unwrap_or_else(|| "done".to_string()),
        project_id: body.project_id,
        project_name: body.project_name,
    };
    let outcome = ai_reply::notify_ai_assistant_reply(&state, input).await;
    Ok(ApiResponse::ok(outcome))
}
