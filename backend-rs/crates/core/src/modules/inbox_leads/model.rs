use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::Value;
use uuid::Uuid;

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct EmailThreadRow {
    pub id: Uuid,
    pub subject: Option<String>,
    pub status: String,
    pub participant_name: Option<String>,
    pub participant_external_id: Option<String>,
    pub last_message_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct ActivityThreadRow {
    pub id: Uuid,
    pub platform: String,
    pub channel: String,
    pub subject: Option<String>,
    pub participant_name: Option<String>,
    pub status: String,
    pub last_message_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct ThreadSummaryRow {
    pub id: Uuid,
    pub platform: String,
    pub channel: String,
    pub participant_name: Option<String>,
    pub participant_external_id: Option<String>,
    pub participant_avatar_url: Option<String>,
    pub last_message_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct LeadActivityMessage {
    pub id: Uuid,
    pub thread_id: Uuid,
    pub direction: String,
    pub text: Option<String>,
    pub sent_at: DateTime<Utc>,
    pub author_name: Option<String>,
    pub status: String,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct SettingsRow {
    pub auto_capture: bool,
    pub stages: Value,
    pub ignored: Value,
    pub flows: Value,
}

#[derive(Debug, Clone)]
pub struct CreateLeadParams {
    pub organization_id: Uuid,
    pub thread_id: Option<Uuid>,
    pub name: String,
    pub email: Option<String>,
    pub phone: Option<String>,
    pub company: Option<String>,
    pub job_title: Option<String>,
    pub linkedin_url: Option<String>,
    pub website: Option<String>,
    pub platform: Option<String>,
    pub channel: Option<String>,
    pub avatar_url: Option<String>,
    pub status: String,
    pub source: &'static str,
    pub value: Option<f64>,
    pub currency: Option<String>,
    pub notes: Option<String>,
    pub tags: Vec<String>,
    pub assigned_to_user_id: Option<Uuid>,
    pub created_by_user_id: Uuid,
}

#[derive(Debug, Clone)]
pub struct UpdateLeadParams {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub name: String,
    pub email: Option<String>,
    pub phone: Option<String>,
    pub company: Option<String>,
    pub job_title: Option<String>,
    pub linkedin_url: Option<String>,
    pub website: Option<String>,
    pub status: String,
    pub value: Option<f64>,
    pub currency: Option<String>,
    pub notes: Option<String>,
    pub tags: Vec<String>,
    pub assigned_to_user_id: Option<Uuid>,
    pub last_contact_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone)]
pub struct CreateLeadFromThreadParams {
    pub organization_id: Uuid,
    pub thread_id: Uuid,
    pub name: String,
    pub email: Option<String>,
    pub platform: String,
    pub channel: String,
    pub avatar_url: Option<String>,
    pub status: String,
    pub created_by_user_id: Uuid,
    pub last_message_at: Option<DateTime<Utc>>,
}
