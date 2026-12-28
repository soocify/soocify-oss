use std::time::{Duration, Instant};

use base64::Engine as _;
use chrono::{DateTime, Utc};
use serde_json::{json, Value};

use super::types::{
    compose_caption, download_media_bytes, is_video_url, validate_public_url, AccountCredentials,
    ExternalPostItem, PlatformAccountMetrics, PublishOutcome, PublishPayload, TokenRefreshOutcome,
};
use crate::error::{AppError, AppResult};

const DEFAULT_PINTEREST_API_URL: &str = "https://api.pinterest.com/v5";
const MAX_TITLE_CHARS: usize = 100;
const MAX_DESCRIPTION_CHARS: usize = 800;

fn pinterest_api_url() -> String {
    std::env::var("PINTEREST_API_URL")
        .ok()
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_PINTEREST_API_URL.to_string())
}

/// Builds a Pinterest Pin title (<= 100 chars) from explicit title or first line of content.
pub fn build_pin_title(title: Option<&str>, content: &str) -> String {
    let explicit = title
        .map(str::trim)
        .filter(|t| !t.is_empty() && !t.eq_ignore_ascii_case("Untitled Post"));
    let first_line = content.lines().map(str::trim).find(|line| !line.is_empty());
    let raw = explicit.or(first_line).unwrap_or("");
    if raw.chars().count() <= MAX_TITLE_CHARS {
        raw.to_string()
    } else {
        let prefix: String = raw.chars().take(MAX_TITLE_CHARS - 3).collect();
        format!("{prefix}...")
    }
}

