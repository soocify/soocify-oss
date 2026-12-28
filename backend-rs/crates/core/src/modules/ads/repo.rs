use chrono::{DateTime, Utc};
use serde_json::Value;
use sqlx::PgPool;
use uuid::Uuid;

use super::dto::{AdAccountView, AdCampaignView};

pub async fn active_account_counts_by_platform(
    pool: &PgPool,
    organization_id: Uuid,
) -> Result<Vec<(String, i64)>, sqlx::Error> {
    sqlx::query_as(
        r#"
        SELECT LOWER(platform) AS platform, COUNT(*)::bigint AS account_count
          FROM ad_accounts
         WHERE organization_id = $1 AND status = 'active'
         GROUP BY LOWER(platform)
        "#,
    )
    .bind(organization_id)
    .fetch_all(pool)
    .await
}

pub async fn list_all_accounts(
    pool: &PgPool,
    organization_id: Uuid,
) -> Result<Vec<AdAccountView>, sqlx::Error> {
    sqlx::query_as(
        r#"
        SELECT id, organization_id, client_id, platform, external_account_id, name, currency,
               status, daily_spend_limit::double precision AS daily_spend_limit,
               metadata, created_at, updated_at
          FROM ad_accounts
         WHERE organization_id = $1
         ORDER BY created_at DESC
        "#,
    )
    .bind(organization_id)
    .fetch_all(pool)
    .await
}

pub async fn list_all_campaigns_by_updated(
    pool: &PgPool,
    organization_id: Uuid,
) -> Result<Vec<AdCampaignView>, sqlx::Error> {
    sqlx::query_as(
        r#"
        SELECT id, organization_id, ad_account_id, external_campaign_id, name, objective, status,
               daily_budget::double precision AS daily_budget,
               lifetime_budget::double precision AS lifetime_budget,
               currency, start_time, end_time, metrics, metadata, created_at, updated_at
          FROM ad_campaigns
         WHERE organization_id = $1
         ORDER BY updated_at DESC
        "#,
    )
    .bind(organization_id)
    .fetch_all(pool)
    .await
}

