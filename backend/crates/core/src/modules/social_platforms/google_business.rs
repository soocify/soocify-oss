use chrono::{DateTime, Datelike, Duration, Utc};
use serde_json::{json, Value};

use crate::error::{AppError, AppResult};

use super::types::{
    compose_caption, is_video_url, validate_public_url, AccountCredentials, ExternalPostItem,
    PlatformAccountMetrics, PublishOutcome, PublishPayload, TokenRefreshOutcome,
};

pub const GOOGLE_BUSINESS_POSTS_URL: &str = "https://mybusiness.googleapis.com/v4";
pub const GOOGLE_BUSINESS_INFO_URL: &str =
    "https://mybusinessbusinessinformation.googleapis.com/v1";
pub const GOOGLE_BUSINESS_PERFORMANCE_URL: &str =
    "https://businessprofileperformance.googleapis.com/v1";
pub const GOOGLE_OAUTH_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";

const MAX_SUMMARY_CHARS: usize = 1_500;
const MAX_MEDIA_COUNT: usize = 10;

fn parse_google_error(status: reqwest::StatusCode, text: &str) -> AppError {
    let body: Value = serde_json::from_str(text).unwrap_or_else(|_| json!({ "raw": text }));
    let msg = body
        .pointer("/error/message")
        .or_else(|| body.get("error_description"))
        .or_else(|| body.get("error"))
        .and_then(Value::as_str)
        .unwrap_or("Google Business Profile API request failed");

    AppError::bad_request(format!(
        "Google Business API error [HTTP {}]: {msg}",
        status.as_u16()
    ))
}

async fn parse_google_response(resp: reqwest::Response) -> AppResult<Value> {
    let status = resp.status();
    let text = resp.text().await.map_err(|e| {
        AppError::bad_request(format!("Failed to read Google Business response: {e}"))
    })?;

    if !status.is_success() {
        return Err(parse_google_error(status, &text));
    }

    if text.trim().is_empty() {
        return Ok(json!({ "ok": true }));
    }

    serde_json::from_str(&text)
        .map_err(|e| AppError::bad_request(format!("Invalid Google Business JSON response: {e}")))
}

/// Resolves the v4 local-post parent resource path `accounts/{accountId}/locations/{locationId}`.
fn resolve_local_post_parent(account: &AccountCredentials) -> AppResult<String> {
    let location = account
        .meta_str("locationName")
        .unwrap_or(account.account_id.as_str())
        .trim();

    if location.is_empty() {
        return Err(AppError::bad_request(
            "This account has no linked Google Business Profile location. Reconnect the account.",
        ));
    }

    if location.starts_with("accounts/") {
        return Ok(location.to_string());
    }

    let google_account = account.meta_str("googleAccountName").ok_or_else(|| {
        AppError::bad_request(
            "This account is missing googleAccountName metadata for Google Business Profile.",
        )
    })?;

    Ok(format!(
        "{}/{}",
        google_account.trim_end_matches('/'),
        location.trim_start_matches('/')
    ))
}

/// Resolves the v1 location resource name `locations/{locationId}`.
fn resolve_v1_location_name(account: &AccountCredentials) -> AppResult<String> {
    let raw = account
        .meta_str("locationName")
        .unwrap_or(account.account_id.as_str())
        .trim();

    if raw.is_empty() {
        return Err(AppError::bad_request(
            "Google Business account is missing a location resource name",
        ));
    }

    if let Some(idx) = raw.find("locations/") {
        return Ok(raw[idx..].to_string());
    }

    Ok(format!("locations/{}", raw.trim_start_matches('/')))
}

pub async fn publish(
    client: &reqwest::Client,
    account: &AccountCredentials,
    payload: &PublishPayload,
) -> AppResult<PublishOutcome> {
    let token = account.require_access_token()?;
    let parent = resolve_local_post_parent(account)?;

    let summary = compose_caption(&payload.content, &payload.hashtags, Some(MAX_SUMMARY_CHARS));
    let language_code = std::env::var("GOOGLE_BUSINESS_LANGUAGE")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "en-US".to_string());

    let mut body = json!({
        "languageCode": language_code,
        "summary": summary,
        "topicType": "STANDARD",
    });

    if !payload.media_urls.is_empty() {
        let mut media_items = Vec::new();
        for raw_url in payload.media_urls.iter().take(MAX_MEDIA_COUNT) {
            let safe_url = validate_public_url(raw_url, false)?;
            let format = if is_video_url(&safe_url) {
                "VIDEO"
            } else {
                "PHOTO"
            };
            media_items.push(json!({
                "mediaFormat": format,
                "sourceUrl": safe_url,
            }));
        }
        body["media"] = Value::Array(media_items);
    }

    if let Some(link) = payload
        .link_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let safe_link = validate_public_url(link, false)?;
        body["callToAction"] = json!({
            "actionType": "LEARN_MORE",
            "url": safe_link,
        });
    }

    let resp = client
        .post(format!("{GOOGLE_BUSINESS_POSTS_URL}/{parent}/localPosts"))
        .bearer_auth(token)
        .json(&body)
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Google Business publish failed: {e}")))?;

    let data = parse_google_response(resp).await?;
    let external_post_id = data
        .get("name")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            AppError::bad_request("Google Business publish response missing post resource name")
        })?
        .to_string();
    let published_url = data
        .get("searchUrl")
        .and_then(Value::as_str)
        .map(ToString::to_string);

    Ok(PublishOutcome {
        external_post_id,
        published_url,
        platform_response: data,
    })
}

