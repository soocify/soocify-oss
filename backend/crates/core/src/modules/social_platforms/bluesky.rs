use chrono::{DateTime, Duration, Utc};
use serde_json::{json, Value};

use super::types::{
    compose_caption, download_media_bytes, is_video_url, validate_public_url, AccountCredentials,
    ExternalPostItem, PlatformAccountMetrics, PublishOutcome, PublishPayload, TokenRefreshOutcome,
};
use crate::error::{AppError, AppResult};

const DEFAULT_PDS: &str = "https://bsky.social";
const DEFAULT_PUBLIC_API: &str = "https://public.api.bsky.app";
const MAX_POST_CHARS: usize = 300;
const MAX_MEDIA_ITEMS: usize = 4;

/// Resolves and SSRF-validates the Bluesky PDS origin for an account.
pub fn resolve_pds_url(account: &AccountCredentials) -> AppResult<String> {
    let env_pds = std::env::var("BLUESKY_SERVICE_URL").ok();
    let raw = account
        .meta_str("pdsUrl")
        .or_else(|| account.meta_str("serviceUrl"))
        .or_else(|| env_pds.as_deref().map(str::trim).filter(|s| !s.is_empty()))
        .unwrap_or(DEFAULT_PDS);

    let validated = validate_public_url(raw, true)?;
    let parsed = reqwest::Url::parse(&validated)
        .map_err(|_| AppError::bad_request("Invalid Bluesky PDS URL"))?;
    let host = parsed
        .host_str()
        .ok_or_else(|| AppError::bad_request("Bluesky PDS URL must include a host"))?;
    match parsed.port() {
        Some(port) => Ok(format!("https://{host}:{port}")),
        None => Ok(format!("https://{host}")),
    }
}

fn public_api_url() -> String {
    std::env::var("BLUESKY_PUBLIC_API_URL")
        .ok()
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_PUBLIC_API.to_string())
}

/// Parses an AT-URI (`at://{repo}/{collection}/{rkey}`) into `(repo, collection, rkey)`.
pub fn parse_at_uri(uri: &str) -> Option<(String, String, String)> {
    let rest = uri.trim().strip_prefix("at://")?;
    let mut parts = rest.split('/');
    let repo = parts.next()?.trim();
    let collection = parts.next()?.trim();
    let rkey = parts.next()?.trim();
    if repo.is_empty() || collection.is_empty() || rkey.is_empty() || parts.next().is_some() {
        return None;
    }
    Some((repo.to_string(), collection.to_string(), rkey.to_string()))
}

