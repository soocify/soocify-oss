use chrono::{DateTime, Utc};
use serde_json::Value;
use uuid::Uuid;

#[derive(Debug, sqlx::FromRow)]
pub struct LoginUserRow {
    pub id: Uuid,
    pub email: String,
    pub password_hash: String,
    pub organization_id: Uuid,
    pub is_active: bool,
    pub is_deleted: bool,
}

#[derive(Debug, sqlx::FromRow)]
pub struct RawSessionRow {
    pub id: Uuid,
    pub ip_address: Option<String>,
    pub user_agent: Option<String>,
    pub created_at: DateTime<Utc>,
    pub last_active_at: Option<DateTime<Utc>>,
    pub expires_at: DateTime<Utc>,
}

#[derive(Debug, sqlx::FromRow)]
pub struct TemplateRoleRow {
    pub name: String,
    pub slug: String,
    pub description: Option<String>,
    pub base_role: String,
    pub is_default: bool,
    pub sort_order: i32,
    pub applies_to_account_types: Option<Value>,
}

#[derive(Debug, sqlx::FromRow)]
pub struct RawUserRow {
    pub id: Uuid,
    pub email: String,
    pub first_name: String,
    pub last_name: String,
    pub avatar_url: Option<String>,
    pub is_active: bool,
    pub is_verified: bool,
    pub two_factor_enabled: bool,
    pub must_change_password: bool,
    pub last_login_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}
