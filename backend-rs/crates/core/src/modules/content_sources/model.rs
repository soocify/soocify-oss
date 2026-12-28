use chrono::{DateTime, Utc};
use serde_json::Value;
use uuid::Uuid;

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct HashtagCollectionRow {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub client_id: Option<Uuid>,
    pub name: String,
    pub hashtags: Vec<String>,
    pub use_count: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub client_name: Option<String>,
    pub client_logo_url: Option<String>,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct HashtagSetCompactRow {
    pub hashtags: Vec<String>,
    pub use_count: i32,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct PostHashtagSourceRow {
    pub post_content: Option<String>,
    pub post_hashtags: Option<Vec<String>>,
    pub account_platform: Option<String>,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct RssFeedRow {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub client_id: Option<Uuid>,
    pub name: String,
    pub url: String,
    pub template: String,
    pub category_id: Option<Uuid>,
    pub social_account_ids: Value,
    pub max_age_days: i32,
    pub is_active: bool,
    pub last_fetched_at: Option<DateTime<Utc>>,
    pub last_error: Option<String>,
    pub imported_count: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub recent_items: i64,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct RssFeedItemRow {
    pub id: Uuid,
    pub feed_id: Uuid,
    pub guid: String,
    pub title: Option<String>,
    pub link: Option<String>,
    pub published_at: Option<DateTime<Utc>>,
    pub post_id: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}
