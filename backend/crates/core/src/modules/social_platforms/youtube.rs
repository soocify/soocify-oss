use chrono::{DateTime, Duration, Utc};
use serde_json::{json, Value};

use super::types::{
    download_media_bytes, AccountCredentials, ExternalPostItem, PlatformAccountMetrics,
    PublishOutcome, PublishPayload, TokenRefreshOutcome,
};
use crate::error::{AppError, AppResult};

const YOUTUBE_API_BASE: &str = "https://www.googleapis.com/youtube/v3";
const YOUTUBE_UPLOAD_URL: &str = "https://www.googleapis.com/upload/youtube/v3/videos";
const YOUTUBE_THUMBNAIL_UPLOAD_URL: &str =
    "https://www.googleapis.com/upload/youtube/v3/thumbnails/set";
const GOOGLE_OAUTH_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const MAX_TITLE_CHARS: usize = 100;
const MAX_DESCRIPTION_CHARS: usize = 5000;
const MAX_TAG_BUDGET: usize = 450;

/// Determines whether a publish payload targets YouTube Shorts.
pub fn is_short_payload(payload: &PublishPayload) -> bool {
    let ct = payload.content_type.trim();
    if ct.eq_ignore_ascii_case("short")
        || ct.eq_ignore_ascii_case("shorts")
        || ct.eq_ignore_ascii_case("reel")
    {
        return true;
    }
    payload
        .metadata
        .as_ref()
        .and_then(|m| m.get("isShort").or_else(|| m.get("is_short")))
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

/// Builds a valid YouTube title (single-line, no angle brackets, <= 100 chars,
/// appending `#Shorts` when `is_short` is true and not already present).
pub fn build_video_title(title: Option<&str>, content: &str, is_short: bool) -> String {
    let explicit = title
        .map(str::trim)
        .filter(|t| !t.is_empty() && !t.eq_ignore_ascii_case("Untitled Post"));

    let first_line = content.lines().map(str::trim).find(|line| !line.is_empty());

    let raw = explicit.or(first_line).unwrap_or("");
    let cleaned: String = raw
        .replace(['<', '>'], "")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");

    let base = if cleaned.is_empty() {
        "Uploaded via Soocify".to_string()
    } else {
        cleaned
    };

    if is_short && !contains_shorts_hashtag(&base) {
        let suffix = " #Shorts";
        let max_base = MAX_TITLE_CHARS.saturating_sub(suffix.len());
        let clipped = truncate_chars(&base, max_base);
        format!("{clipped}{suffix}")
    } else {
        truncate_chars(&base, MAX_TITLE_CHARS)
    }
}

/// Normalizes hashtags into valid YouTube tags (no `#` or angle brackets, deduplicated,
/// capped within YouTube's tag character budget).
pub fn build_video_tags(hashtags: &[String], content: &str, is_short: bool) -> Vec<String> {
    let mut candidates: Vec<String> = Vec::new();
    if is_short {
        candidates.push("Shorts".to_string());
    }
    if hashtags.is_empty() {
        candidates.extend(extract_inline_hashtags(content));
    } else {
        candidates.extend(hashtags.iter().cloned());
    }

    let mut seen: Vec<String> = Vec::new();
    let mut tags: Vec<String> = Vec::new();
    let mut total_len: usize = 0;

    for raw in candidates {
        let cleaned = raw
            .trim()
            .trim_start_matches('#')
            .replace(['<', '>'], "")
            .trim()
            .to_string();
        if cleaned.is_empty() {
            continue;
        }
        let key = cleaned.to_ascii_lowercase();
        if seen.contains(&key) {
            continue;
        }

        let quote_cost = if cleaned.contains(' ') { 2 } else { 0 };
        let comma_cost = usize::from(!tags.is_empty());
        let cost = cleaned.chars().count() + quote_cost + comma_cost;
        if total_len + cost > MAX_TAG_BUDGET {
            break;
        }

        seen.push(key);
        tags.push(cleaned);
        total_len += cost;
    }

    tags
}

/// Builds the YouTube Data API v3 `snippet` and `status` metadata object for a video upload.
pub fn build_video_metadata(payload: &PublishPayload) -> Value {
    let is_short = is_short_payload(payload);
    let title = build_video_title(payload.title.as_deref(), &payload.content, is_short);
    let description: String = payload
        .content
        .replace(['<', '>'], "")
        .chars()
        .take(MAX_DESCRIPTION_CHARS)
        .collect();
    let tags = build_video_tags(&payload.hashtags, &payload.content, is_short);

    let category_id = payload
        .metadata
        .as_ref()
        .and_then(|m| m.get("categoryId").or_else(|| m.get("category_id")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("22");

    let privacy_status = payload
        .metadata
        .as_ref()
        .and_then(|m| m.get("privacyStatus").or_else(|| m.get("privacy_status")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| matches!(*s, "public" | "private" | "unlisted"))
        .unwrap_or("public");

    let mut snippet = json!({
        "title": title,
        "description": description,
        "categoryId": category_id,
    });
    if !tags.is_empty() {
        if let Some(obj) = snippet.as_object_mut() {
            obj.insert("tags".to_string(), json!(tags));
        }
    }

    json!({
        "snippet": snippet,
        "status": {
            "privacyStatus": privacy_status,
            "selfDeclaredMadeForKids": false,
        }
    })
}

fn contains_shorts_hashtag(text: &str) -> bool {
    text.split_whitespace().any(|word| {
        let trimmed = word.trim_matches(|c: char| !c.is_alphanumeric() && c != '#');
        trimmed.eq_ignore_ascii_case("#shorts")
    })
}

fn extract_inline_hashtags(content: &str) -> Vec<String> {
    let mut tags = Vec::new();
    for token in content.split_whitespace() {
        if let Some(rest) = token.strip_prefix('#') {
            let tag: String = rest
                .chars()
                .take_while(|c| c.is_alphanumeric() || *c == '_')
                .collect();
            if !tag.is_empty() {
                tags.push(tag);
            }
        }
    }
    tags
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    if max_chars <= 3 {
        return text.chars().take(max_chars).collect();
    }
    let prefix: String = text.chars().take(max_chars - 3).collect();
    format!("{prefix}...")
}

fn extract_error_message(body: &str, status: reqwest::StatusCode) -> String {
    if let Ok(json) = serde_json::from_str::<Value>(body) {
        if let Some(msg) = json.pointer("/error/message").and_then(Value::as_str) {
            return format!("YouTube API error ({status}): {msg}");
        }
        if let Some(desc) = json.get("error_description").and_then(Value::as_str) {
            return format!("YouTube API error ({status}): {desc}");
        }
        if let Some(err) = json.get("error").and_then(Value::as_str) {
            return format!("YouTube API error ({status}): {err}");
        }
    }
    let trimmed = body.trim();
    if trimmed.is_empty() {
        format!("YouTube API error (HTTP {status})")
    } else {
        let preview: String = trimmed.chars().take(240).collect();
        format!("YouTube API error ({status}): {preview}")
    }
}

async fn set_custom_thumbnail(
    client: &reqwest::Client,
    token: &str,
    video_id: &str,
    cover_url: &str,
) {
    let Ok((bytes, mime, _)) = download_media_bytes(client, cover_url).await else {
        tracing::warn!(video_id = %video_id, "Failed to download YouTube thumbnail image");
        return;
    };

    let content_type = if mime.starts_with("image/") {
        mime.as_str()
    } else {
        "image/jpeg"
    };

    let resp = client
        .post(YOUTUBE_THUMBNAIL_UPLOAD_URL)
        .bearer_auth(token)
        .query(&[("videoId", video_id), ("uploadType", "media")])
        .header(reqwest::header::CONTENT_TYPE, content_type)
        .body(bytes)
        .send()
        .await;

    match resp {
        Ok(r) if r.status().is_success() => {}
        Ok(r) => {
            let status = r.status();
            let body = r.text().await.unwrap_or_default();
            tracing::warn!(
                video_id = %video_id,
                error = %extract_error_message(&body, status),
                "YouTube custom thumbnail upload was rejected"
            );
        }
        Err(err) => {
            tracing::warn!(
                video_id = %video_id,
                error = %err,
                "YouTube custom thumbnail request failed"
            );
        }
    }
}

/// Publishes a video to YouTube via the Data API v3 resumable upload protocol,
/// with Shorts handling, optional custom thumbnail, and optional `first_comment`.
pub async fn publish(
    client: &reqwest::Client,
    account: &AccountCredentials,
    payload: &PublishPayload,
) -> AppResult<PublishOutcome> {
    let token = account.require_access_token()?;
    let video_url = payload
        .media_urls
        .first()
        .map(String::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| AppError::bad_request("YouTube requires a video file to publish"))?;

    let (video_bytes, video_mime, _) = download_media_bytes(client, video_url).await?;
    let upload_content_type = if video_mime.starts_with("video/") {
        video_mime.as_str()
    } else {
        "video/*"
    };

    let metadata = build_video_metadata(payload);
    let init_resp = client
        .post(YOUTUBE_UPLOAD_URL)
        .bearer_auth(token)
        .query(&[("uploadType", "resumable"), ("part", "snippet,status")])
        .header(
            reqwest::header::CONTENT_TYPE,
            "application/json; charset=UTF-8",
        )
        .header("X-Upload-Content-Type", upload_content_type)
        .header("X-Upload-Content-Length", video_bytes.len().to_string())
        .json(&metadata)
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("YouTube resumable init failed: {e}")))?;

    let init_status = init_resp.status();
    let upload_url = init_resp
        .headers()
        .get(reqwest::header::LOCATION)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);

    if !init_status.is_success() {
        let body = init_resp.text().await.unwrap_or_default();
        return Err(AppError::bad_request(extract_error_message(
            &body,
            init_status,
        )));
    }

    let upload_url = upload_url.ok_or_else(|| {
        AppError::bad_request("YouTube did not return a resumable upload session URL")
    })?;

    let upload_resp = client
        .put(&upload_url)
        .header(reqwest::header::CONTENT_TYPE, upload_content_type)
        .body(video_bytes)
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("YouTube video upload failed: {e}")))?;

    let upload_status = upload_resp.status();
    let upload_body = upload_resp.text().await.unwrap_or_default();
    if !upload_status.is_success() {
        return Err(AppError::bad_request(extract_error_message(
            &upload_body,
            upload_status,
        )));
    }

    let platform_response: Value = serde_json::from_str(&upload_body)
        .map_err(|e| AppError::bad_request(format!("Invalid YouTube upload JSON: {e}")))?;

    let video_id = platform_response
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("YouTube upload did not return a video ID"))?
        .to_string();

    if let Some(cover_url) = payload
        .metadata
        .as_ref()
        .and_then(|m| {
            m.get("coverUrl")
                .or_else(|| m.get("thumbnailUrl"))
                .or_else(|| m.get("cover_url"))
        })
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        set_custom_thumbnail(client, token, &video_id, cover_url).await;
    }

    if let Some(comment) = payload
        .first_comment
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let comment_res = client
            .post(format!("{YOUTUBE_API_BASE}/commentThreads"))
            .bearer_auth(token)
            .query(&[("part", "snippet")])
            .json(&json!({
                "snippet": {
                    "videoId": video_id,
                    "topLevelComment": {
                        "snippet": {
                            "textOriginal": comment
                        }
                    }
                }
            }))
            .send()
            .await;

        if let Err(err) = comment_res {
            tracing::warn!(
                video_id = %video_id,
                error = %err,
                "YouTube first comment failed"
            );
        }
    }

    let published_url = if is_short_payload(payload) {
        Some(format!("https://www.youtube.com/shorts/{video_id}"))
    } else {
        Some(format!("https://www.youtube.com/watch?v={video_id}"))
    };

    Ok(PublishOutcome {
        external_post_id: video_id,
        published_url,
        platform_response,
    })
}

