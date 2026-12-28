use std::time::Duration;

use base64::Engine as _;
use chrono::{DateTime, Utc};
use serde_json::{json, Value};

use super::types::{
    compose_caption, download_media_bytes, is_video_url, AccountCredentials, ExternalPostItem,
    PlatformAccountMetrics, PublishOutcome, PublishPayload, TokenRefreshOutcome,
};
use crate::error::{AppError, AppResult};

const API_V2_BASE: &str = "https://api.twitter.com/2";
const MEDIA_UPLOAD_V1_URL: &str = "https://upload.twitter.com/1.1/media/upload.json";
const MAX_TWEET_CHARS: usize = 280;
const MAX_MEDIA_ITEMS: usize = 4;
const CHUNK_SIZE: usize = 4 * 1024 * 1024;
const SIMPLE_UPLOAD_MAX_BYTES: usize = 5 * 1024 * 1024;

/// Composes tweet text capped at 280 characters with deduplicated hashtags.
pub fn build_tweet_text(content: &str, hashtags: &[String]) -> String {
    compose_caption(content, hashtags, Some(MAX_TWEET_CHARS))
}

/// Builds a canonical X/Twitter permalink for a tweet ID.
pub fn tweet_permalink(account: &AccountCredentials, tweet_id: &str) -> String {
    let username = account
        .meta_str("username")
        .unwrap_or(&account.account_name)
        .trim()
        .trim_start_matches('@');
    if username.is_empty() {
        format!("https://x.com/i/web/status/{tweet_id}")
    } else {
        format!("https://x.com/{username}/status/{tweet_id}")
    }
}

fn media_category_for_mime(mime: &str, url: &str) -> &'static str {
    if mime.starts_with("video/") || is_video_url(url) {
        "tweet_video"
    } else if mime == "image/gif" {
        "tweet_gif"
    } else {
        "tweet_image"
    }
}

fn extract_error_message(body: &str, status: reqwest::StatusCode) -> String {
    if let Ok(json) = serde_json::from_str::<Value>(body) {
        if let Some(detail) = json.get("detail").and_then(Value::as_str) {
            return format!("Twitter/X API error ({status}): {detail}");
        }
        if let Some(desc) = json.get("error_description").and_then(Value::as_str) {
            return format!("Twitter/X API error ({status}): {desc}");
        }
        if let Some(err) = json.get("error").and_then(Value::as_str) {
            return format!("Twitter/X API error ({status}): {err}");
        }
        if let Some(first_msg) = json
            .get("errors")
            .and_then(Value::as_array)
            .and_then(|arr| arr.first())
            .and_then(|e| e.get("message").and_then(Value::as_str))
        {
            return format!("Twitter/X API error ({status}): {first_msg}");
        }
    }
    let trimmed = body.trim();
    if trimmed.is_empty() {
        format!("Twitter/X API error (HTTP {status})")
    } else {
        let preview: String = trimmed.chars().take(240).collect();
        format!("Twitter/X API error ({status}): {preview}")
    }
}

fn encode_form(pairs: &[(&str, &str)]) -> String {
    pairs
        .iter()
        .map(|(k, v)| format!("{}={}", urlencoding::encode(k), urlencoding::encode(v)))
        .collect::<Vec<_>>()
        .join("&")
}

