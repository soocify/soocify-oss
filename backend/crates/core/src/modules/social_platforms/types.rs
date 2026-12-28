use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

use crate::error::{AppError, AppResult};

/// Full credential + metadata snapshot for a connected social account.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct AccountCredentials {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub platform: String,
    pub account_id: String,
    pub account_name: String,
    pub access_token: Option<String>,
    pub refresh_token: Option<String>,
    pub token_expires_at: Option<DateTime<Utc>>,
    pub metadata: Option<Value>,
    pub is_active: bool,
    pub needs_reconnect: bool,
}

impl AccountCredentials {
    pub fn require_access_token(&self) -> AppResult<&str> {
        self.access_token
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                AppError::bad_request(format!(
                    "Missing access token for {} account {}",
                    self.platform, self.account_name
                ))
            })
    }

    pub fn meta_str(&self, key: &str) -> Option<&str> {
        self.metadata
            .as_ref()
            .and_then(|v| v.get(key))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
    }
}

/// Content payload passed to a social platform adapter for publishing.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishPayload {
    pub post_id: Uuid,
    pub content: String,
    pub title: Option<String>,
    pub content_type: String,
    pub media_urls: Vec<String>,
    pub hashtags: Vec<String>,
    pub mentions: Vec<String>,
    pub link_url: Option<String>,
    pub first_comment: Option<String>,
    pub metadata: Option<Value>,
}

/// Successful publish outcome returned by a social platform adapter.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishOutcome {
    pub external_post_id: String,
    pub published_url: Option<String>,
    pub platform_response: Value,
}

/// Outcome of refreshing an OAuth access token with a social network.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenRefreshOutcome {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub expires_at: Option<DateTime<Utc>>,
    pub metadata_patch: Option<Value>,
}

/// Normalized account-level metrics fetched from a social platform.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformAccountMetrics {
    pub follower_count: i32,
    pub following_count: i32,
    pub posts_count: i32,
    pub impressions: i64,
    pub reach: i64,
    pub engagement_rate: f64,
    pub raw: Value,
}

/// Normalized remote post fetched from a social platform timeline/feed.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalPostItem {
    pub external_id: String,
    pub content: String,
    pub published_at: Option<DateTime<Utc>>,
    pub permalink: Option<String>,
    pub media_urls: Vec<String>,
    pub likes: i64,
    pub comments: i64,
    pub shares: i64,
    pub views: i64,
}

/// Shared HTTP client builder with sane connect/request timeouts for external platform APIs.
pub fn platform_http_client() -> AppResult<reqwest::Client> {
    reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(15))
        .timeout(std::time::Duration::from_secs(90))
        .user_agent("Soocify-OSS/1.0")
        .build()
        .map_err(|e| AppError::Internal(anyhow::anyhow!("Failed to build HTTP client: {e}")))
}

/// Validates an external URL against basic SSRF vectors (requires https/http, no credentials,
/// no localhost/loopback/link-local/RFC1918 private IPs).
pub fn validate_public_url(raw: &str, require_https: bool) -> AppResult<String> {
    let trimmed = raw.trim();
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|_| AppError::bad_request(format!("Invalid URL: {trimmed}")))?;

    match parsed.scheme() {
        "https" => {}
        "http" if !require_https => {}
        _ => {
            return Err(AppError::bad_request(if require_https {
                "URL must start with https://"
            } else {
                "URL must start with http:// or https://"
            }));
        }
    }

    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(AppError::bad_request("URL cannot contain credentials."));
    }

    let host = parsed
        .host_str()
        .ok_or_else(|| AppError::bad_request("URL must include a host."))?
        .to_ascii_lowercase();

    if host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".internal")
    {
        return Err(AppError::bad_request(
            "Private or loopback hosts are not allowed.",
        ));
    }

    let bare_host = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = bare_host.parse::<std::net::IpAddr>() {
        let is_private = match ip {
            std::net::IpAddr::V4(v4) => {
                v4.is_loopback()
                    || v4.is_private()
                    || v4.is_link_local()
                    || v4.is_broadcast()
                    || v4.is_unspecified()
                    || (v4.octets()[0] == 100 && (v4.octets()[1] & 0b1100_0000) == 64)
            }
            std::net::IpAddr::V6(v6) => {
                v6.is_loopback()
                    || v6.is_unspecified()
                    || (v6.segments()[0] & 0xfe00) == 0xfc00
                    || (v6.segments()[0] & 0xffc0) == 0xfe80
            }
        };
        if is_private {
            return Err(AppError::bad_request(
                "Private or loopback IP addresses are not allowed.",
            ));
        }
    }

    Ok(parsed.to_string())
}