/// Detects rich-text facets (URLs, `#hashtags`, and `@handles`) using exact UTF-8 byte offsets
/// as required by the AT Protocol `app.bsky.richtext.facet` lexicon.
pub fn detect_facets(text: &str) -> Vec<Value> {
    let mut facets = Vec::new();
    let bytes = text.as_bytes();
    let len = bytes.len();
    let mut i = 0;

    while i < len {
        // 1. URLs: http:// or https://
        if text[i..].starts_with("https://") || text[i..].starts_with("http://") {
            let start = i;
            let mut end = i;
            for (rel_idx, ch) in text[i..].char_indices() {
                if ch.is_whitespace() {
                    break;
                }
                end = i + rel_idx + ch.len_utf8();
            }
            let raw_url = &text[start..end];
            let trimmed_url = raw_url.trim_end_matches(['.', ',', '!', '?', ';', ':', ')', ']']);
            let trimmed_end = start + trimmed_url.len();
            if trimmed_url.len() > "https://".len() {
                facets.push(json!({
                    "index": { "byteStart": start, "byteEnd": trimmed_end },
                    "features": [{
                        "$type": "app.bsky.richtext.facet#link",
                        "uri": trimmed_url
                    }]
                }));
            }
            i = end;
            continue;
        }

        let prev_char = if i == 0 {
            None
        } else {
            text[..i].chars().next_back()
        };
        let boundary_before = prev_char.is_none_or(|c| !c.is_alphanumeric() && c != '_');

        // 2. Hashtags: #tag
        if bytes[i] == b'#' && boundary_before {
            let start = i;
            let mut end = i + 1;
            for (rel_idx, ch) in text[i + 1..].char_indices() {
                if ch.is_alphanumeric() || ch == '_' {
                    end = i + 1 + rel_idx + ch.len_utf8();
                } else {
                    break;
                }
            }
            let tag = &text[start + 1..end];
            if !tag.is_empty() && tag.chars().any(|c| !c.is_ascii_digit()) {
                facets.push(json!({
                    "index": { "byteStart": start, "byteEnd": end },
                    "features": [{
                        "$type": "app.bsky.richtext.facet#tag",
                        "tag": tag
                    }]
                }));
                i = end;
                continue;
            }
        }

        // 3. Mentions: @handle.domain
        if bytes[i] == b'@' && boundary_before {
            let start = i;
            let mut end = i + 1;
            for (rel_idx, ch) in text[i + 1..].char_indices() {
                if ch.is_ascii_alphanumeric() || ch == '.' || ch == '-' {
                    end = i + 1 + rel_idx + ch.len_utf8();
                } else {
                    break;
                }
            }
            let raw_handle = text[start + 1..end].trim_end_matches('.');
            let handle_end = start + 1 + raw_handle.len();
            if is_valid_bluesky_handle(raw_handle) {
                facets.push(json!({
                    "index": { "byteStart": start, "byteEnd": handle_end },
                    "features": [{
                        "$type": "app.bsky.richtext.facet#mention",
                        "did": raw_handle
                    }]
                }));
                i = handle_end;
                continue;
            }
        }

        // Advance by one UTF-8 character.
        if let Some(ch) = text[i..].chars().next() {
            i += ch.len_utf8();
        } else {
            break;
        }
    }

    facets
}

fn is_valid_bluesky_handle(handle: &str) -> bool {
    if !handle.contains('.') || handle.len() > 253 {
        return false;
    }
    handle.split('.').all(|label| {
        !label.is_empty()
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
    })
}

async fn resolve_mention_facets(
    client: &reqwest::Client,
    pds: &str,
    facets: Vec<Value>,
) -> Vec<Value> {
    let mut resolved = Vec::with_capacity(facets.len());
    for mut facet in facets {
        let mention_handle = facet
            .get("features")
            .and_then(Value::as_array)
            .and_then(|arr| arr.first())
            .filter(|f| {
                f.get("$type").and_then(Value::as_str) == Some("app.bsky.richtext.facet#mention")
            })
            .and_then(|f| f.get("did").and_then(Value::as_str))
            .map(str::to_string);

        let Some(handle) = mention_handle else {
            resolved.push(facet);
            continue;
        };

        if handle.starts_with("did:") {
            resolved.push(facet);
            continue;
        }

        if let Some(did) = resolve_handle_to_did(client, pds, &handle).await {
            if let Some(feat) = facet
                .get_mut("features")
                .and_then(Value::as_array_mut)
                .and_then(|arr| arr.first_mut())
                .and_then(Value::as_object_mut)
            {
                feat.insert("did".to_string(), json!(did));
            }
            resolved.push(facet);
        }
    }
    resolved
}

async fn resolve_handle_to_did(
    client: &reqwest::Client,
    pds: &str,
    handle: &str,
) -> Option<String> {
    for base in [pds, &public_api_url()] {
        let resp = client
            .get(format!("{base}/xrpc/com.atproto.identity.resolveHandle"))
            .query(&[("handle", handle)])
            .send()
            .await;
        if let Ok(r) = resp {
            if r.status().is_success() {
                if let Ok(json) = r.json::<Value>().await {
                    if let Some(did) = json.get("did").and_then(Value::as_str) {
                        return Some(did.to_string());
                    }
                }
            }
        }
    }
    None
}

fn extract_error_message(body: &str, status: reqwest::StatusCode) -> String {
    if let Ok(json) = serde_json::from_str::<Value>(body) {
        let err = json.get("error").and_then(Value::as_str);
        let msg = json.get("message").and_then(Value::as_str);
        match (err, msg) {
            (Some(e), Some(m)) => return format!("Bluesky API error ({status}): {e} - {m}"),
            (None, Some(m)) => return format!("Bluesky API error ({status}): {m}"),
            (Some(e), None) => return format!("Bluesky API error ({status}): {e}"),
            (None, None) => {}
        }
    }
    let trimmed = body.trim();
    if trimmed.is_empty() {
        format!("Bluesky API error (HTTP {status})")
    } else {
        let preview: String = trimmed.chars().take(240).collect();
        format!("Bluesky API error ({status}): {preview}")
    }
}