async fn upload_media_v1(
    client: &reqwest::Client,
    access_token: &str,
    media_url: &str,
) -> AppResult<String> {
    let (bytes, mime, filename) = download_media_bytes(client, media_url).await?;
    let category = media_category_for_mime(&mime, media_url);
    let use_chunked = category != "tweet_image" || bytes.len() > SIMPLE_UPLOAD_MAX_BYTES;

    if !use_chunked {
        let safe_mime = mime
            .split(';')
            .next()
            .map(str::trim)
            .filter(|m| m.contains('/'))
            .unwrap_or("image/jpeg");
        let part = reqwest::multipart::Part::bytes(bytes)
            .file_name(filename)
            .mime_str(safe_mime)
            .map_err(|e| {
                AppError::bad_request(format!("Invalid media MIME type {safe_mime}: {e}"))
            })?;
        let form = reqwest::multipart::Form::new()
            .text("media_category", category.to_string())
            .part("media", part);

        let resp = client
            .post(MEDIA_UPLOAD_V1_URL)
            .bearer_auth(access_token)
            .multipart(form)
            .send()
            .await
            .map_err(|e| AppError::bad_request(format!("Twitter media upload failed: {e}")))?;

        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(AppError::bad_request(extract_error_message(&text, status)));
        }

        let parsed: Value = serde_json::from_str(&text)
            .map_err(|e| AppError::bad_request(format!("Invalid Twitter media JSON: {e}")))?;

        return parsed
            .get("media_id_string")
            .and_then(Value::as_str)
            .map(str::to_string)
            .or_else(|| {
                parsed
                    .get("media_id")
                    .and_then(Value::as_u64)
                    .map(|n| n.to_string())
            })
            .ok_or_else(|| {
                AppError::bad_request("Twitter media upload did not return a media ID")
            });
    }

    // Chunked v1.1 upload: INIT -> APPEND -> FINALIZE -> STATUS
    let total_bytes = bytes.len().to_string();
    let init_body = encode_form(&[
        ("command", "INIT"),
        ("total_bytes", &total_bytes),
        ("media_type", &mime),
        ("media_category", category),
    ]);

    let init_resp = client
        .post(MEDIA_UPLOAD_V1_URL)
        .bearer_auth(access_token)
        .header(
            reqwest::header::CONTENT_TYPE,
            "application/x-www-form-urlencoded",
        )
        .body(init_body)
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Twitter media INIT failed: {e}")))?;

    let init_status = init_resp.status();
    let init_text = init_resp.text().await.unwrap_or_default();
    if !init_status.is_success() {
        return Err(AppError::bad_request(extract_error_message(
            &init_text,
            init_status,
        )));
    }

    let init_json: Value = serde_json::from_str(&init_text)
        .map_err(|e| AppError::bad_request(format!("Invalid Twitter INIT JSON: {e}")))?;
    let media_id = init_json
        .get("media_id_string")
        .and_then(Value::as_str)
        .map(str::to_string)
        .or_else(|| {
            init_json
                .get("media_id")
                .and_then(Value::as_u64)
                .map(|n| n.to_string())
        })
        .ok_or_else(|| AppError::bad_request("Twitter INIT did not return a media ID"))?;

    for (segment_index, chunk) in bytes.chunks(CHUNK_SIZE).enumerate() {
        let part = reqwest::multipart::Part::bytes(chunk.to_vec())
            .file_name(format!("chunk-{segment_index}"));
        let form = reqwest::multipart::Form::new()
            .text("command", "APPEND")
            .text("media_id", media_id.clone())
            .text("segment_index", segment_index.to_string())
            .part("media", part);

        let append_resp = client
            .post(MEDIA_UPLOAD_V1_URL)
            .bearer_auth(access_token)
            .multipart(form)
            .send()
            .await
            .map_err(|e| AppError::bad_request(format!("Twitter media APPEND failed: {e}")))?;

        if !append_resp.status().is_success() {
            let status = append_resp.status();
            let err_text = append_resp.text().await.unwrap_or_default();
            return Err(AppError::bad_request(extract_error_message(
                &err_text, status,
            )));
        }
    }

    let fin_body = encode_form(&[("command", "FINALIZE"), ("media_id", &media_id)]);
    let fin_resp = client
        .post(MEDIA_UPLOAD_V1_URL)
        .bearer_auth(access_token)
        .header(
            reqwest::header::CONTENT_TYPE,
            "application/x-www-form-urlencoded",
        )
        .body(fin_body)
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Twitter media FINALIZE failed: {e}")))?;

    let fin_status = fin_resp.status();
    let fin_text = fin_resp.text().await.unwrap_or_default();
    if !fin_status.is_success() {
        return Err(AppError::bad_request(extract_error_message(
            &fin_text, fin_status,
        )));
    }

    let mut processing = serde_json::from_str::<Value>(&fin_text)
        .ok()
        .and_then(|v| v.get("processing_info").cloned());

    for _ in 0..30 {
        let Some(info) = processing.as_ref() else {
            break;
        };
        let state = info.get("state").and_then(Value::as_str).unwrap_or("");
        if state == "succeeded" {
            break;
        }
        if state == "failed" {
            let msg = info
                .get("error")
                .and_then(|e| e.get("message"))
                .and_then(Value::as_str)
                .unwrap_or("Twitter/X media processing failed");
            return Err(AppError::bad_request(msg));
        }
        let wait_secs = info
            .get("check_after_secs")
            .and_then(Value::as_u64)
            .unwrap_or(2)
            .clamp(1, 15);
        tokio::time::sleep(Duration::from_secs(wait_secs)).await;

        let status_resp = client
            .get(MEDIA_UPLOAD_V1_URL)
            .bearer_auth(access_token)
            .query(&[("command", "STATUS"), ("media_id", media_id.as_str())])
            .send()
            .await
            .map_err(|e| AppError::bad_request(format!("Twitter media STATUS failed: {e}")))?;

        let status_json: Value = status_resp.json().await.unwrap_or(Value::Null);
        processing = status_json.get("processing_info").cloned();
    }

    Ok(media_id)
}

