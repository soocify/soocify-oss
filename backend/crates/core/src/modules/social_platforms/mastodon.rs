use std::time::Duration;

use chrono::{DateTime, Utc};
use serde_json::{json, Value};

use super::types::{
    compose_caption, download_media_bytes, validate_public_url, AccountCredentials,
    ExternalPostItem, PlatformAccountMetrics, PublishOutcome, PublishPayload,
};
use crate::error::{AppError, AppResult};

const DEFAULT_INSTANCE: &str = "https://mastodon.social";
const DEFAULT_MAX_CHARS: usize = 500;
const MAX_MEDIA_ITEMS: usize = 4;

/// Validates and normalizes a Mastodon instance URL to an `https://` origin.
///
/// Rejects non-HTTPS schemes, embedded credentials, and private/loopback/link-local
/// hosts via [`validate_public_url`].
pub fn safe_instance_url(raw: &str) -> AppResult<String> {
    let validated = validate_public_url(raw, true)?;
    let parsed = reqwest::Url::parse(&validated)
        .map_err(|_| AppError::bad_request("The Mastodon server address is not a valid URL."))?;
    let host = parsed
        .host_str()
        .ok_or_else(|| AppError::bad_request("The Mastodon server address must include a host."))?;
    match parsed.port() {
        Some(port) => Ok(format!("https://{host}:{port}")),
        None => Ok(format!("https://{host}")),
    }
}

fn resolve_instance_url(account: &AccountCredentials) -> AppResult<String> {
    let env_instance = std::env::var("MASTODON_INSTANCE_URL").ok();
    let raw = account
        .meta_str("instanceUrl")
        .or_else(|| account.meta_str("instance_url"))
        .or_else(|| {
            env_instance
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
        })
        .unwrap_or(DEFAULT_INSTANCE);
    safe_instance_url(raw)
}

fn max_status_chars(account: &AccountCredentials) -> usize {
    account
        .metadata
        .as_ref()
        .and_then(|m| m.get("maxTootChars"))
        .and_then(Value::as_u64)
        .and_then(|v| usize::try_from(v).ok())
        .filter(|&v| v > 0)
        .unwrap_or(DEFAULT_MAX_CHARS)
}

fn extract_error_message(body: &str, status: reqwest::StatusCode) -> String {
    if let Ok(json) = serde_json::from_str::<Value>(body) {
        if let Some(err) = json.get("error").and_then(Value::as_str) {
            if let Some(desc) = json.get("error_description").and_then(Value::as_str) {
                return format!("Mastodon API error ({status}): {err} - {desc}");
            }
            return format!("Mastodon API error ({status}): {err}");
        }
    }
    let trimmed = body.trim();
    if trimmed.is_empty() {
        format!("Mastodon API error (HTTP {status})")
    } else {
        let preview: String = trimmed.chars().take(240).collect();
        format!("Mastodon API error ({status}): {preview}")
    }
}

async fn upload_media(
    client: &reqwest::Client,
    instance: &str,
    access_token: &str,
    media_url: &str,
) -> AppResult<String> {
    let (bytes, mime, filename) = download_media_bytes(client, media_url).await?;
    let safe_mime = mime
        .split(';')
        .next()
        .map(str::trim)
        .filter(|m| m.contains('/'))
        .unwrap_or("application/octet-stream");

    let part = reqwest::multipart::Part::bytes(bytes)
        .file_name(filename)
        .mime_str(safe_mime)
        .map_err(|e| AppError::bad_request(format!("Invalid media MIME type {safe_mime}: {e}")))?;

    let form = reqwest::multipart::Form::new().part("file", part);
    let resp = client
        .post(format!("{instance}/api/v2/media"))
        .bearer_auth(access_token)
        .multipart(form)
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Mastodon media upload failed: {e}")))?;

    let status = resp.status();
    let body = resp.text().await.map_err(|e| {
        AppError::bad_request(format!("Failed to read Mastodon media response: {e}"))
    })?;

    if !status.is_success() {
        return Err(AppError::bad_request(extract_error_message(&body, status)));
    }

    let parsed: Value = serde_json::from_str(&body)
        .map_err(|e| AppError::bad_request(format!("Invalid Mastodon media JSON: {e}")))?;

    let media_id = parsed
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("Mastodon media upload did not return a media ID"))?
        .to_string();

    // Mastodon returns 202 Accepted while transcoding video/audio asynchronously.
    if status == reqwest::StatusCode::ACCEPTED {
        let encoded_id = urlencoding::encode(&media_id);
        for _ in 0..15 {
            tokio::time::sleep(Duration::from_secs(2)).await;
            let poll = client
                .get(format!("{instance}/api/v1/media/{encoded_id}"))
                .bearer_auth(access_token)
                .send()
                .await;
            if let Ok(poll_resp) = poll {
                if poll_resp.status() == reqwest::StatusCode::OK {
                    break;
                }
            }
        }
    }

    Ok(media_id)
}