async fn upload_blob(
    client: &reqwest::Client,
    pds: &str,
    access_token: &str,
    bytes: Vec<u8>,
    mime: &str,
) -> AppResult<Value> {
    let resp = client
        .post(format!("{pds}/xrpc/com.atproto.repo.uploadBlob"))
        .bearer_auth(access_token)
        .header(reqwest::header::CONTENT_TYPE, mime)
        .body(bytes)
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Bluesky uploadBlob request failed: {e}")))?;

    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| AppError::bad_request(format!("Failed to read Bluesky blob response: {e}")))?;

    if !status.is_success() {
        return Err(AppError::bad_request(extract_error_message(&text, status)));
    }

    let parsed: Value = serde_json::from_str(&text)
        .map_err(|e| AppError::bad_request(format!("Invalid Bluesky uploadBlob JSON: {e}")))?;

    parsed
        .get("blob")
        .cloned()
        .ok_or_else(|| AppError::bad_request("Bluesky uploadBlob did not return a blob reference"))
}

/// Publishes a post record (`app.bsky.feed.post`) to the account's Bluesky PDS, with optional
/// media blobs and optional `first_comment` reply.
pub async fn publish(
    client: &reqwest::Client,
    account: &AccountCredentials,
    payload: &PublishPayload,
) -> AppResult<PublishOutcome> {
    let token = account.require_access_token()?;
    let pds = resolve_pds_url(account)?;

    let text = compose_caption(&payload.content, &payload.hashtags, Some(MAX_POST_CHARS));
    let facets = resolve_mention_facets(client, &pds, detect_facets(&text)).await;

    let mut record = json!({
        "$type": "app.bsky.feed.post",
        "text": text,
        "createdAt": Utc::now().to_rfc3339(),
    });

    if !facets.is_empty() {
        if let Some(obj) = record.as_object_mut() {
            obj.insert("facets".to_string(), Value::Array(facets));
        }
    }

    if !payload.media_urls.is_empty() {
        let alt_text = payload.title.as_deref().unwrap_or("").trim();
        let urls: Vec<&String> = payload.media_urls.iter().take(MAX_MEDIA_ITEMS).collect();

        let mut uploaded_images = Vec::new();
        let mut uploaded_video: Option<Value> = None;

        for (idx, media_url) in urls.iter().enumerate() {
            let (bytes, mime, _) = download_media_bytes(client, media_url).await?;
            let is_vid = is_video_url(media_url) || mime.starts_with("video/");
            let blob = upload_blob(client, &pds, token, bytes, &mime).await?;
            if idx == 0 && is_vid {
                uploaded_video = Some(blob);
                break;
            }
            uploaded_images.push(json!({
                "alt": alt_text,
                "image": blob,
            }));
        }

        if let Some(obj) = record.as_object_mut() {
            if let Some(video_blob) = uploaded_video {
                let mut embed = json!({
                    "$type": "app.bsky.embed.video",
                    "video": video_blob,
                });
                if !alt_text.is_empty() {
                    if let Some(eobj) = embed.as_object_mut() {
                        let clipped: String = alt_text.chars().take(1000).collect();
                        eobj.insert("alt".to_string(), json!(clipped));
                    }
                }
                obj.insert("embed".to_string(), embed);
            } else if !uploaded_images.is_empty() {
                obj.insert(
                    "embed".to_string(),
                    json!({
                        "$type": "app.bsky.embed.images",
                        "images": uploaded_images,
                    }),
                );
            }
        }
    }

    let resp = client
        .post(format!("{pds}/xrpc/com.atproto.repo.createRecord"))
        .bearer_auth(token)
        .json(&json!({
            "repo": account.account_id,
            "collection": "app.bsky.feed.post",
            "record": record,
        }))
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Bluesky createRecord failed: {e}")))?;

    let status = resp.status();
    let resp_text = resp
        .text()
        .await
        .map_err(|e| AppError::bad_request(format!("Failed to read Bluesky response: {e}")))?;

    if !status.is_success() {
        return Err(AppError::bad_request(extract_error_message(
            &resp_text, status,
        )));
    }

    let platform_response: Value = serde_json::from_str(&resp_text)
        .map_err(|e| AppError::bad_request(format!("Invalid Bluesky createRecord JSON: {e}")))?;

    let uri = platform_response
        .get("uri")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("Bluesky createRecord did not return a post URI"))?
        .to_string();

    let cid = platform_response
        .get("cid")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    let handle = account
        .meta_str("handle")
        .unwrap_or(&account.account_name)
        .trim_start_matches('@');

    let published_url = parse_at_uri(&uri)
        .map(|(_, _, rkey)| format!("https://bsky.app/profile/{handle}/post/{rkey}"));

    if let Some(comment) = payload
        .first_comment
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if !cid.is_empty() {
            let reply_text = compose_caption(comment, &[], Some(MAX_POST_CHARS));
            let reply_facets =
                resolve_mention_facets(client, &pds, detect_facets(&reply_text)).await;
            let mut reply_record = json!({
                "$type": "app.bsky.feed.post",
                "text": reply_text,
                "createdAt": Utc::now().to_rfc3339(),
                "reply": {
                    "root": { "uri": uri, "cid": cid },
                    "parent": { "uri": uri, "cid": cid },
                }
            });
            if !reply_facets.is_empty() {
                if let Some(obj) = reply_record.as_object_mut() {
                    obj.insert("facets".to_string(), Value::Array(reply_facets));
                }
            }

            let reply_res = client
                .post(format!("{pds}/xrpc/com.atproto.repo.createRecord"))
                .bearer_auth(token)
                .json(&json!({
                    "repo": account.account_id,
                    "collection": "app.bsky.feed.post",
                    "record": reply_record,
                }))
                .send()
                .await;

            if let Err(err) = reply_res {
                tracing::warn!(
                    account_id = %account.id,
                    uri = %uri,
                    error = %err,
                    "Bluesky first comment reply failed"
                );
            }
        }
    }

    Ok(PublishOutcome {
        external_post_id: uri,
        published_url,
        platform_response,
    })
}

