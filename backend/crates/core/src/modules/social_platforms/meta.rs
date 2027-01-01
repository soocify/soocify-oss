use std::time::Duration;

use chrono::{DateTime, Utc};
use serde_json::{json, Value};

use crate::error::{AppError, AppResult};

use super::types::{
    compose_caption, is_video_url, validate_public_url, AccountCredentials, ExternalPostItem,
    PlatformAccountMetrics, PublishOutcome, PublishPayload, TokenRefreshOutcome,
};

pub const FACEBOOK_GRAPH_URL: &str = "https://graph.facebook.com/v21.0";
pub const INSTAGRAM_GRAPH_URL: &str = "https://graph.instagram.com/v21.0";
/// Instagram Login: short-lived token exchange (form POST).
pub const INSTAGRAM_TOKEN_URL: &str = "https://api.instagram.com/oauth/access_token";
/// Instagram Login: short-lived -> long-lived exchange (`ig_exchange_token`).
pub const INSTAGRAM_LONG_LIVED_TOKEN_URL: &str = "https://graph.instagram.com/access_token";
/// Instagram Login: long-lived token refresh (`ig_refresh_token`).
pub const INSTAGRAM_REFRESH_TOKEN_URL: &str = "https://graph.instagram.com/refresh_access_token";
pub const THREADS_GRAPH_URL: &str = "https://graph.threads.net/v1.0";
pub const THREADS_OAUTH_URL: &str = "https://graph.threads.net";

const MAX_FACEBOOK_CHARS: usize = 63_206;
const MAX_INSTAGRAM_CHARS: usize = 2_200;
const MAX_THREADS_CHARS: usize = 500;
const MAX_POLL_ATTEMPTS: usize = 25;
const POLL_INTERVAL_SECS: u64 = 3;

// ---------------------------------------------------------------------------
// Shared Meta Graph API Helpers
// ---------------------------------------------------------------------------

fn extract_graph_error(platform: &str, status: reqwest::StatusCode, body: &Value) -> AppError {
    let err = body.get("error");
    let message = err
        .and_then(|e| {
            e.get("error_user_msg")
                .or_else(|| e.get("message"))
                .and_then(Value::as_str)
        })
        .or_else(|| body.get("message").and_then(Value::as_str))
        .unwrap_or("Unexpected Meta Graph API error");

    let code = err
        .and_then(|e| e.get("code"))
        .and_then(Value::as_i64)
        .map(|c| format!(" (code {c})"))
        .unwrap_or_default();

    AppError::bad_request(format!(
        "{platform} API error [HTTP {}]{code}: {message}",
        status.as_u16()
    ))
}

async fn parse_graph_response(platform: &str, resp: reqwest::Response) -> AppResult<Value> {
    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| AppError::bad_request(format!("{platform} response read error: {e}")))?;

    let body: Value = serde_json::from_str(&text).unwrap_or_else(|_| json!({ "raw": text }));

    if !status.is_success() || body.get("error").is_some() {
        return Err(extract_graph_error(platform, status, &body));
    }

    Ok(body)
}

fn instagram_base_url(account: &AccountCredentials) -> &'static str {
    if account.meta_str("connectedVia") == Some("facebook_page") {
        FACEBOOK_GRAPH_URL
    } else {
        INSTAGRAM_GRAPH_URL
    }
}

fn instagram_account_node(account: &AccountCredentials) -> &str {
    if account.meta_str("connectedVia") == Some("facebook_page") {
        account.account_id.as_str()
    } else {
        "me"
    }
}