pub async fn delete_post(
    client: &reqwest::Client,
    account: &AccountCredentials,
    external_post_id: &str,
) -> AppResult<()> {
    let token = account.require_access_token()?;
    let trimmed = external_post_id.trim();
    if trimmed.is_empty() {
        return Err(AppError::bad_request(
            "Missing Google Business local post resource name",
        ));
    }

    let resource_path = if trimmed.starts_with("accounts/") {
        trimmed.to_string()
    } else {
        let parent = resolve_local_post_parent(account)?;
        format!("{parent}/localPosts/{}", trimmed.trim_start_matches('/'))
    };

    let resp = client
        .delete(format!("{GOOGLE_BUSINESS_POSTS_URL}/{resource_path}"))
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Google Business delete failed: {e}")))?;

    let _ = parse_google_response(resp).await?;
    Ok(())
}

pub async fn refresh_token(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<TokenRefreshOutcome> {
    let refresh = account
        .refresh_token
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            AppError::bad_request("No refresh token available for Google Business account")
        })?;

    let client_id = std::env::var("GOOGLE_CLIENT_ID").unwrap_or_default();
    let client_secret = std::env::var("GOOGLE_CLIENT_SECRET").unwrap_or_default();
    if client_id.is_empty() || client_secret.is_empty() {
        return Err(AppError::bad_request(
            "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not configured",
        ));
    }

    let resp = client
        .post(GOOGLE_OAUTH_TOKEN_URL)
        .form(&[
            ("client_id", client_id.as_str()),
            ("client_secret", client_secret.as_str()),
            ("refresh_token", refresh),
            ("grant_type", "refresh_token"),
        ])
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Google token refresh failed: {e}")))?;

    let data = parse_google_response(resp).await?;
    let access_token = data
        .get("access_token")
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::bad_request("Google token refresh missing access_token"))?
        .to_string();
    let expires_in = data
        .get("expires_in")
        .and_then(Value::as_i64)
        .unwrap_or(3_600);

    Ok(TokenRefreshOutcome {
        access_token,
        refresh_token: data
            .get("refresh_token")
            .and_then(Value::as_str)
            .map(ToString::to_string),
        expires_at: Some(Utc::now() + Duration::seconds(expires_in)),
        metadata_patch: None,
    })
}

