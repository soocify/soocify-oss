use std::collections::HashMap;

use serde_json::{json, Value};
use sqlx::PgPool;
use uuid::Uuid;

use crate::{
    auth::random_hex,
    error::{AppError, AppResult},
};

use super::{
    dto::{
        AdAccountView, AdCampaignView, CreateAdAccountDto, CreateAdCampaignDto,
        ListAdAccountsQuery, ListAdCampaignsQuery, UpdateAdCampaignDto,
    },
    model::{PlatformAgg, AD_PLATFORMS},
    repo,
};

pub async fn list_platforms(pool: &PgPool, organization_id: Uuid) -> AppResult<Vec<Value>> {
    let rows = repo::active_account_counts_by_platform(pool, organization_id).await?;
    let counts: HashMap<String, i64> = rows.into_iter().collect();

    let items = AD_PLATFORMS
        .iter()
        .map(|(key, name)| {
            let count = *counts.get(*key).unwrap_or(&0);
            json!({
                "platform": key,
                "name": name,
                "available": true,
                "connected": count > 0,
                "accountCount": count,
            })
        })
        .collect();

    Ok(items)
}

pub async fn overview(pool: &PgPool, organization_id: Uuid) -> AppResult<Value> {
    let accounts = repo::list_all_accounts(pool, organization_id).await?;
    let campaigns = repo::list_all_campaigns_by_updated(pool, organization_id).await?;

    let account_platform: HashMap<Uuid, String> = accounts
        .iter()
        .map(|a| (a.id, a.platform.to_ascii_lowercase()))
        .collect();

    let mut total_spend = 0.0_f64;
    let mut total_impressions = 0_i64;
    let mut total_clicks = 0_i64;
    let mut total_conversions = 0_i64;
    let mut total_daily_budget = 0.0_f64;
    let mut total_lifetime_budget = 0.0_f64;
    let mut active_campaigns = 0_i64;
    let mut paused_campaigns = 0_i64;

    let mut by_platform_map: HashMap<String, PlatformAgg> = HashMap::new();

    for acc in &accounts {
        by_platform_map
            .entry(acc.platform.to_ascii_lowercase())
            .or_default()
            .accounts += 1;
    }

    for camp in &campaigns {
        match camp.status.as_str() {
            "active" => active_campaigns += 1,
            "paused" => paused_campaigns += 1,
            _ => {}
        }
        if let Some(b) = camp.daily_budget {
            total_daily_budget += b;
        }
        if let Some(b) = camp.lifetime_budget {
            total_lifetime_budget += b;
        }

        let spend = camp
            .metrics
            .get("spend")
            .and_then(Value::as_f64)
            .unwrap_or(0.0);
        let impressions = camp
            .metrics
            .get("impressions")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let clicks = camp
            .metrics
            .get("clicks")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let conversions = camp
            .metrics
            .get("conversions")
            .and_then(Value::as_i64)
            .unwrap_or(0);

        total_spend += spend;
        total_impressions += impressions;
        total_clicks += clicks;
        total_conversions += conversions;

        if let Some(plat) = account_platform.get(&camp.ad_account_id) {
            let entry = by_platform_map.entry(plat.clone()).or_default();
            entry.campaigns += 1;
            entry.spend += spend;
            entry.impressions += impressions;
            entry.clicks += clicks;
        }
    }

    let ctr = if total_impressions > 0 {
        (total_clicks as f64 / total_impressions as f64) * 100.0
    } else {
        0.0
    };

    let by_platform: Vec<Value> = by_platform_map
        .into_iter()
        .map(|(platform, agg)| {
            json!({
                "platform": platform,
                "accounts": agg.accounts,
                "campaigns": agg.campaigns,
                "spend": agg.spend,
                "impressions": agg.impressions,
                "clicks": agg.clicks,
            })
        })
        .collect();

    let active_accounts = accounts.iter().filter(|a| a.status == "active").count();
    let top_campaigns: Vec<&AdCampaignView> = campaigns.iter().take(10).collect();

    Ok(json!({
        "totalAccounts": accounts.len(),
        "activeAccounts": active_accounts,
        "totalCampaigns": campaigns.len(),
        "activeCampaigns": active_campaigns,
        "pausedCampaigns": paused_campaigns,
        "totalDailyBudget": total_daily_budget,
        "totalLifetimeBudget": total_lifetime_budget,
        "totals": {
            "spend": total_spend,
            "impressions": total_impressions,
            "clicks": total_clicks,
            "conversions": total_conversions,
            "ctr": ctr,
        },
        "byPlatform": by_platform,
        "topCampaigns": top_campaigns,
    }))
}

pub async fn list_accounts(
    pool: &PgPool,
    organization_id: Uuid,
    query: ListAdAccountsQuery,
) -> AppResult<Vec<AdAccountView>> {
    let platform = query
        .platform
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase);

    let rows =
        repo::list_accounts(pool, organization_id, platform.as_deref(), query.client_id).await?;
    Ok(rows)
}

pub async fn create_account(
    pool: &PgPool,
    organization_id: Uuid,
    body: CreateAdAccountDto,
) -> AppResult<AdAccountView> {
    let platform = normalize_ad_platform(&body.platform)?;
    let name = body.name.trim();
    if name.is_empty() {
        return Err(AppError::bad_request("Ad account name is required"));
    }

    let external_account_id = body
        .external_account_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("act_{}", random_hex(6)));

    let currency = body
        .currency
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_uppercase)
        .unwrap_or_else(|| "USD".to_string());

    let status = normalize_status(body.status.as_deref(), "active");

    if let Some(limit) = body.daily_spend_limit {
        if limit < 0.0 {
            return Err(AppError::bad_request("dailySpendLimit cannot be negative"));
        }
    }

    let row = repo::insert_account(
        pool,
        organization_id,
        body.client_id,
        platform,
        &external_account_id,
        name,
        &currency,
        status,
        body.access_token,
        body.refresh_token,
        body.daily_spend_limit,
        body.metadata,
    )
    .await?;

    Ok(row)
}

