use chrono::{DateTime, Duration, Utc};
use serde_json::{json, Value};

use super::types::{
    compose_caption, download_media_bytes, is_video_url, AccountCredentials, ExternalPostItem,
    PlatformAccountMetrics, PublishOutcome, PublishPayload, TokenRefreshOutcome,
};
use crate::error::{AppError, AppResult};

const LINKEDIN_REST_BASE: &str = "https://api.linkedin.com/rest";
const LINKEDIN_V2_BASE: &str = "https://api.linkedin.com/v2";
const LINKEDIN_OAUTH_TOKEN_URL: &str = "https://www.linkedin.com/oauth/v2/accessToken";
const LINKEDIN_VERSION: &str = "202501";
const RESTLI_PROTOCOL_VERSION: &str = "2.0.0";
const MAX_POST_CHARS: usize = 3000;
const MAX_MEDIA_ITEMS: usize = 9;

/// Escapes LinkedIn "little text" reserved characters:
/// `| { } @ [ ] ( ) < > # \ * _ ~`.
pub fn escape_little_text(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if matches!(
            ch,
            '|' | '{'
                | '}'
                | '@'
                | '['
                | ']'
                | '('
                | ')'
                | '<'
                | '>'
                | '#'
                | '\\'
                | '*'
                | '_'
                | '~'
        ) {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

/// Formats an account's LinkedIn author URN (`urn:li:person:...` or `urn:li:organization:...`).
pub fn format_author_urn(account: &AccountCredentials) -> String {
    let raw_id = account.account_id.trim();
    if raw_id.starts_with("urn:li:") {
        return raw_id.to_string();
    }
    if account
        .meta_str("accountType")
        .is_some_and(|t| t.eq_ignore_ascii_case("organization"))
    {
        format!("urn:li:organization:{raw_id}")
    } else {
        format!("urn:li:person:{raw_id}")
    }
}

fn rest_headers(req: reqwest::RequestBuilder, token: &str) -> reqwest::RequestBuilder {
    req.bearer_auth(token)
        .header("LinkedIn-Version", LINKEDIN_VERSION)
        .header("X-Restli-Protocol-Version", RESTLI_PROTOCOL_VERSION)
}

fn extract_error_message(body: &str, status: reqwest::StatusCode) -> String {
    if let Ok(json) = serde_json::from_str::<Value>(body) {
        if let Some(msg) = json.get("message").and_then(Value::as_str) {
            return format!("LinkedIn API error ({status}): {msg}");
        }
        if let Some(desc) = json.get("error_description").and_then(Value::as_str) {
            return format!("LinkedIn API error ({status}): {desc}");
        }
        if let Some(err) = json.get("error").and_then(Value::as_str) {
            return format!("LinkedIn API error ({status}): {err}");
        }
    }
    let trimmed = body.trim();
    if trimmed.is_empty() {
        format!("LinkedIn API error (HTTP {status})")
    } else {
        let preview: String = trimmed.chars().take(240).collect();
        format!("LinkedIn API error ({status}): {preview}")
    }
}

fn encode_form(pairs: &[(&str, &str)]) -> String {
    pairs
        .iter()
        .map(|(k, v)| format!("{}={}", urlencoding::encode(k), urlencoding::encode(v)))
        .collect::<Vec<_>>()
        .join("&")
}

async fn upload_image(
    client: &reqwest::Client,
    token: &str,
    owner_urn: &str,
    bytes: Vec<u8>,
    mime: &str,
) -> AppResult<String> {
    let init_resp = rest_headers(
        client.post(format!(
            "{LINKEDIN_REST_BASE}/images?action=initializeUpload"
        )),
        token,
    )
    .json(&json!({
        "initializeUploadRequest": {
            "owner": owner_urn
        }
    }))
    .send()
    .await
    .map_err(|e| AppError::bad_request(format!("LinkedIn image init failed: {e}")))?;

    let status = init_resp.status();
    let body = init_resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(AppError::bad_request(extract_error_message(&body, status)));
    }

    let parsed: Value = serde_json::from_str(&body)
        .map_err(|e| AppError::bad_request(format!("Invalid LinkedIn image init JSON: {e}")))?;

    let upload_url = parsed
        .pointer("/value/uploadUrl")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("LinkedIn image init did not return uploadUrl"))?;

    let image_urn = parsed
        .pointer("/value/image")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("LinkedIn image init did not return image URN"))?
        .to_string();

    let put_resp = client
        .put(upload_url)
        .bearer_auth(token)
        .header(reqwest::header::CONTENT_TYPE, mime)
        .body(bytes)
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("LinkedIn image upload PUT failed: {e}")))?;

    if !put_resp.status().is_success() {
        let put_status = put_resp.status();
        let put_body = put_resp.text().await.unwrap_or_default();
        return Err(AppError::bad_request(extract_error_message(
            &put_body, put_status,
        )));
    }

    Ok(image_urn)
}