pub async fn list_accounts(
    pool: &PgPool,
    organization_id: Uuid,
    platform: Option<&str>,
    client_id: Option<Uuid>,
) -> Result<Vec<AdAccountView>, sqlx::Error> {
    sqlx::query_as(
        r#"
        SELECT id, organization_id, client_id, platform, external_account_id, name, currency,
               status, daily_spend_limit::double precision AS daily_spend_limit,
               metadata, created_at, updated_at
          FROM ad_accounts
         WHERE organization_id = $1
           AND ($2::text IS NULL OR LOWER(platform) = $2)
           AND ($3::uuid IS NULL OR client_id = $3)
         ORDER BY created_at DESC
        "#,
    )
    .bind(organization_id)
    .bind(platform)
    .bind(client_id)
    .fetch_all(pool)
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn insert_account(
    pool: &PgPool,
    organization_id: Uuid,
    client_id: Option<Uuid>,
    platform: &str,
    external_account_id: &str,
    name: &str,
    currency: &str,
    status: &str,
    access_token: Option<String>,
    refresh_token: Option<String>,
    daily_spend_limit: Option<f64>,
    metadata: Option<Value>,
) -> Result<AdAccountView, sqlx::Error> {
    sqlx::query_as(
        r#"
        INSERT INTO ad_accounts (
            organization_id, client_id, platform, external_account_id, name, currency,
            status, access_token, refresh_token, daily_spend_limit, metadata
        )
        VALUES (
            $1, $2, $3, $4, $5, $6, $7, $8, $9,
            ($10::double precision)::numeric,
            COALESCE($11, '{}'::jsonb)
        )
        RETURNING id, organization_id, client_id, platform, external_account_id, name, currency,
                  status, daily_spend_limit::double precision AS daily_spend_limit,
                  metadata, created_at, updated_at
        "#,
    )
    .bind(organization_id)
    .bind(client_id)
    .bind(platform)
    .bind(external_account_id)
    .bind(name)
    .bind(currency)
    .bind(status)
    .bind(access_token)
    .bind(refresh_token)
    .bind(daily_spend_limit)
    .bind(metadata)
    .fetch_one(pool)
    .await
}

pub async fn delete_account(
    pool: &PgPool,
    id: Uuid,
    organization_id: Uuid,
) -> Result<u64, sqlx::Error> {
    let res = sqlx::query("DELETE FROM ad_accounts WHERE id = $1 AND organization_id = $2")
        .bind(id)
        .bind(organization_id)
        .execute(pool)
        .await?;
    Ok(res.rows_affected())
}

pub async fn list_campaigns(
    pool: &PgPool,
    organization_id: Uuid,
    ad_account_id: Option<Uuid>,
    status: Option<&str>,
    platform: Option<&str>,
) -> Result<Vec<AdCampaignView>, sqlx::Error> {
    sqlx::query_as(
        r#"
        SELECT c.id, c.organization_id, c.ad_account_id, c.external_campaign_id, c.name,
               c.objective, c.status,
               c.daily_budget::double precision AS daily_budget,
               c.lifetime_budget::double precision AS lifetime_budget,
               c.currency, c.start_time, c.end_time, c.metrics, c.metadata,
               c.created_at, c.updated_at
          FROM ad_campaigns c
          JOIN ad_accounts a ON a.id = c.ad_account_id
         WHERE c.organization_id = $1
           AND ($2::uuid IS NULL OR c.ad_account_id = $2)
           AND ($3::text IS NULL OR LOWER(c.status) = $3)
           AND ($4::text IS NULL OR LOWER(a.platform) = $4)
         ORDER BY c.created_at DESC
        "#,
    )
    .bind(organization_id)
    .bind(ad_account_id)
    .bind(status)
    .bind(platform)
    .fetch_all(pool)
    .await
}

pub async fn find_account_budget(
    pool: &PgPool,
    ad_account_id: Uuid,
    organization_id: Uuid,
) -> Result<Option<(String, Option<f64>)>, sqlx::Error> {
    sqlx::query_as(
        r#"
        SELECT currency, daily_spend_limit::double precision AS daily_spend_limit
          FROM ad_accounts
         WHERE id = $1 AND organization_id = $2
         LIMIT 1
        "#,
    )
    .bind(ad_account_id)
    .bind(organization_id)
    .fetch_optional(pool)
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn insert_campaign(
    pool: &PgPool,
    organization_id: Uuid,
    ad_account_id: Uuid,
    external_campaign_id: Option<String>,
    name: &str,
    objective: &str,
    status: &str,
    daily_budget: Option<f64>,
    lifetime_budget: Option<f64>,
    currency: &str,
    start_time: Option<DateTime<Utc>>,
    end_time: Option<DateTime<Utc>>,
    metrics: Option<Value>,
    metadata: Option<Value>,
) -> Result<AdCampaignView, sqlx::Error> {
    sqlx::query_as(
        r#"
        INSERT INTO ad_campaigns (
            organization_id, ad_account_id, external_campaign_id, name, objective, status,
            daily_budget, lifetime_budget, currency, start_time, end_time, metrics, metadata
        )
        VALUES (
            $1, $2, $3, $4, $5, $6,
            ($7::double precision)::numeric,
            ($8::double precision)::numeric,
            $9, $10, $11,
            COALESCE($12, '{}'::jsonb),
            COALESCE($13, '{}'::jsonb)
        )
        RETURNING id, organization_id, ad_account_id, external_campaign_id, name, objective,
                  status,
                  daily_budget::double precision AS daily_budget,
                  lifetime_budget::double precision AS lifetime_budget,
                  currency, start_time, end_time, metrics, metadata, created_at, updated_at
        "#,
    )
    .bind(organization_id)
    .bind(ad_account_id)
    .bind(external_campaign_id)
    .bind(name)
    .bind(objective)
    .bind(status)
    .bind(daily_budget)
    .bind(lifetime_budget)
    .bind(currency)
    .bind(start_time)
    .bind(end_time)
    .bind(metrics)
    .bind(metadata)
    .fetch_one(pool)
    .await
}

pub async fn find_campaign_account_spend_limit(
    pool: &PgPool,
    campaign_id: Uuid,
    organization_id: Uuid,
) -> Result<Option<Option<f64>>, sqlx::Error> {
    sqlx::query_scalar(
        r#"
        SELECT a.daily_spend_limit::double precision
          FROM ad_campaigns c
          JOIN ad_accounts a ON a.id = c.ad_account_id
         WHERE c.id = $1 AND c.organization_id = $2
         LIMIT 1
        "#,
    )
    .bind(campaign_id)
    .bind(organization_id)
    .fetch_optional(pool)
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn update_campaign(
    pool: &PgPool,
    id: Uuid,
    organization_id: Uuid,
    name: Option<String>,
    objective: Option<String>,
    status: Option<&str>,
    daily_budget: Option<f64>,
    lifetime_budget: Option<f64>,
    currency: Option<String>,
    start_time: Option<DateTime<Utc>>,
    end_time: Option<DateTime<Utc>>,
    metrics: Option<Value>,
    metadata: Option<Value>,
) -> Result<Option<AdCampaignView>, sqlx::Error> {
    sqlx::query_as(
        r#"
        UPDATE ad_campaigns
           SET name = COALESCE($3, name),
               objective = COALESCE($4, objective),
               status = COALESCE($5, status),
               daily_budget = COALESCE(($6::double precision)::numeric, daily_budget),
               lifetime_budget = COALESCE(($7::double precision)::numeric, lifetime_budget),
               currency = COALESCE($8, currency),
               start_time = COALESCE($9, start_time),
               end_time = COALESCE($10, end_time),
               metrics = COALESCE($11, metrics),
               metadata = COALESCE($12, metadata),
               updated_at = NOW()
         WHERE id = $1 AND organization_id = $2
        RETURNING id, organization_id, ad_account_id, external_campaign_id, name, objective,
                  status,
                  daily_budget::double precision AS daily_budget,
                  lifetime_budget::double precision AS lifetime_budget,
                  currency, start_time, end_time, metrics, metadata, created_at, updated_at
        "#,
    )
    .bind(id)
    .bind(organization_id)
    .bind(name)
    .bind(objective)
    .bind(status)
    .bind(daily_budget)
    .bind(lifetime_budget)
    .bind(currency)
    .bind(start_time)
    .bind(end_time)
    .bind(metrics)
    .bind(metadata)
    .fetch_optional(pool)
    .await
}

pub async fn delete_campaign(
    pool: &PgPool,
    id: Uuid,
    organization_id: Uuid,
) -> Result<u64, sqlx::Error> {
    let res = sqlx::query("DELETE FROM ad_campaigns WHERE id = $1 AND organization_id = $2")
        .bind(id)
        .bind(organization_id)
        .execute(pool)
        .await?;
    Ok(res.rows_affected())
}
