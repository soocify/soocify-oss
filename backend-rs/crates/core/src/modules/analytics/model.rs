use chrono::{DateTime, NaiveDate, Utc};
use serde_json::Value;
use uuid::Uuid;

#[derive(Debug, sqlx::FromRow)]
pub struct UpcomingRow {
    pub schedule_id: Uuid,
    pub post_id: Uuid,
    pub title: Option<String>,
    pub content: Option<String>,
    pub scheduled_for: DateTime<Utc>,
    pub client_id: Option<Uuid>,
    pub client_name: Option<String>,
}

#[derive(Debug, sqlx::FromRow)]
pub struct PublishedPostRow {
    pub id: Uuid,
    pub title: Option<String>,
    pub content: Option<String>,
    pub status: String,
    pub created_at: DateTime<Utc>,
    pub client_id: Option<Uuid>,
    pub client_name: Option<String>,
}

#[derive(Debug, sqlx::FromRow)]
pub struct PlatformMetricRow {
    pub post_id: Uuid,
    pub platform: Option<String>,
    pub account_name: Option<String>,
    pub analytics: Value,
}

#[derive(Debug, sqlx::FromRow)]
pub struct PostDetailRow {
    pub id: Uuid,
    pub title: Option<String>,
    pub content: Option<String>,
    pub content_type: String,
    pub media_urls: Option<Vec<String>>,
    pub created_at: DateTime<Utc>,
    pub client_id: Option<Uuid>,
    pub client_name: Option<String>,
    pub client_company_name: Option<String>,
}

#[derive(Debug, sqlx::FromRow)]
pub struct PostPlatformDetailRow {
    pub id: Uuid,
    pub social_account_id: Option<Uuid>,
    pub platform: Option<String>,
    pub account_name: Option<String>,
    pub platform_post_id: Option<String>,
    pub published_at: Option<DateTime<Utc>>,
    pub publish_status: Option<String>,
    pub analytics: Value,
}

#[derive(Debug, sqlx::FromRow)]
pub struct AccountInfoRow {
    pub id: Uuid,
    pub platform: String,
    pub account_name: String,
    pub follower_count: i32,
    pub profile_image_url: Option<String>,
}

#[derive(Debug, sqlx::FromRow)]
pub struct AccountPostRow {
    pub post_id: Uuid,
    pub title: Option<String>,
    pub content: Option<String>,
    pub content_type: String,
    pub media_urls: Option<Vec<String>>,
    pub published_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub platform_post_id: Option<String>,
    pub publish_status: Option<String>,
    pub analytics: Value,
    pub client_id: Option<Uuid>,
    pub client_name: Option<String>,
    pub client_company_name: Option<String>,
}

#[derive(Debug, sqlx::FromRow)]
pub struct SnapshotRow {
    pub snapshot_date: NaiveDate,
    pub followers: i32,
    pub following: i32,
    pub posts_count: i32,
    pub impressions: i64,
    pub reach: i64,
    pub engagements: i64,
}

#[derive(Debug, sqlx::FromRow)]
pub struct InsightPostRow {
    pub content_type: String,
    pub hashtags: Option<Vec<String>>,
    pub published_at: DateTime<Utc>,
    pub analytics: Value,
}

#[derive(Debug, sqlx::FromRow)]
pub struct PostWithPlatformRow {
    pub post_id: Uuid,
    pub title: Option<String>,
    pub content: Option<String>,
    pub content_type: String,
    pub media_urls: Option<Vec<String>>,
    pub post_created_at: DateTime<Utc>,
    pub client_id: Option<Uuid>,
    pub client_name: Option<String>,
    pub client_company_name: Option<String>,
    pub pp_id: Uuid,
    pub social_account_id: Option<Uuid>,
    pub platform: Option<String>,
    pub account_name: Option<String>,
    pub platform_post_id: Option<String>,
    pub published_at: Option<DateTime<Utc>>,
    pub analytics: Value,
}

#[derive(Debug, sqlx::FromRow)]
pub struct SnapshotAggRow {
    pub snapshot_date: NaiveDate,
    pub followers: i64,
    pub following: i64,
    pub posts_count: i64,
    pub impressions: i64,
    pub reach: i64,
    pub engagements: i64,
}