/// Publishes a tweet via Twitter/X API v2 (`POST https://api.twitter.com/2/tweets`),
/// uploading optional media via v1.1 and posting an optional `first_comment` reply.
pub async fn publish(
    client: &reqwest::Client,
    account: &AccountCredentials,
    payload: &PublishPayload,
) -> AppResult<PublishOutcome> {
    let token = account.require_access_token()?;

    let mut media_ids = Vec::new();
    for url in payload.media_urls.iter().take(MAX_MEDIA_ITEMS) {
        let id = upload_media_v1(client, token, url).await?;
        media_ids.push(id);
    }

    let text = build_tweet_text(&payload.content, &payload.hashtags);
    let mut tweet_body = json!({ "text": text });
    if !media_ids.is_empty() {
        if let Some(obj) = tweet_body.as_object_mut() {
            obj.insert("media".to_string(), json!({ "media_ids": media_ids }));
        }
    }

    let resp = client
        .post(format!("{API_V2_BASE}/tweets"))
        .bearer_auth(token)
        .json(&tweet_body)
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Twitter publish request failed: {e}")))?;

    let status = resp.status();
    let resp_text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(AppError::bad_request(extract_error_message(
            &resp_text, status,
        )));
    }

    let platform_response: Value = serde_json::from_str(&resp_text)
        .map_err(|e| AppError::bad_request(format!("Invalid Twitter tweet JSON: {e}")))?;

    let tweet_id = platform_response
        .get("data")
        .and_then(|d| d.get("id"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("Twitter/X did not return a tweet ID"))?
        .to_string();

    if let Some(comment) = payload
        .first_comment
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let reply_text = build_tweet_text(comment, &[]);
        let reply_res = client
            .post(format!("{API_V2_BASE}/tweets"))
            .bearer_auth(token)
            .json(&json!({
                "text": reply_text,
                "reply": { "in_reply_to_tweet_id": tweet_id },
            }))
            .send()
            .await;

        if let Err(err) = reply_res {
            tracing::warn!(
                account_id = %account.id,
                tweet_id = %tweet_id,
                error = %err,
                "Twitter/X first comment reply failed"
            );
        }
    }

    let published_url = Some(tweet_permalink(account, &tweet_id));

    Ok(PublishOutcome {
        external_post_id: tweet_id,
        published_url,
        platform_response,
    })
}

/// Deletes a tweet (`DELETE https://api.twitter.com/2/tweets/{id}`).
pub async fn delete_post(
    client: &reqwest::Client,
    account: &AccountCredentials,
    external_post_id: &str,
) -> AppResult<()> {
    let token = account.require_access_token()?;
    let encoded_id = urlencoding::encode(external_post_id);

    let resp = client
        .delete(format!("{API_V2_BASE}/tweets/{encoded_id}"))
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Twitter delete request failed: {e}")))?;

    let status = resp.status();
    if !status.is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(AppError::bad_request(extract_error_message(&body, status)));
    }

    Ok(())
}

