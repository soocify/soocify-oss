use axum::{
    extract::{Path, Query, State},
    response::Redirect,
    Json,
};
use serde_json::Value;
use uuid::Uuid;

use crate::{auth::AuthUser, error::AppResult, response::ApiResponse, state::AppState};

use super::{
    dto::{
        CreateEmailAccountDto, EmailAccountView, OAuthCallbackQuery, OAuthUrlQuery, SendEmailDto,
        UpdateEmailAccountDto,
    },
    service,
};

pub async fn list_accounts(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "inbox", "read").await?;
    let payload = service::list_accounts(&state.db, auth.organization_id).await?;
    Ok(ApiResponse::ok(payload))
}

pub async fn create_account(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<CreateEmailAccountDto>,
) -> AppResult<ApiResponse<EmailAccountView>> {
    auth.require_permission(&state.db, "inbox", "manage")
        .await?;
    let view = service::create_account(&state.db, auth.organization_id, auth.id, body).await?;
    state.emit_org_changed(auth.organization_id, &["inbox-email"]);
    Ok(ApiResponse::created(view))
}

pub async fn update_account(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdateEmailAccountDto>,
) -> AppResult<ApiResponse<EmailAccountView>> {
    auth.require_permission(&state.db, "inbox", "manage")
        .await?;
    let view = service::update_account(&state.db, auth.organization_id, id, body).await?;
    state.emit_org_changed(auth.organization_id, &["inbox-email"]);
    Ok(ApiResponse::ok(view))
}

pub async fn delete_account(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "inbox", "manage")
        .await?;
    let payload = service::delete_account(&state.db, auth.organization_id, id).await?;
    state.emit_org_changed(auth.organization_id, &["inbox-email", "inbox"]);
    Ok(ApiResponse::ok(payload))
}

pub async fn sync_account(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "inbox", "manage")
        .await?;
    let payload = service::sync_account(&state.db, auth.organization_id, id).await?;
    state.emit_org_changed(auth.organization_id, &["inbox-email", "inbox"]);
    Ok(ApiResponse::ok(payload))
}

pub async fn oauth_url(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(raw_provider): Path<String>,
    Query(query): Query<OAuthUrlQuery>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "inbox", "manage")
        .await?;
    let payload = service::oauth_url(
        &state.db,
        &state.config,
        auth.organization_id,
        auth.id,
        &raw_provider,
        query,
    )
    .await?;
    Ok(ApiResponse::ok(payload))
}

pub async fn oauth_callback(
    State(state): State<AppState>,
    Path(raw_provider): Path<String>,
    Query(query): Query<OAuthCallbackQuery>,
) -> Redirect {
    let outcome =
        service::handle_oauth_callback(&state.db, &state.config, &raw_provider, query).await;
    if let Some(org_id) = outcome.connected_org_id {
        state.emit_org_changed(org_id, &["inbox-email"]);
    }
    Redirect::temporary(&outcome.redirect_url)
}

pub async fn send_email(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<SendEmailDto>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "inbox", "reply").await?;
    let payload = service::send_email(&state.db, auth.organization_id, auth.id, body).await?;
    state.emit_org_changed(auth.organization_id, &["inbox", "inbox-leads"]);
    Ok(ApiResponse::created(payload))
}
