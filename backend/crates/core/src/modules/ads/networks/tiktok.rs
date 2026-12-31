//! TikTok for Business (Marketing API v1.3), ported from soocify-backend's
//! `TikTokAdsProvider`. Tokens do not expire. Budgets live on the ad group; the ad
//! group and ad are created enabled under a disabled campaign, so the campaign's
//! status is what turns spending on and off.
//!
//! Needs a TikTok for Business developer app (`TIKTOK_ADS_APP_ID`,
//! `TIKTOK_ADS_SECRET`) with Ad account management, Ads management, Reporting and
//! Creative management scopes. This is not the TikTok Login Kit app used to post.

use chrono::{DateTime, Duration, NaiveDate, NaiveDateTime, Utc};
use serde_json::{json, Map, Value};

use super::{
    num, platform_error, today_utc, AdAccountRow, AdCampaignInput, AdCampaignRow, AdCampaignState,
    AdContext, AdTokens, DateRange, LocationRow,
};
use crate::error::{AppError, AppResult};

const NAME: &str = "TikTok Ads";
const BASE: &str = "https://business-api.tiktok.com/open_api/v1.3";
const AUTHORIZE_URL: &str = "https://business-api.tiktok.com/portal/auth";
const MAX_PAGES: u32 = 20;

pub const REQUIRED_ENV: &[&str] = &["TIKTOK_ADS_APP_ID", "TIKTOK_ADS_SECRET"];

const AGE_GROUPS: &[(u32, u32, &str)] = &[
    (18, 24, "AGE_18_24"),
    (25, 34, "AGE_25_34"),
    (35, 44, "AGE_35_44"),
    (45, 54, "AGE_45_54"),
    (55, 100, "AGE_55_100"),
];

fn env(key: &str) -> Option<String> {
    std::env::var(key).ok().filter(|v| !v.trim().is_empty())
}

fn app_id() -> String {
    env("TIKTOK_ADS_APP_ID").unwrap_or_default()
}

fn secret() -> String {
    env("TIKTOK_ADS_SECRET").unwrap_or_default()
}

pub fn is_configured() -> bool {
    !app_id().is_empty() && !secret().is_empty()
}

pub fn authorize_url(state: &str, redirect_uri: &str) -> String {
    format!(
        "{AUTHORIZE_URL}?app_id={}&state={}&redirect_uri={}",
        urlencoding::encode(&app_id()),
        urlencoding::encode(state),
        urlencoding::encode(redirect_uri)
    )
}

/// TikTok's age buckets covering `min..=max`; `None` means everyone.
pub fn age_groups(min: Option<u32>, max: Option<u32>) -> Option<Vec<&'static str>> {
    if min.is_none() && max.is_none() {
        return None;
    }
    let lo = min.unwrap_or(18);
    let hi = max.unwrap_or(100);
    let groups: Vec<&str> = AGE_GROUPS
        .iter()
        .filter(|(a, b, _)| *b >= lo && *a <= hi)
        .map(|(_, _, g)| *g)
        .collect();
    (!groups.is_empty()).then_some(groups)
}

fn tiktok_time(t: DateTime<Utc>) -> String {
    t.format("%Y-%m-%d %H:%M:%S").to_string()
}

fn parse_time(raw: &str, field: &str) -> AppResult<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(raw)
        .map(|t| t.with_timezone(&Utc))
        .map_err(|_| {
            AppError::bad_request(format!(
                "{NAME}: {field} must be an ISO date-time, e.g. 2026-03-01T09:00:00Z."
            ))
        })
}