fn extract_cover_url(payload: &PublishPayload) -> Option<&str> {
    payload
        .metadata
        .as_ref()
        .and_then(|m| {
            m.pointer("/cover/url")
                .or_else(|| m.get("coverUrl"))
                .or_else(|| m.get("cover_url"))
        })
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn parse_meta_timestamp(raw: Option<&str>) -> Option<DateTime<Utc>> {
    let s = raw?.trim();
    if s.is_empty() {
        return None;
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(s) {
        return Some(dt.with_timezone(&Utc));
    }
    // Meta often omits the colon in timezone offsets (e.g. `2025-01-01T12:00:00+0000`)
    DateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S%z")
        .ok()
        .map(|dt| dt.with_timezone(&Utc))
}

fn build_instagram_container_body(
    media_url: &str,
    caption: Option<&str>,
    access_token: &str,
    is_carousel_item: bool,
    is_story: bool,
    cover_url: Option<&str>,
) -> Value {
    let mut body = serde_json::Map::new();
    body.insert("access_token".to_string(), json!(access_token));

    if is_video_url(media_url) {
        body.insert("video_url".to_string(), json!(media_url));
        let media_type = if is_carousel_item {
            "VIDEO"
        } else if is_story {
            "STORIES"
        } else {
            "REELS"
        };
        body.insert("media_type".to_string(), json!(media_type));
        if let Some(cover) = cover_url.filter(|_| media_type == "REELS") {
            body.insert("cover_url".to_string(), json!(cover));
        }
    } else {
        body.insert("image_url".to_string(), json!(media_url));
        if is_story {
            body.insert("media_type".to_string(), json!("STORIES"));
        }
    }

    if is_carousel_item {
        body.insert("is_carousel_item".to_string(), json!(true));
    } else if !is_story {
        if let Some(cap) = caption.filter(|s| !s.is_empty()) {
            body.insert("caption".to_string(), json!(cap));
        }
    }

    Value::Object(body)
}

// ===========================================================================
// FACEBOOK
// ===========================================================================

pub async fn publish_facebook(
    client: &reqwest::Client,
    account: &AccountCredentials,
    payload: &PublishPayload,
) -> AppResult<PublishOutcome> {
    let token = account.require_access_token()?;
    let page_id = account.account_id.trim();
    if page_id.is_empty() {
        return Err(AppError::bad_request(
            "Facebook account is missing page account_id",
        ));
    }

    let media_urls: Vec<String> = payload
        .media_urls
        .iter()
        .take(10)
        .map(|u| validate_public_url(u, false))
        .collect::<AppResult<Vec<_>>>()?;

    if payload.content_type.eq_ignore_ascii_case("story") {
        let first_media = media_urls
            .first()
            .ok_or_else(|| AppError::bad_request("A Facebook story requires an image or video"))?;
        return publish_facebook_story(client, page_id, token, first_media).await;
    }

    let caption = compose_caption(
        &payload.content,
        &payload.hashtags,
        Some(MAX_FACEBOOK_CHARS),
    );

    let response = if media_urls.is_empty() {
        let mut body = json!({
            "message": caption,
            "access_token": token,
        });
        if let Some(link) = payload
            .link_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let safe_link = validate_public_url(link, false)?;
            body["link"] = json!(safe_link);
        }
        let resp = client
            .post(format!("{FACEBOOK_GRAPH_URL}/{page_id}/feed"))
            .json(&body)
            .send()
            .await
            .map_err(|e| AppError::bad_request(format!("Facebook feed publish failed: {e}")))?;
        parse_graph_response("Facebook", resp).await?
    } else if media_urls.len() == 1 && is_video_url(&media_urls[0]) {
        let mut body = json!({
            "file_url": media_urls[0],
            "description": caption,
            "access_token": token,
        });
        if let Some(title) = payload
            .title
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            body["title"] = json!(title);
        }
        let resp = client
            .post(format!("{FACEBOOK_GRAPH_URL}/{page_id}/videos"))
            .json(&body)
            .send()
            .await
            .map_err(|e| AppError::bad_request(format!("Facebook video publish failed: {e}")))?;
        parse_graph_response("Facebook", resp).await?
    } else if media_urls.len() == 1 {
        let resp = client
            .post(format!("{FACEBOOK_GRAPH_URL}/{page_id}/photos"))
            .json(&json!({
                "url": media_urls[0],
                "caption": caption,
                "access_token": token,
            }))
            .send()
            .await
            .map_err(|e| AppError::bad_request(format!("Facebook photo publish failed: {e}")))?;
        parse_graph_response("Facebook", resp).await?
    } else {
        let mut attached_media = Vec::with_capacity(media_urls.len());
        for url in &media_urls {
            let upload_resp = client
                .post(format!("{FACEBOOK_GRAPH_URL}/{page_id}/photos"))
                .json(&json!({
                    "url": url,
                    "published": false,
                    "access_token": token,
                }))
                .send()
                .await
                .map_err(|e| {
                    AppError::bad_request(format!("Facebook multi-photo upload failed: {e}"))
                })?;
            let uploaded = parse_graph_response("Facebook", upload_resp).await?;
            let photo_id = uploaded.get("id").and_then(Value::as_str).ok_or_else(|| {
                AppError::bad_request("Facebook photo upload did not return an id")
            })?;
            attached_media.push(json!({ "media_fbid": photo_id }));
        }

        let resp = client
            .post(format!("{FACEBOOK_GRAPH_URL}/{page_id}/feed"))
            .json(&json!({
                "message": caption,
                "attached_media": attached_media,
                "access_token": token,
            }))
            .send()
            .await
            .map_err(|e| AppError::bad_request(format!("Facebook album publish failed: {e}")))?;
        parse_graph_response("Facebook", resp).await?
    };

    let post_id = response
        .get("post_id")
        .or_else(|| response.get("id"))
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::bad_request("Facebook response did not include a post ID"))?
        .to_string();

    if let Some(first_comment) = payload
        .first_comment
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if let Err(err) = post_facebook_comment(client, &post_id, token, first_comment).await {
            tracing::warn!(
                post_id = %post_id,
                error = %err,
                "Facebook first comment failed after publish"
            );
        }
    }

    Ok(PublishOutcome {
        published_url: Some(format!("https://facebook.com/{post_id}")),
        external_post_id: post_id,
        platform_response: response,
    })
}

