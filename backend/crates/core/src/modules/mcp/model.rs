use chrono::{DateTime, Utc};
use serde::Serialize;
use uuid::Uuid;

#[derive(Debug, Clone)]
pub struct McpCaller {
    pub organization_id: Uuid,
    pub user_id: Option<Uuid>,
    pub scopes: Vec<String>,
}

impl McpCaller {
    pub fn assert_scope(&self, required: &str) -> Result<(), String> {
        let resource = required.split(':').next().unwrap_or(required);
        let wildcard = format!("{resource}:*");
        let allowed = self
            .scopes
            .iter()
            .any(|s| s == "*" || s == required || s == &wildcard);
        if allowed {
            Ok(())
        } else {
            Err(format!(
                "This key does not have the \"{required}\" scope required for this tool."
            ))
        }
    }
}

#[derive(Debug, sqlx::FromRow)]
pub struct ApiKeyAuthRow {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub created_by_id: Option<Uuid>,
    pub scopes: Vec<String>,
    pub expires_at: Option<DateTime<Utc>>,
}

#[derive(Debug, sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRow {
    pub id: Uuid,
    pub name: String,
    pub slug: String,
    pub account_type: String,
    pub timezone: String,
    pub language: Option<String>,
    pub website: Option<String>,
}

#[derive(Debug, sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SocialAccountRow {
    pub id: Uuid,
    pub platform: String,
    pub account_name: String,
    pub account_id: String,
    pub profile_image_url: Option<String>,
    pub follower_count: i32,
    pub is_active: bool,
    pub needs_reconnect: bool,
}

#[derive(Debug, sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PostSummaryRow {
    pub id: Uuid,
    pub title: Option<String>,
    pub content: Option<String>,
    pub content_type: String,
    pub status: String,
    pub media_urls: Option<Vec<String>>,
    pub hashtags: Option<Vec<String>>,
    pub link_url: Option<String>,
    pub category_id: Option<Uuid>,
    pub first_comment: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatedPostRow {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub title: Option<String>,
    pub content: Option<String>,
    pub content_type: String,
    pub status: String,
    pub media_urls: Option<Vec<String>>,
    pub hashtags: Option<Vec<String>>,
    pub link_url: Option<String>,
    pub category_id: Option<Uuid>,
    pub first_comment: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryRow {
    pub id: Uuid,
    pub name: String,
    pub description: Option<String>,
    pub color: String,
    pub recycle: bool,
    pub is_active: bool,
    pub sort_order: i32,
}

#[derive(Debug, sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CategorySlotRow {
    pub id: Uuid,
    pub category_id: Uuid,
    pub day_of_week: i32,
    pub time_of_day: String,
    pub is_active: bool,
}

#[derive(Debug, sqlx::FromRow)]
pub struct ShortLinkRow {
    pub id: Uuid,
    pub code: String,
    pub target_url: String,
    pub original_url: Option<String>,
    pub post_id: Option<Uuid>,
    pub label: Option<String>,
    pub click_count: i32,
    pub last_clicked_at: Option<DateTime<Utc>>,
    pub is_active: bool,
    pub created_at: DateTime<Utc>,
}

pub struct CreateDraftPostParams<'a> {
    pub organization_id: Uuid,
    pub user_id: Option<Uuid>,
    pub title: Option<String>,
    pub content: &'a str,
    pub content_type: &'static str,
    pub media_urls: Option<Vec<String>>,
    pub hashtags: Option<Vec<String>>,
    pub link_url: Option<String>,
    pub category_id: Option<Uuid>,
    pub first_comment: Option<String>,
    pub account_ids: Vec<Uuid>,
}

pub struct SchedulePostParams<'a> {
    pub organization_id: Uuid,
    pub user_id: Option<Uuid>,
    pub title: Option<String>,
    pub content: &'a str,
    pub media_urls: Option<Vec<String>>,
    pub link_url: Option<String>,
    pub category_id: Option<Uuid>,
    pub first_comment: Option<String>,
    pub scheduled_for: DateTime<Utc>,
    pub timezone: &'a str,
    pub frequency: &'static str,
    pub account_ids: Vec<Uuid>,
}
