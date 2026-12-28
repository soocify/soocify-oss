use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;
use uuid::Uuid;

use super::model::InAppNotificationRow;

#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct InAppNotificationView {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub user_id: Uuid,
    #[serde(rename = "type")]
    pub notification_type: String,
    pub title: String,
    pub body: Option<String>,
    pub link: Option<String>,
    pub read_at: Option<DateTime<Utc>>,
    pub metadata: Value,
    /// Alias of `metadata` matching the frontend `NotificationBell` contract.
    pub data: Value,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl From<InAppNotificationRow> for InAppNotificationView {
    fn from(r: InAppNotificationRow) -> Self {
        let data = r.metadata.clone();
        Self {
            id: r.id,
            organization_id: r.organization_id,
            user_id: r.user_id,
            notification_type: r.notification_type,
            title: r.title,
            body: r.body,
            link: r.link,
            read_at: r.read_at,
            metadata: r.metadata,
            data,
            created_at: r.created_at,
            updated_at: r.updated_at,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", default)]
pub struct NotificationPreferences {
    pub email_notifications: bool,
    pub post_published: bool,
    pub post_failed: bool,
    pub weekly_report: bool,
    pub monthly_report: bool,
    pub marketing_emails: bool,
    pub ai_assistant_replies: bool,
    pub push_notifications: bool,
    pub push_post_published: bool,
    pub push_post_failed: bool,
    pub push_approval_requested: bool,
    pub push_approval_decided: bool,
    pub push_ai_generation_ready: bool,
    pub push_ai_assistant_reply: bool,
    pub push_inbox_message: bool,
    pub push_new_follower: bool,
    pub push_moderation_outcome: bool,
    /// Extension preference keys registered by optional add-ons, preserved transparently.
    #[serde(flatten, default)]
    pub extra: std::collections::BTreeMap<String, Value>,
}

impl Default for NotificationPreferences {
    fn default() -> Self {
        Self {
            email_notifications: true,
            post_published: true,
            post_failed: true,
            weekly_report: true,
            monthly_report: false,
            marketing_emails: false,
            ai_assistant_replies: true,
            push_notifications: true,
            push_post_published: true,
            push_post_failed: true,
            push_approval_requested: true,
            push_approval_decided: true,
            push_ai_generation_ready: true,
            push_ai_assistant_reply: true,
            push_inbox_message: true,
            push_new_follower: true,
            push_moderation_outcome: true,
            extra: std::collections::BTreeMap::new(),
        }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UpdateNotificationPreferencesDto {
    pub email_notifications: Option<bool>,
    pub post_published: Option<bool>,
    pub post_failed: Option<bool>,
    pub weekly_report: Option<bool>,
    pub monthly_report: Option<bool>,
    pub marketing_emails: Option<bool>,
    pub ai_assistant_replies: Option<bool>,
    pub push_notifications: Option<bool>,
    pub push_post_published: Option<bool>,
    pub push_post_failed: Option<bool>,
    pub push_approval_requested: Option<bool>,
    pub push_approval_decided: Option<bool>,
    pub push_ai_generation_ready: Option<bool>,
    pub push_ai_assistant_reply: Option<bool>,
    pub push_inbox_message: Option<bool>,
    pub push_new_follower: Option<bool>,
    pub push_moderation_outcome: Option<bool>,
    #[serde(flatten, default)]
    pub extra: std::collections::BTreeMap<String, Value>,
}

impl NotificationPreferences {
    pub fn apply_patch(&mut self, patch: UpdateNotificationPreferencesDto) {
        if let Some(v) = patch.email_notifications {
            self.email_notifications = v;
        }
        if let Some(v) = patch.post_published {
            self.post_published = v;
        }
        if let Some(v) = patch.post_failed {
            self.post_failed = v;
        }
        if let Some(v) = patch.weekly_report {
            self.weekly_report = v;
        }
        if let Some(v) = patch.monthly_report {
            self.monthly_report = v;
        }
        if let Some(v) = patch.marketing_emails {
            self.marketing_emails = v;
        }
        if let Some(v) = patch.ai_assistant_replies {
            self.ai_assistant_replies = v;
        }
        if let Some(v) = patch.push_notifications {
            self.push_notifications = v;
        }
        if let Some(v) = patch.push_post_published {
            self.push_post_published = v;
        }
        if let Some(v) = patch.push_post_failed {
            self.push_post_failed = v;
        }
        if let Some(v) = patch.push_approval_requested {
            self.push_approval_requested = v;
        }
        if let Some(v) = patch.push_approval_decided {
            self.push_approval_decided = v;
        }
        if let Some(v) = patch.push_ai_generation_ready {
            self.push_ai_generation_ready = v;
        }
        if let Some(v) = patch.push_ai_assistant_reply {
            self.push_ai_assistant_reply = v;
        }
        if let Some(v) = patch.push_inbox_message {
            self.push_inbox_message = v;
        }
        if let Some(v) = patch.push_new_follower {
            self.push_new_follower = v;
        }
        if let Some(v) = patch.push_moderation_outcome {
            self.push_moderation_outcome = v;
        }
        for (k, v) in patch.extra {
            self.extra.insert(k, v);
        }
    }
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct NotificationDeviceView {
    pub id: Uuid,
    pub user_id: Uuid,
    pub organization_id: Uuid,
    pub endpoint: String,
    pub platform: String,
    pub keys: Value,
    pub device_name: Option<String>,
    pub app_version: Option<String>,
    pub is_active: bool,
    pub last_seen_at: DateTime<Utc>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListNotificationsQuery {
    pub page: Option<i64>,
    pub limit: Option<i64>,
    pub before: Option<DateTime<Utc>>,
    pub unread_only: Option<bool>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct RegisterDeviceDto {
    #[serde(alias = "token")]
    pub endpoint: String,
    pub platform: Option<String>,
    pub keys: Option<Value>,
    pub device_name: Option<String>,
    pub app_version: Option<String>,
}

#[derive(Debug, Default, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UnregisterDeviceDto {
    #[serde(alias = "token")]
    pub endpoint: Option<String>,
    pub id: Option<Uuid>,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AiAssistantReplyDto {
    pub request: String,
    #[serde(default)]
    pub reply: String,
    #[serde(default)]
    pub done: Vec<String>,
    #[serde(default)]
    pub failed: Vec<String>,
    pub status: Option<String>,
    pub project_id: Option<String>,
    pub project_name: Option<String>,
}