async fn publish_facebook_story(
    client: &reqwest::Client,
    page_id: &str,
    token: &str,
    media_url: &str,
) -> AppResult<PublishOutcome> {
    if is_video_url(media_url) {
        let start_resp = client
            .post(format!("{FACEBOOK_GRAPH_URL}/{page_id}/video_stories"))
            .json(&json!({
                "upload_phase": "start",
                "access_token": token,
            }))
            .send()
            .await
            .map_err(|e| {
                AppError::bad_request(format!("Facebook video story start failed: {e}"))
            })?;
        let start_data = parse_graph_response("Facebook", start_resp).await?;

        let video_id = start_data
            .get("video_id")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                AppError::bad_request("Facebook video story start did not return video_id")
            })?
            .to_string();
        let upload_url = start_data
            .get("upload_url")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                AppError::bad_request("Facebook video story start did not return upload_url")
            })?;

        let transfer_resp = client
            .post(upload_url)
            .header("Authorization", format!("OAuth {token}"))
            .header("file_url", media_url)
            .send()
            .await
            .map_err(|e| {
                AppError::bad_request(format!("Facebook video story transfer failed: {e}"))
            })?;
        let _ = parse_graph_response("Facebook", transfer_resp).await?;

        let finish_resp = client
            .post(format!("{FACEBOOK_GRAPH_URL}/{page_id}/video_stories"))
            .json(&json!({
                "upload_phase": "finish",
                "video_id": video_id,
                "access_token": token,
            }))
            .send()
            .await
            .map_err(|e| {
                AppError::bad_request(format!("Facebook video story finish failed: {e}"))
            })?;
        let finish_data = parse_graph_response("Facebook", finish_resp).await?;

        let post_id = finish_data
            .get("post_id")
            .and_then(Value::as_str)
            .unwrap_or(&video_id)
            .to_string();

        Ok(PublishOutcome {
            published_url: Some(format!("https://facebook.com/{post_id}")),
            external_post_id: post_id,
            platform_response: finish_data,
        })
    } else {
        let upload_resp = client
            .post(format!("{FACEBOOK_GRAPH_URL}/{page_id}/photos"))
            .json(&json!({
                "url": media_url,
                "published": false,
                "access_token": token,
            }))
            .send()
            .await
            .map_err(|e| {
                AppError::bad_request(format!("Facebook story photo upload failed: {e}"))
            })?;
        let uploaded = parse_graph_response("Facebook", upload_resp).await?;
        let photo_id = uploaded
            .get("id")
            .and_then(Value::as_str)
            .ok_or_else(|| AppError::bad_request("Facebook story photo upload did not return id"))?
            .to_string();

        let story_resp = client
            .post(format!("{FACEBOOK_GRAPH_URL}/{page_id}/photo_stories"))
            .json(&json!({
                "photo_id": photo_id,
                "access_token": token,
            }))
            .send()
            .await
            .map_err(|e| {
                AppError::bad_request(format!("Facebook photo story publish failed: {e}"))
            })?;
        let story_data = parse_graph_response("Facebook", story_resp).await?;

        let post_id = story_data
            .get("post_id")
            .or_else(|| story_data.get("id"))
            .and_then(Value::as_str)
            .unwrap_or(&photo_id)
            .to_string();

        Ok(PublishOutcome {
            published_url: Some(format!("https://facebook.com/{post_id}")),
            external_post_id: post_id,
            platform_response: story_data,
        })
    }
}

async fn post_facebook_comment(
    client: &reqwest::Client,
    post_id: &str,
    token: &str,
    text: &str,
) -> AppResult<Value> {
    let resp = client
        .post(format!("{FACEBOOK_GRAPH_URL}/{post_id}/comments"))
        .query(&[("access_token", token)])
        .json(&json!({ "message": text }))
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Facebook comment request failed: {e}")))?;
    parse_graph_response("Facebook", resp).await
}

pub async fn edit_facebook_post(
    client: &reqwest::Client,
    account: &AccountCredentials,
    external_post_id: &str,
    content: &str,
) -> AppResult<Value> {
    let token = account.require_access_token()?;
    let trimmed_id = external_post_id.trim();
    if trimmed_id.is_empty() {
        return Err(AppError::bad_request("Missing Facebook post ID"));
    }

    let message: String = content.chars().take(MAX_FACEBOOK_CHARS).collect();
    let resp = client
        .post(format!("{FACEBOOK_GRAPH_URL}/{trimmed_id}"))
        .json(&json!({
            "message": message,
            "access_token": token,
        }))
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Facebook edit request failed: {e}")))?;

    parse_graph_response("Facebook", resp).await
}

pub async fn delete_facebook_post(
    client: &reqwest::Client,
    account: &AccountCredentials,
    external_post_id: &str,
) -> AppResult<()> {
    let token = account.require_access_token()?;
    let trimmed_id = external_post_id.trim();
    if trimmed_id.is_empty() {
        return Err(AppError::bad_request("Missing Facebook post ID"));
    }

    let resp = client
        .delete(format!("{FACEBOOK_GRAPH_URL}/{trimmed_id}"))
        .query(&[("access_token", token)])
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Facebook delete request failed: {e}")))?;

    let _ = parse_graph_response("Facebook", resp).await?;
    Ok(())
}

pub async fn validate_facebook_token(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<bool> {
    let token = match account.require_access_token() {
        Ok(t) => t,
        Err(_) => return Ok(false),
    };

    let resp = client
        .get(format!("{FACEBOOK_GRAPH_URL}/me"))
        .query(&[("fields", "id"), ("access_token", token)])
        .send()
        .await;

    match resp {
        Ok(r) if r.status().is_success() => {
            let body: Value = r.json().await.unwrap_or(Value::Null);
            Ok(body
                .get("id")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.is_empty()))
        }
        _ => Ok(false),
    }
}