async fn upload_video(
    client: &reqwest::Client,
    token: &str,
    owner_urn: &str,
    bytes: Vec<u8>,
) -> AppResult<String> {
    let init_resp = rest_headers(
        client.post(format!(
            "{LINKEDIN_REST_BASE}/videos?action=initializeUpload"
        )),
        token,
    )
    .json(&json!({
        "initializeUploadRequest": {
            "owner": owner_urn,
            "fileSizeBytes": bytes.len(),
            "uploadCaptions": false,
            "uploadThumbnail": false,
        }
    }))
    .send()
    .await
    .map_err(|e| AppError::bad_request(format!("LinkedIn video init failed: {e}")))?;

    let status = init_resp.status();
    let body = init_resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(AppError::bad_request(extract_error_message(&body, status)));
    }

    let parsed: Value = serde_json::from_str(&body)
        .map_err(|e| AppError::bad_request(format!("Invalid LinkedIn video init JSON: {e}")))?;

    let video_urn = parsed
        .pointer("/value/video")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("LinkedIn video init did not return video URN"))?
        .to_string();

    let upload_token = parsed
        .pointer("/value/uploadToken")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    let instructions = parsed
        .pointer("/value/uploadInstructions")
        .and_then(Value::as_array)
        .ok_or_else(|| {
            AppError::bad_request("LinkedIn video init did not return uploadInstructions")
        })?;

    let mut etags = Vec::with_capacity(instructions.len());
    for part in instructions {
        let upload_url = part
            .get("uploadUrl")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                AppError::bad_request("LinkedIn video upload instruction missing URL")
            })?;
        let first_byte = part
            .get("firstByte")
            .and_then(Value::as_u64)
            .and_then(|v| usize::try_from(v).ok())
            .unwrap_or(0);
        let last_byte = part
            .get("lastByte")
            .and_then(Value::as_u64)
            .and_then(|v| usize::try_from(v).ok())
            .unwrap_or_else(|| bytes.len().saturating_sub(1));

        let end = (last_byte + 1).min(bytes.len());
        if first_byte >= end {
            continue;
        }
        let slice = bytes[first_byte..end].to_vec();

        let put_resp = client
            .put(upload_url)
            .header(reqwest::header::CONTENT_TYPE, "application/octet-stream")
            .body(slice)
            .send()
            .await
            .map_err(|e| {
                AppError::bad_request(format!("LinkedIn video part upload failed: {e}"))
            })?;

        if !put_resp.status().is_success() {
            let put_status = put_resp.status();
            let put_body = put_resp.text().await.unwrap_or_default();
            return Err(AppError::bad_request(extract_error_message(
                &put_body, put_status,
            )));
        }

        if let Some(etag) = put_resp
            .headers()
            .get(reqwest::header::ETAG)
            .and_then(|v| v.to_str().ok())
        {
            etags.push(etag.trim_matches('"').to_string());
        }
    }

    let fin_resp = rest_headers(
        client.post(format!("{LINKEDIN_REST_BASE}/videos?action=finalizeUpload")),
        token,
    )
    .json(&json!({
        "finalizeUploadRequest": {
            "video": video_urn,
            "uploadToken": upload_token,
            "uploadedPartIds": etags,
        }
    }))
    .send()
    .await
    .map_err(|e| AppError::bad_request(format!("LinkedIn video finalize failed: {e}")))?;

    if !fin_resp.status().is_success() {
        let fin_status = fin_resp.status();
        let fin_body = fin_resp.text().await.unwrap_or_default();
        return Err(AppError::bad_request(extract_error_message(
            &fin_body, fin_status,
        )));
    }

    Ok(video_urn)
}

