//! SQL for ad connections, spend settings and the ad action log. Every query is
//! scoped to the caller's organization.

use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::Value;
use sqlx::PgPool;
use uuid::Uuid;

use crate::error::AppResult;

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct ConnectionRow {
    pub id: Uuid,
    pub platform: String,
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub token_expires_at: Option<DateTime<Utc>>,
    pub label: Option<String>,
    pub metadata: Value,
    pub created_at: DateTime<Utc>,
}

pub async fn active_connections(
    pool: &PgPool,
    organization_id: Uuid,
) -> AppResult<Vec<ConnectionRow>> {
    Ok(sqlx::query_as::<_, ConnectionRow>(
        r#"SELECT id, platform, access_token, refresh_token, token_expires_at, label, metadata, created_at
             FROM ad_connections
            WHERE organization_id = $1 AND is_active = true
            ORDER BY created_at"#,
    )
    .bind(organization_id)
    .fetch_all(pool)
    .await?)
}

pub async fn active_connection(
    pool: &PgPool,
    organization_id: Uuid,
    platform: &str,
) -> AppResult<Option<ConnectionRow>> {
    Ok(sqlx::query_as::<_, ConnectionRow>(
        r#"SELECT id, platform, access_token, refresh_token, token_expires_at, label, metadata, created_at
             FROM ad_connections
            WHERE organization_id = $1 AND platform = $2 AND is_active = true"#,
    )
    .bind(organization_id)
    .bind(platform)
    .fetch_optional(pool)
    .await?)
}

pub struct UpsertConnection<'a> {
    pub organization_id: Uuid,
    pub platform: &'a str,
    pub access_token: &'a str,
    pub refresh_token: Option<&'a str>,
    pub token_expires_at: Option<DateTime<Utc>>,
    pub label: Option<&'a str>,
    pub metadata: &'a Value,
    pub connected_by_id: Uuid,
}