pub async fn validate_token(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<bool> {
    let token = match account.require_access_token() {
        Ok(t) => t,
        Err(_) => return Ok(false),
    };
    let location = match resolve_v1_location_name(account) {
        Ok(l) => l,
        Err(_) => return Ok(false),
    };

    let resp = client
        .get(format!("{GOOGLE_BUSINESS_INFO_URL}/{location}"))
        .bearer_auth(token)
        .query(&[("readMask", "name,title")])
        .send()
        .await;

    match resp {
        Ok(r) => Ok(r.status().is_success()),
        Err(_) => Ok(false),
    }
}

pub async fn fetch_metrics(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<PlatformAccountMetrics> {
    let token = account.require_access_token()?;
    let location = resolve_v1_location_name(account)?;

    let end = Utc::now().date_naive();
    let start = end - Duration::days(30);

    let start_year = start.year().to_string();
    let start_month = start.month().to_string();
    let start_day = start.day().to_string();
    let end_year = end.year().to_string();
    let end_month = end.month().to_string();
    let end_day = end.day().to_string();

    let resp = client
        .get(format!(
            "{GOOGLE_BUSINESS_PERFORMANCE_URL}/{location}:fetchMultiDailyMetricsTimeSeries"
        ))
        .bearer_auth(token)
        .query(&[
            ("dailyMetrics", "BUSINESS_IMPRESSIONS_DESKTOP_SEARCH"),
            ("dailyMetrics", "BUSINESS_IMPRESSIONS_MOBILE_SEARCH"),
            ("dailyMetrics", "BUSINESS_IMPRESSIONS_DESKTOP_MAPS"),
            ("dailyMetrics", "BUSINESS_IMPRESSIONS_MOBILE_MAPS"),
            ("dailyRange.start_date.year", start_year.as_str()),
            ("dailyRange.start_date.month", start_month.as_str()),
            ("dailyRange.start_date.day", start_day.as_str()),
            ("dailyRange.end_date.year", end_year.as_str()),
            ("dailyRange.end_date.month", end_month.as_str()),
            ("dailyRange.end_date.day", end_day.as_str()),
        ])
        .send()
        .await
        .map_err(|e| {
            AppError::bad_request(format!("Google Business metrics request failed: {e}"))
        })?;

    let data = parse_google_response(resp).await?;
    let total_views = sum_performance_impressions(&data);

    Ok(PlatformAccountMetrics {
        follower_count: 0,
        following_count: 0,
        posts_count: 0,
        impressions: total_views,
        reach: total_views,
        engagement_rate: 0.0,
        raw: data,
    })
}

fn sum_performance_impressions(data: &Value) -> i64 {
    let mut total = 0_i64;
    if let Some(multi) = data
        .get("multiDailyMetricTimeSeries")
        .and_then(Value::as_array)
    {
        for series in multi {
            if let Some(metrics) = series
                .get("dailyMetricTimeSeries")
                .and_then(Value::as_array)
            {
                for metric in metrics {
                    if let Some(points) = metric
                        .pointer("/timeSeries/datedValues")
                        .and_then(Value::as_array)
                    {
                        for point in points {
                            if let Some(val) = point.get("value").and_then(|v| {
                                v.as_i64()
                                    .or_else(|| v.as_str().and_then(|s| s.parse::<i64>().ok()))
                            }) {
                                total += val;
                            }
                        }
                    }
                }
            }
        }
    }
    total
}

pub async fn fetch_posts(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<Vec<ExternalPostItem>> {
    let token = account.require_access_token()?;
    let parent = resolve_local_post_parent(account)?;

    let resp = client
        .get(format!("{GOOGLE_BUSINESS_POSTS_URL}/{parent}/localPosts"))
        .bearer_auth(token)
        .query(&[("pageSize", "50")])
        .send()
        .await
        .map_err(|e| {
            AppError::bad_request(format!("Failed to fetch Google Business posts: {e}"))
        })?;

    let data = parse_google_response(resp).await?;
    let items = data
        .get("localPosts")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|post| {
            let external_id = post.get("name")?.as_str()?.to_string();
            let content = post
                .get("summary")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let published_at = post
                .get("createTime")
                .and_then(Value::as_str)
                .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                .map(|dt| dt.with_timezone(&Utc));
            let permalink = post
                .get("searchUrl")
                .and_then(Value::as_str)
                .map(ToString::to_string);
            let media_urls = post
                .get("media")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|m| {
                            m.get("googleUrl")
                                .or_else(|| m.get("sourceUrl"))
                                .and_then(Value::as_str)
                                .map(ToString::to_string)
                        })
                        .collect()
                })
                .unwrap_or_default();
            let views = post
                .pointer("/insights/viewCount")
                .and_then(Value::as_i64)
                .unwrap_or(0);

            Some(ExternalPostItem {
                external_id,
                content,
                published_at,
                permalink,
                media_urls,
                likes: 0,
                comments: 0,
                shares: 0,
                views,
            })
        })
        .collect();

    Ok(items)
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    fn sample_account(account_id: &str, metadata: Option<Value>) -> AccountCredentials {
        AccountCredentials {
            id: Uuid::new_v4(),
            organization_id: Uuid::new_v4(),
            platform: "google_business".to_string(),
            account_id: account_id.to_string(),
            account_name: "Demo Bakery".to_string(),
            access_token: Some("ya29.test".to_string()),
            refresh_token: Some("1//refresh".to_string()),
            token_expires_at: None,
            metadata,
            is_active: true,
            needs_reconnect: false,
        }
    }

    #[test]
    fn resolves_v4_parent_and_v1_location_names() {
        let bare = sample_account(
            "locations/42",
            Some(json!({ "googleAccountName": "accounts/7" })),
        );
        assert_eq!(
            resolve_local_post_parent(&bare).expect("v4 parent"),
            "accounts/7/locations/42"
        );
        assert_eq!(
            resolve_v1_location_name(&bare).expect("v1 location"),
            "locations/42"
        );

        let full = sample_account("accounts/7/locations/99", None);
        assert_eq!(
            resolve_local_post_parent(&full).expect("already prefixed"),
            "accounts/7/locations/99"
        );
        assert_eq!(
            resolve_v1_location_name(&full).expect("stripped v1 location"),
            "locations/99"
        );
    }

    #[test]
    fn sums_performance_impressions_from_time_series() {
        let sample = json!({
            "multiDailyMetricTimeSeries": [
                {
                    "dailyMetricTimeSeries": [
                        {
                            "timeSeries": {
                                "datedValues": [
                                    { "value": "12" },
                                    { "value": 8 },
                                    { "value": null }
                                ]
                            }
                        },
                        {
                            "timeSeries": {
                                "datedValues": [
                                    { "value": "5" }
                                ]
                            }
                        }
                    ]
                }
            ]
        });
        assert_eq!(sum_performance_impressions(&sample), 25);
    }
}