/// Updates a YouTube video's snippet description (preserving existing title & categoryId when available).
pub async fn edit_post(
    client: &reqwest::Client,
    account: &AccountCredentials,
    external_post_id: &str,
    content: &str,
) -> AppResult<Value> {
    let token = account.require_access_token()?;

    let mut existing_title: Option<String> = None;
    let mut existing_category = "22".to_string();

    if let Ok(get_resp) = client
        .get(format!("{YOUTUBE_API_BASE}/videos"))
        .bearer_auth(token)
        .query(&[("part", "snippet"), ("id", external_post_id)])
        .send()
        .await
    {
        if get_resp.status().is_success() {
            if let Ok(json) = get_resp.json::<Value>().await {
                if let Some(snippet) = json
                    .get("items")
                    .and_then(Value::as_array)
                    .and_then(|arr| arr.first())
                    .and_then(|item| item.get("snippet"))
                {
                    existing_title = snippet
                        .get("title")
                        .and_then(Value::as_str)
                        .map(str::to_string);
                    if let Some(cat) = snippet.get("categoryId").and_then(Value::as_str) {
                        existing_category = cat.to_string();
                    }
                }
            }
        }
    }

    let title = existing_title.unwrap_or_else(|| build_video_title(None, content, false));
    let description: String = content
        .replace(['<', '>'], "")
        .chars()
        .take(MAX_DESCRIPTION_CHARS)
        .collect();

    let resp = client
        .put(format!("{YOUTUBE_API_BASE}/videos"))
        .bearer_auth(token)
        .query(&[("part", "snippet")])
        .json(&json!({
            "id": external_post_id,
            "snippet": {
                "title": title,
                "description": description,
                "categoryId": existing_category,
            }
        }))
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("YouTube edit request failed: {e}")))?;

    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(AppError::bad_request(extract_error_message(&body, status)));
    }

    serde_json::from_str(&body)
        .map_err(|e| AppError::bad_request(format!("Invalid YouTube edit JSON: {e}")))
}