pub async fn fetch_facebook_metrics(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<PlatformAccountMetrics> {
    let token = account.require_access_token()?;
    let page_id = account.account_id.trim();

    let mut follower_count = 0_i32;
    let mut page_raw = Value::Null;

    if let Ok(resp) = client
        .get(format!("{FACEBOOK_GRAPH_URL}/{page_id}"))
        .query(&[
            ("fields", "id,name,followers_count,fan_count"),
            ("access_token", token),
        ])
        .send()
        .await
    {
        if let Ok(data) = parse_graph_response("Facebook", resp).await {
            follower_count = data
                .get("followers_count")
                .or_else(|| data.get("fan_count"))
                .and_then(Value::as_i64)
                .unwrap_or(0) as i32;
            page_raw = data;
        }
    }

    let fetch_insight = |metric: &'static str| async move {
        let resp = client
            .get(format!("{FACEBOOK_GRAPH_URL}/{page_id}/insights"))
            .query(&[
                ("metric", metric),
                ("period", "day"),
                ("access_token", token),
            ])
            .send()
            .await
            .ok()?;
        let data = parse_graph_response("Facebook", resp).await.ok()?;
        data.pointer("/data/0/values")
            .and_then(Value::as_array)
            .and_then(|arr| arr.last())
            .and_then(|v| v.get("value"))
            .and_then(Value::as_i64)
    };

    let (views, engagements, daily_follows) = tokio::join!(
        fetch_insight("page_views_total"),
        fetch_insight("page_post_engagements"),
        fetch_insight("page_daily_follows"),
    );

    let impressions = views.unwrap_or(0);
    let eng = engagements.unwrap_or(0);
    let engagement_rate = if impressions > 0 {
        (eng as f64 / impressions as f64) * 100.0
    } else {
        0.0
    };

    Ok(PlatformAccountMetrics {
        follower_count,
        following_count: 0,
        posts_count: 0,
        impressions,
        reach: impressions,
        engagement_rate,
        raw: json!({
            "page": page_raw,
            "views": views,
            "engagements": engagements,
            "dailyFollows": daily_follows,
        }),
    })
}

pub async fn fetch_facebook_posts(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<Vec<ExternalPostItem>> {
    let token = account.require_access_token()?;
    let page_id = account.account_id.trim();

    let resp = client
        .get(format!("{FACEBOOK_GRAPH_URL}/{page_id}/posts"))
        .query(&[
            (
                "fields",
                "id,message,created_time,full_picture,permalink_url,reactions.summary(true),comments.summary(true),shares",
            ),
            ("limit", "50"),
            ("access_token", token),
        ])
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Failed to fetch Facebook posts: {e}")))?;

    let body = parse_graph_response("Facebook", resp).await?;
    let items = body
        .get("data")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|post| {
            let external_id = post.get("id")?.as_str()?.to_string();
            let content = post
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let published_at =
                parse_meta_timestamp(post.get("created_time").and_then(Value::as_str));
            let permalink = post
                .get("permalink_url")
                .and_then(Value::as_str)
                .map(ToString::to_string);
            let media_urls = post
                .get("full_picture")
                .and_then(Value::as_str)
                .map(|u| vec![u.to_string()])
                .unwrap_or_default();
            let likes = post
                .pointer("/reactions/summary/total_count")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let comments = post
                .pointer("/comments/summary/total_count")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let shares = post
                .pointer("/shares/count")
                .and_then(Value::as_i64)
                .unwrap_or(0);

            Some(ExternalPostItem {
                external_id,
                content,
                published_at,
                permalink,
                media_urls,
                likes,
                comments,
                shares,
                views: 0,
            })
        })
        .collect();

    Ok(items)
}

// ===========================================================================
// INSTAGRAM
// ===========================================================================

pub async fn publish_instagram(
    client: &reqwest::Client,
    account: &AccountCredentials,
    payload: &PublishPayload,
) -> AppResult<PublishOutcome> {
    let token = account.require_access_token()?;
    let ig_user_id = account.account_id.trim();
    if ig_user_id.is_empty() {
        return Err(AppError::bad_request(
            "Instagram account is missing account_id",
        ));
    }

    if payload.media_urls.is_empty() {
        return Err(AppError::bad_request(
            "Instagram requires at least one image or video",
        ));
    }

    let media_urls: Vec<String> = payload
        .media_urls
        .iter()
        .take(10)
        .map(|u| validate_public_url(u, false))
        .collect::<AppResult<Vec<_>>>()?;

    let base_url = instagram_base_url(account);
    let is_story = payload.content_type.eq_ignore_ascii_case("story");
    let caption = compose_caption(
        &payload.content,
        &payload.hashtags,
        Some(MAX_INSTAGRAM_CHARS),
    );
    let cover_url = match extract_cover_url(payload) {
        Some(raw) => Some(validate_public_url(raw, false)?),
        None => None,
    };

    let container_id = if media_urls.len() == 1 || is_story {
        let body = build_instagram_container_body(
            &media_urls[0],
            Some(&caption),
            token,
            false,
            is_story,
            cover_url.as_deref(),
        );
        create_instagram_container(client, base_url, ig_user_id, &body).await?
    } else {
        let mut child_ids = Vec::with_capacity(media_urls.len());
        for url in &media_urls {
            let child_body = build_instagram_container_body(url, None, token, true, false, None);
            let child_id =
                create_instagram_container(client, base_url, ig_user_id, &child_body).await?;
            wait_for_instagram_container(client, base_url, &child_id, token).await?;
            child_ids.push(child_id);
        }

        let parent_body = json!({
            "media_type": "CAROUSEL",
            "children": child_ids.join(","),
            "caption": caption,
            "access_token": token,
        });
        create_instagram_container(client, base_url, ig_user_id, &parent_body).await?
    };

    wait_for_instagram_container(client, base_url, &container_id, token).await?;

    let publish_resp = client
        .post(format!("{base_url}/{ig_user_id}/media_publish"))
        .json(&json!({
            "creation_id": container_id,
            "access_token": token,
        }))
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Instagram media_publish failed: {e}")))?;
    let publish_data = parse_graph_response("Instagram", publish_resp).await?;

    let media_id = publish_data
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::bad_request("Instagram media_publish did not return a media ID"))?
        .to_string();

    let permalink = fetch_instagram_permalink(client, base_url, &media_id, token).await;

    if let Some(first_comment) = payload
        .first_comment
        .as_deref()
        .map(str::trim)
        .filter(|s| !is_story && !s.is_empty())
    {
        if let Err(err) =
            post_instagram_comment(client, base_url, &media_id, token, first_comment).await
        {
            tracing::warn!(
                media_id = %media_id,
                error = %err,
                "Instagram first comment failed after publish"
            );
        }
    }

    Ok(PublishOutcome {
        external_post_id: media_id,
        published_url: permalink,
        platform_response: publish_data,
    })
}

