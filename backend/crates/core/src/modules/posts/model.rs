use chrono::{DateTime, NaiveDate, Utc};
use serde::Serialize;
use serde_json::Value;
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PostRow {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub client_id: Option<Uuid>,
    pub created_by: Option<Uuid>,
    pub title: Option<String>,
    pub content: Option<String>,
    pub content_type: String,
    pub media_urls: Option<Vec<String>>,
    pub hashtags: Option<Vec<String>>,
    pub mentions: Option<Vec<String>>,
    pub link_url: Option<String>,
    pub status: String,
    pub is_template: bool,
    pub template_name: Option<String>,
    pub category_id: Option<Uuid>,
    pub first_comment: Option<String>,
    pub metadata: Value,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PostPlatformView {
    pub id: Uuid,
    pub post_id: Uuid,
    pub social_account_id: Option<Uuid>,
    pub platform_specific_content: Option<String>,
    pub is_enabled: bool,
    pub platform_post_id: Option<String>,
    pub published_at: Option<DateTime<Utc>>,
    pub publish_status: Option<String>,
    pub error_message: Option<String>,
    pub published_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PostScheduleView {
    pub id: Uuid,
    pub post_id: Uuid,
    pub scheduled_for: DateTime<Utc>,
    pub timezone: String,
    pub frequency: String,
    pub frequency_details: Value,
    pub end_date: Option<NaiveDate>,
    pub is_active: bool,
    pub last_run_at: Option<DateTime<Utc>>,
    pub next_run_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ContentPlanView {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub client_id: Option<Uuid>,
    pub created_by_id: Uuid,
    pub planned_date: DateTime<Utc>,
    pub title: Option<String>,
    pub description: Option<String>,
    pub platforms: Value,
    pub is_fulfilled: bool,
    pub fulfilled_by_post_id: Option<Uuid>,
    pub fulfilled_at: Option<DateTime<Utc>>,
    pub timezone: String,
    pub frequency: String,
    pub frequency_details: Value,
    pub end_date: Option<NaiveDate>,
    pub is_active: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, sqlx::FromRow)]
pub struct ScheduledPostJoinedRow {
    pub id: Uuid,
    pub title: Option<String>,
    pub content: Option<String>,
    pub status: String,
    pub scheduled_for: DateTime<Utc>,
    pub frequency: String,
    pub frequency_details: Value,
    pub end_date: Option<NaiveDate>,
    pub timezone: String,
    pub client_id: Option<Uuid>,
    pub client_name: Option<String>,
    pub client_company_name: Option<String>,
    pub category_id: Option<Uuid>,
    pub category_name: Option<String>,
    pub category_color: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}
