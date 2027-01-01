//! LinkedIn Marketing (Campaign Manager), ported from soocify-backend's
//! `LinkedInAdsProvider`. A campaign built here sponsors a post the company page
//! already published (its `urn:li:share:` / `urn:li:ugcPost:` URN).
//!
//! Needs its own LinkedIn developer app with the Advertising API product
//! (`LINKEDIN_ADS_CLIENT_ID`, `LINKEDIN_ADS_CLIENT_SECRET`); LinkedIn does not let
//! the Community Management API share an app with other products.

use std::collections::HashMap;

use chrono::{Datelike, Duration, NaiveDate, Utc};
use serde_json::{json, Map, Value};

use super::{
    countries::country_name, num, platform_error, today_utc, AdAccountRow, AdCampaignInput,
    AdCampaignRow, AdCampaignState, AdContext, AdTokens, DateRange, LocationRow,
};
use crate::error::{AppError, AppResult};

const NAME: &str = "LinkedIn Ads";
const BASE: &str = "https://api.linkedin.com/rest";
const AUTHORIZE_URL: &str = "https://www.linkedin.com/oauth/v2/authorization";
const TOKEN_URL: &str = "https://www.linkedin.com/oauth/v2/accessToken";
const SCOPES: &str = "r_ads rw_ads r_ads_reporting";
/// LinkedIn access tokens default to 60 days when `expires_in` is missing.
const DEFAULT_EXPIRES_SECS: i64 = 5_184_000;

pub const REQUIRED_ENV: &[&str] = &["LINKEDIN_ADS_CLIENT_ID", "LINKEDIN_ADS_CLIENT_SECRET"];

fn env(key: &str) -> Option<String> {
    std::env::var(key).ok().filter(|v| !v.trim().is_empty())
}

fn client_id() -> String {
    env("LINKEDIN_ADS_CLIENT_ID").unwrap_or_default()
}

fn client_secret() -> String {
    env("LINKEDIN_ADS_CLIENT_SECRET").unwrap_or_default()
}

fn version() -> String {
    env("LINKEDIN_ADS_API_VERSION")
        .or_else(|| env("LINKEDIN_API_VERSION"))
        .unwrap_or_else(|| "202511".to_string())
}

pub fn is_configured() -> bool {
    !client_id().is_empty() && !client_secret().is_empty()
}

fn enc(value: &str) -> String {
    urlencoding::encode(value).into_owned()
}

fn account_urn(id: &str) -> String {
    format!("urn:li:sponsoredAccount:{id}")
}

/// Rest.li date: `(year:2026,month:3,day:15)`.
fn restli_date(d: NaiveDate) -> String {
    format!("(year:{},month:{},day:{})", d.year(), d.month(), d.day())
}

/// The last `:`-separated part of a URN (`urn:li:sponsoredCampaign:123` → `123`).
fn urn_id(value: &str) -> String {
    value.rsplit(':').next().unwrap_or(value).to_string()
}

pub fn authorize_url(state: &str, redirect_uri: &str) -> String {
    format!(
        "{AUTHORIZE_URL}?response_type=code&client_id={}&redirect_uri={}&state={}&scope={}",
        enc(&client_id()),
        enc(redirect_uri),
        enc(state),
        enc(SCOPES)
    )
}

async fn token(http: &reqwest::Client, form: &[(&str, &str)]) -> AppResult<AdTokens> {
    let id = client_id();
    let secret = client_secret();
    let mut body: Vec<(&str, &str)> = form.to_vec();
    body.push(("client_id", id.as_str()));
    body.push(("client_secret", secret.as_str()));
    let resp = http
        .post(TOKEN_URL)
        .form(&body)
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("{NAME}: could not sign in ({e})")))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(platform_error(NAME, status, &text));
    }
    let data: Value = serde_json::from_str(&text)
        .map_err(|_| AppError::bad_request(format!("{NAME}: unreadable sign-in response")))?;
    parse_token(&data, form)
}