/// Selects a preferred board ID from a list of Pinterest board JSON objects (preferring PUBLIC).
pub fn select_default_board_id(boards: &[Value]) -> Option<String> {
    boards
        .iter()
        .find(|b| b.get("privacy").and_then(Value::as_str) == Some("PUBLIC"))
        .or_else(|| boards.first())
        .and_then(|b| b.get("id").and_then(Value::as_str))
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

/// Extracts an AWS S3 `<Message>...</Message>` error string from XML responses.
pub fn extract_s3_xml_message(xml: &str) -> Option<String> {
    let start_tag = "<Message>";
    let end_tag = "</Message>";
    let start = xml.find(start_tag)? + start_tag.len();
    let end = xml[start..].find(end_tag)? + start;
    let msg = xml[start..end].trim();
    if msg.is_empty() {
        None
    } else {
        Some(msg.to_string())
    }
}

fn extract_error_message(body: &str, status: reqwest::StatusCode) -> String {
    if let Ok(json) = serde_json::from_str::<Value>(body) {
        if let Some(msg) = json.get("message").and_then(Value::as_str) {
            return format!("Pinterest API error ({status}): {msg}");
        }
        if let Some(desc) = json.get("error_description").and_then(Value::as_str) {
            return format!("Pinterest API error ({status}): {desc}");
        }
        if let Some(err) = json.get("error").and_then(Value::as_str) {
            return format!("Pinterest API error ({status}): {err}");
        }
    }
    let trimmed = body.trim();
    if trimmed.is_empty() {
        format!("Pinterest API error (HTTP {status})")
    } else {
        let preview: String = trimmed.chars().take(240).collect();
        format!("Pinterest API error ({status}): {preview}")
    }
}

fn encode_form(pairs: &[(&str, &str)]) -> String {
    pairs
        .iter()
        .map(|(k, v)| format!("{}={}", urlencoding::encode(k), urlencoding::encode(v)))
        .collect::<Vec<_>>()
        .join("&")
}

async fn resolve_board_id(
    client: &reqwest::Client,
    base: &str,
    token: &str,
    account: &AccountCredentials,
    payload: &PublishPayload,
) -> AppResult<String> {
    if let Some(id) = payload
        .metadata
        .as_ref()
        .and_then(|m| m.get("boardId").or_else(|| m.get("board_id")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Ok(id.to_string());
    }

    if let Some(id) = account
        .meta_str("defaultBoardId")
        .or_else(|| account.meta_str("boardId"))
    {
        return Ok(id.to_string());
    }

    let resp = client
        .get(format!("{base}/boards"))
        .bearer_auth(token)
        .query(&[("page_size", "100")])
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Failed to list Pinterest boards: {e}")))?;

    if resp.status().is_success() {
        if let Ok(parsed) = resp.json::<Value>().await {
            if let Some(items) = parsed.get("items").and_then(Value::as_array) {
                if let Some(id) = select_default_board_id(items) {
                    return Ok(id);
                }
            }
        }
    }

    Err(AppError::bad_request(
        "No Pinterest board available. Select or create a Pinterest board and retry.",
    ))
}

async fn upload_video(
    client: &reqwest::Client,
    base: &str,
    token: &str,
    media_url: &str,
) -> AppResult<String> {
    // 1. Register video upload session
    let reg_resp = client
        .post(format!("{base}/media"))
        .bearer_auth(token)
        .json(&json!({ "media_type": "video" }))
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Pinterest media register failed: {e}")))?;

    let reg_status = reg_resp.status();
    let reg_body = reg_resp.text().await.unwrap_or_default();
    if !reg_status.is_success() {
        return Err(AppError::bad_request(extract_error_message(
            &reg_body, reg_status,
        )));
    }

    let reg_json: Value = serde_json::from_str(&reg_body).map_err(|e| {
        AppError::bad_request(format!("Invalid Pinterest media register JSON: {e}"))
    })?;

    let media_id = reg_json
        .get("media_id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("Pinterest did not return a media_id"))?
        .to_string();

    let upload_url = reg_json
        .get("upload_url")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("Pinterest did not return an upload_url"))?;

    // 2. Download source video and upload to presigned S3 multipart endpoint (no Bearer header!)
    let (video_bytes, video_mime, filename) = download_media_bytes(client, media_url).await?;
    let safe_mime = if video_mime.starts_with("video/") {
        video_mime.as_str()
    } else if media_url.to_ascii_lowercase().contains(".mov") {
        "video/quicktime"
    } else {
        "video/mp4"
    };

    let mut form = reqwest::multipart::Form::new();
    if let Some(params) = reg_json.get("upload_parameters").and_then(Value::as_object) {
        for (k, v) in params {
            if let Some(s) = v.as_str() {
                form = form.text(k.clone(), s.to_string());
            } else if !v.is_null() {
                form = form.text(k.clone(), v.to_string());
            }
        }
    }

    // S3 presigned POST requires `file` to be the final form field.
    let file_part = reqwest::multipart::Part::bytes(video_bytes)
        .file_name(filename)
        .mime_str(safe_mime)
        .map_err(|e| AppError::bad_request(format!("Invalid video MIME type {safe_mime}: {e}")))?;
    form = form.part("file", file_part);

    let s3_resp = client
        .post(upload_url)
        .multipart(form)
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Pinterest S3 video upload failed: {e}")))?;

    if !s3_resp.status().is_success() {
        let s3_status = s3_resp.status();
        let s3_body = s3_resp.text().await.unwrap_or_default();
        let detail = extract_s3_xml_message(&s3_body).unwrap_or_else(|| {
            if s3_body.trim().is_empty() {
                format!("HTTP {s3_status}")
            } else {
                s3_body.chars().take(240).collect()
            }
        });
        return Err(AppError::bad_request(format!(
            "Pinterest video S3 upload failed: {detail}"
        )));
    }

    // 3. Poll GET /v5/media/{media_id} until succeeded
    let encoded_media_id = urlencoding::encode(&media_id);
    let started = Instant::now();
    let max_wait = Duration::from_secs(300);

    while started.elapsed() < max_wait {
        let poll_resp = client
            .get(format!("{base}/media/{encoded_media_id}"))
            .bearer_auth(token)
            .send()
            .await
            .map_err(|e| AppError::bad_request(format!("Pinterest media poll failed: {e}")))?;

        let poll_status = poll_resp.status();
        let poll_body = poll_resp.text().await.unwrap_or_default();
        if !poll_status.is_success() {
            return Err(AppError::bad_request(extract_error_message(
                &poll_body,
                poll_status,
            )));
        }

        let poll_json: Value = serde_json::from_str(&poll_body).unwrap_or(Value::Null);
        let state = poll_json
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or("");

        match state {
            "succeeded" => return Ok(media_id),
            "failed" => {
                return Err(AppError::bad_request(
                    "Pinterest failed to process the uploaded video",
                ));
            }
            "registered" if started.elapsed() > Duration::from_secs(60) => {
                return Err(AppError::bad_request(
                    "Pinterest did not begin processing the uploaded video (stayed in registered)",
                ));
            }
            _ => {
                tokio::time::sleep(Duration::from_millis(2500)).await;
            }
        }
    }

    Err(AppError::bad_request(
        "Timed out waiting for Pinterest to finish processing the video",
    ))
}

/// Publishes a Pin (`POST https://api.pinterest.com/v5/pins`) with board resolution,
/// image URL/base64 source, or video registration + S3 upload + status polling.
pub async fn publish(
    client: &reqwest::Client,
    account: &AccountCredentials,
    payload: &PublishPayload,
) -> AppResult<PublishOutcome> {
    let token = account.require_access_token()?;
    let base = pinterest_api_url();

    let media_url = payload
        .media_urls
        .first()
        .map(String::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| {
            AppError::bad_request("Pinterest requires an image or video URL to publish a Pin")
        })?;

    let board_id = resolve_board_id(client, &base, token, account, payload).await?;

    let media_source = if is_video_url(media_url) {
        let media_id = upload_video(client, &base, token, media_url).await?;
        let cover_url = payload
            .metadata
            .as_ref()
            .and_then(|m| m.get("coverUrl").or_else(|| m.get("cover_url")))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());

        if let Some(cover) = cover_url {
            json!({
                "source_type": "video_id",
                "media_id": media_id,
                "cover_image_url": cover,
            })
        } else {
            let key_frame = payload
                .metadata
                .as_ref()
                .and_then(|m| m.get("coverAtSec").or_else(|| m.get("cover_at_sec")))
                .and_then(Value::as_f64)
                .filter(|v| *v >= 0.0)
                .map(|v| v.round() as i64)
                .unwrap_or(1);
            json!({
                "source_type": "video_id",
                "media_id": media_id,
                "cover_image_key_frame_time": key_frame,
            })
        }
    } else if !media_url.contains("/media/files/") && validate_public_url(media_url, false).is_ok()
    {
        json!({
            "source_type": "image_url",
            "url": media_url,
        })
    } else {
        let (bytes, mime, _) = download_media_bytes(client, media_url).await?;
        let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
        let content_type = if mime.starts_with("image/") {
            mime
        } else {
            "image/jpeg".to_string()
        };
        json!({
            "source_type": "image_base64",
            "content_type": content_type,
            "data": encoded,
        })
    };

    let title = build_pin_title(payload.title.as_deref(), &payload.content);
    let description = compose_caption(
        &payload.content,
        &payload.hashtags,
        Some(MAX_DESCRIPTION_CHARS),
    );

    let mut pin_body = json!({
        "board_id": board_id,
        "title": title,
        "description": description,
        "media_source": media_source,
    });

    if let Some(link) = payload
        .link_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if let Some(obj) = pin_body.as_object_mut() {
            obj.insert("link".to_string(), json!(link));
        }
    }

    let resp = client
        .post(format!("{base}/pins"))
        .bearer_auth(token)
        .json(&pin_body)
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Pinterest publish request failed: {e}")))?;

    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(AppError::bad_request(extract_error_message(&body, status)));
    }

    let platform_response: Value = serde_json::from_str(&body)
        .map_err(|e| AppError::bad_request(format!("Invalid Pinterest pin JSON: {e}")))?;

    let pin_id = platform_response
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("Pinterest did not return a Pin ID"))?
        .to_string();

    Ok(PublishOutcome {
        published_url: Some(format!("https://www.pinterest.com/pin/{pin_id}/")),
        external_post_id: pin_id,
        platform_response,
    })
}

