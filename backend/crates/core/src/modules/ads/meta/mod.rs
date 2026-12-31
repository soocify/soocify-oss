//! Meta (Facebook & Instagram) ads, on the workspace's connected Facebook Page:
//! no separate ad-network sign-in, the Facebook login's token is used (same as
//! soocify-backend, so the shared frontend works against both).
//!
//! - this file: Graph API calls, the workspace's ad accounts, campaigns with
//!   results, and Meta's share of spend for the spend limits;
//! - `run.rs`: launching, pausing, budgets, insights and boosting a published post;
//! - `build.rs`: the campaign builder (objectives, targeting, audiences, pixels,
//!   placements, image, video or existing-post ads), always built `PAUSED` and
//!   rolled back if a later step fails.
//!
//! Launching, resuming, raising a budget and boosting go through the workspace's
//! spend limits, with every Meta ad account and connected ad network counted, and
//! every change is written to the ad action log with who made it.

use axum::extract::{Query, State};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{
    auth::AuthUser,
    error::{AppError, AppResult},
    modules::social_platforms::types::platform_http_client,
    response::ApiResponse,
    state::AppState,
};

mod build;
mod run;

pub use build::*;
pub use run::*;

const READ: (&str, &str) = ("analytics", "read");

fn graph_base() -> String {
    let version = std::env::var("META_ADS_API_VERSION").unwrap_or_else(|_| "v23.0".to_string());
    format!("https://graph.facebook.com/{version}")
}

fn minor_factor(currency: &str) -> f64 {
    match currency.to_ascii_uppercase().as_str() {
        "BIF" | "CLP" | "DJF" | "GNF" | "JPY" | "KMF" | "KRW" | "MGA" | "PYG" | "RWF" | "UGX"
        | "VND" | "VUV" | "XAF" | "XOF" | "XPF" => 1.0,
        _ => 100.0,
    }
}

struct MetaAccountRow {
    page_id: String,
    ads_token: String,
}

async fn load_facebook_account(
    state: &AppState,
    organization_id: Uuid,
    page_account_id: Option<Uuid>,
) -> AppResult<MetaAccountRow> {
    let row: Option<(String, Option<String>, Value)> = if let Some(id) = page_account_id {
        sqlx::query_as(
            "SELECT account_id, access_token, COALESCE(metadata, '{}'::jsonb)
             FROM social_accounts
             WHERE id = $1 AND organization_id = $2 AND platform = 'facebook' AND is_active = TRUE",
        )
        .bind(id)
        .bind(organization_id)
        .fetch_optional(&state.db)
        .await?
    } else {
        sqlx::query_as(
            "SELECT account_id, access_token, COALESCE(metadata, '{}'::jsonb)
             FROM social_accounts
             WHERE organization_id = $1 AND platform = 'facebook' AND is_active = TRUE
             ORDER BY created_at ASC
             LIMIT 1",
        )
        .bind(organization_id)
        .fetch_optional(&state.db)
        .await?
    };

    let Some((page_id, access_token, metadata)) = row else {
        return Err(AppError::BadRequest(
            "Connect a Facebook Page first before managing Meta ads.".into(),
        ));
    };

    let page_token = access_token
        .as_deref()
        .filter(|s| !s.is_empty())
        .map(crate::crypto::decrypt_token)
        .ok_or_else(|| AppError::BadRequest("Facebook Page token is missing.".into()))?;

    let user_token = metadata
        .get("userAccessToken")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(crate::crypto::decrypt_token);

    Ok(MetaAccountRow {
        page_id,
        ads_token: user_token.unwrap_or(page_token),
    })
}

fn normalize_account_id(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.starts_with("act_") {
        trimmed.to_string()
    } else {
        format!("act_{trimmed}")
    }
}

fn graph_error(body: &Value, fallback: &str) -> AppError {
    let msg = body
        .pointer("/error/error_user_msg")
        .or_else(|| body.pointer("/error/error_user_title"))
        .or_else(|| body.pointer("/error/message"))
        .and_then(Value::as_str)
        .unwrap_or(fallback);
    AppError::BadRequest(msg.to_string())
}

