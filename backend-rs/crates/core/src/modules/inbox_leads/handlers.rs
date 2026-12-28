use axum::{
    extract::{Path, Query, State},
    Json,
};
use serde_json::Value;
use uuid::Uuid;

use crate::{auth::AuthUser, error::AppResult, response::ApiResponse, state::AppState};

use super::{
    dto::{
        CreateLeadDto, InboxLeadView, LeadSettingsView, ListLeadsQuery, UpdateLeadDto,
        UpdateLeadSettingsDto,
    },
    service,
};

pub async fn list_leads(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<ListLeadsQuery>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "inbox", "read").await?;
    let payload = service::list_leads(&state.db, auth.organization_id, query).await?;
    Ok(ApiResponse::ok(payload))
}

pub async fn get_lead(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<InboxLeadView>> {
    auth.require_permission(&state.db, "inbox", "read").await?;
    let lead = service::get_lead(&state.db, auth.organization_id, id).await?;
    Ok(ApiResponse::ok(lead))
}

pub async fn create_lead(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<CreateLeadDto>,
) -> AppResult<ApiResponse<InboxLeadView>> {
    auth.require_permission(&state.db, "inbox", "reply").await?;
    let lead = service::create_lead(&state.db, auth.organization_id, auth.id, body).await?;
    state.emit_org_changed(auth.organization_id, &["inbox-leads"]);
    Ok(ApiResponse::created(lead))
}

pub async fn update_lead(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdateLeadDto>,
) -> AppResult<ApiResponse<InboxLeadView>> {
    auth.require_permission(&state.db, "inbox", "reply").await?;
    let updated = service::update_lead(&state.db, auth.organization_id, id, body).await?;
    state.emit_org_changed(auth.organization_id, &["inbox-leads"]);
    Ok(ApiResponse::ok(updated))
}

pub async fn delete_lead(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "inbox", "reply").await?;
    let payload = service::delete_lead(&state.db, auth.organization_id, id).await?;
    state.emit_org_changed(auth.organization_id, &["inbox-leads"]);
    Ok(ApiResponse::ok(payload))
}

pub async fn get_settings(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<LeadSettingsView>> {
    auth.require_permission(&state.db, "inbox", "read").await?;
    let settings = service::get_settings(&state.db, auth.organization_id).await?;
    Ok(ApiResponse::ok(settings))
}

pub async fn update_settings(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<UpdateLeadSettingsDto>,
) -> AppResult<ApiResponse<LeadSettingsView>> {
    auth.require_permission(&state.db, "inbox", "manage")
        .await?;
    let settings = service::update_settings(&state.db, auth.organization_id, body).await?;
    state.emit_org_changed(auth.organization_id, &["inbox-leads"]);
    Ok(ApiResponse::ok(settings))
}

pub async fn lead_emails(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "inbox", "read").await?;
    let payload = service::lead_emails(&state.db, auth.organization_id, id).await?;
    Ok(ApiResponse::ok(payload))
}

pub async fn lead_activity(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "inbox", "read").await?;
    let payload = service::lead_activity(&state.db, auth.organization_id, id).await?;
    Ok(ApiResponse::ok(payload))
}

pub async fn get_thread_lead(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(thread_id): Path<Uuid>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "inbox", "read").await?;
    let payload = service::get_thread_lead(&state.db, auth.organization_id, thread_id).await?;
    Ok(ApiResponse::ok(payload))
}

pub async fn create_lead_from_thread(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(thread_id): Path<Uuid>,
) -> AppResult<ApiResponse<InboxLeadView>> {
    auth.require_permission(&state.db, "inbox", "reply").await?;
    let (lead, created) =
        service::create_lead_from_thread(&state.db, auth.organization_id, auth.id, thread_id)
            .await?;
    if created {
        state.emit_org_changed(auth.organization_id, &["inbox-leads"]);
        Ok(ApiResponse::created(lead))
    } else {
        Ok(ApiResponse::ok(lead))
    }
}
