use std::collections::HashMap;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListHashtagsQuery {
    pub client_id: Option<Uuid>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHashtagsQuery {
    pub q: Option<String>,
    pub platform: Option<String>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct HashtagClientSummary {
    pub id: Uuid,
    pub name: String,
    pub logo_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct HashtagCollectionView {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub client_id: Option<Uuid>,
    pub name: String,
    pub hashtags: Vec<String>,
    pub use_count: i32,
    pub client: Option<HashtagClientSummary>,
    pub is_over_plan_limit: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateHashtagsDto {
    pub name: String,
    pub hashtags: Vec<String>,
    pub client_id: Option<Uuid>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UpdateHashtagsDto {
    pub name: Option<String>,
    pub hashtags: Option<Vec<String>>,
    /// Nested Option distinguishes omitted (`None`) from explicit `null` (`Some(None)`).
    #[serde(default, deserialize_with = "deserialize_optional_nullable_uuid")]
    pub client_id: Option<Option<Uuid>>,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UseHashtagsResponse {
    pub hashtags: Vec<String>,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct HashtagSearchItem {
    pub tag: String,
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub count: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub platform: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PlatformHashtagItem {
    pub tag: String,
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub count: Option<u32>,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct HashtagSearchResponse {
    pub query: String,
    pub platform: String,
    pub results: Vec<HashtagSearchItem>,
    pub by_platform: HashMap<String, Vec<PlatformHashtagItem>>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct RssFeedView {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub client_id: Option<Uuid>,
    pub name: String,
    pub url: String,
    pub template: String,
    pub category_id: Option<Uuid>,
    pub social_account_ids: Vec<Uuid>,
    pub max_age_days: i32,
    pub is_active: bool,
    pub last_fetched_at: Option<DateTime<Utc>>,
    pub last_error: Option<String>,
    pub imported_count: i32,
    pub recent_items: i64,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateFeedDto {
    pub name: String,
    pub url: String,
    pub template: Option<String>,
    pub category_id: Option<Uuid>,
    pub social_account_ids: Option<Vec<Uuid>>,
    pub max_age_days: Option<i32>,
    pub client_id: Option<Uuid>,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateFeedResponse {
    #[serde(flatten)]
    pub feed: RssFeedView,
    pub items_found: usize,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UpdateFeedDto {
    pub name: Option<String>,
    pub template: Option<String>,
    #[serde(default, deserialize_with = "deserialize_optional_nullable_uuid")]
    pub category_id: Option<Option<Uuid>>,
    pub social_account_ids: Option<Vec<Uuid>>,
    pub max_age_days: Option<i32>,
    pub is_active: Option<bool>,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ImportFeedResponse {
    pub imported: usize,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct RssFeedItemView {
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

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConvertItemResponse {
    pub item_id: Uuid,
    pub post_id: Uuid,
    pub created: bool,
}

fn deserialize_optional_nullable_uuid<'de, D>(
    deserializer: D,
) -> Result<Option<Option<Uuid>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Ok(Some(Option::<Uuid>::deserialize(deserializer)?))
}