/// Query values: TikTok reads arrays and objects in a query string as JSON.
fn query_pairs(payload: &Value) -> Vec<(String, String)> {
    payload
        .as_object()
        .map(|o| {
            o.iter()
                .filter(|(_, v)| !v.is_null())
                .map(|(k, v)| {
                    let s = match v {
                        Value::String(s) => s.clone(),
                        Value::Array(_) | Value::Object(_) => v.to_string(),
                        other => other.to_string(),
                    };
                    (k.clone(), s)
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Every TikTok response is `{code, message, data}`; `code` 0 is success.
fn unwrap_envelope(status: reqwest::StatusCode, text: &str) -> AppResult<Value> {
    let body: Value = serde_json::from_str(text).unwrap_or(Value::Null);
    if !status.is_success() && body.get("code").is_none() {
        return Err(platform_error(NAME, status, text));
    }
    if body.get("code").and_then(Value::as_i64) != Some(0) {
        let message = body
            .get("message")
            .and_then(Value::as_str)
            .filter(|m| !m.is_empty())
            .unwrap_or("request refused");
        return Err(AppError::bad_request(format!("{NAME}: {message}")));
    }
    Ok(body.get("data").cloned().unwrap_or(Value::Null))
}

async fn get(
    http: &reqwest::Client,
    path: &str,
    token: Option<&str>,
    payload: Value,
) -> AppResult<Value> {
    let mut req = http
        .get(format!("{BASE}{path}"))
        .query(&query_pairs(&payload));
    if let Some(t) = token {
        req = req.header("Access-Token", t);
    }
    send(req).await
}

async fn post(
    http: &reqwest::Client,
    path: &str,
    token: Option<&str>,
    payload: Value,
) -> AppResult<Value> {
    let mut req = http.post(format!("{BASE}{path}")).json(&payload);
    if let Some(t) = token {
        req = req.header("Access-Token", t);
    }
    send(req).await
}

async fn send(req: reqwest::RequestBuilder) -> AppResult<Value> {
    let resp = req
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("{NAME}: request failed ({e})")))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    unwrap_envelope(status, &text)
}

fn list(data: &Value) -> Vec<Value> {
    data.get("list")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

fn id_str(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

pub async fn exchange_code(http: &reqwest::Client, code: &str) -> AppResult<AdTokens> {
    let data = post(
        http,
        "/oauth2/access_token/",
        None,
        json!({ "app_id": app_id(), "secret": secret(), "auth_code": code }),
    )
    .await?;
    let access_token = data
        .get("access_token")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request(format!("{NAME}: no access token returned")))?
        .to_string();
    let ids: Vec<Value> = data
        .get("advertiser_ids")
        .and_then(Value::as_array)
        .map(|a| a.iter().map(|v| Value::String(id_str(Some(v)))).collect())
        .unwrap_or_default();
    let mut metadata = Map::new();
    metadata.insert("advertiserIds".into(), Value::Array(ids));
    Ok(AdTokens {
        access_token,
        refresh_token: None,
        expires_at: None,
        label: None,
        metadata,
    })
}

pub async fn list_accounts(
    http: &reqwest::Client,
    ctx: &AdContext,
) -> AppResult<Vec<AdAccountRow>> {
    let mut ids: Vec<String> = ctx
        .metadata
        .get("advertiserIds")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .map(|v| id_str(Some(v)))
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();
    if ids.is_empty() {
        let data = get(
            http,
            "/oauth2/advertiser/get/",
            Some(&ctx.access_token),
            json!({ "app_id": app_id(), "secret": secret() }),
        )
        .await?;
        ids = list(&data)
            .iter()
            .map(|r| id_str(r.get("advertiser_id")))
            .collect();
    }
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let data = get(
        http,
        "/advertiser/info/",
        Some(&ctx.access_token),
        json!({
            "advertiser_ids": ids,
            "fields": ["advertiser_id", "name", "currency", "status"],
        }),
    )
    .await?;
    Ok(list(&data)
        .iter()
        .map(|r| AdAccountRow {
            id: id_str(r.get("advertiser_id")),
            name: r
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string(),
            currency: r
                .get("currency")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string(),
            active: r.get("status").and_then(Value::as_str) == Some("STATUS_ENABLE"),
        })
        .collect())
}

async fn paged(
    http: &reqwest::Client,
    ctx: &AdContext,
    path: &str,
    account_id: &str,
    filtering: Option<Value>,
) -> AppResult<Vec<Value>> {
    let mut rows = Vec::new();
    for page in 1..=MAX_PAGES {
        let mut payload = json!({ "advertiser_id": account_id, "page": page, "page_size": 1000 });
        if let (Some(f), Some(obj)) = (&filtering, payload.as_object_mut()) {
            obj.insert("filtering".into(), f.clone());
        }
        let data = get(http, path, Some(&ctx.access_token), payload).await?;
        rows.extend(list(&data));
        let total = data
            .pointer("/page_info/total_page")
            .and_then(Value::as_u64)
            .unwrap_or(1);
        if u64::from(page) >= total {
            break;
        }
    }
    Ok(rows)
}

async fn campaigns(
    http: &reqwest::Client,
    ctx: &AdContext,
    account_id: &str,
    filtering: Option<Value>,
) -> AppResult<Vec<Value>> {
    paged(http, ctx, "/campaign/get/", account_id, filtering).await
}

async fn ad_groups(
    http: &reqwest::Client,
    ctx: &AdContext,
    account_id: &str,
    filtering: Option<Value>,
) -> AppResult<Vec<Value>> {
    paged(http, ctx, "/adgroup/get/", account_id, filtering).await
}

/// What a campaign spends per day: its own daily budget, or its enabled ad groups'.
pub fn daily_of(campaign: &Value, groups: &[Value], now: DateTime<Utc>) -> f64 {
    let s = |v: &Value, k: &str| {
        v.get(k)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string()
    };
    if s(campaign, "budget_mode") == "BUDGET_MODE_DAY" {
        return num(campaign.get("budget"));
    }
    let cid = id_str(campaign.get("campaign_id"));
    groups
        .iter()
        .filter(|g| id_str(g.get("campaign_id")) == cid && s(g, "operation_status") == "ENABLE")
        .map(|g| match s(g, "budget_mode").as_str() {
            "BUDGET_MODE_DAY" => num(g.get("budget")),
            "BUDGET_MODE_TOTAL" => {
                let end =
                    NaiveDateTime::parse_from_str(&s(g, "schedule_end_time"), "%Y-%m-%d %H:%M:%S");
                match end {
                    Ok(end) => {
                        let secs = (end.and_utc() - now).num_seconds();
                        let days = ((secs as f64) / 86_400.0).ceil().max(1.0);
                        num(g.get("budget")) / days
                    }
                    Err(_) => 0.0,
                }
            }
            _ => 0.0,
        })
        .sum()
}

async fn report(
    http: &reqwest::Client,
    ctx: &AdContext,
    account_id: &str,
    start: NaiveDate,
    end: NaiveDate,
    by_campaign: bool,
) -> AppResult<Vec<Value>> {
    let data = get(
        http,
        "/report/integrated/get/",
        Some(&ctx.access_token),
        json!({
            "advertiser_id": account_id,
            "report_type": "BASIC",
            "data_level": if by_campaign { "AUCTION_CAMPAIGN" } else { "AUCTION_ADVERTISER" },
            "dimensions": if by_campaign { ["campaign_id"] } else { ["advertiser_id"] },
            "metrics": ["spend", "impressions", "clicks", "ctr", "cpc", "conversion"],
            "start_date": start.format("%Y-%m-%d").to_string(),
            "end_date": end.format("%Y-%m-%d").to_string(),
            "page_size": 1000,
        }),
    )
    .await?;
    Ok(list(&data))
}

fn status_of(campaign: &Value) -> String {
    if campaign.get("operation_status").and_then(Value::as_str) == Some("ENABLE") {
        "ACTIVE".into()
    } else {
        "PAUSED".into()
    }
}

fn opt_num(v: Option<&Value>) -> Option<f64> {
    v.filter(|v| !v.is_null()).map(|v| num(Some(v)))
}

pub async fn list_campaigns(
    http: &reqwest::Client,
    ctx: &AdContext,
    account_id: &str,
    range: DateRange,
) -> AppResult<Vec<AdCampaignRow>> {
    let (start, end) = range.dates(today_utc());
    let (camps, groups, stats) = tokio::try_join!(
        campaigns(http, ctx, account_id, None),
        ad_groups(http, ctx, account_id, None),
        report(http, ctx, account_id, start, end, true),
    )?;
    let now = Utc::now();
    let metrics_of = |cid: &str| {
        stats
            .iter()
            .find(|r| id_str(r.pointer("/dimensions/campaign_id")) == cid)
            .and_then(|r| r.get("metrics").cloned())
            .unwrap_or(Value::Null)
    };
    Ok(camps
        .iter()
        .filter(|c| {
            !c.get("secondary_status")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .contains("DELETE")
        })
        .map(|c| {
            let id = id_str(c.get("campaign_id"));
            let m = metrics_of(&id);
            let daily = daily_of(c, &groups, now);
            AdCampaignRow {
                name: c
                    .get("campaign_name")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                status: status_of(c),
                objective: c
                    .get("objective_type")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                daily_budget: (daily > 0.0).then_some(daily),
                spend: num(m.get("spend")),
                impressions: num(m.get("impressions")) as i64,
                clicks: num(m.get("clicks")) as i64,
                ctr: opt_num(m.get("ctr")),
                cpc: opt_num(m.get("cpc")),
                conversions: opt_num(m.get("conversion")),
                id,
            }
        })
        .collect())
}

pub async fn campaign_state(
    http: &reqwest::Client,
    ctx: &AdContext,
    account_id: &str,
    campaign_id: &str,
) -> AppResult<AdCampaignState> {
    let filter = json!({ "campaign_ids": [campaign_id] });
    let camps = campaigns(http, ctx, account_id, Some(filter.clone())).await?;
    let campaign = camps.first().ok_or_else(|| {
        AppError::bad_request(format!(
            "{NAME}: campaign {campaign_id} is not in advertiser {account_id}."
        ))
    })?;
    let groups = ad_groups(http, ctx, account_id, Some(filter)).await?;
    Ok(AdCampaignState {
        id: id_str(campaign.get("campaign_id")),
        name: campaign
            .get("campaign_name")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        status: status_of(campaign),
        daily_budget: daily_of(campaign, &groups, Utc::now()),
    })
}

pub async fn committed_daily(
    http: &reqwest::Client,
    ctx: &AdContext,
    account_id: &str,
) -> AppResult<f64> {
    let (camps, groups) = tokio::try_join!(
        campaigns(http, ctx, account_id, None),
        ad_groups(http, ctx, account_id, None),
    )?;
    let now = Utc::now();
    Ok(camps
        .iter()
        .filter(|c| c.get("operation_status").and_then(Value::as_str) == Some("ENABLE"))
        .map(|c| daily_of(c, &groups, now))
        .sum())
}

pub async fn month_to_date_spend(
    http: &reqwest::Client,
    ctx: &AdContext,
    account_id: &str,
) -> AppResult<f64> {
    let (start, end) = DateRange::ThisMonth.dates(today_utc());
    let rows = report(http, ctx, account_id, start, end, false).await?;
    Ok(rows.iter().map(|r| num(r.pointer("/metrics/spend"))).sum())
}

async fn regions(
    http: &reqwest::Client,
    ctx: &AdContext,
    account_id: &str,
    objective: &str,
) -> AppResult<Vec<Value>> {
    let data = get(
        http,
        "/tool/region/",
        Some(&ctx.access_token),
        json!({
            "advertiser_id": account_id,
            "placements": ["PLACEMENT_TIKTOK"],
            "objective_type": objective,
        }),
    )
    .await?;
    Ok(data
        .get("region_info")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default())
}

pub async fn search_locations(
    http: &reqwest::Client,
    ctx: &AdContext,
    account_id: &str,
    query: &str,
) -> AppResult<Vec<LocationRow>> {
    let needle = query.to_lowercase();
    Ok(regions(http, ctx, account_id, "TRAFFIC")
        .await?
        .iter()
        .filter(|r| {
            r.get("name")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_lowercase()
                .contains(&needle)
        })
        .take(20)
        .map(|r| LocationRow {
            id: id_str(r.get("location_id")),
            name: r
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string(),
            kind: r
                .get("level")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string(),
        })
        .collect())
}

/// Country codes to TikTok location ids, from its region list.
pub fn country_location_ids(regions: &[Value], countries: &[String]) -> Vec<String> {
    let wanted: Vec<String> = countries
        .iter()
        .map(|c| c.trim().to_ascii_uppercase())
        .collect();
    regions
        .iter()
        .filter(|r| r.get("level").and_then(Value::as_str) == Some("COUNTRY"))
        .filter(|r| {
            let code = r
                .get("region_code")
                .and_then(Value::as_str)
                .unwrap_or_default();
            wanted.iter().any(|w| w.eq_ignore_ascii_case(code))
        })
        .map(|r| id_str(r.get("location_id")))
        .collect()
}

pub async fn create_campaign(
    http: &reqwest::Client,
    ctx: &AdContext,
    input: &AdCampaignInput,
) -> AppResult<String> {
    let creative = &input.creative;
    let video_url = creative
        .video_url
        .as_deref()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            AppError::bad_request(format!(
                "{NAME}: creative.videoUrl is required; TikTok ads are videos."
            ))
        })?;
    let message = creative
        .message
        .as_deref()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            AppError::bad_request(format!(
                "{NAME}: creative.message (the ad text) is required."
            ))
        })?;
    let link = creative
        .link
        .as_deref()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            AppError::bad_request(format!(
                "{NAME}: creative.link (the landing page) is required."
            ))
        })?;
    let start = match input.start_time.as_deref() {
        Some(raw) => parse_time(raw, "startTime")?,
        None => Utc::now() + Duration::minutes(5),
    };
    let end = input
        .end_time
        .as_deref()
        .map(|raw| parse_time(raw, "endTime"))
        .transpose()?;

    let traffic = input.objective == "traffic";
    let objective = if traffic { "TRAFFIC" } else { "REACH" };
    let account = input.account_id.as_str();
    let mut location_ids = input.targeting.location_ids.clone();
    if !input.targeting.countries.is_empty() {
        let regions = regions(http, ctx, account, objective).await?;
        location_ids.extend(country_location_ids(&regions, &input.targeting.countries));
    }
    if location_ids.is_empty() {
        return Err(AppError::bad_request(format!(
            "{NAME}: target at least one country or location."
        )));
    }

    let token = Some(ctx.access_token.as_str());
    let campaign = post(
        http,
        "/campaign/create/",
        token,
        json!({
            "advertiser_id": account,
            "campaign_name": input.name,
            "objective_type": objective,
            "budget_mode": "BUDGET_MODE_INFINITE",
            "operation_status": "DISABLE",
        }),
    )
    .await?;
    let campaign_id = id_str(campaign.get("campaign_id"));
    if campaign_id.is_empty() {
        return Err(AppError::bad_request(format!(
            "{NAME}: no campaign id returned"
        )));
    }

    let built = async {
        let gender = match input.targeting.gender.as_deref() {
            Some("male") => "GENDER_MALE",
            Some("female") => "GENDER_FEMALE",
            _ => "GENDER_UNLIMITED",
        };
        let mut group_body = json!({
            "advertiser_id": account,
            "campaign_id": campaign_id,
            "adgroup_name": format!("{} ad group", input.name),
            "promotion_type": "WEBSITE",
            "placement_type": "PLACEMENT_TYPE_NORMAL",
            "placements": ["PLACEMENT_TIKTOK"],
            "location_ids": location_ids,
            "gender": gender,
            "age_groups": age_groups(input.targeting.age_min, input.targeting.age_max),
            "budget_mode": "BUDGET_MODE_DAY",
            "budget": input.daily_budget,
            "schedule_type": if end.is_some() { "SCHEDULE_START_END" } else { "SCHEDULE_FROM_NOW" },
            "schedule_start_time": tiktok_time(start),
            "optimization_goal": if traffic { "CLICK" } else { "REACH" },
            "billing_event": if traffic { "CPC" } else { "CPM" },
            "bid_type": "BID_TYPE_NO_BID",
            "pacing": "PACING_MODE_SMOOTH",
            "operation_status": "ENABLE",
        });
        if let (Some(end), Some(obj)) = (end, group_body.as_object_mut()) {
            obj.insert("schedule_end_time".into(), Value::String(tiktok_time(end)));
        }
        let group = post(http, "/adgroup/create/", token, group_body).await?;
        let stamp = Utc::now().timestamp_millis();

        let video = post(
            http,
            "/file/video/ad/upload/",
            token,
            json!({
                "advertiser_id": account,
                "upload_type": "UPLOAD_BY_URL",
                "video_url": video_url,
                "file_name": format!("soocify-{stamp}"),
            }),
        )
        .await?;
        let video_info = video.as_array().and_then(|a| a.first()).cloned().unwrap_or(video);
        let video_id = video_info
            .get("video_id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| AppError::bad_request(format!("{NAME}: the video was not accepted.")))?
            .to_string();

        // A video ad needs a cover: the image given, or the frame TikTok picked.
        let cover_url = creative
            .image_url
            .clone()
            .filter(|s| !s.is_empty())
            .or_else(|| video_info.get("video_cover_url").and_then(Value::as_str).map(str::to_string));
        let cover_id = match cover_url {
            Some(url) => post(
                http,
                "/file/image/ad/upload/",
                token,
                json!({
                    "advertiser_id": account,
                    "upload_type": "UPLOAD_BY_URL",
                    "image_url": url,
                    "file_name": format!("soocify-cover-{stamp}"),
                }),
            )
            .await?
            .get("image_id")
            .and_then(Value::as_str)
            .map(str::to_string),
            None => None,
        };

        let display_name: String = creative
            .display_name
            .clone()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| input.name.clone())
            .chars()
            .take(40)
            .collect();
        let identity = post(
            http,
            "/identity/create/",
            token,
            json!({ "advertiser_id": account, "display_name": display_name }),
        )
        .await?;

        let mut ad = json!({
            "ad_name": format!("{} ad", input.name),
            "identity_type": "CUSTOMIZED_USER",
            "identity_id": identity.get("identity_id").cloned().unwrap_or(Value::Null),
            "ad_format": "SINGLE_VIDEO",
            "video_id": video_id,
            "ad_text": message.chars().take(100).collect::<String>(),
            "call_to_action": creative.call_to_action.clone().unwrap_or_else(|| "LEARN_MORE".into()),
            "landing_page_url": link,
        });
        if let (Some(id), Some(obj)) = (cover_id, ad.as_object_mut()) {
            obj.insert("image_ids".into(), json!([id]));
        }
        post(
            http,
            "/ad/create/",
            token,
            json!({
                "advertiser_id": account,
                "adgroup_id": id_str(group.get("adgroup_id")),
                "creatives": [ad],
            }),
        )
        .await?;
        Ok::<_, AppError>(())
    }
    .await;

    if let Err(err) = built {
        // Leave nothing half-built behind.
        let _ = post(
            http,
            "/campaign/status/update/",
            token,
            json!({ "advertiser_id": account, "campaign_ids": [campaign_id], "operation_status": "DELETE" }),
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
    post(
        http,
        "/campaign/status/update/",
        Some(&ctx.access_token),
        json!({
            "advertiser_id": account_id,
            "campaign_ids": [campaign_id],
            "operation_status": if active { "ENABLE" } else { "DISABLE" },
        }),
    )
    .await
    .map(|_| ())
}

pub async fn set_daily_budget(
    http: &reqwest::Client,
    ctx: &AdContext,
    account_id: &str,
    campaign_id: &str,
    amount: f64,
) -> AppResult<()> {
    let filter = json!({ "campaign_ids": [campaign_id] });
    let camps = campaigns(http, ctx, account_id, Some(filter.clone())).await?;
    let campaign = camps.first().ok_or_else(|| {
        AppError::bad_request(format!("{NAME}: campaign {campaign_id} not found."))
    })?;
    let token = Some(ctx.access_token.as_str());
    if campaign.get("budget_mode").and_then(Value::as_str) == Some("BUDGET_MODE_DAY") {
        return post(
            http,
            "/campaign/update/",
            token,
            json!({ "advertiser_id": account_id, "campaign_id": campaign_id, "budget": amount }),
        )
        .await
        .map(|_| ());
    }
    let groups: Vec<Value> = ad_groups(http, ctx, account_id, Some(filter))
        .await?
        .into_iter()
        .filter(|g| g.get("operation_status").and_then(Value::as_str) == Some("ENABLE"))
        .collect();
    let only_daily = groups.len() == 1
        && groups[0].get("budget_mode").and_then(Value::as_str) == Some("BUDGET_MODE_DAY");
    if !only_daily {
        return Err(AppError::bad_request(format!(
            "{NAME}: this campaign has several ad groups or no daily budget; change it in TikTok Ads Manager."
        )));
    }
    post(
        http,
        "/adgroup/budget/update/",
        token,
        json!({
            "advertiser_id": account_id,
            "budget": [{ "adgroup_id": id_str(groups[0].get("adgroup_id")), "budget": amount }],
        }),
    )
    .await
    .map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn age_groups_cover_the_range() {
        assert_eq!(age_groups(None, None), None);
        assert_eq!(
            age_groups(Some(25), Some(40)),
            Some(vec!["AGE_25_34", "AGE_35_44"])
        );
        assert_eq!(age_groups(Some(60), None), Some(vec!["AGE_55_100"]));
    }

    #[test]
    fn envelope_errors_surface_the_message() {
        let ok = unwrap_envelope(reqwest::StatusCode::OK, r#"{"code":0,"data":{"x":1}}"#).unwrap();
        assert_eq!(ok, json!({"x": 1}));
        let err = unwrap_envelope(
            reqwest::StatusCode::OK,
            r#"{"code":40001,"message":"No permission"}"#,
        )
        .unwrap_err();
        assert!(err.to_string().contains("TikTok Ads: No permission"));
    }

    #[test]
    fn query_values_are_json_for_arrays() {
        let pairs = query_pairs(&json!({"a": [1, 2], "b": "x", "c": null, "d": 3}));
        assert!(pairs.contains(&("a".into(), "[1,2]".into())));
        assert!(pairs.contains(&("b".into(), "x".into())));
        assert!(pairs.contains(&("d".into(), "3".into())));
        assert!(!pairs.iter().any(|(k, _)| k == "c"));
    }

    #[test]
    fn daily_budget_from_campaign_or_groups() {
        let now = Utc::now();
        let day_campaign =
            json!({"campaign_id": "1", "budget_mode": "BUDGET_MODE_DAY", "budget": 20});
        assert_eq!(daily_of(&day_campaign, &[], now), 20.0);
        let open = json!({"campaign_id": 2, "budget_mode": "BUDGET_MODE_INFINITE"});
        let end = (now + Duration::days(10))
            .format("%Y-%m-%d %H:%M:%S")
            .to_string();
        let groups = vec![
            json!({"campaign_id": "2", "operation_status": "ENABLE", "budget_mode": "BUDGET_MODE_DAY", "budget": "15"}),
            json!({"campaign_id": "2", "operation_status": "DISABLE", "budget_mode": "BUDGET_MODE_DAY", "budget": 99}),
            json!({"campaign_id": "2", "operation_status": "ENABLE", "budget_mode": "BUDGET_MODE_TOTAL", "budget": 100, "schedule_end_time": end}),
        ];
        let daily = daily_of(&open, &groups, now);
        assert!((daily - 25.0).abs() < 0.01, "{daily}");
    }

    #[test]
    fn countries_map_to_location_ids() {
        let regions = vec![
            json!({"level": "COUNTRY", "region_code": "US", "location_id": 6252001}),
            json!({"level": "PROVINCE", "region_code": "US", "location_id": 1}),
            json!({"level": "COUNTRY", "region_code": "NP", "location_id": "1282988"}),
        ];
        assert_eq!(
            country_location_ids(&regions, &["us".into(), "np".into()]),
            vec!["6252001".to_string(), "1282988".to_string()]
        );
    }
}
