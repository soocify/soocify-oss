//! Ad networks with their own sign-in: LinkedIn and TikTok (Google, Pinterest and
//! Snapchat would follow the same shape; Meta is in `../meta`, on the Facebook
//! connection). Mirrors soocify-backend's `AdNetworksService` and
//! `AdPlatformProvider`, so the same frontend works against either backend:
//!
//! - `GET    /ads/platforms`                                         list, with setup state
//! - `POST   /ads/platforms/{platform}/connect`                      start OAuth, returns `{url}`
//! - `GET    /ads/connect/{platform}/callback`                       OAuth return (no auth)
//! - `DELETE /ads/platforms/{platform}`                              disconnect
//! - `GET    /ads/platforms/{platform}/accounts`                     ad accounts
//! - `GET    /ads/platforms/{platform}/accounts/{id}/campaigns`      campaigns with results
//! - `GET    /ads/platforms/{platform}/accounts/{id}/locations?q=`   location search
//! - `POST   /ads/platforms/{platform}/campaigns`                    build (paused), optional launch
//! - `POST   /ads/platforms/{platform}/accounts/{id}/campaigns/{cid}/launch|pause`
//! - `PATCH  /ads/platforms/{platform}/accounts/{id}/campaigns/{cid}/budget`
//! - `GET|PATCH /ads/settings`, `GET /ads/actions`                   spend limits and the log
//!
//! Everything is built paused. Launching and raising a budget go through the spend
//! limits; pausing and lowering always may. Every attempt is logged with who made it.

pub mod countries;
pub mod handlers;
pub mod limits;
pub mod linkedin;
pub mod repo;
pub mod service;
pub mod tiktok;