/// Deletes a Pinterest Pin (`DELETE https://api.pinterest.com/v5/pins/{pin_id}`).
pub async fn delete_post(
    client: &reqwest::Client,
    account: &AccountCredentials,
    external_post_id: &str,
) -> AppResult<()> {
    let token = account.require_access_token()?;
    let base = pinterest_api_url();
    let encoded_id = urlencoding::encode(external_post_id);

    let resp = client
        .delete(format!("{base}/pins/{encoded_id}"))
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Pinterest delete request failed: {e}")))?;

    let status = resp.status();
    if !status.is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(AppError::bad_request(extract_error_message(&body, status)));
    }

    Ok(())
}

/// Refreshes a Pinterest OAuth 2.0 access token via `POST https://api.pinterest.com/v5/oauth/token`.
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
            AppError::unauthorized("No refresh token available for Pinterest account")
        })?;

    let app_id = std::env::var("PINTEREST_APP_ID").unwrap_or_default();
    let app_secret = std::env::var("PINTEREST_APP_SECRET").unwrap_or_default();
    let basic = base64::engine::general_purpose::STANDARD.encode(format!(
        "{}:{}",
        app_id.trim(),
        app_secret.trim()
    ));

    let base = pinterest_api_url();
    let body = encode_form(&[
        ("grant_type", "refresh_token"),
        ("refresh_token", refresh_tok),
    ]);

    let resp = client
        .post(format!("{base}/oauth/token"))
        .header(reqwest::header::AUTHORIZATION, format!("Basic {basic}"))
        .header(
            reqwest::header::CONTENT_TYPE,
            "application/x-www-form-urlencoded",
        )
        .body(body)
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Pinterest token refresh failed: {e}")))?;

    let status = resp.status();
    let resp_text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(AppError::unauthorized(extract_error_message(
            &resp_text, status,
        )));
    }

    let data: Value = serde_json::from_str(&resp_text)
        .map_err(|e| AppError::bad_request(format!("Invalid Pinterest token JSON: {e}")))?;

    let access_token = data
        .get("access_token")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            AppError::unauthorized("Pinterest token refresh did not return access_token")
        })?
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
        .unwrap_or(2_592_000);

    Ok(TokenRefreshOutcome {
        access_token,
        refresh_token: new_refresh,
        expires_at: Some(Utc::now() + chrono::Duration::seconds(expires_in)),
        metadata_patch: None,
    })
}

