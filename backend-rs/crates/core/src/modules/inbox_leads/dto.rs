use chrono::{DateTime, Utc};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct InboxLeadView {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub thread_id: Option<Uuid>,
    pub name: String,
    pub email: Option<String>,
    pub phone: Option<String>,
    pub company: Option<String>,
    pub job_title: Option<String>,
    pub linkedin_url: Option<String>,
    pub website: Option<String>,
    pub platform: Option<String>,
    pub channel: Option<String>,
    pub avatar_url: Option<String>,
    pub status: String,
    pub source: String,
    pub value: Option<f64>,
    pub currency: Option<String>,
    pub notes: Option<String>,
    pub tags: Vec<String>,
    pub assigned_to_user_id: Option<Uuid>,
    pub created_by_user_id: Option<Uuid>,
    pub last_contact_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct LeadStage {
    pub key: String,
    pub label: String,
    pub color: String,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct LeadSettingsView {
    pub auto_capture: bool,
    pub stages: Vec<LeadStage>,
    pub ignored: Vec<String>,
    pub flows: Value,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListLeadsQuery {
    pub status: Option<String>,
    pub search: Option<String>,
    pub assigned_to_user_id: Option<Uuid>,
    pub page: Option<i64>,
    pub limit: Option<i64>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateLeadDto {
    pub name: String,
    pub thread_id: Option<Uuid>,
    pub email: Option<String>,
    pub phone: Option<String>,
    pub company: Option<String>,
    pub job_title: Option<String>,
    pub linkedin_url: Option<String>,
    pub website: Option<String>,
    pub platform: Option<String>,
    pub channel: Option<String>,
    pub avatar_url: Option<String>,
    pub status: Option<String>,
    pub source: Option<String>,
    pub value: Option<f64>,
    pub currency: Option<String>,
    pub notes: Option<String>,
    pub tags: Option<Vec<String>>,
    pub assigned_to_user_id: Option<Uuid>,
}

fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Deserialize::deserialize(deserializer).map(Some)
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UpdateLeadDto {
    pub name: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub email: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub phone: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub company: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub job_title: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub linkedin_url: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub website: Option<Option<String>>,
    pub status: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub value: Option<Option<f64>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub currency: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub notes: Option<Option<String>>,
    pub tags: Option<Vec<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub assigned_to_user_id: Option<Option<Uuid>>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct LeadStageInput {
    pub key: Option<String>,
    pub label: String,
    pub color: Option<String>,
    pub kind: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UpdateLeadSettingsDto {
    pub auto_capture: Option<bool>,
    pub stages: Option<Vec<LeadStageInput>>,
    pub ignored: Option<Vec<String>>,
    pub flows: Option<Value>,
    pub move_removed_to: Option<String>,
}