fn parse_token(data: &Value, form: &[(&str, &str)]) -> AppResult<AdTokens> {
    let access_token = data
        .get("access_token")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request(format!("{NAME}: no access token returned")))?
        .to_string();
    // LinkedIn may not rotate the refresh token; keep the one we sent.
    let refresh_token = data
        .get("refresh_token")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            form.iter()
                .find(|(k, _)| *k == "refresh_token")
                .map(|(_, v)| (*v).to_string())
        });
    let expires_in = data
        .get("expires_in")
        .and_then(Value::as_i64)
        .filter(|s| *s > 0)
        .unwrap_or(DEFAULT_EXPIRES_SECS);
    Ok(AdTokens {
        access_token,
        refresh_token,
        expires_at: Some(Utc::now() + Duration::seconds(expires_in)),
        label: None,
        metadata: Map::new(),
    })
}

pub async fn exchange_code(
    http: &reqwest::Client,
    code: &str,
    redirect_uri: &str,
) -> AppResult<AdTokens> {
    token(
        http,
        &[
            ("grant_type", "authorization_code"),
            ("code", code),
            ("redirect_uri", redirect_uri),
        ],
    )
    .await
}

pub async fn refresh(http: &reqwest::Client, refresh_token: &str) -> AppResult<AdTokens> {
    token(
        http,
        &[
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh_token),
        ],
    )
    .await
}

fn request(
    http: &reqwest::Client,
    method: reqwest::Method,
    ctx: &AdContext,
    path: &str,
) -> reqwest::RequestBuilder {
    http.request(method, format!("{BASE}{path}"))
        .bearer_auth(&ctx.access_token)
        .header("LinkedIn-Version", version())
        .header("X-Restli-Protocol-Version", "2.0.0")
}

async fn get(http: &reqwest::Client, ctx: &AdContext, path: &str) -> AppResult<Value> {
    let resp = request(http, reqwest::Method::GET, ctx, path)
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("{NAME}: request failed ({e})")))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(platform_error(NAME, status, &text));
    }
    Ok(serde_json::from_str(&text).unwrap_or(Value::Null))
}

/// POST, returning the created entity's id from `x-restli-id` (or `x-linkedin-id`).
async fn post(
    http: &reqwest::Client,
    ctx: &AdContext,
    path: &str,
    body: &Value,
    restli_method: Option<&str>,
) -> AppResult<Option<String>> {
    let mut builder = request(http, reqwest::Method::POST, ctx, path).json(body);
    if let Some(m) = restli_method {
        builder = builder.header("X-RestLi-Method", m);
    }
    let resp = builder
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("{NAME}: request refused ({e})")))?;
    let status = resp.status();
    let id = ["x-restli-id", "x-linkedin-id"]
        .iter()
        .find_map(|h| resp.headers().get(*h))
        .and_then(|v| v.to_str().ok())
        .map(urn_id);
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(platform_error(NAME, status, &text));
    }
    Ok(id)
}

async fn patch(http: &reqwest::Client, ctx: &AdContext, path: &str, set: Value) -> AppResult<()> {
    post(
        http,
        ctx,
        path,
        &json!({ "patch": { "$set": set } }),
        Some("PARTIAL_UPDATE"),
    )
    .await
    .map(|_| ())
}

