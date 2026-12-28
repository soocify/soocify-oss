use std::time::Duration;

use chrono::{DateTime, TimeZone, Utc};
use serde_json::{json, Value};

use crate::error::{AppError, AppResult};

use super::types::{
    compose_caption, is_video_url, validate_public_url, AccountCredentials, ExternalPostItem,
    PlatformAccountMetrics, PublishOutcome, PublishPayload, TokenRefreshOutcome,
};

pub const TIKTOK_API_URL: &str = "https://open.tiktokapis.com/v2";

const MAX_TITLE_CHARS: usize = 2_200;
const MAX_PHOTO_COUNT: usize = 35;
const MAX_POLL_ATTEMPTS: usize = 30;
const POLL_INTERVAL_SECS: u64 = 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TikTokPostMode {
    DirectPost,
    MediaUpload,
}

impl TikTokPostMode {
    fn as_str(self) -> &'static str {
        match self {
            Self::DirectPost => "DIRECT_POST",
            Self::MediaUpload => "MEDIA_UPLOAD",
        }
    }
}

fn default_post_mode() -> TikTokPostMode {
    match std::env::var("TIKTOK_POST_MODE").ok().as_deref() {
        Some("DIRECT_POST") => TikTokPostMode::DirectPost,
        _ => TikTokPostMode::MediaUpload,
    }
}

fn is_app_audited() -> bool {
    std::env::var("TIKTOK_APP_AUDITED")
        .map(|v| v.eq_ignore_ascii_case("true"))
        .unwrap_or(false)
}

fn parse_tiktok_response(status: reqwest::StatusCode, text: &str) -> AppResult<Value> {
    let body: Value = serde_json::from_str(text).unwrap_or_else(|_| json!({ "raw": text }));

    let api_code = body
        .pointer("/error/code")
        .and_then(Value::as_str)
        .or_else(|| body.get("error").and_then(Value::as_str));

    let has_api_error = api_code.is_some_and(|c| !c.is_empty() && !c.eq_ignore_ascii_case("ok"));

    if !status.is_success() || has_api_error {
        let message = body
            .pointer("/error/message")
            .or_else(|| body.get("error_description"))
            .or_else(|| body.get("message"))
            .and_then(Value::as_str)
            .unwrap_or("TikTok API request failed");
        let code_suffix = api_code
            .filter(|c| !c.is_empty() && !c.eq_ignore_ascii_case("ok"))
            .map(|c| format!(" [{c}]"))
            .unwrap_or_default();
        return Err(AppError::bad_request(format!(
            "TikTok API error [HTTP {}]: {message}{code_suffix}",
            status.as_u16()
        )));
    }

    Ok(body)
}

async fn send_tiktok_json(
    client: &reqwest::Client,
    url: String,
    token: &str,
    body: &Value,
) -> AppResult<Value> {
    let resp = client
        .post(url)
        .bearer_auth(token)
        .header("Content-Type", "application/json; charset=UTF-8")
        .json(body)
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("TikTok HTTP request failed: {e}")))?;

    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| AppError::bad_request(format!("Failed to read TikTok response: {e}")))?;
    parse_tiktok_response(status, &text)
}

fn tiktok_option_bool(payload: &PublishPayload, key: &str) -> Option<bool> {
    payload
        .metadata
        .as_ref()
        .and_then(|m| m.get("tiktok"))
        .and_then(|t| t.get(key))
        .and_then(Value::as_bool)
}

fn tiktok_option_str<'a>(payload: &'a PublishPayload, key: &str) -> Option<&'a str> {
    payload
        .metadata
        .as_ref()
        .and_then(|m| m.get("tiktok"))
        .and_then(|t| t.get(key))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn cover_timestamp_ms(payload: &PublishPayload) -> Option<i64> {
    payload
        .metadata
        .as_ref()
        .and_then(|m| m.pointer("/cover/atSec").or_else(|| m.get("coverAtSec")))
        .and_then(Value::as_f64)
        .filter(|secs| *secs >= 0.0)
        .map(|secs| (secs * 1000.0).round() as i64)
}

async fn resolve_privacy_level(
    client: &reqwest::Client,
    token: &str,
    requested: Option<&str>,
) -> String {
    if !is_app_audited() {
        return "SELF_ONLY".to_string();
    }
    if let Some(level) = requested {
        return level.to_string();
    }

    match send_tiktok_json(
        client,
        format!("{TIKTOK_API_URL}/post/publish/creator_info/query/"),
        token,
        &json!({}),
    )
    .await
    {
        Ok(body) => body
            .pointer("/data/privacy_level_options/0")
            .and_then(Value::as_str)
            .unwrap_or("SELF_ONLY")
            .to_string(),
        Err(_) => "SELF_ONLY".to_string(),
    }
}