async fn graph_get(
    http: &reqwest::Client,
    path: &str,
    token: &str,
    params: &[(&str, String)],
) -> AppResult<Value> {
    let mut query: Vec<(&str, String)> = params.to_vec();
    query.push(("access_token", token.to_string()));
    let url = format!("{}/{}", graph_base(), path.trim_start_matches('/'));
    let resp = http
        .get(&url)
        .query(&query)
        .send()
        .await
        .map_err(|e| AppError::BadRequest(format!("Meta API request failed: {e}")))?;
    let ok = resp.status().is_success();
    let body: Value = resp.json().await.unwrap_or_else(|_| json!({}));
    if !ok {
        return Err(graph_error(&body, &format!("Meta refused {path}")));
    }
    Ok(body)
}

fn http() -> AppResult<reqwest::Client> {
    platform_http_client()
}

fn text(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

/// Graph sends numbers as strings ("1250"), sometimes as numbers.
fn number(v: &Value, key: &str) -> f64 {
    match v.get(key) {
        Some(Value::String(s)) => s.parse().unwrap_or(0.0),
        Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0),
        _ => 0.0,
    }
}

/// A budget field in currency units, or `None` when it is not set.
fn budget(v: &Value, key: &str, factor: f64) -> Option<f64> {
    let amount = number(v, key);
    (amount > 0.0).then_some(amount / factor)
}

fn rows(body: &Value) -> Vec<Value> {
    body.get("data")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

const DATE_PRESETS: &[&str] = &[
    "today",
    "yesterday",
    "this_month",
    "last_month",
    "this_quarter",
    "last_quarter",
    "this_year",
    "last_year",
    "maximum",
    "last_3d",
    "last_7d",
    "last_14d",
    "last_28d",
    "last_30d",
    "last_90d",
    "this_week_mon_today",
    "this_week_sun_today",
    "last_week_mon_sun",
    "last_week_sun_sat",
];

fn date_preset(raw: Option<String>, default: &str) -> AppResult<String> {
    let preset = raw
        .filter(|p| !p.trim().is_empty())
        .unwrap_or_else(|| default.to_string());
    if DATE_PRESETS.contains(&preset.as_str()) {
        Ok(preset)
    } else {
        Err(AppError::bad_request(format!(
            "Unknown datePreset \"{preset}\". Use one of: {}.",
            DATE_PRESETS.join(", ")
        )))
    }
}

/// A Meta ad account the workspace's Facebook login can spend from.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetaAdAccount {
    pub id: String,
    pub account_id: String,
    pub name: String,
    pub currency: String,
    /// Meta's account_status 1; anything else is disabled, closed or pending.
    pub active: bool,
    pub amount_spent: f64,
}

/// A missing ads permission is said plainly: "no ad accounts" and "we were not
/// allowed to ask" look the same otherwise.
pub(crate) async fn fetch_ad_accounts(
    http: &reqwest::Client,
    token: &str,
) -> AppResult<Vec<MetaAdAccount>> {
    let url = format!("{}/me/adaccounts", graph_base());
    let resp = http
        .get(&url)
        .query(&[
            (
                "fields",
                "id,account_id,name,currency,account_status,amount_spent",
            ),
            ("limit", "200"),
            ("access_token", token),
        ])
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Meta API request failed: {e}")))?;
    let ok = resp.status().is_success();
    let body: Value = resp.json().await.unwrap_or_else(|_| json!({}));
    if !ok {
        let code = body.pointer("/error/code").and_then(Value::as_i64);
        let kind = body.pointer("/error/type").and_then(Value::as_str);
        if code == Some(200) || kind == Some("OAuthException") {
            return Err(AppError::bad_request(
                "This Facebook connection has no ads permission yet. Reconnect Facebook to grant it.",
            ));
        }
        return Err(graph_error(&body, "Could not read ad accounts"));
    }
    Ok(rows(&body)
        .iter()
        .map(|r| {
            let currency = text(r, "currency");
            MetaAdAccount {
                id: text(r, "id"),
                account_id: text(r, "account_id"),
                name: text(r, "name"),
                active: r.get("account_status").and_then(Value::as_i64) == Some(1),
                amount_spent: number(r, "amount_spent") / minor_factor(&currency),
                currency,
            }
        })
        .collect())
}

