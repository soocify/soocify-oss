//! The ads dashboard: every ad platform at once (port of soocify-backend's
//! `AdsService.overview`). Totals are per currency (amounts in different currencies
//! are never added together), with a row per platform, the campaigns that spent
//! most, and how much of the spend limits is in use. A platform that cannot be read
//! shows its error instead of failing the page.

use std::collections::BTreeMap;

use axum::extract::{Query, State};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use super::{
    meta,
    networks::{
        service::{context, limit_settings, load_settings, spend_in},
        DateRange, Network, NETWORKS,
    },
};
use crate::{
    auth::AuthUser, error::AppResult, modules::social_platforms::types::platform_http_client,
    response::ApiResponse, state::AppState,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Row {
    platform: &'static str,
    platform_name: &'static str,
    account_id: String,
    account_name: String,
    currency: String,
    id: String,
    name: String,
    status: String,
    daily_budget: Option<f64>,
    spend: f64,
    impressions: i64,
    clicks: i64,
    conversions: Option<f64>,
}

struct Summary {
    platform: &'static str,
    name: &'static str,
    status: &'static str,
    error: Option<String>,
    accounts: usize,
    rows: Vec<Row>,
}

impl Summary {
    fn new(platform: &'static str, name: &'static str, status: &'static str) -> Self {
        Self {
            platform,
            name,
            status,
            error: None,
            accounts: 0,
            rows: Vec::new(),
        }
    }

    fn failed(mut self, error: impl ToString) -> Self {
        self.status = "error";
        self.error = Some(error.to_string());
        self
    }
}

async fn meta_summary(state: &AppState, organization_id: Uuid, range: DateRange) -> Summary {
    let base = Summary::new("meta", "Meta", "not_connected");
    let Some(connection) = meta::connection(state, organization_id).await else {
        return base;
    };
    let read = async {
        let (token, accounts) = connection?;
        let http = platform_http_client()?;
        let mut rows = Vec::new();
        let active: Vec<_> = accounts.into_iter().filter(|a| a.active).collect();
        for account in &active {
            for c in meta::campaigns_in(&http, &token, account, range.meta_preset()).await? {
                rows.push(Row {
                    platform: "meta",
                    platform_name: "Meta",
                    account_id: account.id.clone(),
                    account_name: account.name.clone(),
                    currency: account.currency.clone(),
                    id: c.id,
                    name: c.name,
                    status: c.status,
                    daily_budget: c.daily_budget,
                    spend: c.spend,
                    impressions: c.impressions,
                    clicks: c.clicks,
                    conversions: c.results,
                });
            }
        }
        AppResult::Ok((active.len(), rows))
    };
    match read.await {
        Ok((accounts, rows)) => Summary {
            status: "connected",
            accounts,
            rows,
            ..base
        },
        Err(e) => base.failed(e),
    }
}

async fn network_summary(
    state: &AppState,
    organization_id: Uuid,
    network: Network,
    connected: bool,
    range: DateRange,
) -> Summary {
    let name = network.display_name().trim_end_matches(" Ads");
    let mut base = Summary::new(network.key(), name, "not_connected");
    if !connected {
        if !network.is_configured() {
            base.status = "unavailable";
        }
        return base;
    }
    let read = async {
        let ctx = context(state, organization_id, network).await?;
        let http = platform_http_client()?;
        let accounts: Vec<_> = network
            .list_accounts(&http, &ctx)
            .await?
            .into_iter()
            .filter(|a| a.active)
            .collect();
        let mut rows = Vec::new();
        for account in &accounts {
            for c in network
                .list_campaigns(&http, &ctx, &account.id, range)
                .await?
            {
                rows.push(Row {
                    platform: network.key(),
                    platform_name: name,
                    account_id: account.id.clone(),
                    account_name: account.name.clone(),
                    currency: account.currency.clone(),
                    id: c.id,
                    name: c.name,
                    status: c.status,
                    daily_budget: c.daily_budget,
                    spend: c.spend,
                    impressions: c.impressions,
                    clicks: c.clicks,
                    conversions: c.conversions,
                });
            }
        }
        AppResult::Ok((accounts.len(), rows))
    };
    match read.await {
        Ok((accounts, rows)) => Summary {
            status: "connected",
            accounts,
            rows,
            ..base
        },
        Err(e) => base.failed(e),
    }
}

fn ratio(top: f64, bottom: f64, scale: f64) -> Option<f64> {
    (bottom > 0.0).then(|| top / bottom * scale)
}

/// One entry per currency, biggest spend first.
fn totals_of<'a>(rows: impl IntoIterator<Item = &'a Row>) -> Vec<Value> {
    let mut by_currency: BTreeMap<&str, Vec<&Row>> = BTreeMap::new();
    for row in rows {
        by_currency.entry(&row.currency).or_default().push(row);
    }
    let mut totals: Vec<(f64, Value)> = by_currency
        .into_iter()
        .map(|(currency, group)| {
            let spend: f64 = group.iter().map(|r| r.spend).sum();
            let impressions: i64 = group.iter().map(|r| r.impressions).sum();
            let clicks: i64 = group.iter().map(|r| r.clicks).sum();
            let active: Vec<_> = group.iter().filter(|r| r.status == "ACTIVE").collect();
            (
                spend,
                json!({
                    "currency": currency,
                    "spend": spend,
                    "impressions": impressions,
                    "clicks": clicks,
                    "conversions": group.iter().filter_map(|r| r.conversions).sum::<f64>(),
                    "ctr": ratio(clicks as f64, impressions as f64, 100.0),
                    "cpc": ratio(spend, clicks as f64, 1.0),
                    "cpm": ratio(spend, impressions as f64, 1000.0),
                    "campaigns": group.len(),
                    "activeCampaigns": active.len(),
                    "runningDailyBudget": active.iter().filter_map(|r| r.daily_budget).sum::<f64>(),
                }),
            )
        })
        .collect();
    totals.sort_by(|a, b| b.0.total_cmp(&a.0));
    totals.into_iter().map(|(_, v)| v).collect()
}