async fn init_video_post(
    client: &reqwest::Client,
    token: &str,
    video_url: &str,
    title: &str,
    mode: TikTokPostMode,
    payload: &PublishPayload,
) -> AppResult<String> {
    let endpoint = match mode {
        TikTokPostMode::DirectPost => format!("{TIKTOK_API_URL}/post/publish/video/init/"),
        TikTokPostMode::MediaUpload => format!("{TIKTOK_API_URL}/post/publish/inbox/video/init/"),
    };

    let mut body = json!({
        "source_info": {
            "source": "PULL_FROM_URL",
            "video_url": video_url,
        }
    });

    if mode == TikTokPostMode::DirectPost {
        let privacy_level =
            resolve_privacy_level(client, token, tiktok_option_str(payload, "privacyLevel")).await;
        let mut post_info = serde_json::Map::new();
        post_info.insert("title".to_string(), json!(title));
        post_info.insert("privacy_level".to_string(), json!(privacy_level));
        post_info.insert(
            "disable_duet".to_string(),
            json!(tiktok_option_bool(payload, "disableDuet").unwrap_or(false)),
        );
        post_info.insert(
            "disable_comment".to_string(),
            json!(tiktok_option_bool(payload, "disableComment").unwrap_or(false)),
        );
        post_info.insert(
            "disable_stitch".to_string(),
            json!(tiktok_option_bool(payload, "disableStitch").unwrap_or(false)),
        );
        if tiktok_option_bool(payload, "brandOrganicToggle").unwrap_or(false) {
            post_info.insert("brand_organic_toggle".to_string(), json!(true));
        }
        if tiktok_option_bool(payload, "brandContentToggle").unwrap_or(false)
            && privacy_level != "SELF_ONLY"
        {
            post_info.insert("brand_content_toggle".to_string(), json!(true));
        }
        if let Some(music_id) = tiktok_option_str(payload, "musicSoundId") {
            post_info.insert(
                "music_sound_info".to_string(),
                json!({ "music_sound_id": music_id }),
            );
        }
        if let Some(ts_ms) = cover_timestamp_ms(payload) {
            post_info.insert("video_cover_timestamp_ms".to_string(), json!(ts_ms));
        }
        body["post_info"] = Value::Object(post_info);
    }

    let data = send_tiktok_json(client, endpoint, token, &body).await?;
    data.pointer("/data/publish_id")
        .and_then(Value::as_str)
        .map(ToString::to_string)
        .ok_or_else(|| AppError::bad_request("TikTok video init did not return publish_id"))
}

async fn init_photo_post(
    client: &reqwest::Client,
    token: &str,
    image_urls: &[String],
    title: &str,
    mode: TikTokPostMode,
    payload: &PublishPayload,
) -> AppResult<String> {
    let mut post_info = serde_json::Map::new();
    post_info.insert("title".to_string(), json!(title));
    post_info.insert("description".to_string(), json!(title));

    let privacy_level = if mode == TikTokPostMode::DirectPost {
        let level =
            resolve_privacy_level(client, token, tiktok_option_str(payload, "privacyLevel")).await;
        post_info.insert("privacy_level".to_string(), json!(level));
        Some(level)
    } else {
        None
    };

    if tiktok_option_bool(payload, "autoAddMusic").unwrap_or(false) {
        post_info.insert("auto_add_music".to_string(), json!(true));
    }
    if let Some(disable_comment) = tiktok_option_bool(payload, "disableComment") {
        post_info.insert("disable_comment".to_string(), json!(disable_comment));
    }
    if tiktok_option_bool(payload, "brandOrganicToggle").unwrap_or(false) {
        post_info.insert("brand_organic_toggle".to_string(), json!(true));
    }
    if tiktok_option_bool(payload, "brandContentToggle").unwrap_or(false)
        && privacy_level.as_deref() != Some("SELF_ONLY")
    {
        post_info.insert("brand_content_toggle".to_string(), json!(true));
    }

    let body = json!({
        "media_type": "PHOTO",
        "post_mode": mode.as_str(),
        "post_info": Value::Object(post_info),
        "source_info": {
            "source": "PULL_FROM_URL",
            "photo_images": image_urls,
            "photo_cover_index": 0,
        }
    });

    let data = send_tiktok_json(
        client,
        format!("{TIKTOK_API_URL}/post/publish/content/init/"),
        token,
        &body,
    )
    .await?;

    data.pointer("/data/publish_id")
        .and_then(Value::as_str)
        .map(ToString::to_string)
        .ok_or_else(|| AppError::bad_request("TikTok photo init did not return publish_id"))
}