/// Publishes a LinkedIn post (`POST https://api.linkedin.com/rest/posts`), supporting
/// text, single image/video, multi-image carousels, article links, and optional `first_comment`.
pub async fn publish(
    client: &reqwest::Client,
    account: &AccountCredentials,
    payload: &PublishPayload,
) -> AppResult<PublishOutcome> {
    let token = account.require_access_token()?;
    let author_urn = format_author_urn(account);

    let raw_caption = compose_caption(&payload.content, &payload.hashtags, Some(MAX_POST_CHARS));
    let commentary = escape_little_text(&raw_caption);

    let mut post_body = json!({
        "author": author_urn,
        "commentary": commentary,
        "visibility": "PUBLIC",
        "distribution": {
            "feedDistribution": "MAIN_FEED",
            "targetEntities": [],
            "thirdPartyDistributionChannels": []
        },
        "lifecycleState": "PUBLISHED",
        "isReshareDisabledByAuthor": false
    });

    if !payload.media_urls.is_empty() {
        let mut uploaded_urns = Vec::new();
        for (idx, media_url) in payload.media_urls.iter().take(MAX_MEDIA_ITEMS).enumerate() {
            let (bytes, mime, _) = download_media_bytes(client, media_url).await?;
            let is_vid = is_video_url(media_url) || mime.starts_with("video/");
            if idx == 0 && is_vid {
                let video_urn = upload_video(client, token, &author_urn, bytes).await?;
                uploaded_urns.push(video_urn);
                break;
            }
            let image_urn = upload_image(client, token, &author_urn, bytes, &mime).await?;
            uploaded_urns.push(image_urn);
        }

        if let Some(obj) = post_body.as_object_mut() {
            if uploaded_urns.len() == 1 {
                let mut media_obj = json!({ "id": uploaded_urns[0] });
                if let Some(title) = payload
                    .title
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    if let Some(m) = media_obj.as_object_mut() {
                        m.insert("title".to_string(), json!(title));
                    }
                }
                obj.insert("content".to_string(), json!({ "media": media_obj }));
            } else if uploaded_urns.len() > 1 {
                let images: Vec<Value> = uploaded_urns
                    .iter()
                    .map(|urn| json!({ "id": urn }))
                    .collect();
                obj.insert(
                    "content".to_string(),
                    json!({ "multiImage": { "images": images } }),
                );
            }
        }
    } else if let Some(link) = payload
        .link_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if let Some(obj) = post_body.as_object_mut() {
            let mut article = json!({ "source": link });
            if let Some(title) = payload
                .title
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                if let Some(a) = article.as_object_mut() {
                    a.insert("title".to_string(), json!(title));
                }
            }
            obj.insert("content".to_string(), json!({ "article": article }));
        }
    }

    let resp = rest_headers(client.post(format!("{LINKEDIN_REST_BASE}/posts")), token)
        .json(&post_body)
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("LinkedIn publish request failed: {e}")))?;

    let status = resp.status();
    let header_id = resp
        .headers()
        .get("x-restli-id")
        .or_else(|| resp.headers().get("x-linkedin-id"))
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let resp_text = resp.text().await.unwrap_or_default();

    if !status.is_success() {
        return Err(AppError::bad_request(extract_error_message(
            &resp_text, status,
        )));
    }

    let platform_response: Value = if resp_text.trim().is_empty() {
        json!({ "id": header_id })
    } else {
        serde_json::from_str(&resp_text).unwrap_or_else(|_| json!({ "id": header_id }))
    };

    let post_urn = header_id
        .or_else(|| {
            platform_response
                .get("id")
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("LinkedIn did not return a post URN"))?;

    if let Some(comment) = payload
        .first_comment
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let encoded_urn = urlencoding::encode(&post_urn);
        let comment_res = rest_headers(
            client.post(format!(
                "{LINKEDIN_REST_BASE}/socialActions/{encoded_urn}/comments"
            )),
            token,
        )
        .json(&json!({
            "actor": author_urn,
            "object": post_urn,
            "message": { "text": comment }
        }))
        .send()
        .await;

        if let Err(err) = comment_res {
            tracing::warn!(
                account_id = %account.id,
                post_urn = %post_urn,
                error = %err,
                "LinkedIn first comment failed"
            );
        }
    }

    Ok(PublishOutcome {
        published_url: Some(format!("https://www.linkedin.com/feed/update/{post_urn}")),
        external_post_id: post_urn,
        platform_response,
    })
}

/// Edits a LinkedIn post's commentary via Rest.li `PARTIAL_UPDATE`.
pub async fn edit_post(
    client: &reqwest::Client,
    account: &AccountCredentials,
    external_post_id: &str,
    content: &str,
) -> AppResult<Value> {
    let token = account.require_access_token()?;
    let encoded_urn = urlencoding::encode(external_post_id);
    let commentary = escape_little_text(&compose_caption(content, &[], Some(MAX_POST_CHARS)));

    let resp = rest_headers(
        client.post(format!("{LINKEDIN_REST_BASE}/posts/{encoded_urn}")),
        token,
    )
    .header("X-RestLi-Method", "PARTIAL_UPDATE")
    .json(&json!({
        "patch": {
            "$set": {
                "commentary": commentary
            }
        }
    }))
    .send()
    .await
    .map_err(|e| AppError::bad_request(format!("LinkedIn edit request failed: {e}")))?;

    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(AppError::bad_request(extract_error_message(&body, status)));
    }

    if body.trim().is_empty() {
        Ok(json!({ "id": external_post_id, "updated": true }))
    } else {
        Ok(serde_json::from_str(&body).unwrap_or_else(|_| json!({ "id": external_post_id })))
    }
}