/// The ad account must be one this workspace's Facebook login can see.
fn own_ad_account<'a>(
    accounts: &'a [MetaAdAccount],
    raw: &str,
    must_be_active: bool,
) -> AppResult<&'a MetaAdAccount> {
    let id = normalize_account_id(raw);
    let account = accounts.iter().find(|a| a.id == id).ok_or_else(|| {
        AppError::bad_request(format!(
            "Ad account {raw} is not one this workspace can use."
        ))
    })?;
    if must_be_active && !account.active {
        return Err(AppError::bad_request(format!(
            "Ad account {} is not active in Meta.",
            account.name
        )));
    }
    Ok(account)
}

/// What a campaign costs and returns, in the shape the frontend reads.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetaCampaignRow {
    pub id: String,
    pub name: String,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub objective: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub daily_budget: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lifetime_budget: Option<f64>,
    pub spend: f64,
    pub impressions: i64,
    pub clicks: i64,
    pub reach: i64,
    pub cpc: Option<f64>,
    pub ctr: Option<f64>,
    /// Objective-dependent; the closest honest single number is every action Meta
    /// attributes to the campaign.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub results: Option<f64>,
}

fn campaign_row(c: &Value, factor: f64) -> MetaCampaignRow {
    let empty = json!({});
    let insights = c.pointer("/insights/data/0").unwrap_or(&empty);
    let results: f64 = insights
        .get("actions")
        .and_then(Value::as_array)
        .map(|a| a.iter().map(|x| number(x, "value")).sum())
        .unwrap_or(0.0);
    let optional = |key: &str| insights.get(key).map(|_| number(insights, key));
    MetaCampaignRow {
        id: text(c, "id"),
        name: text(c, "name"),
        status: text(c, "status"),
        objective: c
            .get("objective")
            .and_then(Value::as_str)
            .map(str::to_string),
        daily_budget: budget(c, "daily_budget", factor),
        lifetime_budget: budget(c, "lifetime_budget", factor),
        spend: number(insights, "spend"),
        impressions: number(insights, "impressions") as i64,
        clicks: number(insights, "clicks") as i64,
        reach: number(insights, "reach") as i64,
        cpc: optional("cpc"),
        ctr: optional("ctr"),
        results: (results > 0.0).then_some(results),
    }
}

pub(crate) async fn campaigns_in(
    http: &reqwest::Client,
    token: &str,
    account: &MetaAdAccount,
    preset: &str,
) -> AppResult<Vec<MetaCampaignRow>> {
    let body = graph_get(
        http,
        &format!("{}/campaigns", account.id),
        token,
        &[
            (
                "fields",
                format!(
                    "id,name,status,objective,daily_budget,lifetime_budget,insights.date_preset({preset}){{spend,impressions,clicks,reach,cpc,ctr,actions}}"
                ),
            ),
            ("limit", "50".into()),
        ],
    )
    .await?;
    let factor = minor_factor(&account.currency);
    Ok(rows(&body)
        .iter()
        .map(|c| campaign_row(c, factor))
        .collect())
}

/// Meta writes times as `2027-01-31T00:00:00+0000`.
fn parse_meta_time(raw: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_str(raw, "%Y-%m-%dT%H:%M:%S%z")
        .or_else(|_| DateTime::parse_from_rfc3339(raw))
        .ok()
        .map(|t| t.with_timezone(&Utc))
}

/// A lifetime budget spread over the days it has left. No end counts it all
/// against today: the safe side.
fn lifetime_as_daily(lifetime: f64, end: Option<&str>, now: DateTime<Utc>) -> f64 {
    let Some(end) = end.and_then(parse_meta_time) else {
        return lifetime;
    };
    let secs = (end - now).num_seconds() as f64;
    let days = (secs / 86_400.0).ceil().max(1.0);
    lifetime / days
}