/// Deletes a YouTube video (`DELETE https://www.googleapis.com/youtube/v3/videos?id={id}`).
pub async fn delete_post(
    client: &reqwest::Client,
    account: &AccountCredentials,
    external_post_id: &str,
) -> AppResult<()> {
    let token = account.require_access_token()?;

    let resp = client
        .delete(format!("{YOUTUBE_API_BASE}/videos"))
        .bearer_auth(token)
        .query(&[("id", external_post_id)])
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("YouTube delete request failed: {e}")))?;

    let status = resp.status();
    if !status.is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(AppError::bad_request(extract_error_message(&body, status)));
    }

    Ok(())
}

/// Refreshes a Google/YouTube OAuth 2.0 access token via `https://oauth2.googleapis.com/token`.
pub async fn refresh_token(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<TokenRefreshOutcome> {
    let refresh_tok = account
        .refresh_token
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::unauthorized("No refresh token available for YouTube account"))?;

    let client_id = std::env::var("GOOGLE_CLIENT_ID").unwrap_or_default();
    let client_secret = std::env::var("GOOGLE_CLIENT_SECRET").unwrap_or_default();

    let resp = client
        .post(GOOGLE_OAUTH_TOKEN_URL)
        .json(&json!({
            "client_id": client_id.trim(),
            "client_secret": client_secret.trim(),
            "refresh_token": refresh_tok,
            "grant_type": "refresh_token",
        }))
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("YouTube token refresh failed: {e}")))?;

    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(AppError::unauthorized(extract_error_message(&body, status)));
    }

    let data: Value = serde_json::from_str(&body)
        .map_err(|e| AppError::bad_request(format!("Invalid Google token JSON: {e}")))?;

    let access_token = data
        .get("access_token")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::unauthorized("Google token refresh did not return access_token"))?
        .to_string();

    let expires_in = data
        .get("expires_in")
        .and_then(Value::as_i64)
        .unwrap_or(3600);

    Ok(TokenRefreshOutcome {
        access_token,
        refresh_token: data
            .get("refresh_token")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        expires_at: Some(Utc::now() + Duration::seconds(expires_in)),
        metadata_patch: None,
    })
}