/// Publishes a status (with optional media attachments and optional `first_comment` reply)
/// to a Mastodon instance.
pub async fn publish(
    client: &reqwest::Client,
    account: &AccountCredentials,
    payload: &PublishPayload,
) -> AppResult<PublishOutcome> {
    let token = account.require_access_token()?;
    let instance = resolve_instance_url(account)?;
    let max_chars = max_status_chars(account);

    let mut media_ids = Vec::new();
    for url in payload.media_urls.iter().take(MAX_MEDIA_ITEMS) {
        let media_id = upload_media(client, &instance, token, url).await?;
        media_ids.push(media_id);
    }

    let status_text = compose_caption(&payload.content, &payload.hashtags, Some(max_chars));
    let mut body = json!({ "status": status_text });
    if !media_ids.is_empty() {
        if let Some(obj) = body.as_object_mut() {
            obj.insert("media_ids".to_string(), json!(media_ids));
        }
    }

    let idempotency_key = format!("{}-{}", account.id, payload.post_id);
    let resp = client
        .post(format!("{instance}/api/v1/statuses"))
        .bearer_auth(token)
        .header("Idempotency-Key", idempotency_key)
        .json(&body)
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Mastodon publish request failed: {e}")))?;

    let status = resp.status();
    let resp_text = resp
        .text()
        .await
        .map_err(|e| AppError::bad_request(format!("Failed to read Mastodon response: {e}")))?;

    if !status.is_success() {
        return Err(AppError::bad_request(extract_error_message(
            &resp_text, status,
        )));
    }

    let platform_response: Value = serde_json::from_str(&resp_text)
        .map_err(|e| AppError::bad_request(format!("Invalid Mastodon status JSON: {e}")))?;

    let external_post_id = platform_response
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("Mastodon did not return a status ID"))?
        .to_string();

    let published_url = platform_response
        .get("url")
        .and_then(Value::as_str)
        .map(str::to_string);

    if let Some(comment) = payload
        .first_comment
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let reply_text = compose_caption(comment, &[], Some(max_chars));
        let reply_res = client
            .post(format!("{instance}/api/v1/statuses"))
            .bearer_auth(token)
            .header(
                "Idempotency-Key",
                format!("{}-{}-first-comment", account.id, payload.post_id),
            )
            .json(&json!({
                "status": reply_text,
                "in_reply_to_id": external_post_id,
            }))
            .send()
            .await;

        if let Err(err) = reply_res {
            tracing::warn!(
                account_id = %account.id,
                status_id = %external_post_id,
                error = %err,
                "Mastodon first comment reply failed"
            );
        }
    }

    Ok(PublishOutcome {
        external_post_id,
        published_url,
        platform_response,
    })
}

/// Edits an existing Mastodon status (`PUT /api/v1/statuses/{id}`).
pub async fn edit_post(
    client: &reqwest::Client,
    account: &AccountCredentials,
    external_post_id: &str,
    content: &str,
) -> AppResult<Value> {
    let token = account.require_access_token()?;
    let instance = resolve_instance_url(account)?;
    let encoded_id = urlencoding::encode(external_post_id);
    let status_text = compose_caption(content, &[], Some(max_status_chars(account)));

    let resp = client
        .put(format!("{instance}/api/v1/statuses/{encoded_id}"))
        .bearer_auth(token)
        .json(&json!({ "status": status_text }))
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Mastodon edit request failed: {e}")))?;

    let status = resp.status();
    let body = resp.text().await.map_err(|e| {
        AppError::bad_request(format!("Failed to read Mastodon edit response: {e}"))
    })?;

    if !status.is_success() {
        return Err(AppError::bad_request(extract_error_message(&body, status)));
    }

    serde_json::from_str(&body)
        .map_err(|e| AppError::bad_request(format!("Invalid Mastodon edit JSON: {e}")))
}

/// Deletes a Mastodon status (`DELETE /api/v1/statuses/{id}`).
pub async fn delete_post(
    client: &reqwest::Client,
    account: &AccountCredentials,
    external_post_id: &str,
) -> AppResult<()> {
    let token = account.require_access_token()?;
    let instance = resolve_instance_url(account)?;
    let encoded_id = urlencoding::encode(external_post_id);

    let resp = client
        .delete(format!("{instance}/api/v1/statuses/{encoded_id}"))
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Mastodon delete request failed: {e}")))?;

    let status = resp.status();
    if !status.is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(AppError::bad_request(extract_error_message(&body, status)));
    }

    Ok(())
}