/// Deletes a Bluesky post record (`com.atproto.repo.deleteRecord`).
pub async fn delete_post(
    client: &reqwest::Client,
    account: &AccountCredentials,
    external_post_id: &str,
) -> AppResult<()> {
    let token = account.require_access_token()?;
    let pds = resolve_pds_url(account)?;

    let (repo, collection, rkey) = match parse_at_uri(external_post_id) {
        Some(parts) => parts,
        None => (
            account.account_id.clone(),
            "app.bsky.feed.post".to_string(),
            external_post_id.trim().to_string(),
        ),
    };

    if rkey.is_empty() {
        return Err(AppError::bad_request("Invalid Bluesky post identifier"));
    }

    let resp = client
        .post(format!("{pds}/xrpc/com.atproto.repo.deleteRecord"))
        .bearer_auth(token)
        .json(&json!({
            "repo": repo,
            "collection": collection,
            "rkey": rkey,
        }))
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Bluesky deleteRecord failed: {e}")))?;

    let status = resp.status();
    if !status.is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(AppError::bad_request(extract_error_message(&body, status)));
    }

    Ok(())
}

/// Refreshes a Bluesky ATProto session via `com.atproto.server.refreshSession`
/// (with optional fallback to `createSession` when an app password is stored in metadata).
pub async fn refresh_token(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<TokenRefreshOutcome> {
    let pds = resolve_pds_url(account)?;

    if let Some(refresh_jwt) = account
        .refresh_token
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let resp = client
            .post(format!("{pds}/xrpc/com.atproto.server.refreshSession"))
            .bearer_auth(refresh_jwt)
            .send()
            .await;

        if let Ok(r) = resp {
            if r.status().is_success() {
                let data: Value = r.json().await.map_err(|e| {
                    AppError::bad_request(format!("Invalid Bluesky refreshSession JSON: {e}"))
                })?;
                if let Some(access_jwt) = data.get("accessJwt").and_then(Value::as_str) {
                    return Ok(TokenRefreshOutcome {
                        access_token: access_jwt.to_string(),
                        refresh_token: data
                            .get("refreshJwt")
                            .and_then(Value::as_str)
                            .map(str::to_string),
                        expires_at: Some(Utc::now() + Duration::hours(2)),
                        metadata_patch: None,
                    });
                }
            }
        }
    }

    let app_password = account.meta_str("appPassword").ok_or_else(|| {
        AppError::unauthorized(
            "Bluesky session expired and could not be refreshed. Reconnect your Bluesky account.",
        )
    })?;
    let identifier = account.meta_str("handle").unwrap_or(&account.account_name);

    let resp = client
        .post(format!("{pds}/xrpc/com.atproto.server.createSession"))
        .json(&json!({
            "identifier": identifier,
            "password": app_password,
        }))
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Bluesky createSession failed: {e}")))?;

    let status = resp.status();
    let body = resp
        .text()
        .await
        .map_err(|e| AppError::bad_request(format!("Failed to read Bluesky session: {e}")))?;

    if !status.is_success() {
        return Err(AppError::unauthorized(extract_error_message(&body, status)));
    }

    let data: Value = serde_json::from_str(&body)
        .map_err(|e| AppError::bad_request(format!("Invalid Bluesky session JSON: {e}")))?;

    let access_jwt = data
        .get("accessJwt")
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::unauthorized("Bluesky createSession did not return accessJwt"))?
        .to_string();

    Ok(TokenRefreshOutcome {
        access_token: access_jwt,
        refresh_token: data
            .get("refreshJwt")
            .and_then(Value::as_str)
            .map(str::to_string),
        expires_at: Some(Utc::now() + Duration::hours(2)),
        metadata_patch: None,
    })
}