/// Validates a YouTube OAuth access token via `GET /youtube/v3/channels?part=id&mine=true`.
pub async fn validate_token(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<bool> {
    let Ok(token) = account.require_access_token() else {
        return Ok(false);
    };

    let resp = client
        .get(format!("{YOUTUBE_API_BASE}/channels"))
        .bearer_auth(token)
        .query(&[("part", "id"), ("mine", "true")])
        .send()
        .await;

    match resp {
        Ok(r) => Ok(r.status().is_success()),
        Err(_) => Ok(false),
    }
}

/// Fetches channel-level subscriber, video, and total view counts from YouTube.
pub async fn fetch_metrics(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<PlatformAccountMetrics> {
    let token = account.require_access_token()?;

    let mut req = client
        .get(format!("{YOUTUBE_API_BASE}/channels"))
        .bearer_auth(token);

    if account.account_id.trim().is_empty() {
        req = req.query(&[
            ("part", "snippet,statistics,contentDetails"),
            ("mine", "true"),
        ]);
    } else {
        req = req.query(&[
            ("part", "snippet,statistics,contentDetails"),
            ("id", account.account_id.trim()),
        ]);
    }

    let resp = req
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("YouTube metrics request failed: {e}")))?;

    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(AppError::bad_request(extract_error_message(&body, status)));
    }

    let parsed: Value = serde_json::from_str(&body)
        .map_err(|e| AppError::bad_request(format!("Invalid YouTube channel JSON: {e}")))?;

    let channel = parsed
        .get("items")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
        .cloned()
        .unwrap_or_else(|| json!({}));

    let stats = channel.get("statistics");
    let hidden = stats
        .and_then(|s| s.get("hiddenSubscriberCount"))
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let parse_i64 = |field: &str| -> i64 {
        stats
            .and_then(|s| s.get(field))
            .and_then(|v| {
                v.as_i64()
                    .or_else(|| v.as_str().and_then(|s| s.parse::<i64>().ok()))
            })
            .unwrap_or(0)
    };

    let follower_count = if hidden {
        0
    } else {
        i32::try_from(parse_i64("subscriberCount")).unwrap_or(i32::MAX)
    };
    let posts_count = i32::try_from(parse_i64("videoCount")).unwrap_or(i32::MAX);
    let total_views = parse_i64("viewCount");

    Ok(PlatformAccountMetrics {
        follower_count,
        following_count: 0,
        posts_count,
        impressions: total_views,
        reach: total_views,
        engagement_rate: 0.0,
        raw: channel,
    })
}

