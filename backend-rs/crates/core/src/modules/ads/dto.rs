use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AdAccountView {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub client_id: Option<Uuid>,
    pub platform: String,
    pub external_account_id: String,
    pub name: String,
    pub currency: String,
    pub status: String,
    pub daily_spend_limit: Option<f64>,
    pub metadata: Value,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AdCampaignView {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub ad_account_id: Uuid,
    pub external_campaign_id: Option<String>,
    pub name: String,
    pub objective: String,
    pub status: String,
    pub daily_budget: Option<f64>,
    pub lifetime_budget: Option<f64>,
    pub currency: String,
    pub start_time: Option<DateTime<Utc>>,
    pub end_time: Option<DateTime<Utc>>,
    pub metrics: Value,
    pub metadata: Value,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListAdAccountsQuery {
    pub platform: Option<String>,
    pub client_id: Option<Uuid>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateAdAccountDto {
    pub platform: String,
    pub external_account_id: Option<String>,
    pub name: String,
    pub client_id: Option<Uuid>,
    pub currency: Option<String>,
    pub status: Option<String>,
    pub access_token: Option<String>,
    pub refresh_token: Option<String>,
    pub daily_spend_limit: Option<f64>,
    pub metadata: Option<Value>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListAdCampaignsQuery {
    pub ad_account_id: Option<Uuid>,
    pub status: Option<String>,
    pub platform: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateAdCampaignDto {
    pub ad_account_id: Uuid,
    pub external_campaign_id: Option<String>,
    pub name: String,
    pub objective: Option<String>,
    pub status: Option<String>,
    pub daily_budget: Option<f64>,
    pub lifetime_budget: Option<f64>,
    pub currency: Option<String>,
    pub start_time: Option<DateTime<Utc>>,
    pub end_time: Option<DateTime<Utc>>,
    pub metrics: Option<Value>,
    pub metadata: Option<Value>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAdCampaignDto {
    pub name: Option<String>,
    pub objective: Option<String>,
    pub status: Option<String>,
    pub daily_budget: Option<f64>,
    pub lifetime_budget: Option<f64>,
    pub currency: Option<String>,
    pub start_time: Option<DateTime<Utc>>,
    pub end_time: Option<DateTime<Utc>>,
    pub metrics: Option<Value>,
    pub metadata: Option<Value>,
}