async fn create_instagram_container(
    client: &reqwest::Client,
    base_url: &str,
    ig_user_id: &str,
    body: &Value,
) -> AppResult<String> {
    let resp = client
        .post(format!("{base_url}/{ig_user_id}/media"))
        .json(body)
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Instagram container creation failed: {e}")))?;
    let data = parse_graph_response("Instagram", resp).await?;
    data.get("id")
        .and_then(Value::as_str)
        .map(ToString::to_string)
        .ok_or_else(|| AppError::bad_request("Instagram container response missing id"))
}

async fn wait_for_instagram_container(
    client: &reqwest::Client,
    base_url: &str,
    container_id: &str,
    token: &str,
) -> AppResult<()> {
    for attempt in 0..MAX_POLL_ATTEMPTS {
        let resp = client
            .get(format!("{base_url}/{container_id}"))
            .query(&[("fields", "status_code,status"), ("access_token", token)])
            .send()
            .await
            .map_err(|e| {
                AppError::bad_request(format!("Instagram container status check failed: {e}"))
            })?;
        let data = parse_graph_response("Instagram", resp).await?;
        let status_code = data
            .get("status_code")
            .and_then(Value::as_str)
            .unwrap_or("IN_PROGRESS");

        match status_code {
            "FINISHED" | "PUBLISHED" => return Ok(()),
            "ERROR" | "EXPIRED" => {
                let detail = data
                    .get("status")
                    .and_then(Value::as_str)
                    .unwrap_or("no detail provided");
                return Err(AppError::bad_request(format!(
                    "Instagram failed to process media ({status_code}): {detail}"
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
        "Timed out waiting for Instagram to process the media container",
    ))
}

async fn fetch_instagram_permalink(
    client: &reqwest::Client,
    base_url: &str,
    media_id: &str,
    token: &str,
) -> Option<String> {
    let resp = client
        .get(format!("{base_url}/{media_id}"))
        .query(&[("fields", "permalink"), ("access_token", token)])
        .send()
        .await
        .ok()?;
    let data = parse_graph_response("Instagram", resp).await.ok()?;
    data.get("permalink")
        .and_then(Value::as_str)
        .map(ToString::to_string)
}

async fn post_instagram_comment(
    client: &reqwest::Client,
    base_url: &str,
    media_id: &str,
    token: &str,
    text: &str,
) -> AppResult<Value> {
    let resp = client
        .post(format!("{base_url}/{media_id}/comments"))
        .query(&[("access_token", token)])
        .json(&json!({ "message": text }))
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Instagram comment request failed: {e}")))?;
    parse_graph_response("Instagram", resp).await
}

pub async fn delete_instagram_post(
    client: &reqwest::Client,
    account: &AccountCredentials,
    external_post_id: &str,
) -> AppResult<()> {
    let token = account.require_access_token()?;
    let trimmed_id = external_post_id.trim();
    if trimmed_id.is_empty() {
        return Err(AppError::bad_request("Missing Instagram media ID"));
    }

    let base_url = instagram_base_url(account);
    let resp = client
        .delete(format!("{base_url}/{trimmed_id}"))
        .query(&[("access_token", token)])
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Instagram delete request failed: {e}")))?;

    let _ = parse_graph_response("Instagram", resp).await?;
    Ok(())
}

pub async fn validate_instagram_token(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<bool> {
    let token = match account.require_access_token() {
        Ok(t) => t,
        Err(_) => return Ok(false),
    };

    let base_url = instagram_base_url(account);
    let node = instagram_account_node(account);
    let resp = client
        .get(format!("{base_url}/{node}"))
        .query(&[("fields", "id"), ("access_token", token)])
        .send()
        .await;

    match resp {
        Ok(r) if r.status().is_success() => {
            let body: Value = r.json().await.unwrap_or(Value::Null);
            Ok(body
                .get("id")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.is_empty()))
        }
        _ => Ok(false),
    }
}

pub async fn fetch_instagram_metrics(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<PlatformAccountMetrics> {
    let token = account.require_access_token()?;
    let base_url = instagram_base_url(account);
    let node = instagram_account_node(account);

    let resp = client
        .get(format!("{base_url}/{node}"))
        .query(&[
            (
                "fields",
                "id,username,name,followers_count,follows_count,media_count",
            ),
            ("access_token", token),
        ])
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Failed to fetch Instagram metrics: {e}")))?;
    let data = parse_graph_response("Instagram", resp).await?;

    let follower_count = data
        .get("followers_count")
        .and_then(Value::as_i64)
        .unwrap_or(0) as i32;
    let following_count = data
        .get("follows_count")
        .and_then(Value::as_i64)
        .unwrap_or(0) as i32;
    let posts_count = data.get("media_count").and_then(Value::as_i64).unwrap_or(0) as i32;

    Ok(PlatformAccountMetrics {
        follower_count,
        following_count,
        posts_count,
        impressions: 0,
        reach: 0,
        engagement_rate: 0.0,
        raw: data,
    })
}

pub async fn fetch_instagram_posts(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<Vec<ExternalPostItem>> {
    let token = account.require_access_token()?;
    let base_url = instagram_base_url(account);
    let ig_user_id = account.account_id.trim();

    let resp = client
        .get(format!("{base_url}/{ig_user_id}/media"))
        .query(&[
            (
                "fields",
                "id,caption,media_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count",
            ),
            ("limit", "50"),
            ("access_token", token),
        ])
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Failed to fetch Instagram posts: {e}")))?;
    let body = parse_graph_response("Instagram", resp).await?;

    let items = body
        .get("data")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|post| {
            let external_id = post.get("id")?.as_str()?.to_string();
            let content = post
                .get("caption")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let published_at = parse_meta_timestamp(post.get("timestamp").and_then(Value::as_str));
            let permalink = post
                .get("permalink")
                .and_then(Value::as_str)
                .map(ToString::to_string);
            let media_urls = post
                .get("media_url")
                .or_else(|| post.get("thumbnail_url"))
                .and_then(Value::as_str)
                .map(|u| vec![u.to_string()])
                .unwrap_or_default();
            let likes = post.get("like_count").and_then(Value::as_i64).unwrap_or(0);
            let comments = post
                .get("comments_count")
                .and_then(Value::as_i64)
                .unwrap_or(0);

            Some(ExternalPostItem {
                external_id,
                content,
                published_at,
                permalink,
                media_urls,
                likes,
                comments,
                shares: 0,
                views: 0,
            })
        })
        .collect();

    Ok(items)
}

// ===========================================================================
// THREADS
// ===========================================================================

pub async fn publish_threads(
    client: &reqwest::Client,
    account: &AccountCredentials,
    payload: &PublishPayload,
) -> AppResult<PublishOutcome> {
    let token = account.require_access_token()?;
    let user_id = account.account_id.trim();
    if user_id.is_empty() {
        return Err(AppError::bad_request(
            "Threads account is missing account_id",
        ));
    }

    let text = compose_caption(&payload.content, &payload.hashtags, Some(MAX_THREADS_CHARS));
    let media_urls: Vec<String> = payload
        .media_urls
        .iter()
        .take(20)
        .map(|u| validate_public_url(u, false))
        .collect::<AppResult<Vec<_>>>()?;

    let container_id = if media_urls.is_empty() {
        create_threads_container(
            client,
            user_id,
            &json!({
                "media_type": "TEXT",
                "text": text,
                "access_token": token,
            }),
        )
        .await?
    } else if media_urls.len() == 1 {
        let mut body = threads_media_fields(&media_urls[0], token);
        body["text"] = json!(text);
        create_threads_container(client, user_id, &body).await?
    } else {
        let mut child_ids = Vec::with_capacity(media_urls.len());
        for url in &media_urls {
            let mut child_body = threads_media_fields(url, token);
            child_body["is_carousel_item"] = json!(true);
            let child_id = create_threads_container(client, user_id, &child_body).await?;
            wait_for_threads_container(client, &child_id, token).await?;
            child_ids.push(child_id);
        }

        create_threads_container(
            client,
            user_id,
            &json!({
                "media_type": "CAROUSEL",
                "children": child_ids.join(","),
                "text": text,
                "access_token": token,
            }),
        )
        .await?
    };

    if !media_urls.is_empty() {
        wait_for_threads_container(client, &container_id, token).await?;
    }

    let publish_resp = client
        .post(format!("{THREADS_GRAPH_URL}/{user_id}/threads_publish"))
        .json(&json!({
            "creation_id": container_id,
            "access_token": token,
        }))
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Threads publish failed: {e}")))?;
    let publish_data = parse_graph_response("Threads", publish_resp).await?;

    let media_id = publish_data
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::bad_request("Threads publish response did not include an ID"))?
        .to_string();

    let permalink = fetch_threads_permalink(client, &media_id, token).await;

    if let Some(first_comment) = payload
        .first_comment
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if let Err(err) = post_threads_reply(client, user_id, &media_id, token, first_comment).await
        {
            tracing::warn!(
                media_id = %media_id,
                error = %err,
                "Threads first comment reply failed after publish"
            );
        }
    }

    Ok(PublishOutcome {
        external_post_id: media_id,
        published_url: permalink,
        platform_response: publish_data,
    })
}

fn threads_media_fields(url: &str, token: &str) -> Value {
    if is_video_url(url) {
        json!({
            "media_type": "VIDEO",
            "video_url": url,
            "access_token": token,
        })
    } else {
        json!({
            "media_type": "IMAGE",
            "image_url": url,
            "access_token": token,
        })
    }
}

async fn create_threads_container(
    client: &reqwest::Client,
    user_id: &str,
    body: &Value,
) -> AppResult<String> {
    let resp = client
        .post(format!("{THREADS_GRAPH_URL}/{user_id}/threads"))
        .json(body)
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Threads container creation failed: {e}")))?;
    let data = parse_graph_response("Threads", resp).await?;
    data.get("id")
        .and_then(Value::as_str)
        .map(ToString::to_string)
        .ok_or_else(|| AppError::bad_request("Threads container response missing id"))
}

async fn wait_for_threads_container(
    client: &reqwest::Client,
    container_id: &str,
    token: &str,
) -> AppResult<()> {
    for attempt in 0..MAX_POLL_ATTEMPTS {
        let resp = client
            .get(format!("{THREADS_GRAPH_URL}/{container_id}"))
            .query(&[("fields", "status,error_message"), ("access_token", token)])
            .send()
            .await
            .map_err(|e| {
                AppError::bad_request(format!("Threads container status check failed: {e}"))
            })?;
        let data = parse_graph_response("Threads", resp).await?;
        let status = data
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or("IN_PROGRESS");

        match status {
            "FINISHED" | "PUBLISHED" => return Ok(()),
            "ERROR" | "EXPIRED" => {
                let detail = data
                    .get("error_message")
                    .and_then(Value::as_str)
                    .unwrap_or("no detail provided");
                return Err(AppError::bad_request(format!(
                    "Threads failed to process media ({status}): {detail}"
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
        "Timed out waiting for Threads to process the media container",
    ))
}

async fn fetch_threads_permalink(
    client: &reqwest::Client,
    media_id: &str,
    token: &str,
) -> Option<String> {
    let resp = client
        .get(format!("{THREADS_GRAPH_URL}/{media_id}"))
        .query(&[("fields", "permalink"), ("access_token", token)])
        .send()
        .await
        .ok()?;
    let data = parse_graph_response("Threads", resp).await.ok()?;
    data.get("permalink")
        .and_then(Value::as_str)
        .map(ToString::to_string)
}

async fn post_threads_reply(
    client: &reqwest::Client,
    user_id: &str,
    reply_to_id: &str,
    token: &str,
    text: &str,
) -> AppResult<Value> {
    let truncated: String = text.chars().take(MAX_THREADS_CHARS).collect();
    let container_id = create_threads_container(
        client,
        user_id,
        &json!({
            "media_type": "TEXT",
            "text": truncated,
            "reply_to_id": reply_to_id,
            "access_token": token,
        }),
    )
    .await?;

    let resp = client
        .post(format!("{THREADS_GRAPH_URL}/{user_id}/threads_publish"))
        .json(&json!({
            "creation_id": container_id,
            "access_token": token,
        }))
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Threads reply publish failed: {e}")))?;

    parse_graph_response("Threads", resp).await
}

pub async fn refresh_threads_token(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<TokenRefreshOutcome> {
    let token = account.require_access_token()?;
    let resp = client
        .get(format!("{THREADS_OAUTH_URL}/refresh_access_token"))
        .query(&[("grant_type", "th_refresh_token"), ("access_token", token)])
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Threads token refresh failed: {e}")))?;
    let data = parse_graph_response("Threads", resp).await?;

    let new_token = data
        .get("access_token")
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::bad_request("Threads token refresh did not return access_token"))?
        .to_string();
    let expires_in = data
        .get("expires_in")
        .and_then(Value::as_i64)
        .unwrap_or(60 * 86_400);

    Ok(TokenRefreshOutcome {
        access_token: new_token,
        refresh_token: None,
        expires_at: Some(Utc::now() + chrono::Duration::seconds(expires_in)),
        metadata_patch: None,
    })
}

/// Refreshes a long-lived Instagram Login token for another 60 days. Accounts connected
/// through a Facebook Page use the Page token instead and have nothing to refresh here.
pub async fn refresh_instagram_token(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<TokenRefreshOutcome> {
    if account.meta_str("connectedVia") == Some("facebook_page") {
        return Err(AppError::bad_request(
            "Instagram accounts connected through a Facebook Page refresh with the Page; reconnect the Facebook Page.",
        ));
    }
    let token = account.require_access_token()?;
    let resp = client
        .get(INSTAGRAM_REFRESH_TOKEN_URL)
        .query(&[("grant_type", "ig_refresh_token"), ("access_token", token)])
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Instagram token refresh failed: {e}")))?;
    let data = parse_graph_response("Instagram", resp).await?;

    let new_token = data
        .get("access_token")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            AppError::bad_request("Instagram token refresh did not return access_token")
        })?
        .to_string();
    let expires_in = data
        .get("expires_in")
        .and_then(Value::as_i64)
        .unwrap_or(60 * 86_400);

    Ok(TokenRefreshOutcome {
        access_token: new_token,
        refresh_token: None,
        expires_at: Some(Utc::now() + chrono::Duration::seconds(expires_in)),
        metadata_patch: None,
    })
}

pub async fn validate_threads_token(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<bool> {
    let token = match account.require_access_token() {
        Ok(t) => t,
        Err(_) => return Ok(false),
    };

    let resp = client
        .get(format!("{THREADS_GRAPH_URL}/me"))
        .query(&[("fields", "id"), ("access_token", token)])
        .send()
        .await;

    match resp {
        Ok(r) if r.status().is_success() => {
            let body: Value = r.json().await.unwrap_or(Value::Null);
            Ok(body
                .get("id")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.is_empty()))
        }
        _ => Ok(false),
    }
}

pub async fn fetch_threads_metrics(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<PlatformAccountMetrics> {
    let token = account.require_access_token()?;
    let user_id = account.account_id.trim();

    let resp = client
        .get(format!("{THREADS_GRAPH_URL}/{user_id}/threads_insights"))
        .query(&[("metric", "followers_count,views"), ("access_token", token)])
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Failed to fetch Threads metrics: {e}")))?;
    let data = parse_graph_response("Threads", resp).await?;

    let mut follower_count = 0_i32;
    let mut views = 0_i64;

    if let Some(entries) = data.get("data").and_then(Value::as_array) {
        for entry in entries {
            let name = entry.get("name").and_then(Value::as_str).unwrap_or("");
            let value = entry
                .pointer("/total_value/value")
                .or_else(|| entry.pointer("/values/0/value"))
                .and_then(Value::as_i64)
                .unwrap_or(0);
            match name {
                "followers_count" => follower_count = value as i32,
                "views" => views = value,
                _ => {}
            }
        }
    }

    Ok(PlatformAccountMetrics {
        follower_count,
        following_count: 0,
        posts_count: 0,
        impressions: views,
        reach: views,
        engagement_rate: 0.0,
        raw: data,
    })
}

pub async fn fetch_threads_posts(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<Vec<ExternalPostItem>> {
    let token = account.require_access_token()?;
    let user_id = account.account_id.trim();

    let resp = client
        .get(format!("{THREADS_GRAPH_URL}/{user_id}/threads"))
        .query(&[
            ("fields", "id,text,media_type,media_url,permalink,timestamp"),
            ("limit", "50"),
            ("access_token", token),
        ])
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Failed to fetch Threads posts: {e}")))?;
    let body = parse_graph_response("Threads", resp).await?;

    let items = body
        .get("data")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|post| {
            let external_id = post.get("id")?.as_str()?.to_string();
            let content = post
                .get("text")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let published_at = parse_meta_timestamp(post.get("timestamp").and_then(Value::as_str));
            let permalink = post
                .get("permalink")
                .and_then(Value::as_str)
                .map(ToString::to_string);
            let media_urls = post
                .get("media_url")
                .and_then(Value::as_str)
                .map(|u| vec![u.to_string()])
                .unwrap_or_default();

            Some(ExternalPostItem {
                external_id,
                content,
                published_at,
                permalink,
                media_urls,
                likes: 0,
                comments: 0,
                shares: 0,
                views: 0,
            })
        })
        .collect();

    Ok(items)
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    fn sample_account(platform: &str, metadata: Option<Value>) -> AccountCredentials {
        AccountCredentials {
            id: Uuid::new_v4(),
            organization_id: Uuid::new_v4(),
            platform: platform.to_string(),
            account_id: "1234567890".to_string(),
            account_name: "Test Page".to_string(),
            access_token: Some("tok_test".to_string()),
            refresh_token: None,
            token_expires_at: None,
            metadata,
            is_active: true,
            needs_reconnect: false,
        }
    }

    #[test]
    fn resolves_instagram_host_and_node() {
        let ig_login = sample_account("instagram", None);
        assert_eq!(instagram_base_url(&ig_login), INSTAGRAM_GRAPH_URL);
        assert_eq!(instagram_account_node(&ig_login), "me");

        let via_page = sample_account(
            "instagram",
            Some(json!({ "connectedVia": "facebook_page" })),
        );
        assert_eq!(instagram_base_url(&via_page), FACEBOOK_GRAPH_URL);
        assert_eq!(instagram_account_node(&via_page), "1234567890");
    }

    #[test]
    fn builds_instagram_container_bodies_for_image_reel_story_and_carousel() {
        let img = build_instagram_container_body(
            "https://cdn.example.com/photo.jpg",
            Some("Hello"),
            "tok",
            false,
            false,
            None,
        );
        assert_eq!(img["image_url"], "https://cdn.example.com/photo.jpg");
        assert_eq!(img["caption"], "Hello");
        assert!(img.get("media_type").is_none());

        let reel = build_instagram_container_body(
            "https://cdn.example.com/clip.mp4",
            Some("Watch"),
            "tok",
            false,
            false,
            Some("https://cdn.example.com/cover.jpg"),
        );
        assert_eq!(reel["media_type"], "REELS");
        assert_eq!(reel["cover_url"], "https://cdn.example.com/cover.jpg");

        let story = build_instagram_container_body(
            "https://cdn.example.com/photo.jpg",
            Some("Ignored"),
            "tok",
            false,
            true,
            None,
        );
        assert_eq!(story["media_type"], "STORIES");
        assert!(story.get("caption").is_none());

        let child = build_instagram_container_body(
            "https://cdn.example.com/clip.mp4",
            Some("Ignored"),
            "tok",
            true,
            false,
            None,
        );
        assert_eq!(child["media_type"], "VIDEO");
        assert_eq!(child["is_carousel_item"], true);
        assert!(child.get("caption").is_none());
    }

    #[test]
    fn parses_meta_timestamps_with_and_without_colon() {
        assert!(parse_meta_timestamp(Some("2025-05-01T10:30:00+0000")).is_some());
        assert!(parse_meta_timestamp(Some("2025-05-01T10:30:00Z")).is_some());
        assert!(parse_meta_timestamp(Some("")).is_none());
        assert!(parse_meta_timestamp(None).is_none());
    }

    #[test]
    fn builds_threads_media_fields() {
        let img = threads_media_fields("https://cdn.example.com/a.png", "tok");
        assert_eq!(img["media_type"], "IMAGE");
        assert_eq!(img["image_url"], "https://cdn.example.com/a.png");

        let vid = threads_media_fields("https://cdn.example.com/a.mp4", "tok");
        assert_eq!(vid["media_type"], "VIDEO");
        assert_eq!(vid["video_url"], "https://cdn.example.com/a.mp4");
    }
}