/// Fetches recent videos from the channel's uploads playlist along with video statistics.
pub async fn fetch_posts(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<Vec<ExternalPostItem>> {
    let token = account.require_access_token()?;

    let mut ch_req = client
        .get(format!("{YOUTUBE_API_BASE}/channels"))
        .bearer_auth(token);
    if account.account_id.trim().is_empty() {
        ch_req = ch_req.query(&[("part", "contentDetails"), ("mine", "true")]);
    } else {
        ch_req = ch_req.query(&[
            ("part", "contentDetails"),
            ("id", account.account_id.trim()),
        ]);
    }

    let ch_resp = ch_req
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("YouTube channel lookup failed: {e}")))?;
    let ch_status = ch_resp.status();
    let ch_body = ch_resp.text().await.unwrap_or_default();
    if !ch_status.is_success() {
        return Err(AppError::bad_request(extract_error_message(
            &ch_body, ch_status,
        )));
    }

    let ch_json: Value = serde_json::from_str(&ch_body)
        .map_err(|e| AppError::bad_request(format!("Invalid YouTube channel JSON: {e}")))?;

    let Some(uploads_playlist) = ch_json
        .pointer("/items/0/contentDetails/relatedPlaylists/uploads")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    else {
        return Ok(Vec::new());
    };

    let pl_resp = client
        .get(format!("{YOUTUBE_API_BASE}/playlistItems"))
        .bearer_auth(token)
        .query(&[
            ("part", "snippet,contentDetails"),
            ("playlistId", uploads_playlist),
            ("maxResults", "50"),
        ])
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("YouTube playlist fetch failed: {e}")))?;

    let pl_status = pl_resp.status();
    let pl_body = pl_resp.text().await.unwrap_or_default();
    if !pl_status.is_success() {
        return Err(AppError::bad_request(extract_error_message(
            &pl_body, pl_status,
        )));
    }

    let pl_json: Value = serde_json::from_str(&pl_body)
        .map_err(|e| AppError::bad_request(format!("Invalid YouTube playlist JSON: {e}")))?;

    let video_ids: Vec<String> = pl_json
        .get("items")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    item.pointer("/contentDetails/videoId")
                        .and_then(Value::as_str)
                        .map(str::to_string)
                })
                .collect()
        })
        .unwrap_or_default();

    if video_ids.is_empty() {
        return Ok(Vec::new());
    }

    let joined_ids = video_ids.join(",");
    let vid_resp = client
        .get(format!("{YOUTUBE_API_BASE}/videos"))
        .bearer_auth(token)
        .query(&[("part", "snippet,statistics"), ("id", joined_ids.as_str())])
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("YouTube videos fetch failed: {e}")))?;

    let vid_status = vid_resp.status();
    let vid_body = vid_resp.text().await.unwrap_or_default();
    if !vid_status.is_success() {
        return Err(AppError::bad_request(extract_error_message(
            &vid_body, vid_status,
        )));
    }

    let vid_json: Value = serde_json::from_str(&vid_body)
        .map_err(|e| AppError::bad_request(format!("Invalid YouTube videos JSON: {e}")))?;

    let mut posts = Vec::new();
    if let Some(videos) = vid_json.get("items").and_then(Value::as_array) {
        for video in videos {
            let Some(id) = video.get("id").and_then(Value::as_str).map(str::to_string) else {
                continue;
            };
            let snippet = video.get("snippet");
            let stats = video.get("statistics");
            let title = snippet
                .and_then(|s| s.get("title"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let description = snippet
                .and_then(|s| s.get("description"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let content = if description.is_empty() {
                title.to_string()
            } else if title.is_empty() {
                description.to_string()
            } else {
                format!("{title}\n\n{description}")
            };

            let published_at = snippet
                .and_then(|s| s.get("publishedAt"))
                .and_then(Value::as_str)
                .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                .map(|dt| dt.with_timezone(&Utc));

            let thumb = snippet
                .and_then(|s| s.get("thumbnails"))
                .and_then(|t| {
                    t.pointer("/maxres/url")
                        .or_else(|| t.pointer("/standard/url"))
                        .or_else(|| t.pointer("/high/url"))
                        .or_else(|| t.pointer("/medium/url"))
                        .or_else(|| t.pointer("/default/url"))
                })
                .and_then(Value::as_str)
                .map(str::to_string);

            let parse_stat = |field: &str| -> i64 {
                stats
                    .and_then(|s| s.get(field))
                    .and_then(|v| {
                        v.as_i64()
                            .or_else(|| v.as_str().and_then(|s| s.parse::<i64>().ok()))
                    })
                    .unwrap_or(0)
            };

            posts.push(ExternalPostItem {
                permalink: Some(format!("https://www.youtube.com/watch?v={id}")),
                external_id: id,
                content,
                published_at,
                media_urls: thumb.into_iter().collect(),
                likes: parse_stat("likeCount"),
                comments: parse_stat("commentCount"),
                shares: 0,
                views: parse_stat("viewCount"),
            });
        }
    }

    Ok(posts)
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use uuid::Uuid;

    use super::{
        build_video_metadata, build_video_tags, build_video_title, is_short_payload, PublishPayload,
    };

    fn sample_payload(content_type: &str, is_short_meta: Option<bool>) -> PublishPayload {
        PublishPayload {
            post_id: Uuid::new_v4(),
            content: "Quick demo <script> of our new feature\nSecond line".to_string(),
            title: Some("  Feature <Demo>  ".to_string()),
            content_type: content_type.to_string(),
            media_urls: vec!["https://cdn.example.com/demo.mp4".to_string()],
            hashtags: vec![
                "#Rust".to_string(),
                "rust".to_string(),
                "Soocify".to_string(),
            ],
            mentions: vec![],
            link_url: None,
            first_comment: None,
            metadata: is_short_meta.map(|v| json!({ "isShort": v, "privacyStatus": "unlisted" })),
        }
    }

    #[test]
    fn shorts_title_appends_shorts_tag_and_sanitizes_brackets() {
        let title = build_video_title(Some("My <Cool> Video"), "body", true);
        assert_eq!(title, "My Cool Video #Shorts");

        let already = build_video_title(Some("Already #shorts here"), "body", true);
        assert_eq!(already, "Already #shorts here");

        let long = "x".repeat(120);
        let clipped = build_video_title(Some(&long), "", true);
        assert!(clipped.ends_with(" #Shorts"));
        assert!(clipped.chars().count() <= 100);
    }

    #[test]
    fn shorts_tags_and_metadata_builder() {
        let payload = sample_payload("reel", Some(true));
        assert!(is_short_payload(&payload));

        let tags = build_video_tags(&payload.hashtags, &payload.content, true);
        assert_eq!(tags, vec!["Shorts", "Rust", "Soocify"]);

        let meta = build_video_metadata(&payload);
        assert_eq!(meta["snippet"]["title"], "Feature Demo #Shorts");
        assert_eq!(
            meta["snippet"]["description"],
            "Quick demo script of our new feature\nSecond line"
        );
        assert_eq!(meta["snippet"]["categoryId"], "22");
        assert_eq!(meta["status"]["privacyStatus"], "unlisted");
        assert_eq!(meta["status"]["selfDeclaredMadeForKids"], false);
    }

    #[test]
    fn non_short_video_uses_first_line_when_untitled() {
        let mut payload = sample_payload("video", None);
        payload.title = Some("Untitled Post".to_string());
        assert!(!is_short_payload(&payload));
        let meta = build_video_metadata(&payload);
        assert_eq!(
            meta["snippet"]["title"],
            "Quick demo script of our new feature"
        );
    }
}