/// Refreshes a Twitter/X OAuth 2.0 access token via `POST https://api.twitter.com/2/oauth2/token`.
pub async fn refresh_token(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<TokenRefreshOutcome> {
    let refresh_tok = account
        .refresh_token
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            AppError::unauthorized(
                "No refresh token stored for Twitter/X account. Please reconnect.",
            )
        })?;

    let client_id = std::env::var("TWITTER_CLIENT_ID").unwrap_or_default();
    let client_secret = std::env::var("TWITTER_CLIENT_SECRET").unwrap_or_default();
    if client_id.trim().is_empty() {
        return Err(AppError::bad_request(
            "TWITTER_CLIENT_ID is not configured for token refresh",
        ));
    }

    let form_body = encode_form(&[
        ("grant_type", "refresh_token"),
        ("refresh_token", refresh_tok),
        ("client_id", client_id.trim()),
    ]);

    let mut req = client
        .post(format!("{API_V2_BASE}/oauth2/token"))
        .header(
            reqwest::header::CONTENT_TYPE,
            "application/x-www-form-urlencoded",
        )
        .body(form_body);

    if !client_secret.trim().is_empty() {
        let basic = base64::engine::general_purpose::STANDARD.encode(format!(
            "{}:{}",
            client_id.trim(),
            client_secret.trim()
        ));
        req = req.header(reqwest::header::AUTHORIZATION, format!("Basic {basic}"));
    }

    let resp = req
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Twitter token refresh failed: {e}")))?;

    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(AppError::unauthorized(extract_error_message(&body, status)));
    }

    let data: Value = serde_json::from_str(&body)
        .map_err(|e| AppError::bad_request(format!("Invalid Twitter token JSON: {e}")))?;

    let access_token = data
        .get("access_token")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::unauthorized("Twitter token refresh did not return access_token"))?
        .to_string();

    let new_refresh = data
        .get("refresh_token")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| Some(refresh_tok.to_string()));

    let expires_in = data
        .get("expires_in")
        .and_then(Value::as_i64)
        .unwrap_or(7200);

    Ok(TokenRefreshOutcome {
        access_token,
        refresh_token: new_refresh,
        expires_at: Some(Utc::now() + chrono::Duration::seconds(expires_in)),
        metadata_patch: None,
    })
}

