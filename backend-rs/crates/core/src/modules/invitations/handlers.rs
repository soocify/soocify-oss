use axum::{
    extract::{Path, State},
    Json,
};
use uuid::Uuid;

use crate::{auth::AuthUser, error::AppResult, response::ApiResponse, state::AppState};

use super::{
    dto::{
        AcceptNewUserDto, AcceptNewUserResponse, CancelInvitationResponse, InvitationPreviewView,
        InvitationRespondResponse, InviteSentResponse, InviteUserDto, OrgPendingInvitationView,
        PendingInvitationView, ResendInvitationResponse, RespondInvitationDto,
    },
    service,
};

#[utoipa::path(
    get,
    path = "/api/v1/invitations/{token}",
    tag = "invitations",
    responses((status = 200, description = "Preview an invitation link", body = InvitationPreviewView))
)]
pub async fn preview(
    State(state): State<AppState>,
    Path(token): Path<String>,
) -> AppResult<ApiResponse<InvitationPreviewView>> {
    let view = service::preview_invitation(&state.db, &token).await?;
    Ok(ApiResponse::ok(view))
}

#[utoipa::path(
    post,
    path = "/api/v1/invitations/{token}/accept",
    tag = "invitations",
    responses((status = 200, description = "Accept an invitation with an existing account", body = InvitationRespondResponse))
)]
pub async fn accept(
    State(state): State<AppState>,
    Path(token): Path<String>,
) -> AppResult<ApiResponse<InvitationRespondResponse>> {
    let result = service::respond_by_token(&state, &token, true).await?;
    Ok(ApiResponse::ok(result))
}

#[utoipa::path(
    post,
    path = "/api/v1/invitations/{token}/accept-new",
    tag = "invitations",
    request_body = AcceptNewUserDto,
    responses((status = 200, description = "Create an account and accept the invitation", body = AcceptNewUserResponse))
)]
pub async fn accept_as_new_user(
    State(state): State<AppState>,
    Path(token): Path<String>,
    Json(body): Json<AcceptNewUserDto>,
) -> AppResult<ApiResponse<AcceptNewUserResponse>> {
    let result = service::accept_as_new_user(&state, &token, body).await?;
    Ok(ApiResponse::ok(result))
}

#[utoipa::path(
    post,
    path = "/api/v1/invitations/{token}/reject",
    tag = "invitations",
    responses((status = 200, description = "Decline an invitation", body = InvitationRespondResponse))
)]
pub async fn reject(
    State(state): State<AppState>,
    Path(token): Path<String>,
) -> AppResult<ApiResponse<InvitationRespondResponse>> {
    let result = service::respond_by_token(&state, &token, false).await?;
    Ok(ApiResponse::ok(result))
}

#[utoipa::path(
    get,
    path = "/api/v1/invitations",
    tag = "invitations",
    responses((status = 200, description = "Pending invitations for the signed-in user", body = Vec<PendingInvitationView>))
)]
pub async fn list_mine(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<PendingInvitationView>>> {
    let rows = service::list_mine(&state.db, auth.id).await?;
    Ok(ApiResponse::ok(rows))
}

#[utoipa::path(
    post,
    path = "/api/v1/invitations/{id}/respond",
    tag = "invitations",
    request_body = RespondInvitationDto,
    responses((status = 200, description = "Accept or decline an invitation while signed in", body = InvitationRespondResponse))
)]
pub async fn respond_as_user(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(body): Json<RespondInvitationDto>,
) -> AppResult<ApiResponse<InvitationRespondResponse>> {
    let result = service::respond_as_user(&state, auth.id, id, body.accepted).await?;
    Ok(ApiResponse::ok(result))
}

#[utoipa::path(
    post,
    path = "/api/v1/users/invite",
    tag = "invitations",
    request_body = InviteUserDto,
    responses((status = 201, description = "Team invitation created", body = InviteSentResponse))
)]
pub async fn invite_user(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<InviteUserDto>,
) -> AppResult<ApiResponse<InviteSentResponse>> {
    let result = service::invite_user(&state, &auth, body).await?;
    Ok(ApiResponse::created(result))
}

#[utoipa::path(
    get,
    path = "/api/v1/users/invitations",
    tag = "invitations",
    responses((status = 200, description = "Pending team invitations for the current organization", body = Vec<OrgPendingInvitationView>))
)]
pub async fn list_org_invitations(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<OrgPendingInvitationView>>> {
    let rows = service::list_org_invitations(&state.db, &auth).await?;
    Ok(ApiResponse::ok(rows))
}

#[utoipa::path(
    post,
    path = "/api/v1/users/invitations/{membership_id}/resend",
    tag = "invitations",
    responses((status = 200, description = "Re-sent invitation with fresh link", body = ResendInvitationResponse))
)]
pub async fn resend_invitation(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(membership_id): Path<Uuid>,
) -> AppResult<ApiResponse<ResendInvitationResponse>> {
    let result = service::resend_invitation(&state, &auth, membership_id).await?;
    Ok(ApiResponse::ok(result))
}

#[utoipa::path(
    delete,
    path = "/api/v1/users/invitations/{membership_id}",
    tag = "invitations",
    responses((status = 200, description = "Pending invitation cancelled", body = CancelInvitationResponse))
)]
pub async fn cancel_invitation(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(membership_id): Path<Uuid>,
) -> AppResult<ApiResponse<CancelInvitationResponse>> {
    let result = service::cancel_invitation(&state, &auth, membership_id).await?;
    Ok(ApiResponse::ok(result))
}
