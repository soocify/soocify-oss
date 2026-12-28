use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct DiscordAccountRow {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub client_id: Option<Uuid>,
    pub account_id: String,
    pub account_name: String,
    pub profile_image_url: Option<String>,
    pub follower_count: i32,
    pub is_active: bool,
    pub metadata: Value,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl DiscordAccountRow {
    pub fn default_channel_id(&self) -> Option<&str> {
        self.metadata
            .get("channelId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
    }

    pub fn default_channel_name(&self) -> Option<&str> {
        self.metadata
            .get("channelName")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
    }

    pub fn manage_enabled(&self) -> bool {
        self.metadata
            .get("manage")
            .and_then(Value::as_bool)
            .unwrap_or(false)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiscordOAuthState {
    pub o: Uuid,
    pub u: Uuid,
    pub c: Option<Uuid>,
    pub m: bool,
    pub n: String,
    pub t: i64,
}

#[derive(Debug, Clone)]
pub struct ConnectedDiscordSummary {
    pub id: Uuid,
    pub platform: &'static str,
    pub account_name: String,
}
