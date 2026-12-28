use chrono::{DateTime, Utc};
use serde_json::Value;
use uuid::Uuid;

use super::dto::{InboxThreadView, ThreadAccountRef};

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct ThreadJoinRow {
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
    pub last_message_at: Option<DateTime<Utc>>,
    pub last_message_preview: Option<String>,
    pub metadata: Value,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub assignee_first_name: Option<String>,
    pub assignee_last_name: Option<String>,
    pub social_account_name: Option<String>,
    pub email_account_name: Option<String>,
}

impl From<ThreadJoinRow> for InboxThreadView {
    fn from(r: ThreadJoinRow) -> Self {
        let assigned_to_name = match (r.assignee_first_name, r.assignee_last_name) {
            (Some(f), Some(l)) => {
                let full = format!("{f} {l}").trim().to_string();
                if full.is_empty() {
                    None
                } else {
                    Some(full)
                }
            }
            (Some(f), None) if !f.trim().is_empty() => Some(f),
            (None, Some(l)) if !l.trim().is_empty() => Some(l),
            _ => None,
        };
        let account = if let Some(sid) = r.social_account_id {
            r.social_account_name
                .map(|name| ThreadAccountRef { id: sid, name })
        } else if let Some(eid) = r.email_account_id {
            r.email_account_name
                .map(|name| ThreadAccountRef { id: eid, name })
        } else {
            None
        };

        Self {
            id: r.id,
            organization_id: r.organization_id,
            social_account_id: r.social_account_id,
            email_account_id: r.email_account_id,
            platform: r.platform,
            channel: r.channel,
            external_id: r.external_id,
            participant_external_id: r.participant_external_id,
            participant_name: r.participant_name,
            participant_avatar_url: r.participant_avatar_url,
            subject: r.subject,
            permalink_url: r.permalink_url,
            rating: r.rating,
            status: r.status,
            unread_count: r.unread_count,
            assigned_to_user_id: r.assigned_to_user_id,
            assigned_to_name,
            account,
            last_message_at: r.last_message_at,
            last_message_preview: r.last_message_preview,
            metadata: r.metadata,
            created_at: r.created_at,
            updated_at: r.updated_at,
        }
    }
}

#[derive(Debug, Clone)]
pub struct ListThreadsFilter {
    pub platform: Option<String>,
    pub channel: Option<String>,
    pub status: Option<String>,
    pub unread_only: bool,
    pub assigned_to_user_id: Option<Uuid>,
    pub search_pattern: Option<String>,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct UnreadRow {
    pub channel: String,
    pub threads: i64,
    pub messages: i64,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct PlatformLastSync {
    pub platform: String,
    pub last_synced_at: Option<DateTime<Utc>>,
}