async fn wait_for_publish(
    client: &reqwest::Client,
    token: &str,
    publish_id: &str,
) -> AppResult<Value> {
    let endpoint = format!("{TIKTOK_API_URL}/post/publish/status/fetch/");
    for attempt in 0..MAX_POLL_ATTEMPTS {
        let resp = send_tiktok_json(
            client,
            endpoint.clone(),
            token,
            &json!({ "publish_id": publish_id }),
        )
        .await?;
        let data = resp.get("data").cloned().unwrap_or(Value::Null);
        let status = data
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or("PROCESSING_UPLOAD");

        match status {
            "PUBLISH_COMPLETE" | "SEND_TO_USER_INBOX" => return Ok(data),
            "FAILED" => {
                let reason = data
                    .get("fail_reason")
                    .and_then(Value::as_str)
                    .unwrap_or("no reason provided");
                return Err(AppError::bad_request(format!(
                    "TikTok failed to publish media: {reason}"
                )));
            }
            _ => {
                if attempt + 1 < MAX_POLL_ATTEMPTS {
                    tokio::time::sleep(Duration::from_secs(POLL_INTERVAL_SECS)).await;
                }
            }
        }
    }

    Err(AppError::bad_request(
        "Timed out waiting for TikTok to process the media",
    ))
}

pub async fn publish(
    client: &reqwest::Client,
    account: &AccountCredentials,
    payload: &PublishPayload,
) -> AppResult<PublishOutcome> {
    let token = account.require_access_token()?;
    if payload.media_urls.is_empty() {
        return Err(AppError::bad_request(
            "TikTok requires a video or at least one image",
        ));
    }

    let media_urls: Vec<String> = payload
        .media_urls
        .iter()
        .take(MAX_PHOTO_COUNT)
        .map(|u| validate_public_url(u, false))
        .collect::<AppResult<Vec<_>>>()?;

    let is_video = is_video_url(&media_urls[0]);
    let base_text = payload
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(payload.content.as_str());
    let title = compose_caption(base_text, &payload.hashtags, Some(MAX_TITLE_CHARS));

    let requested_draft = tiktok_option_bool(payload, "sendAsDraft").unwrap_or(false);
    let mut mode = if requested_draft {
        TikTokPostMode::MediaUpload
    } else {
        default_post_mode()
    };

    let init_result = if is_video {
        init_video_post(client, token, &media_urls[0], &title, mode, payload).await
    } else {
        init_photo_post(client, token, &media_urls, &title, mode, payload).await
    };

    let publish_id = match init_result {
        Ok(id) => id,
        Err(err) if mode == TikTokPostMode::DirectPost => {
            tracing::warn!(
                error = %err,
                "TikTok direct post refused; falling back to MEDIA_UPLOAD draft"
            );
            mode = TikTokPostMode::MediaUpload;
            if is_video {
                init_video_post(client, token, &media_urls[0], &title, mode, payload).await?
            } else {
                init_photo_post(client, token, &media_urls, &title, mode, payload).await?
            }
        }
        Err(err) => return Err(err),
    };

    let status_data = wait_for_publish(client, token, &publish_id).await?;
    let public_post_id = status_data
        .pointer("/publicaly_available_post_id/0")
        .and_then(|v| {
            v.as_str()
                .map(ToString::to_string)
                .or_else(|| v.as_i64().map(|n| n.to_string()))
        });

    let external_post_id = public_post_id.clone().unwrap_or_else(|| publish_id.clone());
    let published_url = public_post_id.map(|pid| {
        let username = account.meta_str("username").unwrap_or("");
        format!("https://www.tiktok.com/@{username}/video/{pid}")
    });

    let awaiting_creator =
        status_data.get("status").and_then(Value::as_str) == Some("SEND_TO_USER_INBOX");

    Ok(PublishOutcome {
        external_post_id,
        published_url,
        platform_response: json!({
            "postMode": mode.as_str(),
            "publishId": publish_id,
            "awaitingCreatorAction": awaiting_creator,
            "status": status_data,
        }),
    })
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
        .ok_or_else(|| AppError::bad_request("No refresh token available for TikTok account"))?;

    let client_key = std::env::var("TIKTOK_CLIENT_KEY").unwrap_or_default();
    let client_secret = std::env::var("TIKTOK_CLIENT_SECRET").unwrap_or_default();
    if client_key.is_empty() || client_secret.is_empty() {
        return Err(AppError::bad_request(
            "TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET are not configured",
        ));
    }

    let resp = client
        .post(format!("{TIKTOK_API_URL}/oauth/token/"))
        .form(&[
            ("client_key", client_key.as_str()),
            ("client_secret", client_secret.as_str()),
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh),
        ])
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("TikTok token refresh failed: {e}")))?;

    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| AppError::bad_request(format!("Failed to read TikTok token response: {e}")))?;
    let data = parse_tiktok_response(status, &text)?;

    let access_token = data
        .get("access_token")
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::bad_request("TikTok token refresh response missing access_token"))?
        .to_string();
    let new_refresh = data
        .get("refresh_token")
        .and_then(Value::as_str)
        .map(ToString::to_string)
        .or_else(|| Some(refresh.to_string()));
    let expires_in = data
        .get("expires_in")
        .and_then(Value::as_i64)
        .unwrap_or(86_400);

    Ok(TokenRefreshOutcome {
        access_token,
        refresh_token: new_refresh,
        expires_at: Some(Utc::now() + chrono::Duration::seconds(expires_in)),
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

    let resp = client
        .get(format!("{TIKTOK_API_URL}/user/info/"))
        .bearer_auth(token)
        .query(&[("fields", "open_id")])
        .send()
        .await;

    match resp {
        Ok(r) => {
            let status = r.status();
            let text = r.text().await.unwrap_or_default();
            match parse_tiktok_response(status, &text) {
                Ok(body) => Ok(body
                    .pointer("/data/user/open_id")
                    .and_then(Value::as_str)
                    .is_some_and(|s| !s.is_empty())),
                Err(_) => Ok(false),
            }
        }
        Err(_) => Ok(false),
    }
}

async fn fetch_user_fields(
    client: &reqwest::Client,
    token: &str,
    fields: &str,
) -> AppResult<Value> {
    let resp = client
        .get(format!("{TIKTOK_API_URL}/user/info/"))
        .bearer_auth(token)
        .query(&[("fields", fields)])
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("TikTok user info request failed: {e}")))?;
    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| AppError::bad_request(format!("Failed to read TikTok user info: {e}")))?;
    let body = parse_tiktok_response(status, &text)?;
    Ok(body
        .pointer("/data/user")
        .cloned()
        .unwrap_or_else(|| json!({})))
}

