use reqwest::multipart::{Form, Part};
use serde_json::{json, Value};

use crate::error::{AppError, AppResult};

use super::types::{
    compose_caption, download_media_bytes, AccountCredentials, PlatformAccountMetrics,
    PublishOutcome, PublishPayload,
};

pub const DISCORD_API_URL: &str = "https://discord.com/api/v10";

const MAX_CONTENT_CHARS: usize = 2_000;
const MAX_ATTACHMENT_BYTES: usize = 10 * 1024 * 1024;
const MAX_MEDIA_COUNT: usize = 10;
const BOT_USER_AGENT: &str = "SoocifyBot (https://soocify.com, 1.0)";

fn assert_snowflake<'a>(value: &'a str, label: &str) -> AppResult<&'a str> {
    let trimmed = value.trim();
    let valid = (15..=22).contains(&trimmed.len()) && trimmed.bytes().all(|b| b.is_ascii_digit());
    if !valid {
        return Err(AppError::bad_request(format!("Invalid Discord {label}.")));
    }
    Ok(trimmed)
}

fn split_post_id(external_post_id: &str) -> AppResult<(&str, &str)> {
    let (channel_id, message_id) = external_post_id.trim().split_once(':').ok_or_else(|| {
        AppError::bad_request("Invalid Discord post ID (expected channelId:messageId)")
    })?;
    Ok((
        assert_snowflake(channel_id, "channel ID")?,
        assert_snowflake(message_id, "message ID")?,
    ))
}

fn resolve_bot_token(account: &AccountCredentials) -> AppResult<String> {
    if let Ok(env_token) = std::env::var("DISCORD_BOT_TOKEN") {
        let trimmed = env_token.trim();
        if !trimmed.is_empty() {
            return Ok(trimmed.to_string());
        }
    }

    if let Some(tok) = account
        .access_token
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "discord-bot")
    {
        return Ok(tok.to_string());
    }

    Err(AppError::bad_request(
        "Discord is not configured on this server. Set DISCORD_BOT_TOKEN.",
    ))
}

fn resolve_channel_id<'a>(
    account: &'a AccountCredentials,
    payload: &'a PublishPayload,
) -> AppResult<&'a str> {
    let raw = payload
        .metadata
        .as_ref()
        .and_then(|m| m.get("discordChannelId").or_else(|| m.get("channelId")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| account.meta_str("channelId"))
        .ok_or_else(|| {
            AppError::bad_request(
                "Choose a channel for this Discord server first (Social accounts -> Discord -> Channel).",
            )
        })?;

    assert_snowflake(raw, "channel ID")
}

fn truncate_discord_content(text: &str) -> String {
    if text.chars().count() <= MAX_CONTENT_CHARS {
        return text.to_string();
    }
    let prefix: String = text.chars().take(MAX_CONTENT_CHARS - 1).collect();
    format!("{prefix}…")
}

async fn parse_discord_response(resp: reqwest::Response) -> AppResult<Value> {
    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| AppError::bad_request(format!("Failed to read Discord response: {e}")))?;

    if !status.is_success() {
        let body: Value = serde_json::from_str(&text).unwrap_or_else(|_| json!({}));
        let detail = body
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("Discord request failed");
        let msg = match status.as_u16() {
            403 => format!(
                "Discord refused: the bot is missing a permission in this server or channel ({detail})."
            ),
            404 => format!(
                "Discord could not find that resource ({detail}). The bot may have been removed from the server."
            ),
            code => format!("Discord API error [HTTP {code}]: {detail}"),
        };
        return Err(AppError::bad_request(msg));
    }

    if text.trim().is_empty() {
        return Ok(json!({ "ok": true }));
    }

    serde_json::from_str(&text)
        .map_err(|e| AppError::bad_request(format!("Invalid Discord JSON response: {e}")))
}