use chrono::{Datelike, Duration, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::error::{AppError, AppResult};

/// Tokens and whatever else a platform hands back at connection time.
#[derive(Debug, Clone, Default)]
pub struct AdTokens {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub expires_at: Option<chrono::DateTime<Utc>>,
    pub label: Option<String>,
    pub metadata: Map<String, Value>,
}

/// A live token and the connection's metadata.
#[derive(Debug, Clone)]
pub struct AdContext {
    pub access_token: String,
    pub metadata: Value,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AdAccountRow {
    pub id: String,
    pub name: String,
    pub currency: String,
    pub active: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdCampaignRow {
    pub id: String,
    pub name: String,
    pub status: String,
    pub objective: Option<String>,
    pub daily_budget: Option<f64>,
    pub spend: f64,
    pub impressions: i64,
    pub clicks: i64,
    pub ctr: Option<f64>,
    pub cpc: Option<f64>,
    pub conversions: Option<f64>,
}

/// One campaign's state, as the spend limits need it.
#[derive(Debug, Clone, PartialEq)]
pub struct AdCampaignState {
    pub id: String,
    pub name: String,
    pub status: String,
    /// What it is set to spend per day, lifetime budgets spread over their days.
    pub daily_budget: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct LocationRow {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub kind: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum DateRange {
    Today,
    Yesterday,
    #[serde(rename = "last_7d")]
    Last7d,
    #[default]
    #[serde(rename = "last_30d")]
    Last30d,
    ThisMonth,
    LastMonth,
}

impl DateRange {
    /// The same range as a Graph API `date_preset`.
    pub fn meta_preset(self) -> &'static str {
        match self {
            Self::Today => "today",
            Self::Yesterday => "yesterday",
            Self::Last7d => "last_7d",
            Self::Last30d => "last_30d",
            Self::ThisMonth => "this_month",
            Self::LastMonth => "last_month",
        }
    }

    /// Start and end day (inclusive, UTC), as soocify-backend's `rangeDates`.
    pub fn dates(self, today: NaiveDate) -> (NaiveDate, NaiveDate) {
        let day = Duration::days(1);
        let month_start = today.with_day(1).unwrap_or(today);
        match self {
            Self::Today => (today, today),
            Self::Yesterday => (today - day, today - day),
            Self::Last7d => (today - Duration::days(7), today - day),
            Self::Last30d => (today - Duration::days(30), today - day),
            Self::ThisMonth => (month_start, today),
            Self::LastMonth => {
                let end = month_start - day;
                (end.with_day(1).unwrap_or(end), end)
            }
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdTargeting {
    #[serde(default)]
    pub countries: Vec<String>,
    #[serde(default)]
    pub location_ids: Vec<String>,
    pub age_min: Option<u32>,
    pub age_max: Option<u32>,
    pub gender: Option<String>,
    #[serde(default)]
    pub keywords: Vec<String>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdCreative {
    pub link: Option<String>,
    #[serde(default)]
    pub headlines: Vec<String>,
    #[serde(default)]
    pub descriptions: Vec<String>,
    pub message: Option<String>,
    pub video_url: Option<String>,
    pub image_url: Option<String>,
    pub call_to_action: Option<String>,
    /// Promote something already posted: a LinkedIn post URN, a Pinterest pin id.
    pub existing_post_id: Option<String>,
    pub display_name: Option<String>,
}

/// A campaign, as one request across platforms.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdCampaignInput {
    pub account_id: String,
    pub name: String,
    /// `traffic` (clicks to a link) or `awareness` (reach).
    pub objective: String,
    pub daily_budget: f64,
    pub start_time: Option<String>,
    pub end_time: Option<String>,
    #[serde(default)]
    pub targeting: AdTargeting,
    #[serde(default)]
    pub creative: AdCreative,
    #[serde(default)]
    pub launch: bool,
}

/// An ad network Soocify can reach. One variant per ported platform.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Network {
    LinkedIn,
    TikTok,
}

/// The platforms this backend can connect, in display order.
pub const NETWORKS: &[Network] = &[Network::TikTok, Network::LinkedIn];

impl Network {
    pub fn parse(raw: &str) -> AppResult<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "linkedin" => Ok(Self::LinkedIn),
            "tiktok" => Ok(Self::TikTok),
            other => Err(AppError::bad_request(format!(
                "Unknown or unsupported ad platform \"{other}\". Supported here: {}.",
                NETWORKS
                    .iter()
                    .map(|n| n.key())
                    .collect::<Vec<_>>()
                    .join(", ")
            ))),
        }
    }

    pub fn key(self) -> &'static str {
        match self {
            Self::LinkedIn => "linkedin",
            Self::TikTok => "tiktok",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::LinkedIn => "LinkedIn Ads",
            Self::TikTok => "TikTok Ads",
        }
    }

    pub fn required_env(self) -> &'static [&'static str] {
        match self {
            Self::LinkedIn => linkedin::REQUIRED_ENV,
            Self::TikTok => tiktok::REQUIRED_ENV,
        }
    }

    pub fn is_configured(self) -> bool {
        match self {
            Self::LinkedIn => linkedin::is_configured(),
            Self::TikTok => tiktok::is_configured(),
        }
    }

    pub fn authorize_url(self, state: &str, redirect_uri: &str) -> String {
        match self {
            Self::LinkedIn => linkedin::authorize_url(state, redirect_uri),
            Self::TikTok => tiktok::authorize_url(state, redirect_uri),
        }
    }

    pub async fn exchange_code(
        self,
        http: &reqwest::Client,
        code: &str,
        redirect_uri: &str,
    ) -> AppResult<AdTokens> {
        match self {
            Self::LinkedIn => linkedin::exchange_code(http, code, redirect_uri).await,
            Self::TikTok => tiktok::exchange_code(http, code).await,
        }
    }

    /// `None` when the platform's tokens do not expire.
    pub async fn refresh(
        self,
        http: &reqwest::Client,
        refresh_token: &str,
    ) -> AppResult<Option<AdTokens>> {
        match self {
            Self::LinkedIn => linkedin::refresh(http, refresh_token).await.map(Some),
            Self::TikTok => Ok(None),
        }
    }

    pub async fn list_accounts(
        self,
        http: &reqwest::Client,
        ctx: &AdContext,
    ) -> AppResult<Vec<AdAccountRow>> {
        match self {
            Self::LinkedIn => linkedin::list_accounts(http, ctx).await,
            Self::TikTok => tiktok::list_accounts(http, ctx).await,
        }
    }

    pub async fn list_campaigns(
        self,
        http: &reqwest::Client,
        ctx: &AdContext,
        account_id: &str,
        range: DateRange,
    ) -> AppResult<Vec<AdCampaignRow>> {
        match self {
            Self::LinkedIn => linkedin::list_campaigns(http, ctx, account_id, range).await,
            Self::TikTok => tiktok::list_campaigns(http, ctx, account_id, range).await,
        }
    }

    pub async fn campaign_state(
        self,
        http: &reqwest::Client,
        ctx: &AdContext,
        account_id: &str,
        campaign_id: &str,
    ) -> AppResult<AdCampaignState> {
        match self {
            Self::LinkedIn => linkedin::campaign_state(http, ctx, account_id, campaign_id).await,
            Self::TikTok => tiktok::campaign_state(http, ctx, account_id, campaign_id).await,
        }
    }

    pub async fn create_campaign(
        self,
        http: &reqwest::Client,
        ctx: &AdContext,
        input: &AdCampaignInput,
        currency: &str,
    ) -> AppResult<String> {
        match self {
            Self::LinkedIn => linkedin::create_campaign(http, ctx, input, currency).await,
            Self::TikTok => tiktok::create_campaign(http, ctx, input).await,
        }
    }

    pub async fn set_status(
        self,
        http: &reqwest::Client,
        ctx: &AdContext,
        account_id: &str,
        campaign_id: &str,
        active: bool,
    ) -> AppResult<()> {
        match self {
            Self::LinkedIn => {
                linkedin::set_status(http, ctx, account_id, campaign_id, active).await
            }
            Self::TikTok => tiktok::set_status(http, ctx, account_id, campaign_id, active).await,
        }
    }

    pub async fn set_daily_budget(
        self,
        http: &reqwest::Client,
        ctx: &AdContext,
        account_id: &str,
        campaign_id: &str,
        amount: f64,
        currency: &str,
    ) -> AppResult<()> {
        match self {
            Self::LinkedIn => {
                linkedin::set_daily_budget(http, ctx, account_id, campaign_id, amount, currency)
                    .await
            }
            Self::TikTok => {
                tiktok::set_daily_budget(http, ctx, account_id, campaign_id, amount).await
            }
        }
    }

    /// What everything running in this account is set to spend per day.
    pub async fn committed_daily(
        self,
        http: &reqwest::Client,
        ctx: &AdContext,
        account_id: &str,
    ) -> AppResult<f64> {
        match self {
            Self::LinkedIn => linkedin::committed_daily(http, ctx, account_id).await,
            Self::TikTok => tiktok::committed_daily(http, ctx, account_id).await,
        }
    }

    pub async fn month_to_date_spend(
        self,
        http: &reqwest::Client,
        ctx: &AdContext,
        account_id: &str,
    ) -> AppResult<f64> {
        match self {
            Self::LinkedIn => linkedin::month_to_date_spend(http, ctx, account_id).await,
            Self::TikTok => tiktok::month_to_date_spend(http, ctx, account_id).await,
        }
    }

    /// `None` when the platform targets by country code and has no search.
    pub async fn search_locations(
        self,
        http: &reqwest::Client,
        ctx: &AdContext,
        account_id: &str,
        query: &str,
    ) -> AppResult<Option<Vec<LocationRow>>> {
        match self {
            Self::LinkedIn => linkedin::search_locations(http, ctx, query).await.map(Some),
            Self::TikTok => tiktok::search_locations(http, ctx, account_id, query)
                .await
                .map(Some),
        }
    }
}

/// A platform's error body as something a person (or a model) can act on.
pub fn platform_error(platform: &str, status: reqwest::StatusCode, body: &str) -> AppError {
    let parsed: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let message = [
        "/error/message",
        "/message",
        "/error_description",
        "/error",
        "/request_status_message",
    ]
    .iter()
    .find_map(|p| parsed.pointer(p).and_then(Value::as_str))
    .map(str::to_string)
    .unwrap_or_else(|| format!("request failed (HTTP {})", status.as_u16()));
    AppError::bad_request(format!("{platform}: {message}"))
}

/// Read a JSON number or numeric string.
pub fn num(value: Option<&Value>) -> f64 {
    match value {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0),
        Some(Value::String(s)) => s.trim().parse().unwrap_or(0.0),
        _ => 0.0,
    }
}

/// Days left in the current month, today included (UTC).
pub fn days_left_in_month(today: NaiveDate) -> i64 {
    let next_month = if today.month() == 12 {
        NaiveDate::from_ymd_opt(today.year() + 1, 1, 1)
    } else {
        NaiveDate::from_ymd_opt(today.year(), today.month() + 1, 1)
    };
    next_month.map_or(1, |n| (n - today).num_days().max(1))
}

pub fn today_utc() -> NaiveDate {
    Utc::now().date_naive()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(y: i32, m: u32, day: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(y, m, day).unwrap()
    }

    #[test]
    fn date_ranges_match_the_nest_backend() {
        let today = d(2026, 3, 15);
        assert_eq!(DateRange::Today.dates(today), (today, today));
        assert_eq!(
            DateRange::Yesterday.dates(today),
            (d(2026, 3, 14), d(2026, 3, 14))
        );
        assert_eq!(
            DateRange::Last7d.dates(today),
            (d(2026, 3, 8), d(2026, 3, 14))
        );
        assert_eq!(
            DateRange::Last30d.dates(today),
            (d(2026, 2, 13), d(2026, 3, 14))
        );
        assert_eq!(DateRange::ThisMonth.dates(today), (d(2026, 3, 1), today));
        assert_eq!(
            DateRange::LastMonth.dates(today),
            (d(2026, 2, 1), d(2026, 2, 28))
        );
        assert_eq!(
            DateRange::LastMonth.dates(d(2026, 1, 5)),
            (d(2025, 12, 1), d(2025, 12, 31))
        );
    }

    #[test]
    fn days_left_counts_today() {
        assert_eq!(days_left_in_month(d(2026, 3, 31)), 1);
        assert_eq!(days_left_in_month(d(2026, 12, 1)), 31);
        assert_eq!(days_left_in_month(d(2026, 2, 27)), 2);
    }

    #[test]
    fn platform_errors_surface_the_message() {
        let e = platform_error(
            "LinkedIn Ads",
            reqwest::StatusCode::BAD_REQUEST,
            r#"{"message":"Invalid budget","status":400}"#,
        );
        assert!(e.to_string().contains("LinkedIn Ads: Invalid budget"));
        let e = platform_error("LinkedIn Ads", reqwest::StatusCode::BAD_GATEWAY, "<html>");
        assert!(e.to_string().contains("HTTP 502"));
    }

    #[test]
    fn parses_only_ported_networks() {
        assert_eq!(Network::parse("LinkedIn").unwrap(), Network::LinkedIn);
        assert_eq!(Network::parse("tiktok").unwrap(), Network::TikTok);
        assert!(Network::parse("myspace").is_err());
    }
}