/// Validates a Pinterest OAuth access token via `GET /v5/user_account`.
pub async fn validate_token(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<bool> {
    let Ok(token) = account.require_access_token() else {
        return Ok(false);
    };
    let base = pinterest_api_url();

    let resp = client
        .get(format!("{base}/user_account"))
        .bearer_auth(token)
        .send()
        .await;

    match resp {
        Ok(r) => Ok(r.status().is_success()),
        Err(_) => Ok(false),
    }
}

/// Fetches account-level metrics (`follower_count`, `following_count`, `pin_count`) from Pinterest.
pub async fn fetch_metrics(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<PlatformAccountMetrics> {
    let token = account.require_access_token()?;
    let base = pinterest_api_url();

    let resp = client
        .get(format!("{base}/user_account"))
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Pinterest metrics request failed: {e}")))?;

    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(AppError::bad_request(extract_error_message(&body, status)));
    }

    let raw: Value = serde_json::from_str(&body)
        .map_err(|e| AppError::bad_request(format!("Invalid Pinterest account JSON: {e}")))?;

    let follower_count = raw
        .get("follower_count")
        .and_then(Value::as_i64)
        .and_then(|v| i32::try_from(v).ok())
        .unwrap_or(0);
    let following_count = raw
        .get("following_count")
        .and_then(Value::as_i64)
        .and_then(|v| i32::try_from(v).ok())
        .unwrap_or(0);
    let posts_count = raw
        .get("pin_count")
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

/// Fetches recent Pins for the authenticated Pinterest account (`GET /v5/pins`).
pub async fn fetch_posts(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<Vec<ExternalPostItem>> {
    let token = account.require_access_token()?;
    let base = pinterest_api_url();

    let resp = client
        .get(format!("{base}/pins"))
        .bearer_auth(token)
        .query(&[("page_size", "50")])
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Pinterest fetch pins failed: {e}")))?;

    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(AppError::bad_request(extract_error_message(&body, status)));
    }

    let parsed: Value = serde_json::from_str(&body)
        .map_err(|e| AppError::bad_request(format!("Invalid Pinterest pins JSON: {e}")))?;

    let mut posts = Vec::new();
    if let Some(items) = parsed.get("items").and_then(Value::as_array) {
        for pin in items {
            let Some(id) = pin.get("id").and_then(Value::as_str).map(str::to_string) else {
                continue;
            };
            let description = pin
                .get("description")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty());
            let title = pin
                .get("title")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty());
            let content = description.or(title).unwrap_or("").to_string();

            let published_at = pin
                .get("created_at")
                .and_then(Value::as_str)
                .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                .map(|dt| dt.with_timezone(&Utc));

            let media_url = pin
                .pointer("/media/images/1200x/url")
                .or_else(|| pin.pointer("/media/images/600x/url"))
                .or_else(|| pin.pointer("/media/images/originals/url"))
                .and_then(Value::as_str)
                .map(str::to_string);

            let metrics = pin.get("pin_metrics").and_then(|m| m.get("all_time"));
            let likes = metrics
                .and_then(|m| m.get("reaction"))
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let comments = metrics
                .and_then(|m| m.get("comment"))
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let shares = metrics
                .and_then(|m| m.get("save"))
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let views = metrics
                .and_then(|m| m.get("impression"))
                .and_then(Value::as_i64)
                .unwrap_or(0);

            posts.push(ExternalPostItem {
                permalink: Some(format!("https://www.pinterest.com/pin/{id}/")),
                external_id: id,
                content,
                published_at,
                media_urls: media_url.into_iter().collect(),
                likes,
                comments,
                shares,
                views,
            });
        }
    }

    Ok(posts)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{build_pin_title, extract_s3_xml_message, select_default_board_id};

    #[test]
    fn build_pin_title_uses_explicit_or_first_line_and_truncates() {
        assert_eq!(
            build_pin_title(Some("Summer Lookbook"), "body"),
            "Summer Lookbook"
        );
        assert_eq!(
            build_pin_title(Some("Untitled Post"), "\nFirst line\nSecond line"),
            "First line"
        );
        let long = "z".repeat(120);
        let clipped = build_pin_title(Some(&long), "");
        assert_eq!(clipped.chars().count(), 100);
        assert!(clipped.ends_with("..."));
    }

    #[test]
    fn select_default_board_id_prefers_public_board() {
        let boards = vec![
            json!({ "id": "b1", "privacy": "SECRET" }),
            json!({ "id": "b2", "privacy": "PUBLIC" }),
        ];
        assert_eq!(select_default_board_id(&boards), Some("b2".to_string()));

        let only_secret = vec![json!({ "id": "b1", "privacy": "SECRET" })];
        assert_eq!(
            select_default_board_id(&only_secret),
            Some("b1".to_string())
        );
        assert_eq!(select_default_board_id(&[]), None);
    }

    #[test]
    fn extract_s3_xml_message_parses_error_xml() {
        let xml = "<Error><Code>EntityTooLarge</Code><Message>Proposed upload exceeds limit</Message></Error>";
        assert_eq!(
            extract_s3_xml_message(xml),
            Some("Proposed upload exceeds limit".to_string())
        );
        assert_eq!(extract_s3_xml_message("<Error/>"), None);
    }
}