fn elements(data: &Value) -> Vec<Value> {
    data.get("elements")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

pub async fn list_accounts(
    http: &reqwest::Client,
    ctx: &AdContext,
) -> AppResult<Vec<AdAccountRow>> {
    let users = get(http, ctx, "/adAccountUsers?q=authenticatedUser").await?;
    let mut rows = Vec::new();
    for user in elements(&users) {
        let Some(urn) = user.get("account").and_then(Value::as_str) else {
            continue;
        };
        let id = urn_id(urn);
        // An account this person lost access to is skipped.
        if let Ok(account) = get(http, ctx, &format!("/adAccounts/{id}")).await {
            rows.push(account_row(&id, &account));
        }
    }
    Ok(rows)
}

fn account_row(id: &str, account: &Value) -> AdAccountRow {
    let s = |k: &str| account.get(k).and_then(Value::as_str).unwrap_or_default();
    AdAccountRow {
        id: id.to_string(),
        name: s("name").to_string(),
        currency: s("currency").to_string(),
        active: s("status") == "ACTIVE",
    }
}

async fn campaigns(
    http: &reqwest::Client,
    ctx: &AdContext,
    account_id: &str,
) -> AppResult<Vec<Value>> {
    let data = get(
        http,
        ctx,
        &format!(
            "/adAccounts/{}/adCampaigns?q=search&search=(status:(values:List(ACTIVE,PAUSED,DRAFT)))&pageSize=1000",
            enc(account_id)
        ),
    )
    .await?;
    Ok(elements(&data))
}

/// Daily budget, or a lifetime budget spread over the days it has left.
fn daily_of(campaign: &Value, now_ms: i64) -> f64 {
    let daily = num(campaign.pointer("/dailyBudget/amount"));
    if daily > 0.0 {
        return daily;
    }
    let total = num(campaign.pointer("/totalBudget/amount"));
    let end = num(campaign.pointer("/runSchedule/end"));
    if total > 0.0 && end > 0.0 {
        let days = ((end - now_ms as f64) / 86_400_000.0).ceil().max(1.0);
        return total / days;
    }
    0.0
}

async fn analytics(
    http: &reqwest::Client,
    ctx: &AdContext,
    account_id: &str,
    start: NaiveDate,
    end: NaiveDate,
    pivot: &str,
) -> AppResult<Vec<Value>> {
    let data = get(
        http,
        ctx,
        &format!(
            "/adAnalytics?q=analytics&pivot={pivot}&timeGranularity=ALL&dateRange=(start:{},end:{})&accounts=List({})&fields=costInLocalCurrency,impressions,clicks,externalWebsiteConversions,pivotValues",
            restli_date(start),
            restli_date(end),
            enc(&account_urn(account_id))
        ),
    )
    .await?;
    Ok(elements(&data))
}

/// Joins campaigns with their analytics rows into what the Ads page shows.
fn campaign_rows(campaigns: &[Value], stats: &[Value], now_ms: i64) -> Vec<AdCampaignRow> {
    let by_id: HashMap<String, &Value> = stats
        .iter()
        .filter_map(|row| {
            row.pointer("/pivotValues/0")
                .and_then(Value::as_str)
                .map(|urn| (urn_id(urn), row))
        })
        .collect();
    campaigns
        .iter()
        .map(|c| {
            let id = c.get("id").map(value_id).unwrap_or_default();
            let m = by_id.get(&id).copied().unwrap_or(&Value::Null);
            let spend = num(m.get("costInLocalCurrency"));
            let impressions = num(m.get("impressions")) as i64;
            let clicks = num(m.get("clicks")) as i64;
            let daily = daily_of(c, now_ms);
            AdCampaignRow {
                id,
                name: c
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                status: c
                    .get("status")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                objective: c
                    .get("objectiveType")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                daily_budget: (daily > 0.0).then_some(daily),
                spend,
                impressions,
                clicks,
                ctr: (impressions > 0).then(|| clicks as f64 / impressions as f64 * 100.0),
                cpc: (clicks > 0).then(|| spend / clicks as f64),
                conversions: m.get("externalWebsiteConversions").map(|v| num(Some(v))),
            }
        })
        .collect()
}

fn value_id(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

pub async fn list_campaigns(
    http: &reqwest::Client,
    ctx: &AdContext,
    account_id: &str,
    range: DateRange,
) -> AppResult<Vec<AdCampaignRow>> {
    let (start, end) = range.dates(today_utc());
    let (list, stats) = tokio::try_join!(
        campaigns(http, ctx, account_id),
        analytics(http, ctx, account_id, start, end, "CAMPAIGN")
    )?;
    Ok(campaign_rows(&list, &stats, Utc::now().timestamp_millis()))
}

pub async fn campaign_state(
    http: &reqwest::Client,
    ctx: &AdContext,
    account_id: &str,
    campaign_id: &str,
) -> AppResult<AdCampaignState> {
    let c = get(
        http,
        ctx,
        &format!(
            "/adAccounts/{}/adCampaigns/{}",
            enc(account_id),
            enc(campaign_id)
        ),
    )
    .await?;
    Ok(AdCampaignState {
        id: c
            .get("id")
            .map(value_id)
            .unwrap_or_else(|| campaign_id.to_string()),
        name: c
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        status: c
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        daily_budget: daily_of(&c, Utc::now().timestamp_millis()),
    })
}

pub async fn committed_daily(
    http: &reqwest::Client,
    ctx: &AdContext,
    account_id: &str,
) -> AppResult<f64> {
    let now_ms = Utc::now().timestamp_millis();
    Ok(campaigns(http, ctx, account_id)
        .await?
        .iter()
        .filter(|c| c.get("status").and_then(Value::as_str) == Some("ACTIVE"))
        .map(|c| daily_of(c, now_ms))
        .sum())
}

pub async fn month_to_date_spend(
    http: &reqwest::Client,
    ctx: &AdContext,
    account_id: &str,
) -> AppResult<f64> {
    let today = today_utc();
    let start = today.with_day(1).unwrap_or(today);
    Ok(analytics(http, ctx, account_id, start, today, "ACCOUNT")
        .await?
        .iter()
        .map(|row| num(row.get("costInLocalCurrency")))
        .sum())
}

pub async fn search_locations(
    http: &reqwest::Client,
    ctx: &AdContext,
    query: &str,
) -> AppResult<Vec<LocationRow>> {
    let data = get(
        http,
        ctx,
        &format!(
            "/adTargetingEntities?q=typeahead&facet={}&query={}",
            enc("urn:li:adTargetingFacet:locations"),
            enc(query)
        ),
    )
    .await?;
    Ok(elements(&data)
        .iter()
        .take(20)
        .filter_map(|e| {
            Some(LocationRow {
                id: urn_id(e.get("urn")?.as_str()?),
                name: e.get("name")?.as_str()?.to_string(),
                kind: "location".to_string(),
            })
        })
        .collect())
}

async fn country_geo_ids(
    http: &reqwest::Client,
    ctx: &AdContext,
    countries: &[String],
) -> AppResult<Vec<String>> {
    let mut ids = Vec::new();
    for code in countries {
        let Some(name) = country_name(code) else {
            continue;
        };
        let hits = search_locations(http, ctx, name).await?;
        let hit = hits
            .iter()
            .find(|h| h.name.eq_ignore_ascii_case(name))
            .or_else(|| hits.first());
        if let Some(h) = hit {
            ids.push(h.id.clone());
        }
    }
    Ok(ids)
}

fn is_post_urn(value: &str) -> bool {
    value.starts_with("urn:li:share:") || value.starts_with("urn:li:ugcPost:")
}

/// The campaign body LinkedIn expects; built paused.
fn campaign_body(
    input: &AdCampaignInput,
    group_id: &str,
    geo_ids: &[String],
    start_ms: i64,
    end_ms: Option<i64>,
    currency: &str,
) -> Value {
    let traffic = input.objective.eq_ignore_ascii_case("traffic");
    let mut schedule = json!({ "start": start_ms });
    if let Some(end) = end_ms {
        schedule["end"] = json!(end);
    }
    json!({
        "account": account_urn(&input.account_id),
        "campaignGroup": format!("urn:li:sponsoredCampaignGroup:{group_id}"),
        "name": input.name,
        "type": "SPONSORED_UPDATES",
        "objectiveType": if traffic { "WEBSITE_VISIT" } else { "BRAND_AWARENESS" },
        "optimizationTargetType": if traffic { "MAX_CLICK" } else { "MAX_REACH" },
        "costType": if traffic { "CPC" } else { "CPM" },
        "dailyBudget": { "amount": format!("{:.2}", input.daily_budget), "currencyCode": currency },
        "locale": { "country": "US", "language": "en" },
        "offsiteDeliveryEnabled": false,
        "politicalIntent": "NOT_POLITICAL",
        "runSchedule": schedule,
        "status": "PAUSED",
        "targetingCriteria": {
            "include": {
                "and": [
                    { "or": { "urn:li:adTargetingFacet:locations": geo_ids.iter().map(|id| format!("urn:li:geo:{id}")).collect::<Vec<_>>() } },
                    { "or": { "urn:li:adTargetingFacet:interfaceLocales": ["urn:li:locale:en_US"] } }
                ]
            }
        }
    })
}

fn parse_time_ms(raw: Option<&str>) -> AppResult<Option<i64>> {
    match raw.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(None),
        Some(s) => chrono::DateTime::parse_from_rfc3339(s)
            .map(|t| Some(t.timestamp_millis()))
            .map_err(|_| {
                AppError::bad_request(format!("{NAME}: \"{s}\" is not an ISO 8601 date-time."))
            }),
    }
}

pub async fn create_campaign(
    http: &reqwest::Client,
    ctx: &AdContext,
    input: &AdCampaignInput,
    currency: &str,
) -> AppResult<String> {
    let post_urn = input
        .creative
        .existing_post_id
        .as_deref()
        .map(str::trim)
        .filter(|p| is_post_urn(p))
        .ok_or_else(|| {
            AppError::bad_request(format!(
                "{NAME}: give creative.existingPostId, the URN of a company-page post to sponsor (urn:li:share:… or urn:li:ugcPost:…)."
            ))
        })?
        .to_string();

    let mut geo_ids = input.targeting.location_ids.clone();
    geo_ids.extend(country_geo_ids(http, ctx, &input.targeting.countries).await?);
    if geo_ids.is_empty() {
        return Err(AppError::bad_request(format!(
            "{NAME}: target at least one country or location."
        )));
    }

    let start = parse_time_ms(input.start_time.as_deref())?
        .unwrap_or_else(|| Utc::now().timestamp_millis());
    let end = parse_time_ms(input.end_time.as_deref())?;
    let account = enc(&input.account_id);

    let group_id = post(
        http,
        ctx,
        &format!("/adAccounts/{account}/adCampaignGroups"),
        &json!({
            "account": account_urn(&input.account_id),
            "name": format!("{} group", input.name),
            "status": "ACTIVE",
            "runSchedule": { "start": start },
        }),
        None,
    )
    .await?
    .ok_or_else(|| AppError::bad_request(format!("{NAME}: the campaign group was not created.")))?;

    let campaign_id = post(
        http,
        ctx,
        &format!("/adAccounts/{account}/adCampaigns"),
        &campaign_body(input, &group_id, &geo_ids, start, end, currency),
        None,
    )
    .await?
    .ok_or_else(|| AppError::bad_request(format!("{NAME}: the campaign was not created.")))?;

    let creative = post(
        http,
        ctx,
        &format!("/adAccounts/{account}/creatives"),
        &json!({
            "campaign": format!("urn:li:sponsoredCampaign:{campaign_id}"),
            "content": { "reference": post_urn },
            "intendedStatus": "ACTIVE",
        }),
        None,
    )
    .await;
    if let Err(err) = creative {
        // Don't leave an empty campaign behind.
        let _ = patch(
            http,
            ctx,
            &format!("/adAccounts/{account}/adCampaigns/{}", enc(&campaign_id)),
            json!({ "status": "ARCHIVED" }),
        )
        .await;
        return Err(err);
    }
    Ok(campaign_id)
}

pub async fn set_status(
    http: &reqwest::Client,
    ctx: &AdContext,
    account_id: &str,
    campaign_id: &str,
    active: bool,
) -> AppResult<()> {
    patch(
        http,
        ctx,
        &format!(
            "/adAccounts/{}/adCampaigns/{}",
            enc(account_id),
            enc(campaign_id)
        ),
        json!({ "status": if active { "ACTIVE" } else { "PAUSED" } }),
    )
    .await
}

pub async fn set_daily_budget(
    http: &reqwest::Client,
    ctx: &AdContext,
    account_id: &str,
    campaign_id: &str,
    amount: f64,
    currency: &str,
) -> AppResult<()> {
    patch(
        http,
        ctx,
        &format!(
            "/adAccounts/{}/adCampaigns/{}",
            enc(account_id),
            enc(campaign_id)
        ),
        json!({ "dailyBudget": { "amount": format!("{amount:.2}"), "currencyCode": currency } }),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn authorize_url_asks_for_the_three_ads_scopes() {
        let url = authorize_url(
            "st.ate",
            "https://api.example.com/api/v1/ads/connect/linkedin/callback",
        );
        assert!(
            url.starts_with("https://www.linkedin.com/oauth/v2/authorization?response_type=code")
        );
        assert!(url.contains("scope=r_ads%20rw_ads%20r_ads_reporting"));
        assert!(url.contains("state=st.ate"));
        assert!(url.contains("redirect_uri=https%3A%2F%2Fapi.example.com%2Fapi%2Fv1%2Fads%2Fconnect%2Flinkedin%2Fcallback"));
    }

    #[test]
    fn token_keeps_the_sent_refresh_token_when_not_rotated() {
        let t = parse_token(
            &json!({"access_token": "AQX", "expires_in": 3600}),
            &[("refresh_token", "R1")],
        )
        .unwrap();
        assert_eq!(t.access_token, "AQX");
        assert_eq!(t.refresh_token.as_deref(), Some("R1"));
        assert!(t.expires_at.unwrap() > Utc::now());
        assert!(parse_token(&json!({}), &[]).is_err());
    }

    #[test]
    fn daily_budget_spreads_lifetime_budgets() {
        let now = 1_000_000_000_000_i64;
        assert_eq!(
            daily_of(&json!({"dailyBudget": {"amount": "25.00"}}), now),
            25.0
        );
        let ten_days = now + 10 * 86_400_000;
        assert_eq!(
            daily_of(
                &json!({"totalBudget": {"amount": "100"}, "runSchedule": {"end": ten_days}}),
                now
            ),
            10.0
        );
        assert_eq!(
            daily_of(&json!({"totalBudget": {"amount": "100"}}), now),
            0.0
        );
    }

    #[test]
    fn joins_campaigns_with_their_analytics() {
        let campaigns = vec![
            json!({"id": 11, "name": "Spring", "status": "ACTIVE", "objectiveType": "WEBSITE_VISIT", "dailyBudget": {"amount": "20"}}),
            json!({"id": 12, "name": "Idle", "status": "PAUSED"}),
        ];
        let stats = vec![json!({
            "pivotValues": ["urn:li:sponsoredCampaign:11"],
            "costInLocalCurrency": "40.5",
            "impressions": 1000,
            "clicks": 50,
            "externalWebsiteConversions": 3
        })];
        let rows = campaign_rows(&campaigns, &stats, 0);
        assert_eq!(rows[0].id, "11");
        assert_eq!(rows[0].spend, 40.5);
        assert_eq!(rows[0].ctr, Some(5.0));
        assert_eq!(rows[0].cpc, Some(0.81));
        assert_eq!(rows[0].daily_budget, Some(20.0));
        assert_eq!(rows[0].conversions, Some(3.0));
        assert_eq!(rows[1].spend, 0.0);
        assert_eq!(rows[1].ctr, None);
        assert_eq!(rows[1].daily_budget, None);
    }

    #[test]
    fn campaign_body_is_paused_and_matches_objective() {
        let input = AdCampaignInput {
            account_id: "507".into(),
            name: "Launch".into(),
            objective: "traffic".into(),
            daily_budget: 12.5,
            start_time: None,
            end_time: None,
            targeting: Default::default(),
            creative: Default::default(),
            launch: false,
        };
        let body = campaign_body(&input, "900", &["103644278".into()], 1, Some(2), "USD");
        assert_eq!(body["status"], "PAUSED");
        assert_eq!(body["objectiveType"], "WEBSITE_VISIT");
        assert_eq!(body["costType"], "CPC");
        assert_eq!(body["dailyBudget"]["amount"], "12.50");
        assert_eq!(body["campaignGroup"], "urn:li:sponsoredCampaignGroup:900");
        assert_eq!(body["runSchedule"]["end"], 2);
        assert_eq!(
            body.pointer("/targetingCriteria/include/and/0/or/urn:li:adTargetingFacet:locations/0"),
            Some(&json!("urn:li:geo:103644278"))
        );
    }

    #[test]
    fn only_post_urns_can_be_sponsored() {
        assert!(is_post_urn("urn:li:share:123"));
        assert!(is_post_urn("urn:li:ugcPost:456"));
        assert!(!is_post_urn("https://linkedin.com/feed/update/123"));
        assert_eq!(urn_id("urn:li:sponsoredAccount:507"), "507");
        assert_eq!(
            restli_date(NaiveDate::from_ymd_opt(2026, 3, 5).unwrap()),
            "(year:2026,month:3,day:5)"
        );
        assert!(parse_time_ms(Some("not a date")).is_err());
        assert_eq!(
            parse_time_ms(Some("1970-01-01T00:00:01Z")).unwrap(),
            Some(1000)
        );
    }
}