pub async fn publish(
    client: &reqwest::Client,
    account: &AccountCredentials,
    payload: &PublishPayload,
) -> AppResult<PublishOutcome> {
    let bot_token = resolve_bot_token(account)?;
    let channel_id = resolve_channel_id(account, payload)?;

    let mut links: Vec<String> = Vec::new();
    let mut files: Vec<(Vec<u8>, String, String)> = Vec::new();

    for url in payload.media_urls.iter().take(MAX_MEDIA_COUNT) {
        match download_media_bytes(client, url).await {
            Ok((bytes, mime, filename)) if bytes.len() <= MAX_ATTACHMENT_BYTES => {
                files.push((bytes, mime, filename));
            }
            _ => {
                links.push(url.clone());
            }
        }
    }

    let base_text = compose_caption(&payload.content, &payload.hashtags, None);
    let mut parts: Vec<String> = Vec::new();
    if !base_text.is_empty() {
        parts.push(base_text);
    }
    if let Some(link) = payload
        .link_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if !parts.iter().any(|p| p.contains(link)) {
            parts.push(link.to_string());
        }
    }
    parts.extend(links);

    let joined = parts.join("\n");
    if joined.trim().is_empty() && files.is_empty() {
        return Err(AppError::bad_request(
            "Discord message requires text content or an attachment",
        ));
    }

    let content = truncate_discord_content(&joined);
    let url = format!("{DISCORD_API_URL}/channels/{channel_id}/messages");

    let msg_data = if files.is_empty() {
        let body = json!({
            "content": content,
            "allowed_mentions": { "parse": ["users", "roles", "everyone"] },
        });
        let resp = client
            .post(&url)
            .header("Authorization", format!("Bot {bot_token}"))
            .header("User-Agent", BOT_USER_AGENT)
            .json(&body)
            .send()
            .await
            .map_err(|e| AppError::bad_request(format!("Discord message send failed: {e}")))?;
        parse_discord_response(resp).await?
    } else {
        let attachments: Vec<Value> = files
            .iter()
            .enumerate()
            .map(|(i, (_, _, name))| json!({ "id": i, "filename": name }))
            .collect();

        let payload_json = json!({
            "content": content,
            "allowed_mentions": { "parse": ["users", "roles", "everyone"] },
            "attachments": attachments,
        });

        let mut form = Form::new().text("payload_json", payload_json.to_string());
        for (i, (bytes, mime, filename)) in files.into_iter().enumerate() {
            let part = Part::bytes(bytes)
                .file_name(filename)
                .mime_str(&mime)
                .map_err(|e| AppError::bad_request(format!("Invalid attachment MIME type: {e}")))?;
            form = form.part(format!("files[{i}]"), part);
        }

        let resp = client
            .post(&url)
            .header("Authorization", format!("Bot {bot_token}"))
            .header("User-Agent", BOT_USER_AGENT)
            .multipart(form)
            .send()
            .await
            .map_err(|e| AppError::bad_request(format!("Discord multipart send failed: {e}")))?;
        parse_discord_response(resp).await?
    };

    let message_id = msg_data
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::bad_request("Discord message response did not include an id"))?
        .to_string();

    // Best-effort crosspost when publishing to an announcement channel (type 5).
    if let Ok(ch_resp) = client
        .get(format!("{DISCORD_API_URL}/channels/{channel_id}"))
        .header("Authorization", format!("Bot {bot_token}"))
        .header("User-Agent", BOT_USER_AGENT)
        .send()
        .await
    {
        if let Ok(ch) = parse_discord_response(ch_resp).await {
            if ch.get("type").and_then(Value::as_i64) == Some(5) {
                let _ = client
                    .post(format!(
                        "{DISCORD_API_URL}/channels/{channel_id}/messages/{message_id}/crosspost"
                    ))
                    .header("Authorization", format!("Bot {bot_token}"))
                    .header("User-Agent", BOT_USER_AGENT)
                    .send()
                    .await;
            }
        }
    }

    let guild_id = account.account_id.trim();
    let published_url = if guild_id.is_empty() {
        None
    } else {
        Some(format!(
            "https://discord.com/channels/{guild_id}/{channel_id}/{message_id}"
        ))
    };

    Ok(PublishOutcome {
        external_post_id: format!("{channel_id}:{message_id}"),
        published_url,
        platform_response: msg_data,
    })
}

pub async fn edit_post(
    client: &reqwest::Client,
    account: &AccountCredentials,
    external_post_id: &str,
    content: &str,
) -> AppResult<Value> {
    let bot_token = resolve_bot_token(account)?;
    let (channel_id, message_id) = split_post_id(external_post_id)?;
    let truncated = truncate_discord_content(content);

    let resp = client
        .patch(format!(
            "{DISCORD_API_URL}/channels/{channel_id}/messages/{message_id}"
        ))
        .header("Authorization", format!("Bot {bot_token}"))
        .header("User-Agent", BOT_USER_AGENT)
        .json(&json!({ "content": truncated }))
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Discord edit failed: {e}")))?;

    parse_discord_response(resp).await
}

