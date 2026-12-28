use axum::{
    extract::{Path, Query, State},
    http::{header, HeaderMap},
    Json,
};
use serde_json::Value;
use uuid::Uuid;

use crate::{
    auth::AuthUser, error::AppResult, modules::organizations::MembershipView,
    response::ApiResponse, state::AppState,
};

use super::{
    dto::{
        ChangePasswordDto, CheckSlugQuery, LoginDto, RefreshTokenDto, RegisterDto, SessionView,
        SetupStatusResponse, SwitchOrgDto, UpdateSecuritySettingsDto,
    },
    service,
};

#[utoipa::path(
    get,
    path = "/api/v1/auth/setup-status",
    tag = "auth",
    responses((status = 200, description = "Whether the single self-hosted workspace has been initialized", body = SetupStatusResponse))
)]
pub async fn setup_status(
    State(state): State<AppState>,
) -> AppResult<ApiResponse<SetupStatusResponse>> {
    let status = service::setup_status(&state.db).await?;
    Ok(ApiResponse::ok(status))
}

#[utoipa::path(
    post,
    path = "/api/v1/auth/register",
    tag = "auth",
    request_body = RegisterDto,
    responses((status = 201, description = "User and workspace created"))
)]
pub async fn register(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<RegisterDto>,
) -> AppResult<ApiResponse<Value>> {
    let client_timezone = headers
        .get("x-client-timezone")
        .and_then(|v| v.to_str().ok());
    let user_agent = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);

    let payload =
        service::register(&state.db, &state.config, body, client_timezone, user_agent).await?;
    Ok(ApiResponse::created(payload))
}

#[utoipa::path(
    post,
    path = "/api/v1/auth/login",
    tag = "auth",
    request_body = LoginDto,
    responses((status = 200, description = "Authenticated session"))
)]
pub async fn login(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<LoginDto>,
) -> AppResult<ApiResponse<Value>> {
    let user_agent = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);

    let payload = service::login(&state.db, &state.config, body, user_agent).await?;
    Ok(ApiResponse::ok(payload))
}

pub async fn logout(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Option<()>>> {
    service::logout(&state.db, auth.id, &auth.token).await?;
    Ok(ApiResponse::message("Logged out successfully"))
}

pub async fn refresh(
    State(state): State<AppState>,
    Json(body): Json<RefreshTokenDto>,
) -> AppResult<ApiResponse<Value>> {
    let payload = service::refresh(&state.db, &state.config, body).await?;
    Ok(ApiResponse::ok(payload))
}

pub async fn change_password(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<ChangePasswordDto>,
) -> AppResult<ApiResponse<Option<()>>> {
    service::change_password(&state.db, auth.id, body).await?;
    Ok(ApiResponse::message("Password changed successfully"))
}

pub async fn get_me(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Value>> {
    let payload = service::get_me(&state, &auth).await?;
    Ok(ApiResponse::ok(payload))
}

pub async fn list_organizations(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<MembershipView>>> {
    let list = service::list_organizations(&state.db, auth.id, auth.organization_id).await?;
    Ok(ApiResponse::ok(list))
}

pub async fn switch_organization(
    auth: AuthUser,
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<SwitchOrgDto>,
) -> AppResult<ApiResponse<Value>> {
    let user_agent = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);

    let payload = service::switch_organization(
        &state.db,
        &state.config,
        auth.id,
        &auth.email,
        body.organization_id,
        user_agent,
    )
    .await?;
    Ok(ApiResponse::ok(payload))
}

pub async fn check_slug(
    State(state): State<AppState>,
    Query(query): Query<CheckSlugQuery>,
) -> AppResult<ApiResponse<Value>> {
    let res = service::check_slug(&state.db, query.slug.as_deref()).await?;
    Ok(ApiResponse::ok(res))
}

pub async fn google_config(State(state): State<AppState>) -> ApiResponse<Value> {
    ApiResponse::ok(service::google_config(&state.config))
}

pub async fn get_security_settings(auth: AuthUser) -> ApiResponse<Value> {
    ApiResponse::ok(service::get_security_settings(
        auth.two_factor_enabled,
        auth.session_timeout_minutes,
    ))
}

pub async fn update_security_settings(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<UpdateSecuritySettingsDto>,
) -> AppResult<ApiResponse<Value>> {
    let payload = service::update_security_settings(
        &state.db,
        auth.id,
        auth.two_factor_enabled,
        auth.session_timeout_minutes,
        body.session_timeout_minutes,
    )
    .await?;
    Ok(ApiResponse::ok(payload))
}

pub async fn list_sessions(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<SessionView>>> {
    let sessions = service::list_sessions(&state.db, auth.id, auth.session_id).await?;
    Ok(ApiResponse::ok(sessions))
}

pub async fn revoke_other_sessions(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Option<()>>> {
    service::revoke_other_sessions(&state.db, auth.id, auth.session_id).await?;
    Ok(ApiResponse::message("Other sessions revoked"))
}

pub async fn revoke_session(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Option<()>>> {
    service::revoke_session(&state.db, auth.id, id).await?;
    Ok(ApiResponse::message("Session revoked"))
}