/// What one campaign or ad set is set to spend per day, lifetime budgets spread
/// over the days they have left.
fn per_day(row: &Value, factor: f64, now: DateTime<Utc>) -> f64 {
    budget(row, "daily_budget", factor).unwrap_or_else(|| {
        budget(row, "lifetime_budget", factor)
            .map(|lifetime| {
                let end = row
                    .get("stop_time")
                    .or_else(|| row.get("end_time"))
                    .and_then(Value::as_str);
                lifetime_as_daily(lifetime, end, now)
            })
            .unwrap_or(0.0)
    })
}

/// What everything running in an ad account is set to spend per day. A campaign
/// with its own budget counts once; otherwise its running ad sets count.
fn committed_from(campaigns: &[Value], ad_sets: &[Value], factor: f64, now: DateTime<Utc>) -> f64 {
    let mut total = 0.0;
    let mut budgeted = std::collections::HashSet::new();
    for c in campaigns {
        let per_day = per_day(c, factor, now);
        if per_day > 0.0 {
            total += per_day;
            budgeted.insert(text(c, "id"));
        }
    }
    for s in ad_sets {
        if !budgeted.contains(&text(s, "campaign_id")) {
            total += per_day(s, factor, now);
        }
    }
    total
}

async fn committed_daily(
    http: &reqwest::Client,
    token: &str,
    account: &MetaAdAccount,
) -> AppResult<f64> {
    let active = r#"["ACTIVE"]"#.to_string();
    let campaigns = graph_get(
        http,
        &format!("{}/campaigns", account.id),
        token,
        &[
            ("fields", "id,daily_budget,lifetime_budget,stop_time".into()),
            ("effective_status", active.clone()),
            ("limit", "200".into()),
        ],
    )
    .await?;
    let ad_sets = graph_get(
        http,
        &format!("{}/adsets", account.id),
        token,
        &[
            (
                "fields",
                "id,campaign_id,daily_budget,lifetime_budget,end_time".into(),
            ),
            ("effective_status", active),
            ("limit", "500".into()),
        ],
    )
    .await?;
    Ok(committed_from(
        &rows(&campaigns),
        &rows(&ad_sets),
        minor_factor(&account.currency),
        Utc::now(),
    ))
}

async fn month_to_date_spend(
    http: &reqwest::Client,
    token: &str,
    account: &MetaAdAccount,
) -> AppResult<f64> {
    let body = graph_get(
        http,
        &format!("{}/insights", account.id),
        token,
        &[
            ("fields", "spend".into()),
            ("date_preset", "this_month".into()),
        ],
    )
    .await?;
    Ok(rows(&body)
        .first()
        .map(|r| number(r, "spend"))
        .unwrap_or(0.0))
}

/// Meta's share of the workspace's spend in one currency, for the spend limits:
/// (set to spend per day, spent this month).
pub(crate) async fn spend_in(
    state: &AppState,
    organization_id: Uuid,
    currency: &str,
) -> AppResult<(f64, f64)> {
    let fb = load_facebook_account(state, organization_id, None).await?;
    let http = http()?;
    let mut committed = 0.0;
    let mut month = 0.0;
    for account in fetch_ad_accounts(&http, &fb.ads_token).await? {
        if account.currency != currency {
            continue;
        }
        committed += committed_daily(&http, &fb.ads_token, &account).await?;
        month += month_to_date_spend(&http, &fb.ads_token, &account).await?;
    }
    Ok((committed, month))
}

/// The Facebook login's token and ad accounts, or `None` if Facebook is not connected.
pub(crate) async fn connection(
    state: &AppState,
    organization_id: Uuid,
) -> Option<AppResult<(String, Vec<MetaAdAccount>)>> {
    let fb = match load_facebook_account(state, organization_id, None).await {
        Ok(fb) => fb,
        // "Connect a Facebook Page first": not connected, not an error.
        Err(AppError::BadRequest(_)) => return None,
        Err(e) => return Some(Err(e)),
    };
    Some(
        async {
            let http = http()?;
            let accounts = fetch_ad_accounts(&http, &fb.ads_token).await?;
            Ok((fb.ads_token, accounts))
        }
        .await,
    )
}