/// Composes post caption text with normalized hashtags (deduplicated, `#`-prefixed) and optional
/// max character limit truncation.
pub fn compose_caption(content: &str, hashtags: &[String], max_chars: Option<usize>) -> String {
    let base = content.trim();
    let lower_base = base.to_ascii_lowercase();
    let mut tags: Vec<String> = Vec::new();
    for raw in hashtags {
        let cleaned = raw.trim().trim_start_matches('#');
        if cleaned.is_empty() {
            continue;
        }
        let tag = format!("#{cleaned}");
        if !lower_base.contains(&tag.to_ascii_lowercase())
            && !tags.iter().any(|t| t.eq_ignore_ascii_case(&tag))
        {
            tags.push(tag);
        }
    }

    let mut combined = if tags.is_empty() {
        base.to_string()
    } else if base.is_empty() {
        tags.join(" ")
    } else {
        format!("{base}\n\n{}", tags.join(" "))
    };

    if let Some(limit) = max_chars {
        if combined.chars().count() > limit {
            combined = combined.chars().take(limit).collect();
        }
    }
    combined
}

/// Downloads media bytes from either a local `/api/v1/media/files/...` path or a validated public URL.
pub async fn download_media_bytes(
    client: &reqwest::Client,
    media_url: &str,
) -> AppResult<(Vec<u8>, String, String)> {
    // Support local uploads served via `/media/files/{subdir}/{filename}` directly from disk
    if let Some(idx) = media_url.find("/media/files/") {
        let rest = &media_url[idx + "/media/files/".len()..];
        let mut parts = rest.splitn(2, '/');
        if let (Some(subdir), Some(filename)) = (parts.next(), parts.next()) {
            let filename_clean = filename.split('?').next().unwrap_or(filename);
            if !subdir.contains("..")
                && !filename_clean.contains("..")
                && !filename_clean.contains('/')
            {
                let root = std::env::var("LOCAL_UPLOADS_DIR")
                    .map(std::path::PathBuf::from)
                    .unwrap_or_else(|_| std::path::PathBuf::from("uploads"));
                let path = root.join(subdir).join(filename_clean);
                if let Ok(bytes) = tokio::fs::read(&path).await {
                    let mime = guess_mime_from_name(filename_clean).to_string();
                    return Ok((bytes, mime, filename_clean.to_string()));
                }
            }
        }
    }

    let safe_url = validate_public_url(media_url, false)?;
    let resp =
        client.get(&safe_url).send().await.map_err(|e| {
            AppError::bad_request(format!("Failed to download media {media_url}: {e}"))
        })?;

    if !resp.status().is_success() {
        return Err(AppError::bad_request(format!(
            "Media URL returned HTTP {}: {media_url}",
            resp.status()
        )));
    }

    let filename = safe_url
        .rsplit('/')
        .next()
        .and_then(|s| s.split('?').next())
        .filter(|s| !s.is_empty())
        .unwrap_or("upload.bin")
        .to_string();

    let mime = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(';').next())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| guess_mime_from_name(&filename).to_string());

    let bytes = resp
        .bytes()
        .await
        .map_err(|e| AppError::bad_request(format!("Failed to read media body: {e}")))?
        .to_vec();

    Ok((bytes, mime, filename))
}

pub fn guess_mime_from_name(name: &str) -> &'static str {
    let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "mp4" | "m4v" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
}

pub fn is_video_url(url: &str) -> bool {
    let clean = url.split('?').next().unwrap_or(url).to_ascii_lowercase();
    clean.ends_with(".mp4")
        || clean.ends_with(".mov")
        || clean.ends_with(".webm")
        || clean.ends_with(".m4v")
        || clean.contains("/videos/")
}