/// Verifies the stored Mastodon OAuth access token via `/api/v1/accounts/verify_credentials`.
pub async fn validate_token(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<bool> {
    let Ok(token) = account.require_access_token() else {
        return Ok(false);
    };
    let instance = resolve_instance_url(account)?;

    let resp = client
        .get(format!("{instance}/api/v1/accounts/verify_credentials"))
        .bearer_auth(token)
        .send()
        .await;

    match resp {
        Ok(r) => Ok(r.status().is_success()),
        Err(_) => Ok(false),
    }
}

/// Fetches account-level follower, following, and status counts from Mastodon.
pub async fn fetch_metrics(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<PlatformAccountMetrics> {
    let token = account.require_access_token()?;
    let instance = resolve_instance_url(account)?;

    let resp = client
        .get(format!("{instance}/api/v1/accounts/verify_credentials"))
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Mastodon metrics request failed: {e}")))?;

    let status = resp.status();
    let body = resp
        .text()
        .await
        .map_err(|e| AppError::bad_request(format!("Failed to read Mastodon metrics: {e}")))?;

    if !status.is_success() {
        return Err(AppError::bad_request(extract_error_message(&body, status)));
    }

    let raw: Value = serde_json::from_str(&body)
        .map_err(|e| AppError::bad_request(format!("Invalid Mastodon metrics JSON: {e}")))?;

    let follower_count = raw
        .get("followers_count")
        .and_then(Value::as_i64)
        .and_then(|v| i32::try_from(v).ok())
        .unwrap_or(0);
    let following_count = raw
        .get("following_count")
        .and_then(Value::as_i64)
        .and_then(|v| i32::try_from(v).ok())
        .unwrap_or(0);
    let posts_count = raw
        .get("statuses_count")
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

/// Fetches recent statuses authored by the Mastodon account.
pub async fn fetch_posts(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<Vec<ExternalPostItem>> {
    let token = account.require_access_token()?;
    let instance = resolve_instance_url(account)?;
    let encoded_account_id = urlencoding::encode(&account.account_id);

    let resp = client
        .get(format!(
            "{instance}/api/v1/accounts/{encoded_account_id}/statuses"
        ))
        .bearer_auth(token)
        .query(&[("limit", "40"), ("exclude_replies", "true")])
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Mastodon fetch posts failed: {e}")))?;

    let status = resp.status();
    let body = resp
        .text()
        .await
        .map_err(|e| AppError::bad_request(format!("Failed to read Mastodon statuses: {e}")))?;

    if !status.is_success() {
        return Err(AppError::bad_request(extract_error_message(&body, status)));
    }

    let items: Vec<Value> = serde_json::from_str(&body)
        .map_err(|e| AppError::bad_request(format!("Invalid Mastodon statuses JSON: {e}")))?;

    let mut posts = Vec::with_capacity(items.len());
    for item in items {
        let Some(external_id) = item.get("id").and_then(Value::as_str).map(str::to_string) else {
            continue;
        };
        let raw_html = item.get("content").and_then(Value::as_str).unwrap_or("");
        let published_at = item
            .get("created_at")
            .and_then(Value::as_str)
            .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
            .map(|dt| dt.with_timezone(&Utc));
        let permalink = item.get("url").and_then(Value::as_str).map(str::to_string);
        let media_urls = item
            .get("media_attachments")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|m| m.get("url").and_then(Value::as_str).map(str::to_string))
                    .collect()
            })
            .unwrap_or_default();

        let likes = item
            .get("favourites_count")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let comments = item
            .get("replies_count")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let shares = item
            .get("reblogs_count")
            .and_then(Value::as_i64)
            .unwrap_or(0);

        posts.push(ExternalPostItem {
            external_id,
            content: strip_html(raw_html),
            published_at,
            permalink,
            media_urls,
            likes,
            comments,
            shares,
            views: 0,
        });
    }

    Ok(posts)
}

fn strip_html(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut in_tag = false;
    let mut tag_buf = String::new();

    for ch in html.chars() {
        if in_tag {
            if ch == '>' {
                let lowered = tag_buf.trim().to_ascii_lowercase();
                if lowered == "br" || lowered == "br/" || lowered == "br /" {
                    out.push('\n');
                } else if lowered == "/p" {
                    out.push_str("\n\n");
                }
                tag_buf.clear();
                in_tag = false;
            } else {
                tag_buf.push(ch);
            }
        } else if ch == '<' {
            in_tag = true;
            tag_buf.clear();
        } else {
            out.push(ch);
        }
    }

    out.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .trim()
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::{safe_instance_url, strip_html};

    #[test]
    fn safe_instance_url_normalizes_valid_https_origin() {
        assert_eq!(
            safe_instance_url("https://mastodon.social/api/v1/statuses").unwrap(),
            "https://mastodon.social"
        );
        assert_eq!(
            safe_instance_url("  https://hachyderm.io/  ").unwrap(),
            "https://hachyderm.io"
        );
        assert_eq!(
            safe_instance_url("https://custom.example:8443/path").unwrap(),
            "https://custom.example:8443"
        );
    }

    #[test]
    fn safe_instance_url_rejects_http_credentials_and_private_hosts() {
        assert!(safe_instance_url("http://mastodon.social").is_err());
        assert!(safe_instance_url("https://user:pass@mastodon.social").is_err());
        assert!(safe_instance_url("https://localhost").is_err());
        assert!(safe_instance_url("https://127.0.0.1").is_err());
        assert!(safe_instance_url("https://10.0.0.5").is_err());
        assert!(safe_instance_url("https://192.168.1.10").is_err());
        assert!(safe_instance_url("https://169.254.169.254").is_err());
        assert!(safe_instance_url("not a url").is_err());
    }

    #[test]
    fn strip_html_extracts_readable_text() {
        assert_eq!(
            strip_html("<p>Hello <span>world</span>!<br/>Line 2 &amp; more</p>"),
            "Hello world!\nLine 2 & more"
        );
    }
}
