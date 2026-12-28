use chrono::{DateTime, Utc};
use serde::Serialize;
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CompetitorPostRow {
    pub id: Uuid,
    pub competitor_id: Uuid,
    pub organization_id: Uuid,
    pub external_id: String,
    pub caption: Option<String>,
    pub permalink: Option<String>,
    pub media_url: Option<String>,
    pub likes: i32,
    pub comments: i32,
    pub shares: i32,
    pub views: i64,
    pub published_at: DateTime<Utc>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, sqlx::FromRow)]
pub struct OwnAccountIdFollowersRow {
    pub id: Uuid,
    pub follower_count: i32,
}

#[derive(Debug, sqlx::FromRow)]
pub struct OwnAccountRow {
    pub id: Uuid,
    pub account_name: String,
    pub follower_count: i32,
}
