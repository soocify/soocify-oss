use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AiContentProfileView {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub client_id: Option<Uuid>,
    pub social_account_id: Option<Uuid>,
    pub industry: Option<String>,
    pub website_url: Option<String>,
    pub brand_voice: Option<String>,
    pub audience: Option<String>,
    pub default_cta: Option<String>,
    pub banned_words: Vec<String>,
    pub languages: Vec<String>,
    pub emoji_policy: String,
    pub extra_context: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileQuery {
    pub client_id: Option<Uuid>,
    pub social_account_id: Option<Uuid>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAiProfileDto {
    pub client_id: Option<Uuid>,
    pub social_account_id: Option<Uuid>,
    pub industry: Option<String>,
    pub website_url: Option<String>,
    pub brand_voice: Option<String>,
    pub audience: Option<String>,
    pub default_cta: Option<String>,
    pub banned_words: Option<Vec<String>>,
    pub languages: Option<Vec<String>>,
    pub emoji_policy: Option<String>,
    pub extra_context: Option<String>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AiTemplateView {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub name: String,
    pub description: Option<String>,
    pub modality: String,
    pub prompt_template: String,
    pub variables: Value,
    pub created_by_id: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateAiTemplateDto {
    pub name: String,
    pub description: Option<String>,
    pub modality: Option<String>,
    #[serde(alias = "prompt")]
    pub prompt_template: String,
    pub variables: Option<Value>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAiTemplateDto {
    pub name: Option<String>,
    pub description: Option<String>,
    pub modality: Option<String>,
    #[serde(alias = "prompt")]
    pub prompt_template: Option<String>,
    pub variables: Option<Value>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AiGenerationView {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub user_id: Option<Uuid>,
    pub modality: String,
    pub status: String,
    pub prompt: String,
    pub platform: Option<String>,
    pub model: Option<String>,
    pub outputs: Value,
    pub credits_spent: i32,
    pub cost_usd: f64,
    pub duration_ms: Option<i32>,
    pub params: Value,
    pub error_message: Option<String>,
    pub finished_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AiGenerateResponse {
    #[serde(flatten)]
    pub generation: AiGenerationView,
    pub text: String,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct GenerateContentDto {
    pub prompt: String,
    pub modality: Option<String>,
    pub platform: Option<String>,
    pub variants: Option<i32>,
    pub language: Option<String>,
    pub template_id: Option<Uuid>,
    pub client_id: Option<Uuid>,
    pub social_account_id: Option<Uuid>,
    pub model: Option<String>,
    pub params: Option<Value>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListGenerationsQuery {
    pub limit: Option<i64>,
    pub modality: Option<String>,
    pub status: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageQuery {
    pub days: Option<i32>,
}
