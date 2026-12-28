use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct EmailAccountView {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub email_address: String,
    pub display_name: Option<String>,
    pub auth_type: String,
    pub imap_host: String,
    pub imap_port: i32,
    pub imap_secure: bool,
    pub imap_user: String,
    pub smtp_host: String,
    pub smtp_port: i32,
    pub smtp_secure: bool,
    pub smtp_user: String,
    pub has_password: bool,
    pub signature: Option<String>,
    pub signature_links: Value,
    pub import_mode: String,
    pub is_active: bool,
    pub last_synced_at: Option<DateTime<Utc>>,
    pub last_error: Option<String>,
    pub history_import: Option<Value>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateEmailAccountDto {
    pub email_address: String,
    pub display_name: Option<String>,
    pub imap_host: Option<String>,
    pub imap_port: Option<i32>,
    pub imap_secure: Option<bool>,
    pub imap_user: Option<String>,
    pub imap_password: Option<String>,
    pub smtp_host: Option<String>,
    pub smtp_port: Option<i32>,
    pub smtp_secure: Option<bool>,
    pub smtp_user: Option<String>,
    pub smtp_password: Option<String>,
    pub signature: Option<String>,
    pub signature_links: Option<Value>,
    pub import_mode: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UpdateEmailAccountDto {
    pub display_name: Option<String>,
    pub imap_host: Option<String>,
    pub imap_port: Option<i32>,
    pub imap_secure: Option<bool>,
    pub imap_user: Option<String>,
    pub imap_password: Option<String>,
    pub smtp_host: Option<String>,
    pub smtp_port: Option<i32>,
    pub smtp_secure: Option<bool>,
    pub smtp_user: Option<String>,
    pub smtp_password: Option<String>,
    pub signature: Option<String>,
    pub signature_links: Option<Value>,
    pub import_mode: Option<String>,
    pub is_active: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthUrlQuery {
    pub account_type: Option<String>,
    pub region: Option<String>,
    pub return_to: Option<String>,
    pub account_id: Option<Uuid>,
}

#[derive(Debug, Deserialize)]
pub struct OAuthCallbackQuery {
    pub code: Option<String>,
    pub state: Option<String>,
    pub error: Option<String>,
    pub error_description: Option<String>,
    pub location: Option<String>,
    #[serde(rename = "accounts-server")]
    pub accounts_server: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct SendEmailDto {
    pub account_id: Uuid,
    pub to: String,
    pub subject: String,
    pub text: String,
    pub lead_id: Option<Uuid>,
}