/// One connection per workspace and platform; reconnecting replaces the tokens.
pub async fn upsert_connection(pool: &PgPool, c: UpsertConnection<'_>) -> AppResult<()> {
    sqlx::query(
        r#"INSERT INTO ad_connections
               (organization_id, platform, access_token, refresh_token, token_expires_at,
                label, metadata, connected_by_id, is_active)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true)
           ON CONFLICT (organization_id, platform) DO UPDATE SET
               access_token = EXCLUDED.access_token,
               refresh_token = EXCLUDED.refresh_token,
               token_expires_at = EXCLUDED.token_expires_at,
               label = COALESCE(EXCLUDED.label, ad_connections.label),
               metadata = ad_connections.metadata || EXCLUDED.metadata,
               connected_by_id = EXCLUDED.connected_by_id,
               is_active = true,
               updated_at = NOW()"#,
    )
    .bind(c.organization_id)
    .bind(c.platform)
    .bind(c.access_token)
    .bind(c.refresh_token)
    .bind(c.token_expires_at)
    .bind(c.label)
    .bind(c.metadata)
    .bind(c.connected_by_id)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn update_tokens(
    pool: &PgPool,
    organization_id: Uuid,
    id: Uuid,
    access_token: &str,
    refresh_token: Option<&str>,
    token_expires_at: Option<DateTime<Utc>>,
) -> AppResult<()> {
    sqlx::query(
        r#"UPDATE ad_connections
              SET access_token = $3,
                  refresh_token = COALESCE($4, refresh_token),
                  token_expires_at = $5,
                  updated_at = NOW()
            WHERE organization_id = $1 AND id = $2"#,
    )
    .bind(organization_id)
    .bind(id)
    .bind(access_token)
    .bind(refresh_token)
    .bind(token_expires_at)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn delete_connection(
    pool: &PgPool,
    organization_id: Uuid,
    platform: &str,
) -> AppResult<()> {
    sqlx::query("DELETE FROM ad_connections WHERE organization_id = $1 AND platform = $2")
        .bind(organization_id)
        .bind(platform)
        .execute(pool)
        .await?;
    Ok(())
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct SettingsRow {
    pub currency: Option<String>,
    pub daily_limit: Option<f64>,
    pub monthly_limit: Option<f64>,
    pub max_campaign_daily_budget: Option<f64>,
    pub ai_may_launch: bool,
}

pub async fn settings(pool: &PgPool, organization_id: Uuid) -> AppResult<Option<SettingsRow>> {
    Ok(sqlx::query_as::<_, SettingsRow>(
        r#"SELECT currency,
                  daily_limit::float8 AS daily_limit,
                  monthly_limit::float8 AS monthly_limit,
                  max_campaign_daily_budget::float8 AS max_campaign_daily_budget,
                  ai_may_launch
             FROM ads_settings
            WHERE organization_id = $1"#,
    )
    .bind(organization_id)
    .fetch_optional(pool)
    .await?)
}

pub async fn save_settings(pool: &PgPool, organization_id: Uuid, s: &SettingsRow) -> AppResult<()> {
    sqlx::query(
        r#"INSERT INTO ads_settings
               (organization_id, currency, daily_limit, monthly_limit, max_campaign_daily_budget, ai_may_launch)
           VALUES ($1, $2, $3::float8::numeric, $4::float8::numeric, $5::float8::numeric, $6)
           ON CONFLICT (organization_id) DO UPDATE SET
               currency = EXCLUDED.currency,
               daily_limit = EXCLUDED.daily_limit,
               monthly_limit = EXCLUDED.monthly_limit,
               max_campaign_daily_budget = EXCLUDED.max_campaign_daily_budget,
               ai_may_launch = EXCLUDED.ai_may_launch,
               updated_at = NOW()"#,
    )
    .bind(organization_id)
    .bind(&s.currency)
    .bind(s.daily_limit)
    .bind(s.monthly_limit)
    .bind(s.max_campaign_daily_budget)
    .bind(s.ai_may_launch)
    .execute(pool)
    .await?;
    Ok(())
}

pub struct NewAction<'a> {
    pub organization_id: Uuid,
    pub platform: &'a str,
    pub action: &'a str,
    pub outcome: &'a str,
    pub ad_account_id: Option<&'a str>,
    pub object_id: Option<&'a str>,
    pub amount: Option<f64>,
    pub currency: Option<&'a str>,
    pub actor_type: &'a str,
    pub actor_id: Option<Uuid>,
    pub actor_label: Option<&'a str>,
    pub message: Option<&'a str>,
    pub detail: Option<&'a Value>,
}

pub async fn insert_action(pool: &PgPool, a: NewAction<'_>) -> AppResult<()> {
    sqlx::query(
        r#"INSERT INTO ad_actions
               (organization_id, platform, action, outcome, ad_account_id, object_id, amount,
                currency, actor_type, actor_id, actor_label, message, detail)
           VALUES ($1, $2, $3, $4, $5, $6, $7::float8::numeric, $8, $9, $10, $11, $12, $13)"#,
    )
    .bind(a.organization_id)
    .bind(a.platform)
    .bind(a.action)
    .bind(a.outcome)
    .bind(a.ad_account_id.map(|s| truncate(s, 64)))
    .bind(a.object_id.map(|s| truncate(s, 64)))
    .bind(a.amount)
    .bind(a.currency)
    .bind(a.actor_type)
    .bind(a.actor_id)
    .bind(a.actor_label.map(|s| truncate(s, 160)))
    .bind(a.message)
    .bind(a.detail)
    .execute(pool)
    .await?;
    Ok(())
}

fn truncate(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct ActionView {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub platform: String,
    pub action: String,
    pub outcome: String,
    pub ad_account_id: Option<String>,
    pub object_id: Option<String>,
    pub amount: Option<f64>,
    pub currency: Option<String>,
    pub actor_type: String,
    pub actor_id: Option<Uuid>,
    pub actor_label: Option<String>,
    pub message: Option<String>,
    pub detail: Option<Value>,
    pub created_at: DateTime<Utc>,
}

pub async fn list_actions(
    pool: &PgPool,
    organization_id: Uuid,
    limit: i64,
) -> AppResult<Vec<ActionView>> {
    Ok(sqlx::query_as::<_, ActionView>(
        r#"SELECT id, organization_id, platform, action, outcome, ad_account_id, object_id,
                  amount::float8 AS amount, currency, actor_type, actor_id, actor_label,
                  message, detail, created_at
             FROM ad_actions
            WHERE organization_id = $1
            ORDER BY created_at DESC
            LIMIT $2"#,
    )
    .bind(organization_id)
    .bind(limit)
    .fetch_all(pool)
    .await?)
}

// ---- boosting a published post (Meta) ----------------------------------------------

#[derive(Debug, sqlx::FromRow)]
pub struct BoostTarget {
    pub title: Option<String>,
    /// The Facebook post id, if the post went out to Facebook.
    pub platform_post_id: Option<String>,
}

/// `None` when the post is not in this workspace.
pub async fn boost_target(
    pool: &PgPool,
    organization_id: Uuid,
    post_id: Uuid,
) -> AppResult<Option<BoostTarget>> {
    Ok(sqlx::query_as::<_, BoostTarget>(
        "SELECT p.title,
                (SELECT pp.platform_post_id
                   FROM post_platforms pp
                   JOIN social_accounts sa ON sa.id = pp.social_account_id
                  WHERE pp.post_id = p.id
                    AND sa.organization_id = p.organization_id
                    AND sa.platform = 'facebook'
                    AND pp.platform_post_id IS NOT NULL
                  LIMIT 1) AS platform_post_id
           FROM posts p
          WHERE p.id = $1 AND p.organization_id = $2",
    )
    .bind(post_id)
    .bind(organization_id)
    .fetch_optional(pool)
    .await?)
}

pub async fn record_boost(
    pool: &PgPool,
    organization_id: Uuid,
    post_id: Uuid,
    boost: &Value,
) -> AppResult<()> {
    sqlx::query(
        "UPDATE posts
            SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('boost', $3::jsonb),
                updated_at = NOW()
          WHERE id = $1 AND organization_id = $2",
    )
    .bind(post_id)
    .bind(organization_id)
    .bind(boost)
    .execute(pool)
    .await?;
    Ok(())
}