/// Validates the stored Bluesky access JWT via `com.atproto.server.getSession`.
pub async fn validate_token(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<bool> {
    let Ok(token) = account.require_access_token() else {
        return Ok(false);
    };
    let pds = resolve_pds_url(account)?;

    let resp = client
        .get(format!("{pds}/xrpc/com.atproto.server.getSession"))
        .bearer_auth(token)
        .send()
        .await;

    match resp {
        Ok(r) => Ok(r.status().is_success()),
        Err(_) => Ok(false),
    }
}

/// Fetches account metrics from the PDS with fallback to `https://public.api.bsky.app`.
pub async fn fetch_metrics(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<PlatformAccountMetrics> {
    let pds = resolve_pds_url(account)?;
    let token = account
        .access_token
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let mut raw_opt: Option<Value> = None;

    if let Some(tok) = token {
        let resp = client
            .get(format!("{pds}/xrpc/app.bsky.actor.getProfile"))
            .bearer_auth(tok)
            .query(&[("actor", account.account_id.as_str())])
            .send()
            .await;

        if let Ok(r) = resp {
            let status = r.status();
            let text = r.text().await.unwrap_or_default();
            if status.is_success() {
                if let Ok(parsed) = serde_json::from_str::<Value>(&text) {
                    raw_opt = Some(parsed);
                }
            } else if status != reqwest::StatusCode::NOT_FOUND
                && status != reqwest::StatusCode::NOT_IMPLEMENTED
                && !text.contains("XRPCNotSupported")
            {
                return Err(AppError::bad_request(extract_error_message(&text, status)));
            }
        }
    }

    let raw = match raw_opt {
        Some(v) => v,
        None => {
            let public_base = public_api_url();
            let resp = client
                .get(format!("{public_base}/xrpc/app.bsky.actor.getProfile"))
                .query(&[("actor", account.account_id.as_str())])
                .send()
                .await
                .map_err(|e| {
                    AppError::bad_request(format!("Bluesky public profile failed: {e}"))
                })?;

            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            if !status.is_success() {
                return Err(AppError::bad_request(extract_error_message(&text, status)));
            }
            serde_json::from_str(&text)
                .map_err(|e| AppError::bad_request(format!("Invalid Bluesky profile JSON: {e}")))?
        }
    };

    let follower_count = raw
        .get("followersCount")
        .and_then(Value::as_i64)
        .and_then(|v| i32::try_from(v).ok())
        .unwrap_or(0);
    let following_count = raw
        .get("followsCount")
        .and_then(Value::as_i64)
        .and_then(|v| i32::try_from(v).ok())
        .unwrap_or(0);
    let posts_count = raw
        .get("postsCount")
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

/// Fetches recent posts from the Bluesky PDS with fallback to `https://public.api.bsky.app`.
pub async fn fetch_posts(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<Vec<ExternalPostItem>> {
    let pds = resolve_pds_url(account)?;
    let token = account
        .access_token
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let query = [
        ("actor", account.account_id.as_str()),
        ("limit", "50"),
        ("filter", "posts_no_replies"),
    ];

    let mut feed_json: Option<Value> = None;

    if let Some(tok) = token {
        let resp = client
            .get(format!("{pds}/xrpc/app.bsky.feed.getAuthorFeed"))
            .bearer_auth(tok)
            .query(&query)
            .send()
            .await;

        if let Ok(r) = resp {
            let status = r.status();
            let text = r.text().await.unwrap_or_default();
            if status.is_success() {
                if let Ok(parsed) = serde_json::from_str::<Value>(&text) {
                    feed_json = Some(parsed);
                }
            } else if status != reqwest::StatusCode::NOT_FOUND
                && status != reqwest::StatusCode::NOT_IMPLEMENTED
                && !text.contains("XRPCNotSupported")
            {
                return Err(AppError::bad_request(extract_error_message(&text, status)));
            }
        }
    }

    let data = match feed_json {
        Some(v) => v,
        None => {
            let public_base = public_api_url();
            let resp = client
                .get(format!("{public_base}/xrpc/app.bsky.feed.getAuthorFeed"))
                .query(&query)
                .send()
                .await
                .map_err(|e| AppError::bad_request(format!("Bluesky public feed failed: {e}")))?;

            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            if !status.is_success() {
                return Err(AppError::bad_request(extract_error_message(&text, status)));
            }
            serde_json::from_str(&text)
                .map_err(|e| AppError::bad_request(format!("Invalid Bluesky feed JSON: {e}")))?
        }
    };

    let handle = account
        .meta_str("handle")
        .unwrap_or(&account.account_name)
        .trim_start_matches('@');

    let mut items = Vec::new();
    if let Some(feed) = data.get("feed").and_then(Value::as_array) {
        for entry in feed {
            let Some(post) = entry.get("post") else {
                continue;
            };
            let Some(uri) = post.get("uri").and_then(Value::as_str).map(str::to_string) else {
                continue;
            };
            let record = post.get("record");
            let content = record
                .and_then(|r| r.get("text"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let published_at = record
                .and_then(|r| r.get("createdAt"))
                .and_then(Value::as_str)
                .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                .map(|dt| dt.with_timezone(&Utc));

            let author_handle = post
                .get("author")
                .and_then(|a| a.get("handle"))
                .and_then(Value::as_str)
                .unwrap_or(handle);

            let permalink = parse_at_uri(&uri).map(|(_, _, rkey)| {
                format!("https://bsky.app/profile/{author_handle}/post/{rkey}")
            });

            let mut media_urls = Vec::new();
            if let Some(embed) = post.get("embed") {
                extract_embed_media_urls(embed, &mut media_urls);
            }

            let likes = post.get("likeCount").and_then(Value::as_i64).unwrap_or(0);
            let comments = post.get("replyCount").and_then(Value::as_i64).unwrap_or(0);
            let reposts = post.get("repostCount").and_then(Value::as_i64).unwrap_or(0);
            let quotes = post.get("quoteCount").and_then(Value::as_i64).unwrap_or(0);

            items.push(ExternalPostItem {
                external_id: uri,
                content,
                published_at,
                permalink,
                media_urls,
                likes,
                comments,
                shares: reposts + quotes,
                views: 0,
            });
        }
    }

    Ok(items)
}

fn extract_embed_media_urls(embed: &Value, out: &mut Vec<String>) {
    if let Some(images) = embed.get("images").and_then(Value::as_array) {
        for img in images {
            if let Some(url) = img.get("fullsize").and_then(Value::as_str) {
                if !url.is_empty() {
                    out.push(url.to_string());
                }
            }
        }
    }
    if let Some(thumb) = embed.get("thumbnail").and_then(Value::as_str) {
        if !thumb.is_empty() {
            out.push(thumb.to_string());
        }
    }
    if let Some(media) = embed.get("media") {
        extract_embed_media_urls(media, out);
    }
}

#[cfg(test)]
mod tests {
    use super::{detect_facets, parse_at_uri};

    #[test]
    fn detect_facets_handles_ascii_links_tags_and_mentions() {
        let text = "Check https://example.com/a#b with @alice.bsky.social and #rust!";
        let facets = detect_facets(text);
        assert_eq!(facets.len(), 3);

        // Link
        assert_eq!(
            facets[0]["features"][0]["$type"],
            "app.bsky.richtext.facet#link"
        );
        assert_eq!(facets[0]["features"][0]["uri"], "https://example.com/a#b");
        let l_start = facets[0]["index"]["byteStart"].as_u64().unwrap() as usize;
        let l_end = facets[0]["index"]["byteEnd"].as_u64().unwrap() as usize;
        assert_eq!(&text[l_start..l_end], "https://example.com/a#b");

        // Mention
        assert_eq!(
            facets[1]["features"][0]["$type"],
            "app.bsky.richtext.facet#mention"
        );
        assert_eq!(facets[1]["features"][0]["did"], "alice.bsky.social");
        let m_start = facets[1]["index"]["byteStart"].as_u64().unwrap() as usize;
        let m_end = facets[1]["index"]["byteEnd"].as_u64().unwrap() as usize;
        assert_eq!(&text[m_start..m_end], "@alice.bsky.social");

        // Hashtag
        assert_eq!(
            facets[2]["features"][0]["$type"],
            "app.bsky.richtext.facet#tag"
        );
        assert_eq!(facets[2]["features"][0]["tag"], "rust");
        let t_start = facets[2]["index"]["byteStart"].as_u64().unwrap() as usize;
        let t_end = facets[2]["index"]["byteEnd"].as_u64().unwrap() as usize;
        assert_eq!(&text[t_start..t_end], "#rust");
    }

    #[test]
    fn detect_facets_computes_utf8_byte_offsets_after_emojis() {
        // "Hi " = 3 bytes, "🚀" = 4 bytes, " " = 1 byte => "#rust" starts at byte 8
        let text = "Hi 🚀 #rust @bob.bsky.social https://bsky.app";
        let facets = detect_facets(text);
        assert_eq!(facets.len(), 3);

        assert_eq!(facets[0]["index"]["byteStart"], 8);
        assert_eq!(facets[0]["index"]["byteEnd"], 13);
        assert_eq!(facets[0]["features"][0]["tag"], "rust");

        let m_start = facets[1]["index"]["byteStart"].as_u64().unwrap() as usize;
        let m_end = facets[1]["index"]["byteEnd"].as_u64().unwrap() as usize;
        assert_eq!(&text[m_start..m_end], "@bob.bsky.social");

        let u_start = facets[2]["index"]["byteStart"].as_u64().unwrap() as usize;
        let u_end = facets[2]["index"]["byteEnd"].as_u64().unwrap() as usize;
        assert_eq!(&text[u_start..u_end], "https://bsky.app");
    }

    #[test]
    fn parse_at_uri_extracts_components() {
        let parsed = parse_at_uri("at://did:plc:abc123/app.bsky.feed.post/3kxyz");
        assert_eq!(
            parsed,
            Some((
                "did:plc:abc123".to_string(),
                "app.bsky.feed.post".to_string(),
                "3kxyz".to_string()
            ))
        );
        assert_eq!(parse_at_uri("https://bsky.app/profile/a/post/b"), None);
        assert_eq!(parse_at_uri("at://did:plc:abc123/onlytwo"), None);
        assert_eq!(parse_at_uri("at://did:plc:abc123/a/b/extra"), None);
    }
}