/// Deletes a LinkedIn post (`DELETE https://api.linkedin.com/rest/posts/{urn}`).
pub async fn delete_post(
    client: &reqwest::Client,
    account: &AccountCredentials,
    external_post_id: &str,
) -> AppResult<()> {
    let token = account.require_access_token()?;
    let encoded_urn = urlencoding::encode(external_post_id);

    let resp = rest_headers(
        client.delete(format!("{LINKEDIN_REST_BASE}/posts/{encoded_urn}")),
        token,
    )
    .send()
    .await
    .map_err(|e| AppError::bad_request(format!("LinkedIn delete request failed: {e}")))?;

    let status = resp.status();
    if !status.is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(AppError::bad_request(extract_error_message(&body, status)));
    }

    Ok(())
}

/// Refreshes a LinkedIn OAuth 2.0 access token via `https://www.linkedin.com/oauth/v2/accessToken`.
pub async fn refresh_token(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<TokenRefreshOutcome> {
    let refresh_tok = account
        .refresh_token
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::unauthorized("No refresh token available for LinkedIn account"))?;

    let community_id = std::env::var("LINKEDIN_COMMUNITY_CLIENT_ID").unwrap_or_default();
    let is_community = account.meta_str("linkedinApp") == Some("community")
        || (account.account_id.starts_with("urn:li:organization:")
            && !community_id.trim().is_empty());

    let client_id = if is_community && !community_id.trim().is_empty() {
        community_id
    } else {
        std::env::var("LINKEDIN_CLIENT_ID").unwrap_or_default()
    };

    let client_secret = if is_community {
        std::env::var("LINKEDIN_COMMUNITY_CLIENT_SECRET")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| std::env::var("LINKEDIN_CLIENT_SECRET").unwrap_or_default())
    } else {
        std::env::var("LINKEDIN_CLIENT_SECRET").unwrap_or_default()
    };

    let body = encode_form(&[
        ("grant_type", "refresh_token"),
        ("refresh_token", refresh_tok),
        ("client_id", client_id.trim()),
        ("client_secret", client_secret.trim()),
    ]);

    let resp = client
        .post(LINKEDIN_OAUTH_TOKEN_URL)
        .header(
            reqwest::header::CONTENT_TYPE,
            "application/x-www-form-urlencoded",
        )
        .body(body)
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("LinkedIn token refresh failed: {e}")))?;

    let status = resp.status();
    let resp_text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(AppError::unauthorized(extract_error_message(
            &resp_text, status,
        )));
    }

    let data: Value = serde_json::from_str(&resp_text)
        .map_err(|e| AppError::bad_request(format!("Invalid LinkedIn token JSON: {e}")))?;

    let access_token = data
        .get("access_token")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            AppError::unauthorized("LinkedIn token refresh did not return access_token")
        })?
        .to_string();

    let new_refresh = data
        .get("refresh_token")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let expires_in = data
        .get("expires_in")
        .and_then(Value::as_i64)
        .unwrap_or(60 * 24 * 60 * 60);

    Ok(TokenRefreshOutcome {
        access_token,
        refresh_token: new_refresh,
        expires_at: Some(Utc::now() + Duration::seconds(expires_in)),
        metadata_patch: None,
    })
}