#[derive(Debug, Default, Deserialize)]
pub struct OverviewQuery {
    #[serde(default)]
    pub range: DateRange,
}

/// `GET /ads/overview?range=last_30d`
pub async fn overview(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(q): Query<OverviewQuery>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "analytics", "read")
        .await?;
    let org = auth.organization_id;
    let range = q.range;

    let connected = super::networks::repo::active_connections(&state.db, org).await?;
    let mut summaries = vec![meta_summary(&state, org, range).await];
    for &network in NETWORKS.iter() {
        let is_connected = connected.iter().any(|c| c.platform == network.key());
        summaries.push(network_summary(&state, org, network, is_connected, range).await);
    }
    let all_rows: Vec<&Row> = summaries.iter().flat_map(|s| s.rows.iter()).collect();
    let totals = totals_of(all_rows.iter().copied());

    // How much of the limits is in use, in the limits' currency.
    let settings = limit_settings(&load_settings(&state, org).await?);
    let limit_currency = settings.currency.clone().or_else(|| {
        totals
            .first()
            .and_then(|t| t.get("currency"))
            .and_then(Value::as_str)
            .map(str::to_string)
    });
    let (mut committed, mut month, mut usage_error) = (None, None, None);
    if let Some(currency) = &limit_currency {
        let meta_connected = summaries[0].status == "connected";
        match spend_in(&state, org, currency, meta_connected).await {
            Ok((c, m)) => {
                committed = Some(c);
                month = Some(m);
            }
            Err(e) => usage_error = Some(e.to_string()),
        }
    }

    let mut top: Vec<&Row> = all_rows.clone();
    top.sort_by(|a, b| {
        b.spend
            .total_cmp(&a.spend)
            .then(b.impressions.cmp(&a.impressions))
    });
    let top_campaigns: Vec<Value> = top
        .into_iter()
        .take(15)
        .map(|r| {
            let mut v = json!(r);
            if let Some(o) = v.as_object_mut() {
                o.insert(
                    "ctr".into(),
                    json!(ratio(r.clicks as f64, r.impressions as f64, 100.0)),
                );
                o.insert("cpc".into(), json!(ratio(r.spend, r.clicks as f64, 1.0)));
            }
            v
        })
        .collect();

    let platforms: Vec<Value> = summaries
        .iter()
        .map(|s| {
            json!({
                "platform": s.platform,
                "name": s.name,
                "status": s.status,
                "error": s.error,
                "accounts": s.accounts,
                "campaigns": s.rows.len(),
                "activeCampaigns": s.rows.iter().filter(|r| r.status == "ACTIVE").count(),
                "totals": totals_of(s.rows.iter()),
            })
        })
        .collect();

    Ok(ApiResponse::ok(json!({
        "range": range.meta_preset(),
        "generatedAt": chrono::Utc::now().to_rfc3339(),
        "totals": totals,
        "platforms": platforms,
        "topCampaigns": top_campaigns,
        "limits": {
            "currency": limit_currency,
            "dailyLimit": settings.daily_limit,
            "monthlyLimit": settings.monthly_limit,
            "maxCampaignDailyBudget": settings.max_campaign_daily_budget,
            "aiMayLaunch": settings.ai_may_launch,
            "committedDaily": committed,
            "monthToDateSpend": month,
            "error": usage_error,
        },
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(currency: &str, status: &str, spend: f64, clicks: i64, impressions: i64) -> Row {
        Row {
            platform: "meta",
            platform_name: "Meta",
            account_id: "act_1".into(),
            account_name: "A".into(),
            currency: currency.into(),
            id: "1".into(),
            name: "c".into(),
            status: status.into(),
            daily_budget: Some(10.0),
            spend,
            impressions,
            clicks,
            conversions: None,
        }
    }

    #[test]
    fn totals_never_add_different_currencies() {
        let rows = [
            row("USD", "ACTIVE", 30.0, 10, 1000),
            row("USD", "PAUSED", 20.0, 0, 0),
            row("NPR", "ACTIVE", 900.0, 5, 100),
        ];
        let totals = totals_of(rows.iter());
        assert_eq!(totals.len(), 2);
        assert_eq!(totals[0]["currency"], "NPR");
        assert_eq!(totals[1]["spend"], 50.0);
        assert_eq!(totals[1]["activeCampaigns"], 1);
        assert_eq!(totals[1]["runningDailyBudget"], 10.0);
        assert_eq!(totals[1]["ctr"], 1.0);
    }
}