pub async fn delete_account(pool: &PgPool, organization_id: Uuid, id: Uuid) -> AppResult<()> {
    let rows_affected = repo::delete_account(pool, id, organization_id).await?;
    if rows_affected == 0 {
        return Err(AppError::not_found("Ad account not found"));
    }
    Ok(())
}

pub async fn list_campaigns(
    pool: &PgPool,
    organization_id: Uuid,
    query: ListAdCampaignsQuery,
) -> AppResult<Vec<AdCampaignView>> {
    let status = query
        .status
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase);
    let platform = query
        .platform
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase);

    let rows = repo::list_campaigns(
        pool,
        organization_id,
        query.ad_account_id,
        status.as_deref(),
        platform.as_deref(),
    )
    .await?;

    Ok(rows)
}

pub async fn create_campaign(
    pool: &PgPool,
    organization_id: Uuid,
    body: CreateAdCampaignDto,
) -> AppResult<AdCampaignView> {
    let name = body.name.trim();
    if name.is_empty() {
        return Err(AppError::bad_request("Campaign name is required"));
    }

    // Verify ad account belongs to this organization and inspect spend limit/currency
    let (account_currency, spend_limit) =
        repo::find_account_budget(pool, body.ad_account_id, organization_id)
            .await?
            .ok_or_else(|| AppError::not_found("Ad account not found"))?;

    if let Some(daily) = body.daily_budget {
        if daily < 0.0 {
            return Err(AppError::bad_request("dailyBudget cannot be negative"));
        }
        if let Some(limit) = spend_limit {
            if daily > limit {
                return Err(AppError::bad_request(format!(
                    "Campaign dailyBudget ({daily:.2}) exceeds account dailySpendLimit ({limit:.2})"
                )));
            }
        }
    }
    if let Some(lifetime) = body.lifetime_budget {
        if lifetime < 0.0 {
            return Err(AppError::bad_request("lifetimeBudget cannot be negative"));
        }
    }

    let objective = body
        .objective
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_uppercase)
        .unwrap_or_else(|| "AWARENESS".to_string());
    let status = normalize_status(body.status.as_deref(), "paused");
    let currency = body
        .currency
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_uppercase)
        .unwrap_or(account_currency);

    let row = repo::insert_campaign(
        pool,
        organization_id,
        body.ad_account_id,
        body.external_campaign_id,
        name,
        &objective,
        status,
        body.daily_budget,
        body.lifetime_budget,
        &currency,
        body.start_time,
        body.end_time,
        body.metrics,
        body.metadata,
    )
    .await?;

    Ok(row)
}

pub async fn update_campaign(
    pool: &PgPool,
    organization_id: Uuid,
    id: Uuid,
    body: UpdateAdCampaignDto,
) -> AppResult<AdCampaignView> {
    if let Some(ref name) = body.name {
        if name.trim().is_empty() {
            return Err(AppError::bad_request("Campaign name cannot be empty"));
        }
    }
    if let Some(daily) = body.daily_budget {
        if daily < 0.0 {
            return Err(AppError::bad_request("dailyBudget cannot be negative"));
        }
        // Check against account's daily_spend_limit if set
        let limit = repo::find_campaign_account_spend_limit(pool, id, organization_id).await?;

        if let Some(Some(max_daily)) = limit {
            if daily > max_daily {
                return Err(AppError::bad_request(format!(
                    "Campaign dailyBudget ({daily:.2}) exceeds account dailySpendLimit ({max_daily:.2})"
                )));
            }
        }
    }
    if let Some(lifetime) = body.lifetime_budget {
        if lifetime < 0.0 {
            return Err(AppError::bad_request("lifetimeBudget cannot be negative"));
        }
    }

    let status = body
        .status
        .as_deref()
        .map(|s| normalize_status(Some(s), "paused"));
    let objective = body
        .objective
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_uppercase);
    let currency = body
        .currency
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_uppercase);

    let row = repo::update_campaign(
        pool,
        id,
        organization_id,
        body.name.map(|s| s.trim().to_string()),
        objective,
        status,
        body.daily_budget,
        body.lifetime_budget,
        currency,
        body.start_time,
        body.end_time,
        body.metrics,
        body.metadata,
    )
    .await?
    .ok_or_else(|| AppError::not_found("Ad campaign not found"))?;

    Ok(row)
}

pub async fn delete_campaign(pool: &PgPool, organization_id: Uuid, id: Uuid) -> AppResult<()> {
    let rows_affected = repo::delete_campaign(pool, id, organization_id).await?;
    if rows_affected == 0 {
        return Err(AppError::not_found("Ad campaign not found"));
    }
    Ok(())
}

fn normalize_ad_platform(raw: &str) -> Result<&'static str, AppError> {
    let lower = raw.trim().to_ascii_lowercase();
    for (key, _) in AD_PLATFORMS {
        if *key == lower {
            return Ok(key);
        }
    }
    Err(AppError::bad_request(format!(
        "Unsupported ad platform '{raw}'. Supported platforms: meta, google, tiktok, linkedin, pinterest, snapchat."
    )))
}

fn normalize_status(raw: Option<&str>, default: &'static str) -> &'static str {
    match raw.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
        Some("active") => "active",
        Some("paused") => "paused",
        Some("archived") => "archived",
        Some("completed") => "completed",
        Some("draft") => "draft",
        _ => default,
    }
}