/// Validates a Twitter/X OAuth 2.0 access token via `GET /2/users/me`.
pub async fn validate_token(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<bool> {
    let Ok(token) = account.require_access_token() else {
        return Ok(false);
    };

    let resp = client
        .get(format!("{API_V2_BASE}/users/me"))
        .bearer_auth(token)
        .send()
        .await;

    match resp {
        Ok(r) => Ok(r.status().is_success()),
        Err(_) => Ok(false),
    }
}

/// Fetches account-level metrics (`public_metrics`) for the Twitter/X user.
pub async fn fetch_metrics(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<PlatformAccountMetrics> {
    let token = account.require_access_token()?;
    let url = if account.account_id.trim().is_empty() {
        format!("{API_V2_BASE}/users/me")
    } else {
        format!(
            "{API_V2_BASE}/users/{}",
            urlencoding::encode(account.account_id.trim())
        )
    };

    let resp = client
        .get(url)
        .bearer_auth(token)
        .query(&[(
            "user.fields",
            "id,name,username,description,profile_image_url,public_metrics",
        )])
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Twitter metrics request failed: {e}")))?;

    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(AppError::bad_request(extract_error_message(&body, status)));
    }

    let parsed: Value = serde_json::from_str(&body)
        .map_err(|e| AppError::bad_request(format!("Invalid Twitter metrics JSON: {e}")))?;

    let raw = parsed.get("data").cloned().unwrap_or(parsed);
    let pm = raw.get("public_metrics");

    let follower_count = pm
        .and_then(|m| m.get("followers_count"))
        .and_then(Value::as_i64)
        .and_then(|v| i32::try_from(v).ok())
        .unwrap_or(0);
    let following_count = pm
        .and_then(|m| m.get("following_count"))
        .and_then(Value::as_i64)
        .and_then(|v| i32::try_from(v).ok())
        .unwrap_or(0);
    let posts_count = pm
        .and_then(|m| m.get("tweet_count"))
        .and_then(Value::as_i64)
        .and_then(|v| i32::try_from(v).ok())
        .unwrap_or(0);

    Ok(PlatformAccountMetrics {
        follower_count,
        following_count,
        posts_count,
        impressions: 0,
        reach: 0,
        engagement_rate: 0.0,
        raw,
    })
}

/// Fetches recent tweets authored by the Twitter/X user.
pub async fn fetch_posts(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<Vec<ExternalPostItem>> {
    let token = account.require_access_token()?;
    let encoded_id = urlencoding::encode(account.account_id.trim());

    let resp = client
        .get(format!("{API_V2_BASE}/users/{encoded_id}/tweets"))
        .bearer_auth(token)
        .query(&[
            ("tweet.fields", "id,text,created_at,public_metrics"),
            ("max_results", "50"),
            ("exclude", "retweets,replies"),
        ])
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Twitter fetch posts failed: {e}")))?;

    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(AppError::bad_request(extract_error_message(&body, status)));
    }

    let parsed: Value = serde_json::from_str(&body)
        .map_err(|e| AppError::bad_request(format!("Invalid Twitter tweets JSON: {e}")))?;

    let mut posts = Vec::new();
    if let Some(tweets) = parsed.get("data").and_then(Value::as_array) {
        for tweet in tweets {
            let Some(id) = tweet.get("id").and_then(Value::as_str).map(str::to_string) else {
                continue;
            };
            let content = tweet
                .get("text")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let published_at = tweet
                .get("created_at")
                .and_then(Value::as_str)
                .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                .map(|dt| dt.with_timezone(&Utc));
            let pm = tweet.get("public_metrics");
            let likes = pm
                .and_then(|m| m.get("like_count"))
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let comments = pm
                .and_then(|m| m.get("reply_count"))
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let retweets = pm
                .and_then(|m| m.get("retweet_count"))
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let quotes = pm
                .and_then(|m| m.get("quote_count"))
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let views = pm
                .and_then(|m| m.get("impression_count"))
                .and_then(Value::as_i64)
                .unwrap_or(0);

            let permalink = Some(tweet_permalink(account, &id));

            posts.push(ExternalPostItem {
                external_id: id,
                content,
                published_at,
                permalink,
                media_urls: Vec::new(),
                likes,
                comments,
                shares: retweets + quotes,
                views,
            });
        }
    }

    Ok(posts)
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use uuid::Uuid;

    use super::{build_tweet_text, media_category_for_mime, tweet_permalink, AccountCredentials};

    fn sample_account(username: Option<&str>, account_name: &str) -> AccountCredentials {
        AccountCredentials {
            id: Uuid::new_v4(),
            organization_id: Uuid::new_v4(),
            platform: "twitter".to_string(),
            account_id: "12345".to_string(),
            account_name: account_name.to_string(),
            access_token: Some("tok".to_string()),
            refresh_token: Some("ref".to_string()),
            token_expires_at: None,
            metadata: username.map(|u| json!({ "username": u })),
            is_active: true,
            needs_reconnect: false,
        }
    }

    #[test]
    fn build_tweet_text_respects_280_char_limit_and_deduplicates_tags() {
        let short = build_tweet_text("Hello #rust", &["rust".into(), "social".into()]);
        assert_eq!(short, "Hello #rust\n\n#social");

        let long_input = "a".repeat(320);
        let truncated = build_tweet_text(&long_input, &[]);
        assert_eq!(truncated.chars().count(), 280);
    }

    #[test]
    fn tweet_permalink_uses_metadata_username_or_account_name() {
        let acct = sample_account(Some("soocify"), "@fallback");
        assert_eq!(
            tweet_permalink(&acct, "999"),
            "https://x.com/soocify/status/999"
        );

        let acct2 = sample_account(None, "@handle");
        assert_eq!(
            tweet_permalink(&acct2, "888"),
            "https://x.com/handle/status/888"
        );
    }

    #[test]
    fn media_category_detects_video_gif_and_image() {
        assert_eq!(
            media_category_for_mime("video/mp4", "https://cdn.example/a.mp4"),
            "tweet_video"
        );
        assert_eq!(
            media_category_for_mime("image/gif", "https://cdn.example/a.gif"),
            "tweet_gif"
        );
        assert_eq!(
            media_category_for_mime("image/png", "https://cdn.example/a.png"),
            "tweet_image"
        );
    }
}
