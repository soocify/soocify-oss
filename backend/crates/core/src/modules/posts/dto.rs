use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;
use uuid::Uuid;

use super::model::{PostPlatformView, PostRow, PostScheduleView};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PostWithRelations {
    #[serde(flatten)]
    pub post: PostRow,
    pub platforms: Vec<PostPlatformView>,
    pub schedules: Vec<PostScheduleView>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListPostsQuery {
    pub status: Option<String>,
    pub client_id: Option<Uuid>,
    pub search: Option<String>,
    pub page: Option<i64>,
    pub limit: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduledQuery {
    pub start_date: Option<DateTime<Utc>>,
    pub end_date: Option<DateTime<Utc>>,
    pub client_id: Option<Uuid>,
    pub status: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreatePostDto {
    pub title: Option<String>,
    pub content: Option<String>,
    pub content_type: Option<String>,
    pub media_urls: Option<Vec<String>>,
    pub hashtags: Option<Vec<String>>,
    pub mentions: Option<Vec<String>>,
    pub link_url: Option<String>,
    pub client_id: Option<Uuid>,
    pub category_id: Option<Uuid>,
    pub first_comment: Option<String>,
    pub platforms: Option<Vec<Uuid>>,
    pub metadata: Option<Value>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct SchedulePostDto {
    pub title: Option<String>,
    pub content: Option<String>,
    pub content_type: Option<String>,
    pub media_urls: Option<Vec<String>>,
    pub hashtags: Option<Vec<String>>,
    pub mentions: Option<Vec<String>>,
    pub link_url: Option<String>,
    pub client_id: Option<Uuid>,
    pub category_id: Option<Uuid>,
    pub first_comment: Option<String>,
    pub platforms: Option<Vec<Uuid>>,
    pub scheduled_for: DateTime<Utc>,
    pub timezone: Option<String>,
    pub frequency: Option<String>,
    pub frequency_details: Option<Value>,
    pub end_date: Option<NaiveDate>,
    pub metadata: Option<Value>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UpdatePostDto {
    pub title: Option<String>,
    pub content: Option<String>,
    pub content_type: Option<String>,
    pub media_urls: Option<Vec<String>>,
    pub hashtags: Option<Vec<String>>,
    pub mentions: Option<Vec<String>>,
    pub link_url: Option<String>,
    pub status: Option<String>,
    pub category_id: Option<Uuid>,
    pub first_comment: Option<String>,
    pub platforms: Option<Vec<Uuid>>,
    pub scheduled_for: Option<DateTime<Utc>>,
    pub timezone: Option<String>,
    pub frequency: Option<String>,
    pub metadata: Option<Value>,
}

#[derive(Debug, Deserialize)]
pub struct RejectDto {
    pub reason: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateContentPlanDto {
    pub planned_date: DateTime<Utc>,
    pub title: Option<String>,
    pub description: Option<String>,
    pub client_id: Option<Uuid>,
    pub platforms: Option<Value>,
    pub timezone: Option<String>,
    pub frequency: Option<String>,
    pub frequency_details: Option<Value>,
    pub end_date: Option<NaiveDate>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateContentPlanDto {
    pub planned_date: Option<DateTime<Utc>>,
    pub title: Option<String>,
    pub description: Option<String>,
    pub platforms: Option<Value>,
    pub timezone: Option<String>,
    pub frequency: Option<String>,
    pub is_active: Option<bool>,
}
