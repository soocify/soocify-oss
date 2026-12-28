use chrono::{DateTime, Utc};
use uuid::Uuid;

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct PendingUserInvitationRow {
    pub id: Uuid,
    pub organization_name: Option<String>,
    pub role: String,
    pub invited_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct PendingOrgInvitationRow {
    pub id: Uuid,
    pub user_id: Option<Uuid>,
    pub email: Option<String>,
    pub role: String,
    pub role_id: Option<Uuid>,
    pub status: String,
    pub invited_at: Option<DateTime<Utc>>,
    pub invitation_expires_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct InvitationTokenRow {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub organization_name: Option<String>,
    pub user_id: Option<Uuid>,
    pub user_email: Option<String>,
    pub user_is_deleted: Option<bool>,
    pub invited_email: Option<String>,
    pub role: String,
    pub role_id: Option<Uuid>,
    pub status: String,
    pub invited_by_user_id: Option<Uuid>,
    pub inviter_first_name: Option<String>,
    pub inviter_last_name: Option<String>,
    pub inviter_email: Option<String>,
    pub invited_at: Option<DateTime<Utc>>,
    pub invitation_expires_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct UserLookupRow {
    pub id: Uuid,
    pub email: String,
    pub organization_id: Uuid,
    pub is_deleted: bool,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct RoleLookupRow {
    pub id: Uuid,
    pub base_role: String,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct OrgLookupRow {
    pub id: Uuid,
    pub name: String,
    pub account_type: String,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct SavedInvitationRow {
    pub id: Uuid,
    pub status: String,
    pub role: String,
    pub invitation_token: Option<String>,
    pub invitation_expires_at: Option<DateTime<Utc>>,
}