/// Validates a LinkedIn OAuth access token via `/v2/userinfo`.
pub async fn validate_token(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<bool> {
    let Ok(token) = account.require_access_token() else {
        return Ok(false);
    };

    let resp = client
        .get(format!("{LINKEDIN_V2_BASE}/userinfo"))
        .bearer_auth(token)
        .send()
        .await;

    match resp {
        Ok(r) => Ok(r.status().is_success()),
        Err(_) => Ok(false),
    }
}

/// Fetches account-level metrics for a LinkedIn person or organization account.
pub async fn fetch_metrics(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<PlatformAccountMetrics> {
    let token = account.require_access_token()?;
    let author_urn = format_author_urn(account);

    if author_urn.starts_with("urn:li:organization:") {
        let encoded_urn = urlencoding::encode(&author_urn);
        let resp = rest_headers(
            client.get(format!("{LINKEDIN_REST_BASE}/networkSizes/{encoded_urn}")),
            token,
        )
        .query(&[("edgeType", "COMPANY_FOLLOWED_BY_MEMBER")])
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("LinkedIn metrics request failed: {e}")))?;

        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(AppError::bad_request(extract_error_message(&body, status)));
        }

        let raw: Value = serde_json::from_str(&body)
            .map_err(|e| AppError::bad_request(format!("Invalid LinkedIn metrics JSON: {e}")))?;
        let follower_count = raw
            .get("firstDegreeSize")
            .and_then(Value::as_i64)
            .and_then(|v| i32::try_from(v).ok())
            .unwrap_or(0);

        return Ok(PlatformAccountMetrics {
            follower_count,
            following_count: 0,
            posts_count: 0,
            impressions: 0,
            reach: 0,
            engagement_rate: 0.0,
            raw,
        });
    }

    let resp = client
        .get(format!("{LINKEDIN_V2_BASE}/userinfo"))
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("LinkedIn profile request failed: {e}")))?;

    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(AppError::bad_request(extract_error_message(&body, status)));
    }

    let raw: Value = serde_json::from_str(&body)
        .map_err(|e| AppError::bad_request(format!("Invalid LinkedIn profile JSON: {e}")))?;

    Ok(PlatformAccountMetrics {
        follower_count: 0,
        following_count: 0,
        posts_count: 0,
        impressions: 0,
        reach: 0,
        engagement_rate: 0.0,
        raw,
    })
}

/// Fetches recent posts authored by the LinkedIn account via `/rest/posts`.
pub async fn fetch_posts(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<Vec<ExternalPostItem>> {
    let token = account.require_access_token()?;
    let author_urn = format_author_urn(account);

    let resp = rest_headers(client.get(format!("{LINKEDIN_REST_BASE}/posts")), token)
        .query(&[
            ("q", "author"),
            ("author", author_urn.as_str()),
            ("count", "20"),
            ("sortBy", "LAST_MODIFIED"),
        ])
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("LinkedIn fetch posts failed: {e}")))?;

    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(AppError::bad_request(extract_error_message(&body, status)));
    }

    let parsed: Value = serde_json::from_str(&body)
        .map_err(|e| AppError::bad_request(format!("Invalid LinkedIn posts JSON: {e}")))?;

    let mut items = Vec::new();
    if let Some(elements) = parsed.get("elements").and_then(Value::as_array) {
        for post in elements {
            let Some(id) = post.get("id").and_then(Value::as_str).map(str::to_string) else {
                continue;
            };
            let content = post
                .get("commentary")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let published_at = post
                .get("publishedAt")
                .or_else(|| post.get("createdAt"))
                .and_then(Value::as_i64)
                .and_then(DateTime::from_timestamp_millis);

            items.push(ExternalPostItem {
                permalink: Some(format!("https://www.linkedin.com/feed/update/{id}")),
                external_id: id,
                content,
                published_at,
                media_urls: Vec::new(),
                likes: 0,
                comments: 0,
                shares: 0,
                views: 0,
            });
        }
    }

    Ok(items)
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use uuid::Uuid;

    use super::{escape_little_text, format_author_urn, AccountCredentials};

    fn make_account(account_id: &str, account_type: Option<&str>) -> AccountCredentials {
        AccountCredentials {
            id: Uuid::new_v4(),
            organization_id: Uuid::new_v4(),
            platform: "linkedin".to_string(),
            account_id: account_id.to_string(),
            account_name: "Test".to_string(),
            access_token: Some("tok".to_string()),
            refresh_token: None,
            token_expires_at: None,
            metadata: account_type.map(|t| json!({ "accountType": t })),
            is_active: true,
            needs_reconnect: false,
        }
    }

    #[test]
    fn escape_little_text_escapes_all_reserved_characters() {
        let input = r"|{}@[]()<>#\*_~";
        let expected = r"\|\{\}\@\[\]\(\)\<\>\#\\\*\_\~";
        assert_eq!(escape_little_text(input), expected);
        assert_eq!(
            escape_little_text("Launch (v2) *now* #rust & go!"),
            r"Launch \(v2\) \*now\* \#rust & go!"
        );
    }

    #[test]
    fn format_author_urn_preserves_existing_and_infers_person_or_org() {
        let already = make_account("urn:li:organization:42", None);
        assert_eq!(format_author_urn(&already), "urn:li:organization:42");

        let org = make_account("42", Some("organization"));
        assert_eq!(format_author_urn(&org), "urn:li:organization:42");

        let person = make_account("abc123", Some("personal"));
        assert_eq!(format_author_urn(&person), "urn:li:person:abc123");

        let default_person = make_account("xyz", None);
        assert_eq!(format_author_urn(&default_person), "urn:li:person:xyz");
    }
}
