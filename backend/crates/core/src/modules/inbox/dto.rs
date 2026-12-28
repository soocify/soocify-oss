use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ThreadAccountRef {
    pub id: Uuid,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct InboxThreadView {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub social_account_id: Option<Uuid>,
    pub email_account_id: Option<Uuid>,
    pub platform: String,
    pub channel: String,
    pub external_id: String,
    pub participant_external_id: Option<String>,
    pub participant_name: Option<String>,
    pub participant_avatar_url: Option<String>,
    pub subject: Option<String>,
    pub permalink_url: Option<String>,
    pub rating: Option<i32>,
    pub status: String,
    pub unread_count: i32,
    pub assigned_to_user_id: Option<Uuid>,
    pub assigned_to_name: Option<String>,
    pub account: Option<ThreadAccountRef>,
    pub last_message_at: Option<DateTime<Utc>>,
    pub last_message_preview: Option<String>,
    pub metadata: Value,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct InboxMessageView {
    pub id: Uuid,
    pub thread_id: Uuid,
    pub organization_id: Uuid,
    pub external_id: Option<String>,
    pub direction: String,
    pub author_name: Option<String>,
    pub author_external_id: Option<String>,
    pub text: Option<String>,
    pub media_urls: Value,
    pub parent_external_id: Option<String>,
    pub status: String,
    pub error_message: Option<String>,
    pub sent_by_user_id: Option<Uuid>,
    pub sent_at: DateTime<Utc>,
    pub metadata: Value,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct InboxThreadDetailView {
    #[serde(flatten)]
    pub thread: InboxThreadView,
    pub messages: Vec<InboxMessageView>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListThreadsQuery {
    pub platform: Option<String>,
    pub channel: Option<String>,
    pub status: Option<String>,
    pub unread: Option<bool>,
    pub unread_only: Option<bool>,
    pub assigned_to_me: Option<bool>,
    pub search: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub page: Option<i64>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ReplyThreadDto {
    pub text: String,
    pub media_urls: Option<Vec<String>>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct SetThreadStatusDto {
    pub status: String,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AssignThreadDto {
    #[serde(alias = "assignedToUserId")]
    pub user_id: Option<Uuid>,
}

#[derive(Debug, Default, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct SetAiPausedDto {
    pub paused: Option<bool>,
}

#[derive(Debug, Default, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct SyncInboxDto {
    pub since: Option<String>,
    pub platform: Option<String>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PlatformCapabilityView {
    pub platform: String,
    pub channels: Vec<String>,
}
