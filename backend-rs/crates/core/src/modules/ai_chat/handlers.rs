use axum::{
    extract::{Path, State},
    Json,
};
use uuid::Uuid;

use crate::{auth::AuthUser, error::AppResult, response::ApiResponse, state::AppState};

use super::{
    dto::{
        AiConversationView, AiPendingActionView, AiTranscriptView, CreateConversationDto,
        SendMessageDto,
    },
    service,
};

pub async fn list_conversations(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<AiConversationView>>> {
    auth.require_permission(&state.db, "posts", "read").await?;
    let rows = service::list_conversations(&state.db, auth.organization_id).await?;
    Ok(ApiResponse::ok(rows))
}

pub async fn create_conversation(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<CreateConversationDto>,
) -> AppResult<ApiResponse<AiConversationView>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    let row = service::create_conversation(&state.db, auth.organization_id, auth.id, body).await?;
    state.emit_org_changed(auth.organization_id, &["ai"]);
    Ok(ApiResponse::created(row))
}

pub async fn get_transcript(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<AiTranscriptView>> {
    auth.require_permission(&state.db, "posts", "read").await?;
    let transcript = service::get_transcript(&state.db, auth.organization_id, id).await?;
    Ok(ApiResponse::ok(transcript))
}

pub async fn delete_conversation(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Option<()>>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    service::delete_conversation(&state.db, auth.organization_id, id).await?;
    state.emit_org_changed(auth.organization_id, &["ai"]);
    Ok(ApiResponse::message("Conversation deleted"))
}

pub async fn send_message(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<SendMessageDto>,
) -> AppResult<ApiResponse<AiTranscriptView>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    let transcript = service::send_message(&state.db, auth.organization_id, auth.id, body).await?;
    state.emit_org_changed(auth.organization_id, &["ai"]);
    Ok(ApiResponse::created(transcript))
}

pub async fn confirm_action(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<AiPendingActionView>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    let action = service::confirm_action(&state.db, auth.organization_id, auth.id, id).await?;
    state.emit_org_changed(auth.organization_id, &["ai", "posts", "content_categories"]);
    Ok(ApiResponse::ok(action))
}

pub async fn always_allow_action(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<AiPendingActionView>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    service::remember_always_allow(&state.db, auth.organization_id, id).await?;
    let action = service::confirm_action(&state.db, auth.organization_id, auth.id, id).await?;
    state.emit_org_changed(auth.organization_id, &["ai", "posts", "content_categories"]);
    Ok(ApiResponse::ok(action))
}

pub async fn reject_action(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<AiPendingActionView>> {
    let action = service::reject_action(&state.db, auth.organization_id, id).await?;
    state.emit_org_changed(auth.organization_id, &["ai"]);
    Ok(ApiResponse::ok(action))
}