pub async fn fetch_metrics(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<PlatformAccountMetrics> {
    let token = account.require_access_token()?;
    let basic =
        fetch_user_fields(client, token, "open_id,union_id,avatar_url,display_name").await?;
    let stats = fetch_user_fields(
        client,
        token,
        "follower_count,following_count,likes_count,video_count",
    )
    .await
    .unwrap_or_else(|_| json!({}));

    let follower_count = stats
        .get("follower_count")
        .and_then(Value::as_i64)
        .unwrap_or(0) as i32;
    let following_count = stats
        .get("following_count")
        .and_then(Value::as_i64)
        .unwrap_or(0) as i32;
    let posts_count = stats
        .get("video_count")
        .and_then(Value::as_i64)
        .unwrap_or(0) as i32;

    Ok(PlatformAccountMetrics {
        follower_count,
        following_count,
        posts_count,
        impressions: 0,
        reach: 0,
        engagement_rate: 0.0,
        raw: json!({
            "basic": basic,
            "stats": stats,
        }),
    })
}

fn unix_seconds_to_utc(secs: i64) -> Option<DateTime<Utc>> {
    Utc.timestamp_opt(secs, 0).single()
}

pub async fn fetch_posts(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<Vec<ExternalPostItem>> {
    let token = account.require_access_token()?;
    let target = 50_usize;
    let mut collected = Vec::new();
    let mut cursor: Option<i64> = None;

    while collected.len() < target {
        let page_size = (target - collected.len()).min(20);
        let mut body = json!({ "max_count": page_size });
        if let Some(c) = cursor {
            body["cursor"] = json!(c);
        }

        let resp = client
            .post(format!("{TIKTOK_API_URL}/video/list/"))
            .bearer_auth(token)
            .header("Content-Type", "application/json; charset=UTF-8")
            .query(&[(
                "fields",
                "id,title,video_description,create_time,cover_image_url,share_url,view_count,like_count,comment_count,share_count",
            )])
            .json(&body)
            .send()
            .await
            .map_err(|e| AppError::bad_request(format!("Failed to fetch TikTok videos: {e}")))?;

        let status = resp.status();
        let text = resp
            .text()
            .await
            .map_err(|e| AppError::bad_request(format!("Failed to read TikTok video list: {e}")))?;
        let parsed = parse_tiktok_response(status, &text)?;

        let videos = parsed
            .pointer("/data/videos")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();

        if videos.is_empty() {
            break;
        }

        for video in videos {
            let Some(external_id) = video.get("id").and_then(Value::as_str) else {
                continue;
            };
            let content = video
                .get("video_description")
                .or_else(|| video.get("title"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let published_at = video
                .get("create_time")
                .and_then(Value::as_i64)
                .and_then(unix_seconds_to_utc);
            let permalink = video
                .get("share_url")
                .and_then(Value::as_str)
                .map(ToString::to_string);
            let media_urls = video
                .get("cover_image_url")
                .and_then(Value::as_str)
                .map(|u| vec![u.to_string()])
                .unwrap_or_default();

            collected.push(ExternalPostItem {
                external_id: external_id.to_string(),
                content,
                published_at,
                permalink,
                media_urls,
                likes: video.get("like_count").and_then(Value::as_i64).unwrap_or(0),
                comments: video
                    .get("comment_count")
                    .and_then(Value::as_i64)
                    .unwrap_or(0),
                shares: video
                    .get("share_count")
                    .and_then(Value::as_i64)
                    .unwrap_or(0),
                views: video.get("view_count").and_then(Value::as_i64).unwrap_or(0),
            });
        }

        let has_more = parsed
            .pointer("/data/has_more")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        cursor = parsed.pointer("/data/cursor").and_then(Value::as_i64);
        if !has_more || cursor.is_none() {
            break;
        }
    }

    collected.truncate(target);
    Ok(collected)
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    fn sample_payload(metadata: Option<Value>) -> PublishPayload {
        PublishPayload {
            post_id: Uuid::new_v4(),
            content: "Check this out".to_string(),
            title: Some("Clip Title".to_string()),
            content_type: "video".to_string(),
            media_urls: vec!["https://cdn.example.com/v.mp4".to_string()],
            hashtags: vec!["fyp".to_string()],
            mentions: vec![],
            link_url: None,
            first_comment: None,
            metadata,
        }
    }

    #[test]
    fn parses_tiktok_ok_and_error_responses() {
        let ok = parse_tiktok_response(
            reqwest::StatusCode::OK,
            r#"{"data":{"publish_id":"pub_123"},"error":{"code":"ok","message":""}}"#,
        )
        .expect("should accept ok response");
        assert_eq!(ok["data"]["publish_id"], "pub_123");

        let err = parse_tiktok_response(
            reqwest::StatusCode::OK,
            r#"{"error":{"code":"unaudited_client_can_only_post_to_private_accounts","message":"Please review guidelines"}}"#,
        );
        assert!(err.is_err());
        let msg = err.unwrap_err().to_string();
        assert!(msg.contains("unaudited_client_can_only_post_to_private_accounts"));
    }

    #[test]
    fn reads_tiktok_options_and_cover_timestamp() {
        let payload = sample_payload(Some(json!({
            "tiktok": {
                "sendAsDraft": true,
                "privacyLevel": "PUBLIC_TO_EVERYONE",
                "disableDuet": true,
                "musicSoundId": "clip_99"
            },
            "cover": { "atSec": 2.5 }
        })));

        assert_eq!(tiktok_option_bool(&payload, "sendAsDraft"), Some(true));
        assert_eq!(tiktok_option_bool(&payload, "disableDuet"), Some(true));
        assert_eq!(
            tiktok_option_str(&payload, "privacyLevel"),
            Some("PUBLIC_TO_EVERYONE")
        );
        assert_eq!(tiktok_option_str(&payload, "musicSoundId"), Some("clip_99"));
        assert_eq!(cover_timestamp_ms(&payload), Some(2500));
    }

    #[test]
    fn converts_unix_seconds_to_utc() {
        let dt = unix_seconds_to_utc(1_700_000_000).expect("valid timestamp");
        assert_eq!(dt.timestamp(), 1_700_000_000);
    }
}