pub async fn delete_post(
    client: &reqwest::Client,
    account: &AccountCredentials,
    external_post_id: &str,
) -> AppResult<()> {
    let bot_token = resolve_bot_token(account)?;
    let (channel_id, message_id) = split_post_id(external_post_id)?;

    let resp = client
        .delete(format!(
            "{DISCORD_API_URL}/channels/{channel_id}/messages/{message_id}"
        ))
        .header("Authorization", format!("Bot {bot_token}"))
        .header("User-Agent", BOT_USER_AGENT)
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Discord delete failed: {e}")))?;

    let _ = parse_discord_response(resp).await?;
    Ok(())
}

pub async fn validate_token(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<bool> {
    let bot_token = match resolve_bot_token(account) {
        Ok(t) => t,
        Err(_) => return Ok(false),
    };
    let guild_id = match assert_snowflake(&account.account_id, "guild ID") {
        Ok(id) => id,
        Err(_) => return Ok(false),
    };

    let resp = client
        .get(format!("{DISCORD_API_URL}/guilds/{guild_id}"))
        .header("Authorization", format!("Bot {bot_token}"))
        .header("User-Agent", BOT_USER_AGENT)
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
    let bot_token = resolve_bot_token(account)?;
    let guild_id = assert_snowflake(&account.account_id, "guild ID")?;

    let resp = client
        .get(format!(
            "{DISCORD_API_URL}/guilds/{guild_id}?with_counts=true"
        ))
        .header("Authorization", format!("Bot {bot_token}"))
        .header("User-Agent", BOT_USER_AGENT)
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Failed to fetch Discord server stats: {e}")))?;

    let data = parse_discord_response(resp).await?;
    let members = data
        .get("approximate_member_count")
        .and_then(Value::as_i64)
        .unwrap_or(0) as i32;

    Ok(PlatformAccountMetrics {
        follower_count: members,
        following_count: 0,
        posts_count: 0,
        impressions: 0,
        reach: 0,
        engagement_rate: 0.0,
        raw: data,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    fn sample_account(channel_id: Option<&str>) -> AccountCredentials {
        AccountCredentials {
            id: Uuid::new_v4(),
            organization_id: Uuid::new_v4(),
            platform: "discord".to_string(),
            account_id: "123456789012345678".to_string(),
            account_name: "Community Server".to_string(),
            access_token: Some("discord-bot".to_string()),
            refresh_token: None,
            token_expires_at: None,
            metadata: channel_id.map(|c| json!({ "channelId": c })),
            is_active: true,
            needs_reconnect: false,
        }
    }

    #[test]
    fn validates_and_splits_discord_post_ids() {
        let (ch, msg) = split_post_id("123456789012345678:987654321098765432").expect("valid pair");
        assert_eq!(ch, "123456789012345678");
        assert_eq!(msg, "987654321098765432");

        assert!(split_post_id("not-a-pair").is_err());
        assert!(split_post_id("123:456").is_err());
    }

    #[test]
    fn resolves_channel_from_payload_override_or_account_default() {
        let acct = sample_account(Some("111111111111111111"));
        let mut payload = PublishPayload {
            post_id: Uuid::new_v4(),
            content: "Announcement".to_string(),
            title: None,
            content_type: "text".to_string(),
            media_urls: vec![],
            hashtags: vec![],
            mentions: vec![],
            link_url: None,
            first_comment: None,
            metadata: None,
        };
        assert_eq!(
            resolve_channel_id(&acct, &payload).expect("default channel"),
            "111111111111111111"
        );

        payload.metadata = Some(json!({ "discordChannelId": "222222222222222222" }));
        assert_eq!(
            resolve_channel_id(&acct, &payload).expect("override channel"),
            "222222222222222222"
        );
    }

    #[test]
    fn truncates_overlong_discord_messages() {
        let long = "a".repeat(2_050);
        let truncated = truncate_discord_content(&long);
        assert_eq!(truncated.chars().count(), MAX_CONTENT_CHARS);
        assert!(truncated.ends_with('…'));
    }
}
