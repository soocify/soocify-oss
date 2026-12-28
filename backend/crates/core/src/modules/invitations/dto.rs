use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct InviteUserDto {
    pub email: String,
    pub role: String,
    pub role_id: Option<Uuid>,
    pub organization_id: Option<Uuid>,
    /// Accepted for wire compatibility; the invitee supplies their own name on accept.
    pub first_name: Option<String>,
    pub last_name: Option<String>,
    pub avatar_url: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct InviteSentResponse {
    pub id: Uuid,
    pub email: String,
    pub status: String,
    pub has_account: bool,
    pub invitation_expires_at: Option<DateTime<Utc>>,
    pub message: String,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct InvitedByView {
    pub name: Option<String>,
    pub email: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct InvitationPreviewView {
    pub organization_name: String,
    pub role: String,
    pub invited_at: Option<DateTime<Utc>>,
    pub invited_by: Option<InvitedByView>,
    pub email: Option<String>,
    pub needs_account: bool,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PendingInvitationView {
    pub id: Uuid,
    pub organization_name: Option<String>,
    pub role: String,
    pub invited_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct OrgPendingInvitationView {
    pub id: Uuid,
    pub user_id: Option<Uuid>,
    pub email: Option<String>,
    pub role: String,
    pub role_id: Option<Uuid>,
    pub status: String,
    pub has_account: bool,
    pub invited_at: Option<DateTime<Utc>>,
    pub invitation_expires_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AcceptNewUserDto {
    pub first_name: String,
    pub last_name: String,
    pub password: String,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AcceptNewUserResponse {
    pub status: String,
    pub account_created: bool,
    pub email: String,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct RespondInvitationDto {
    pub accepted: bool,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct InvitationRespondResponse {
    pub status: String,
    pub organization_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ResendInvitationResponse {
    pub email: String,
    pub invitation_expires_at: Option<DateTime<Utc>>,
    pub message: String,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CancelInvitationResponse {
    pub message: String,
}