/// `GET /ads/accounts`: ad accounts this workspace can spend from.
pub async fn list_accounts(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<MetaAdAccount>>> {
    auth.require_permission(&state.db, READ.0, READ.1).await?;
    let fb = load_facebook_account(&state, auth.organization_id, None).await?;
    Ok(ApiResponse::ok(
        fetch_ad_accounts(&http()?, &fb.ads_token).await?,
    ))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CampaignsQuery {
    pub ad_account_id: String,
    #[serde(default)]
    pub date_preset: Option<String>,
}

/// `GET /ads/campaigns?adAccountId=act_…`: campaigns with spend and results.
pub async fn list_campaigns(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(q): Query<CampaignsQuery>,
) -> AppResult<ApiResponse<Vec<MetaCampaignRow>>> {
    auth.require_permission(&state.db, READ.0, READ.1).await?;
    let preset = date_preset(q.date_preset, "last_30d")?;
    let fb = load_facebook_account(&state, auth.organization_id, None).await?;
    let http = http()?;
    let accounts = fetch_ad_accounts(&http, &fb.ads_token).await?;
    let account = own_ad_account(&accounts, &q.ad_account_id, false)?;
    Ok(ApiResponse::ok(
        campaigns_in(&http, &fb.ads_token, account, &preset).await?,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn now() -> DateTime<Utc> {
        parse_meta_time("2027-01-10T00:00:00+0000").unwrap()
    }

    #[test]
    fn reads_meta_times_with_and_without_a_colon_in_the_offset() {
        assert!(parse_meta_time("2027-01-31T00:00:00+0000").is_some());
        assert!(parse_meta_time("2027-01-31T00:00:00+05:45").is_some());
        assert!(parse_meta_time("soon").is_none());
    }

    #[test]
    fn spreads_lifetime_budgets_over_the_days_left() {
        assert_eq!(
            lifetime_as_daily(100.0, Some("2027-01-20T00:00:00+0000"), now()),
            10.0
        );
        // No end, or an end already past: count it against today, the safe side.
        assert_eq!(lifetime_as_daily(100.0, None, now()), 100.0);
        assert_eq!(
            lifetime_as_daily(100.0, Some("2027-01-01T00:00:00+0000"), now()),
            100.0
        );
    }

    #[test]
    fn budgets_respect_zero_decimal_currencies() {
        let row = json!({ "id": "1", "daily_budget": "5000" });
        assert_eq!(
            budget(&row, "daily_budget", minor_factor("USD")),
            Some(50.0)
        );
        assert_eq!(
            budget(&row, "daily_budget", minor_factor("JPY")),
            Some(5000.0)
        );
        assert_eq!(budget(&row, "lifetime_budget", 100.0), None);
    }

    #[test]
    fn committed_counts_a_campaign_budget_once_and_skips_its_ad_sets() {
        let campaigns = vec![
            json!({ "id": "c1", "daily_budget": "2000" }),
            json!({ "id": "c2" }),
        ];
        let ad_sets = vec![
            json!({ "id": "s1", "campaign_id": "c1", "daily_budget": "9900" }),
            json!({ "id": "s2", "campaign_id": "c2", "daily_budget": "500" }),
        ];
        assert_eq!(committed_from(&campaigns, &ad_sets, 100.0, now()), 25.0);
    }

    #[test]
    fn only_the_workspaces_active_ad_accounts_may_be_used() {
        let account = |id: &str, active: bool| MetaAdAccount {
            id: id.into(),
            account_id: id.trim_start_matches("act_").into(),
            name: id.into(),
            currency: "USD".into(),
            active,
            amount_spent: 0.0,
        };
        let accounts = vec![account("act_1", true), account("act_2", false)];
        assert!(own_ad_account(&accounts, "1", true).is_ok());
        assert!(own_ad_account(&accounts, "act_3", false).is_err());
        assert!(own_ad_account(&accounts, "act_2", true).is_err());
        assert!(own_ad_account(&accounts, "act_2", false).is_ok());
    }

    #[test]
    fn rejects_presets_that_could_change_the_graph_request() {
        assert!(date_preset(None, "last_30d").is_ok());
        assert!(date_preset(Some("last_7d){spend}".into()), "last_30d").is_err());
    }
}
