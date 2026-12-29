use std::{env, time::Duration};

use base64::{
    engine::general_purpose::{STANDARD as BASE64_STD, URL_SAFE_NO_PAD},
    Engine as _,
};
use chrono::{DateTime, TimeZone, Utc};
use hmac::{Hmac, Mac};
use reqwest::Method;
use serde_json::{json, Value};
use sha2::Sha256;
use sqlx::PgPool;
use uuid::Uuid;

use crate::{
    auth::random_hex,
    config::AppConfig,
    error::{AppError, AppResult},
};

use super::{
    dto::{
        ChannelAccessDto, ChannelInputDto, CreateAutoModDto, CreateDiscordEventDto,
        CreateInviteDto, DiscordServerView, DiscordStatusView, ModerationRequestDto, PostRulesDto,
        RoleInputDto, SendDiscordMessageDto, UpdateServerDto,
    },
    model::{ConnectedDiscordSummary, DiscordAccountRow, DiscordOAuthState},
    repo,
};

type HmacSha256 = Hmac<Sha256>;

const DISCORD_API: &str = "https://discord.com/api/v10";
const MAX_CONTENT: usize = 2000;
const DISCORD_EPOCH_MS: i64 = 1_420_070_400_000;

const fn pbit(bit: u32) -> u64 {
    1u64 << bit
}

/// Post, attach, mention, react, pin (bit 51), manage messages, and create events.
const PUBLISH_PERMISSIONS: u64 = pbit(6)
    | pbit(10)
    | pbit(11)
    | pbit(13)
    | pbit(14)
    | pbit(15)
    | pbit(16)
    | pbit(17)
    | pbit(33)
    | pbit(35)
    | pbit(38)
    | pbit(44)
    | pbit(51);

/// Publish permissions plus moderation, channels, server settings, roles, and AutoMod.
const MANAGE_PERMISSIONS: u64 =
    PUBLISH_PERMISSIONS | pbit(1) | pbit(2) | pbit(4) | pbit(5) | pbit(7) | pbit(28) | pbit(40);

fn permission_bit(name: &str) -> Option<u64> {
    let normalized = name.trim().to_ascii_lowercase().replace([' ', '-'], "_");
    let bit = match normalized.as_str() {
        "view_channel" => pbit(10),
        "send_messages" => pbit(11),
        "send_messages_in_threads" => pbit(38),
        "create_public_threads" => pbit(35),
        "embed_links" => pbit(14),
        "attach_files" => pbit(15),
        "add_reactions" => pbit(6),
        "mention_everyone" => pbit(17),
        "read_message_history" => pbit(16),
        "manage_messages" => pbit(13),
        "pin_messages" => pbit(51),
        "manage_channels" => pbit(4),
        "manage_roles" => pbit(28),
        "manage_threads" => pbit(34),
        "kick_members" => pbit(1),
        "ban_members" => pbit(2),
        "moderate_members" => pbit(40),
        "connect" => pbit(20),
        "speak" => pbit(21),
        "stream" => pbit(9),
        "use_application_commands" => pbit(31),
        "create_events" => pbit(44),
        "manage_events" => pbit(33),
        "change_nickname" => pbit(26),
        "create_instant_invite" => pbit(0),
        _ => return None,
    };
    Some(bit)
}

pub fn to_permission_bits(names: Option<&[String]>) -> AppResult<String> {
    let mut bits = 0u64;
    if let Some(list) = names {
        for raw in list {
            let bit = permission_bit(raw).ok_or_else(|| {
                AppError::bad_request(format!("Unknown Discord permission \"{raw}\"."))
            })?;
            bits |= bit;
        }
    }
    Ok(bits.to_string())
}

pub fn assert_snowflake<'a>(value: &'a str, label: &str) -> AppResult<&'a str> {
    let trimmed = value.trim();
    let valid = (15..=22).contains(&trimmed.len()) && trimmed.bytes().all(|b| b.is_ascii_digit());
    if !valid {
        return Err(AppError::bad_request(format!("Invalid {label}.")));
    }
    Ok(trimmed)
}

pub fn parse_colour_int(colour: Option<&str>) -> AppResult<Option<u32>> {
    let Some(raw) = colour.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let hex_part = raw.strip_prefix('#').unwrap_or(raw);
    if hex_part.len() != 6 || !hex_part.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(AppError::bad_request(
            "Colour must be a hex value like #5865F2.",
        ));
    }
    let val = u32::from_str_radix(hex_part, 16)
        .map_err(|_| AppError::bad_request("Colour must be a hex value like #5865F2."))?;
    Ok(Some(val))
}

fn channel_type_code(kind: &str) -> Option<u8> {
    match kind {
        "text" => Some(0),
        "voice" => Some(2),
        "category" => Some(4),
        "announcement" => Some(5),
        "stage" => Some(13),
        "forum" => Some(15),
        _ => None,
    }
}

fn channel_kind_name(code: i64) -> String {
    match code {
        0 => "text".to_string(),
        2 => "voice".to_string(),
        4 => "category".to_string(),
        5 => "announcement".to_string(),
        13 => "stage".to_string(),
        15 => "forum".to_string(),
        other => format!("type {other}"),
    }
}

fn env_non_empty(key: &str) -> Option<String> {
    env::var(key)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

pub fn is_configured() -> bool {
    env_non_empty("DISCORD_BOT_TOKEN").is_some()
        && env_non_empty("DISCORD_CLIENT_ID").is_some()
        && env_non_empty("DISCORD_CLIENT_SECRET").is_some()
}

pub fn redirect_uri(config: &AppConfig) -> String {
    if let Some(over) = env_non_empty("DISCORD_REDIRECT_URI") {
        return over;
    }
    let api_url = config.api_url.trim_end_matches('/');
    let prefix = config.api_prefix.trim_matches('/');
    format!("{api_url}/{prefix}/discord/callback")
}

pub fn status(config: &AppConfig) -> DiscordStatusView {
    DiscordStatusView {
        configured: is_configured(),
        redirect_uri: redirect_uri(config),
    }
}

// ---------------------------------------------------------------------------
// Signed OAuth State
// ---------------------------------------------------------------------------

pub fn sign_state(secret: &str, payload: &DiscordOAuthState) -> AppResult<String> {
    let raw = serde_json::to_vec(payload).map_err(|e| AppError::Internal(e.into()))?;
    let body = URL_SAFE_NO_PAD.encode(raw);
    let mut mac =
        HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key length");
    mac.update(body.as_bytes());
    let sig = URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());
    Ok(format!("{body}.{sig}"))
}

pub fn verify_state(secret: &str, state: &str) -> AppResult<DiscordOAuthState> {
    let (body, sig) = state.split_once('.').ok_or_else(|| {
        AppError::bad_request("The connection link is invalid. Start again from Soocify.")
    })?;
    let mut mac =
        HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key length");
    mac.update(body.as_bytes());
    let expected = URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());
    if expected.len() != sig.len()
        || expected
            .bytes()
            .zip(sig.bytes())
            .fold(0u8, |acc, (a, b)| acc | (a ^ b))
            != 0
    {
        return Err(AppError::bad_request(
            "The connection link is invalid. Start again from Soocify.",
        ));
    }

    let decoded = URL_SAFE_NO_PAD.decode(body).map_err(|_| {
        AppError::bad_request("The connection link is invalid. Start again from Soocify.")
    })?;
    let payload: DiscordOAuthState = serde_json::from_slice(&decoded).map_err(|_| {
        AppError::bad_request("The connection link is invalid. Start again from Soocify.")
    })?;

    let now_ms = Utc::now().timestamp_millis();
    if now_ms - payload.t > 30 * 60 * 1000 {
        return Err(AppError::bad_request(
            "The connection link expired. Start again from Soocify.",
        ));
    }
    Ok(payload)
}

pub fn install_url(
    config: &AppConfig,
    organization_id: Uuid,
    user_id: Uuid,
    client_id: Option<Uuid>,
    manage: bool,
) -> AppResult<String> {
    if !is_configured() {
        return Err(AppError::bad_request(
            "Discord is not set up on this server yet. Add DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET and DISCORD_BOT_TOKEN to the backend .env.",
        ));
    }
    let discord_client_id = env_non_empty("DISCORD_CLIENT_ID").unwrap_or_default();
    let state = sign_state(
        &config.jwt_secret,
        &DiscordOAuthState {
            o: organization_id,
            u: user_id,
            c: client_id,
            m: manage,
            n: random_hex(8),
            t: Utc::now().timestamp_millis(),
        },
    )?;
    let perms = if manage {
        MANAGE_PERMISSIONS
    } else {
        PUBLISH_PERMISSIONS
    };
    let redirect = redirect_uri(config);
    Ok(format!(
        "https://discord.com/oauth2/authorize?client_id={}&scope=bot%20applications.commands&permissions={perms}&response_type=code&redirect_uri={}&state={}&prompt=consent",
        percent_encode(&discord_client_id),
        percent_encode(&redirect),
        percent_encode(&state),
    ))
}

pub async fn complete_install(
    db: &PgPool,
    config: &AppConfig,
    code: &str,
    state: &str,
    permissions: Option<&str>,
) -> AppResult<(ConnectedDiscordSummary, Uuid)> {
    let payload = verify_state(&config.jwt_secret, state)?;
    if code.trim().is_empty() {
        return Err(AppError::bad_request(
            "Discord did not return an authorization code.",
        ));
    }

    let client_id = env_non_empty("DISCORD_CLIENT_ID")
        .ok_or_else(|| AppError::bad_request("DISCORD_CLIENT_ID is not configured."))?;
    let client_secret = env_non_empty("DISCORD_CLIENT_SECRET")
        .ok_or_else(|| AppError::bad_request("DISCORD_CLIENT_SECRET is not configured."))?;
    let redirect = redirect_uri(config);

    let http = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| AppError::Internal(e.into()))?;

    let form_body = format!(
        "grant_type=authorization_code&code={}&redirect_uri={}&client_id={}&client_secret={}",
        percent_encode(code),
        percent_encode(&redirect),
        percent_encode(&client_id),
        percent_encode(&client_secret),
    );

    let resp = http
        .post(format!("{DISCORD_API}/oauth2/token"))
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(form_body)
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("Discord refused the connection: {e}")))?;

    let status = resp.status();
    let token_body: Value = resp
        .json()
        .await
        .map_err(|e| AppError::bad_request(format!("Invalid Discord OAuth response: {e}")))?;

    if !status.is_success() {
        let detail = token_body
            .get("error_description")
            .and_then(Value::as_str)
            .unwrap_or("OAuth token exchange failed");
        return Err(AppError::bad_request(format!(
            "Discord refused the connection: {detail}"
        )));
    }

    let guild_id = token_body
        .pointer("/guild/id")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            AppError::bad_request("Discord did not say which server the bot was added to.")
        })?;

    let guild = discord_request(
        Method::GET,
        &format!("/guilds/{guild_id}?with_counts=true"),
        None,
        None,
    )
    .await?;
    let channels_raw = discord_request(
        Method::GET,
        &format!("/guilds/{guild_id}/channels"),
        None,
        None,
    )
    .await?;

    let guild_name = guild
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("Discord Server");
    let icon_url = guild
        .get("icon")
        .and_then(Value::as_str)
        .map(|hash| format!("https://cdn.discordapp.com/icons/{guild_id}/{hash}.png?size=256"));
    let member_count = guild
        .get("approximate_member_count")
        .and_then(Value::as_i64)
        .unwrap_or(0) as i32;
    let sys_channel = guild.get("system_channel_id").and_then(Value::as_str);

    let postable = extract_postable_channels(&channels_raw);
    let preferred = sys_channel
        .and_then(|sid| postable.iter().find(|c| c.0 == sid))
        .or_else(|| {
            postable.iter().find(|c| {
                let lower = c.1.to_ascii_lowercase();
                lower.contains("announce") || lower.contains("news") || lower.contains("general")
            })
        })
        .or_else(|| postable.first());

    let default_channel_id = preferred.map(|c| c.0.as_str());
    let default_channel_name = preferred.map(|c| c.1.as_str());

    let metadata = json!({
        "guildId": guild_id,
        "channelId": default_channel_id,
        "channelName": default_channel_name,
        "permissions": permissions,
        "manage": payload.m,
    });

    let account = repo::upsert_discord_account_and_connection(
        db,
        payload.o,
        payload.u,
        payload.c,
        guild_id,
        guild_name,
        icon_url.as_deref(),
        member_count,
        default_channel_id,
        default_channel_name,
        payload.m,
        permissions,
        &metadata,
    )
    .await?;

    Ok((
        ConnectedDiscordSummary {
            id: account.id,
            platform: "discord",
            account_name: account.account_name,
        },
        payload.o,
    ))
}

// ---------------------------------------------------------------------------
// Servers, Channels, Messages, Events, Roles, Moderation, AutoMod
// ---------------------------------------------------------------------------

pub async fn list_servers(db: &PgPool, organization_id: Uuid) -> AppResult<Vec<DiscordServerView>> {
    let rows = repo::list_discord_accounts(db, organization_id).await?;
    Ok(rows
        .into_iter()
        .map(|a| DiscordServerView {
            id: a.id,
            name: a.account_name.clone(),
            guild_id: a.account_id.clone(),
            icon: a.profile_image_url.clone(),
            members: a.follower_count,
            default_channel_id: a.default_channel_id().map(str::to_string),
            default_channel_name: a.default_channel_name().map(str::to_string),
            moderation: a.manage_enabled(),
        })
        .collect())
}

pub async fn list_channels(
    db: &PgPool,
    organization_id: Uuid,
    account_id: Uuid,
) -> AppResult<Value> {
    let account = require_account(db, organization_id, account_id).await?;
    let raw = discord_request(
        Method::GET,
        &format!("/guilds/{}/channels", account.account_id),
        None,
        None,
    )
    .await?;
    let default_id = account.default_channel_id();
    let list: Vec<Value> = extract_postable_channels(&raw)
        .into_iter()
        .map(|(id, name, ctype, parent_id, position)| {
            json!({
                "id": id,
                "name": name,
                "type": ctype,
                "parentId": parent_id,
                "position": position,
                "kind": if ctype == 5 { "announcement" } else { "text" },
                "isDefault": default_id == Some(id.as_str()),
            })
        })
        .collect();
    Ok(Value::Array(list))
}

pub async fn set_default_channel(
    db: &PgPool,
    organization_id: Uuid,
    account_id: Uuid,
    channel_id: &str,
) -> AppResult<Value> {
    let account = require_account(db, organization_id, account_id).await?;
    let channel = assert_channel(&account, channel_id).await?;
    let cid = channel
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or(channel_id);
    let cname = channel.get("name").and_then(Value::as_str).unwrap_or("");

    let mut meta = account.metadata.clone();
    if let Some(obj) = meta.as_object_mut() {
        obj.insert("channelId".to_string(), json!(cid));
        obj.insert("channelName".to_string(), json!(cname));
    }

    repo::update_account_metadata_and_channel(
        db,
        account.id,
        organization_id,
        &account.account_id,
        &meta,
        Some(cid),
        Some(cname),
    )
    .await?;

    Ok(json!({ "channelId": cid, "channelName": cname }))
}

pub async fn server_stats(
    db: &PgPool,
    organization_id: Uuid,
    account_id: Uuid,
) -> AppResult<Value> {
    let account = require_account(db, organization_id, account_id).await?;
    let guild = discord_request(
        Method::GET,
        &format!("/guilds/{}?with_counts=true", account.account_id),
        None,
        None,
    )
    .await?;
    let channels = discord_request(
        Method::GET,
        &format!("/guilds/{}/channels", account.account_id),
        None,
        None,
    )
    .await?;

    if let Some(members) = guild
        .get("approximate_member_count")
        .and_then(Value::as_i64)
    {
        let count_i32 = members as i32;
        if count_i32 != account.follower_count {
            let _ = repo::update_follower_count(db, account.id, count_i32).await;
        }
    }

    let created_at = guild
        .get("id")
        .and_then(Value::as_str)
        .and_then(|id| id.parse::<u64>().ok())
        .and_then(|sf| {
            Utc.timestamp_millis_opt(((sf >> 22) as i64) + DISCORD_EPOCH_MS)
                .single()
        })
        .map(|dt| dt.to_rfc3339());

    Ok(json!({
        "name": guild.get("name"),
        "members": guild.get("approximate_member_count"),
        "online": guild.get("approximate_presence_count"),
        "boosts": guild.get("premium_subscription_count"),
        "boostTier": guild.get("premium_tier"),
        "channels": channels.as_array().map(Vec::len).unwrap_or(0),
        "roles": guild.get("roles").and_then(Value::as_array).map(Vec::len).unwrap_or(0),
        "createdAt": created_at,
    }))
}

pub async fn send_message(
    db: &PgPool,
    organization_id: Uuid,
    account_id: Uuid,
    input: SendDiscordMessageDto,
) -> AppResult<Value> {
    let account = require_account(db, organization_id, account_id).await?;
    let channel_id = input
        .channel_id
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| account.default_channel_id())
        .ok_or_else(|| AppError::bad_request("Choose a channel."))?;
    let safe_channel = assert_snowflake(channel_id, "channel ID")?;
    assert_channel(&account, safe_channel).await?;

    let content_part = input.content.as_deref().unwrap_or("").trim();
    let media_urls = input.media_urls.unwrap_or_default();
    if content_part.is_empty() && media_urls.is_empty() {
        return Err(AppError::bad_request("Write something or attach media."));
    }

    let mut parts = Vec::new();
    if !content_part.is_empty() {
        parts.push(content_part.to_string());
    }
    for url in media_urls.into_iter().take(10) {
        let trimmed = url.trim();
        if !trimmed.is_empty() {
            parts.push(trimmed.to_string());
        }
    }
    let joined = parts.join("\n");
    let final_text: String = if joined.chars().count() > MAX_CONTENT {
        let truncated: String = joined.chars().take(MAX_CONTENT - 1).collect();
        format!("{truncated}…")
    } else {
        joined
    };

    let mut body = json!({
        "content": final_text,
        "allowed_mentions": { "parse": ["users", "roles", "everyone"] },
    });
    if let Some(reply_to) = input.reply_to.as_deref().filter(|s| !s.trim().is_empty()) {
        let safe_reply = assert_snowflake(reply_to, "reply message ID")?;
        body["message_reference"] = json!({
            "message_id": safe_reply,
            "fail_if_not_exists": false,
        });
    }

    let msg = discord_request(
        Method::POST,
        &format!("/channels/{safe_channel}/messages"),
        Some(body),
        None,
    )
    .await?;
    let message_id = msg.get("id").and_then(Value::as_str).unwrap_or("");
    Ok(json!({
        "channelId": safe_channel,
        "messageId": message_id,
        "url": message_url(&account.account_id, safe_channel, message_id),
    }))
}

pub async fn recent_messages(
    db: &PgPool,
    organization_id: Uuid,
    account_id: Uuid,
    channel_id: &str,
    limit: u32,
) -> AppResult<Value> {
    let account = require_account(db, organization_id, account_id).await?;
    let safe_channel = assert_snowflake(channel_id, "channel ID")?;
    assert_channel(&account, safe_channel).await?;
    let clamped = limit.clamp(1, 100);
    let list = discord_request(
        Method::GET,
        &format!("/channels/{safe_channel}/messages?limit={clamped}"),
        None,
        None,
    )
    .await?;

    let items: Vec<Value> = list
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .map(|m| {
            let mid = m.get("id").and_then(Value::as_str).unwrap_or("");
            let author = m
                .pointer("/author/global_name")
                .or_else(|| m.pointer("/author/username"))
                .and_then(Value::as_str);
            let attachments: Vec<Value> = m
                .get("attachments")
                .and_then(Value::as_array)
                .map(|arr| arr.iter().filter_map(|a| a.get("url").cloned()).collect())
                .unwrap_or_default();
            json!({
                "id": mid,
                "author": author,
                "authorId": m.pointer("/author/id"),
                "bot": m.pointer("/author/bot").and_then(Value::as_bool).unwrap_or(false),
                "content": m.get("content"),
                "attachments": attachments,
                "pinned": m.get("pinned").and_then(Value::as_bool).unwrap_or(false),
                "createdAt": m.get("timestamp"),
                "url": message_url(&account.account_id, safe_channel, mid),
            })
        })
        .collect();

    Ok(Value::Array(items))
}

pub async fn edit_message(
    db: &PgPool,
    organization_id: Uuid,
    account_id: Uuid,
    channel_id: &str,
    message_id: &str,
    content: &str,
) -> AppResult<Value> {
    let account = require_account(db, organization_id, account_id).await?;
    let safe_channel = assert_snowflake(channel_id, "channel ID")?;
    let safe_message = assert_snowflake(message_id, "message ID")?;
    assert_channel(&account, safe_channel).await?;
    let truncated: String = content.chars().take(MAX_CONTENT).collect();
    discord_request(
        Method::PATCH,
        &format!("/channels/{safe_channel}/messages/{safe_message}"),
        Some(json!({ "content": truncated })),
        None,
    )
    .await?;
    Ok(json!({ "ok": true }))
}

pub async fn delete_message(
    db: &PgPool,
    organization_id: Uuid,
    account_id: Uuid,
    channel_id: &str,
    message_id: &str,
) -> AppResult<Value> {
    let account = require_account(db, organization_id, account_id).await?;
    let safe_channel = assert_snowflake(channel_id, "channel ID")?;
    let safe_message = assert_snowflake(message_id, "message ID")?;
    assert_channel(&account, safe_channel).await?;
    discord_request(
        Method::DELETE,
        &format!("/channels/{safe_channel}/messages/{safe_message}"),
        None,
        None,
    )
    .await?;
    Ok(json!({ "ok": true }))
}

pub async fn set_pin(
    db: &PgPool,
    organization_id: Uuid,
    account_id: Uuid,
    channel_id: &str,
    message_id: &str,
    pinned: bool,
) -> AppResult<Value> {
    let account = require_account(db, organization_id, account_id).await?;
    let safe_channel = assert_snowflake(channel_id, "channel ID")?;
    let safe_message = assert_snowflake(message_id, "message ID")?;
    assert_channel(&account, safe_channel).await?;
    let method = if pinned { Method::PUT } else { Method::DELETE };
    discord_request(
        method,
        &format!("/channels/{safe_channel}/pins/{safe_message}"),
        None,
        None,
    )
    .await?;
    Ok(json!({ "ok": true, "pinned": pinned }))
}

pub async fn list_events(db: &PgPool, organization_id: Uuid, account_id: Uuid) -> AppResult<Value> {
    let account = require_account(db, organization_id, account_id).await?;
    let list = discord_request(
        Method::GET,
        &format!(
            "/guilds/{}/scheduled-events?with_user_count=true",
            account.account_id
        ),
        None,
        None,
    )
    .await?;

    let items: Vec<Value> = list
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .map(|e| {
            let eid = e.get("id").and_then(Value::as_str).unwrap_or("");
            let status_code = e.get("status").and_then(Value::as_i64).unwrap_or(0);
            let status = match status_code {
                1 => json!("scheduled"),
                2 => json!("active"),
                3 => json!("completed"),
                4 => json!("cancelled"),
                other => json!(other),
            };
            json!({
                "id": eid,
                "name": e.get("name"),
                "description": e.get("description"),
                "start": e.get("scheduled_start_time"),
                "end": e.get("scheduled_end_time"),
                "location": e.pointer("/entity_metadata/location"),
                "channelId": e.get("channel_id"),
                "interested": e.get("user_count"),
                "status": status,
                "url": format!("https://discord.com/events/{}/{eid}", account.account_id),
            })
        })
        .collect();
    Ok(Value::Array(items))
}

pub async fn create_event(
    db: &PgPool,
    organization_id: Uuid,
    account_id: Uuid,
    input: CreateDiscordEventDto,
) -> AppResult<Value> {
    let account = require_account(db, organization_id, account_id).await?;
    let start: DateTime<Utc> = DateTime::parse_from_rfc3339(&input.start)
        .map(|dt| dt.with_timezone(&Utc))
        .map_err(|_| AppError::bad_request("Give a valid ISO 8601 start time in the future."))?;
    if start < Utc::now() {
        return Err(AppError::bad_request("Give a start time in the future."));
    }

    let mut payload =
        if let Some(cid) = input.channel_id.as_deref().filter(|s| !s.trim().is_empty()) {
            let ch = assert_channel(&account, cid).await?;
            let ctype = ch.get("type").and_then(Value::as_i64).unwrap_or(2);
            json!({
                "channel_id": ch.get("id"),
                "entity_type": if ctype == 13 { 1 } else { 2 },
            })
        } else {
            let end = match input.end.as_deref() {
                Some(e) => DateTime::parse_from_rfc3339(e)
                    .map(|dt| dt.with_timezone(&Utc))
                    .map_err(|_| AppError::bad_request("Invalid end timestamp."))?,
                None => start + chrono::Duration::hours(1),
            };
            let location: String = input
                .location
                .as_deref()
                .unwrap_or("Online")
                .chars()
                .take(100)
                .collect();
            json!({
                "entity_type": 3,
                "entity_metadata": { "location": location },
                "scheduled_end_time": end.to_rfc3339(),
            })
        };

    if let Some(obj) = payload.as_object_mut() {
        let name: String = input.name.chars().take(100).collect();
        obj.insert("name".to_string(), json!(name));
        if let Some(desc) = input.description {
            let truncated: String = desc.chars().take(1000).collect();
            obj.insert("description".to_string(), json!(truncated));
        }
        obj.insert(
            "scheduled_start_time".to_string(),
            json!(start.to_rfc3339()),
        );
        obj.insert("privacy_level".to_string(), json!(2));
    }

    let created = discord_request(
        Method::POST,
        &format!("/guilds/{}/scheduled-events", account.account_id),
        Some(payload),
        None,
    )
    .await?;
    let eid = created.get("id").and_then(Value::as_str).unwrap_or("");
    Ok(json!({
        "id": eid,
        "url": format!("https://discord.com/events/{}/{eid}", account.account_id),
    }))
}

pub async fn delete_event(
    db: &PgPool,
    organization_id: Uuid,
    account_id: Uuid,
    event_id: &str,
) -> AppResult<Value> {
    let account = require_account(db, organization_id, account_id).await?;
    let safe_event = assert_snowflake(event_id, "event ID")?;
    discord_request(
        Method::DELETE,
        &format!(
            "/guilds/{}/scheduled-events/{safe_event}",
            account.account_id
        ),
        None,
        None,
    )
    .await?;
    Ok(json!({ "ok": true }))
}

pub async fn list_roles(db: &PgPool, organization_id: Uuid, account_id: Uuid) -> AppResult<Value> {
    let account = require_account(db, organization_id, account_id).await?;
    let raw = discord_request(
        Method::GET,
        &format!("/guilds/{}/roles", account.account_id),
        None,
        None,
    )
    .await?;
    let mut roles: Vec<Value> = raw
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|r| {
            r.get("name").and_then(Value::as_str) != Some("@everyone")
                && !r.get("managed").and_then(Value::as_bool).unwrap_or(false)
        })
        .collect();
    roles.sort_by(|a, b| {
        let pa = a.get("position").and_then(Value::as_i64).unwrap_or(0);
        let pb = b.get("position").and_then(Value::as_i64).unwrap_or(0);
        pb.cmp(&pa)
    });

    let mapped: Vec<Value> = roles
        .into_iter()
        .map(|r| {
            let color = r
                .get("color")
                .and_then(Value::as_u64)
                .filter(|&c| c > 0)
                .map(|c| format!("#{c:06x}"));
            json!({
                "id": r.get("id"),
                "name": r.get("name"),
                "color": color,
            })
        })
        .collect();
    Ok(Value::Array(mapped))
}

pub async fn find_members(
    db: &PgPool,
    organization_id: Uuid,
    account_id: Uuid,
    query: &str,
) -> AppResult<Value> {
    let account = require_account(db, organization_id, account_id).await?;
    let q = query.trim();
    if q.is_empty() {
        return Err(AppError::bad_request("Search for a name."));
    }
    let raw = discord_request(
        Method::GET,
        &format!(
            "/guilds/{}/members/search?query={}&limit=20",
            account.account_id,
            percent_encode(q)
        ),
        None,
        None,
    )
    .await?;
    let items: Vec<Value> = raw
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .map(|m| {
            let display_name = m
                .get("nick")
                .and_then(Value::as_str)
                .or_else(|| m.pointer("/user/global_name").and_then(Value::as_str))
                .or_else(|| m.pointer("/user/username").and_then(Value::as_str));
            json!({
                "userId": m.pointer("/user/id"),
                "username": m.pointer("/user/username"),
                "displayName": display_name,
                "roles": m.get("roles"),
                "joinedAt": m.get("joined_at"),
                "timedOutUntil": m.get("communication_disabled_until"),
            })
        })
        .collect();
    Ok(Value::Array(items))
}

pub async fn moderate(
    db: &PgPool,
    organization_id: Uuid,
    account_id: Uuid,
    input: ModerationRequestDto,
) -> AppResult<Value> {
    let account = require_managed_account(db, organization_id, account_id).await?;
    let uid = input.user_id.trim();
    if !(5..=25).contains(&uid.len()) || !uid.bytes().all(|b| b.is_ascii_digit()) {
        return Err(AppError::bad_request("Give the member's Discord user id."));
    }
    let g = &account.account_id;
    let reason = match input.reason.as_deref().filter(|s| !s.trim().is_empty()) {
        Some(r) => format!("{r} (via Soocify)"),
        None => "Via Soocify".to_string(),
    };

    match input.action.as_str() {
        "timeout" => {
            let minutes = input.minutes.unwrap_or(10).clamp(1, 28 * 24 * 60);
            let until = (Utc::now() + chrono::Duration::minutes(minutes)).to_rfc3339();
            discord_request(
                Method::PATCH,
                &format!("/guilds/{g}/members/{uid}"),
                Some(json!({ "communication_disabled_until": until })),
                Some(&reason),
            )
            .await?;
            Ok(json!({ "ok": true, "action": "timeout", "minutes": minutes }))
        }
        "remove_timeout" => {
            discord_request(
                Method::PATCH,
                &format!("/guilds/{g}/members/{uid}"),
                Some(json!({ "communication_disabled_until": Value::Null })),
                Some(&reason),
            )
            .await?;
            Ok(json!({ "ok": true, "action": "remove_timeout" }))
        }
        "kick" => {
            discord_request(
                Method::DELETE,
                &format!("/guilds/{g}/members/{uid}"),
                None,
                Some(&reason),
            )
            .await?;
            Ok(json!({ "ok": true, "action": "kick" }))
        }
        "ban" => {
            let hours = input.delete_message_hours.unwrap_or(0).clamp(0, 168);
            discord_request(
                Method::PUT,
                &format!("/guilds/{g}/bans/{uid}"),
                Some(json!({ "delete_message_seconds": hours * 3600 })),
                Some(&reason),
            )
            .await?;
            Ok(json!({ "ok": true, "action": "ban" }))
        }
        "unban" => {
            discord_request(
                Method::DELETE,
                &format!("/guilds/{g}/bans/{uid}"),
                None,
                Some(&reason),
            )
            .await?;
            Ok(json!({ "ok": true, "action": "unban" }))
        }
        "add_role" | "remove_role" => {
            let role_id = input
                .role_id
                .as_deref()
                .ok_or_else(|| AppError::bad_request("Choose a role."))?;
            let safe_role = assert_snowflake(role_id, "role ID")?;
            let method = if input.action == "add_role" {
                Method::PUT
            } else {
                Method::DELETE
            };
            discord_request(
                method,
                &format!("/guilds/{g}/members/{uid}/roles/{safe_role}"),
                None,
                Some(&reason),
            )
            .await?;
            Ok(json!({ "ok": true, "action": input.action }))
        }
        _ => Err(AppError::bad_request("Unknown moderation action.")),
    }
}

pub async fn structure(db: &PgPool, organization_id: Uuid, account_id: Uuid) -> AppResult<Value> {
    let account = require_account(db, organization_id, account_id).await?;
    let raw = discord_request(
        Method::GET,
        &format!("/guilds/{}/channels", account.account_id),
        None,
        None,
    )
    .await?;
    let mut all: Vec<Value> = raw.as_array().cloned().unwrap_or_default();
    all.sort_by_key(|c| c.get("position").and_then(Value::as_i64).unwrap_or(0));

    let guild_id = &account.account_id;
    let map_channel = |c: &Value| -> Value {
        let ctype = c.get("type").and_then(Value::as_i64).unwrap_or(0);
        let is_private = c
            .get("permission_overwrites")
            .and_then(Value::as_array)
            .map(|overwrites| {
                overwrites.iter().any(|o| {
                    o.get("id").and_then(Value::as_str) == Some(guild_id.as_str())
                        && o.get("deny")
                            .and_then(Value::as_str)
                            .and_then(|d| d.parse::<u64>().ok())
                            .map(|bits| (bits & pbit(10)) != 0)
                            .unwrap_or(false)
                })
            })
            .unwrap_or(false);
        json!({
            "id": c.get("id"),
            "name": c.get("name"),
            "kind": channel_kind_name(ctype),
            "topic": c.get("topic").and_then(Value::as_str).filter(|s| !s.is_empty()),
            "slowmodeSeconds": c.get("rate_limit_per_user").and_then(Value::as_i64).filter(|&n| n > 0),
            "private": is_private,
        })
    };

    let uncategorised: Vec<Value> = all
        .iter()
        .filter(|c| {
            c.get("type").and_then(Value::as_i64) != Some(4)
                && c.get("parent_id").and_then(Value::as_str).is_none()
        })
        .map(map_channel)
        .collect();

    let categories: Vec<Value> = all
        .iter()
        .filter(|c| c.get("type").and_then(Value::as_i64) == Some(4))
        .map(|cat| {
            let cat_id = cat.get("id").and_then(Value::as_str);
            let children: Vec<Value> = all
                .iter()
                .filter(|x| x.get("parent_id").and_then(Value::as_str) == cat_id)
                .map(map_channel)
                .collect();
            let mut obj = map_channel(cat);
            if let Some(m) = obj.as_object_mut() {
                m.insert("channels".to_string(), Value::Array(children));
            }
            obj
        })
        .collect();

    Ok(json!({
        "uncategorised": uncategorised,
        "categories": categories,
    }))
}

pub async fn create_channel(
    db: &PgPool,
    organization_id: Uuid,
    account_id: Uuid,
    input: ChannelInputDto,
) -> AppResult<Value> {
    let account = require_managed_account(db, organization_id, account_id).await?;
    let name = input
        .name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("Give the channel a name."))?;
    let kind_str = input.kind.as_deref().unwrap_or("text");
    let ctype = channel_type_code(kind_str).ok_or_else(|| {
        AppError::bad_request(
            "type must be one of text, voice, category, announcement, stage, forum.",
        )
    })?;

    let mut body = json!({
        "name": name.chars().take(100).collect::<String>(),
        "type": ctype,
    });
    if let Some(obj) = body.as_object_mut() {
        if ctype != 4 {
            if let Some(ref cat_id) = input.category_id {
                if !cat_id.is_empty() {
                    obj.insert("parent_id".to_string(), json!(cat_id));
                }
            }
        }
        if matches!(ctype, 0 | 5 | 15) {
            if let Some(ref topic) = input.topic {
                if !topic.is_empty() {
                    obj.insert(
                        "topic".to_string(),
                        json!(topic.chars().take(1024).collect::<String>()),
                    );
                }
            }
        }
        if let Some(slow) = input.slowmode_seconds.filter(|&s| s > 0) {
            obj.insert("rate_limit_per_user".to_string(), json!(slow.min(21600)));
        }
        if input.nsfw == Some(true) {
            obj.insert("nsfw".to_string(), json!(true));
        }
        if let Some(pos) = input.position {
            obj.insert("position".to_string(), json!(pos));
        }
        let overwrites = build_overwrites(&account.account_id, &input);
        if !overwrites.is_empty() {
            obj.insert(
                "permission_overwrites".to_string(),
                Value::Array(overwrites),
            );
        }
    }

    let created = discord_request(
        Method::POST,
        &format!("/guilds/{}/channels", account.account_id),
        Some(body),
        Some("Created via Soocify"),
    )
    .await?;
    let cid = created.get("id").and_then(Value::as_str).unwrap_or("");
    let created_type = created.get("type").and_then(Value::as_i64).unwrap_or(0);
    Ok(json!({
        "id": cid,
        "name": created.get("name"),
        "kind": channel_kind_name(created_type),
        "url": format!("https://discord.com/channels/{}/{cid}", account.account_id),
    }))
}

pub async fn update_channel(
    db: &PgPool,
    organization_id: Uuid,
    account_id: Uuid,
    channel_id: &str,
    input: ChannelInputDto,
) -> AppResult<Value> {
    let account = require_managed_account(db, organization_id, account_id).await?;
    let safe_channel = assert_snowflake(channel_id, "channel ID")?;
    assert_channel(&account, safe_channel).await?;

    let mut body = serde_json::Map::new();
    if let Some(ref name) = input.name {
        let trimmed = name.trim();
        if !trimmed.is_empty() {
            body.insert(
                "name".to_string(),
                json!(trimmed.chars().take(100).collect::<String>()),
            );
        }
    }
    if let Some(ref topic) = input.topic {
        body.insert(
            "topic".to_string(),
            json!(topic.chars().take(1024).collect::<String>()),
        );
    }
    if let Some(slow) = input.slowmode_seconds {
        body.insert("rate_limit_per_user".to_string(), json!(slow.min(21600)));
    }
    if let Some(nsfw) = input.nsfw {
        body.insert("nsfw".to_string(), json!(nsfw));
    }
    if let Some(ref cat_id) = input.category_id {
        body.insert("parent_id".to_string(), json!(cat_id));
    }
    if let Some(pos) = input.position {
        body.insert("position".to_string(), json!(pos));
    }
    if input.private_to_role_ids.is_some() || input.read_only.is_some() {
        let overwrites = build_overwrites(&account.account_id, &input);
        body.insert(
            "permission_overwrites".to_string(),
            Value::Array(overwrites),
        );
    }
    if body.is_empty() {
        return Err(AppError::bad_request("Nothing to change."));
    }

    let updated = discord_request(
        Method::PATCH,
        &format!("/channels/{safe_channel}"),
        Some(Value::Object(body)),
        Some("Updated via Soocify"),
    )
    .await?;
    let utype = updated.get("type").and_then(Value::as_i64).unwrap_or(0);
    Ok(json!({
        "id": updated.get("id"),
        "name": updated.get("name"),
        "kind": channel_kind_name(utype),
    }))
}

pub async fn delete_channel(
    db: &PgPool,
    organization_id: Uuid,
    account_id: Uuid,
    channel_id: &str,
) -> AppResult<Value> {
    let account = require_managed_account(db, organization_id, account_id).await?;
    let safe_channel = assert_snowflake(channel_id, "channel ID")?;
    let channel = assert_channel(&account, safe_channel).await?;
    discord_request(
        Method::DELETE,
        &format!("/channels/{safe_channel}"),
        None,
        Some("Deleted via Soocify"),
    )
    .await?;

    if account.default_channel_id() == Some(safe_channel) {
        let mut meta = account.metadata.clone();
        if let Some(obj) = meta.as_object_mut() {
            obj.insert("channelId".to_string(), Value::Null);
            obj.insert("channelName".to_string(), Value::Null);
        }
        let _ = repo::update_account_metadata_and_channel(
            db,
            account.id,
            organization_id,
            &account.account_id,
            &meta,
            None,
            None,
        )
        .await;
    }

    Ok(json!({ "ok": true, "deleted": channel.get("name") }))
}

pub async fn set_channel_access(
    db: &PgPool,
    organization_id: Uuid,
    account_id: Uuid,
    channel_id: &str,
    input: ChannelAccessDto,
) -> AppResult<Value> {
    let account = require_managed_account(db, organization_id, account_id).await?;
    let safe_channel = assert_snowflake(channel_id, "channel ID")?;
    assert_channel(&account, safe_channel).await?;
    let target = match input.role_id.as_deref().filter(|s| !s.trim().is_empty()) {
        Some(rid) => assert_snowflake(rid, "role ID")?.to_string(),
        None => account.account_id.clone(),
    };

    if input.reset == Some(true) {
        discord_request(
            Method::DELETE,
            &format!("/channels/{safe_channel}/permissions/{target}"),
            None,
            Some("Via Soocify"),
        )
        .await?;
        return Ok(json!({ "ok": true, "reset": true }));
    }

    let allow = to_permission_bits(input.allow.as_deref())?;
    let deny = to_permission_bits(input.deny.as_deref())?;
    discord_request(
        Method::PUT,
        &format!("/channels/{safe_channel}/permissions/{target}"),
        Some(json!({ "type": 0, "allow": allow, "deny": deny })),
        Some("Via Soocify"),
    )
    .await?;
    Ok(json!({ "ok": true }))
}

pub async fn create_role(
    db: &PgPool,
    organization_id: Uuid,
    account_id: Uuid,
    input: RoleInputDto,
) -> AppResult<Value> {
    let account = require_managed_account(db, organization_id, account_id).await?;
    let name = input
        .name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("Give the role a name."))?;

    let mut body = json!({
        "name": name.chars().take(100).collect::<String>(),
        "hoist": input.show_separately.unwrap_or(false),
        "mentionable": input.mentionable.unwrap_or(false),
        "permissions": to_permission_bits(input.permissions.as_deref())?,
    });
    if let Some(color) = parse_colour_int(input.colour.as_deref())? {
        body["color"] = json!(color);
    }

    let role = discord_request(
        Method::POST,
        &format!("/guilds/{}/roles", account.account_id),
        Some(body),
        Some("Created via Soocify"),
    )
    .await?;
    Ok(json!({ "id": role.get("id"), "name": role.get("name") }))
}

pub async fn update_role(
    db: &PgPool,
    organization_id: Uuid,
    account_id: Uuid,
    role_id: &str,
    input: RoleInputDto,
) -> AppResult<Value> {
    let account = require_managed_account(db, organization_id, account_id).await?;
    let safe_role = assert_snowflake(role_id, "role ID")?;

    let mut body = serde_json::Map::new();
    if let Some(ref name) = input.name {
        let trimmed = name.trim();
        if !trimmed.is_empty() {
            body.insert(
                "name".to_string(),
                json!(trimmed.chars().take(100).collect::<String>()),
            );
        }
    }
    if input.colour.is_some() {
        let color = parse_colour_int(input.colour.as_deref())?.unwrap_or(0);
        body.insert("color".to_string(), json!(color));
    }
    if let Some(hoist) = input.show_separately {
        body.insert("hoist".to_string(), json!(hoist));
    }
    if let Some(mentionable) = input.mentionable {
        body.insert("mentionable".to_string(), json!(mentionable));
    }
    if let Some(ref perms) = input.permissions {
        body.insert(
            "permissions".to_string(),
            json!(to_permission_bits(Some(perms))?),
        );
    }
    if body.is_empty() {
        return Err(AppError::bad_request("Nothing to change."));
    }

    let role = discord_request(
        Method::PATCH,
        &format!("/guilds/{}/roles/{safe_role}", account.account_id),
        Some(Value::Object(body)),
        Some("Updated via Soocify"),
    )
    .await?;
    Ok(json!({ "id": role.get("id"), "name": role.get("name") }))
}

pub async fn delete_role(
    db: &PgPool,
    organization_id: Uuid,
    account_id: Uuid,
    role_id: &str,
) -> AppResult<Value> {
    let account = require_managed_account(db, organization_id, account_id).await?;
    let safe_role = assert_snowflake(role_id, "role ID")?;
    discord_request(
        Method::DELETE,
        &format!("/guilds/{}/roles/{safe_role}", account.account_id),
        None,
        Some("Deleted via Soocify"),
    )
    .await?;
    Ok(json!({ "ok": true }))
}

pub async fn post_rules(
    db: &PgPool,
    organization_id: Uuid,
    account_id: Uuid,
    input: PostRulesDto,
) -> AppResult<Value> {
    let account = require_managed_account(db, organization_id, account_id).await?;
    let rules: Vec<String> = input
        .rules
        .into_iter()
        .map(|r| r.trim().to_string())
        .filter(|r| !r.is_empty())
        .collect();
    if rules.is_empty() {
        return Err(AppError::bad_request("Give at least one rule."));
    }

    let target_channel = if let Some(cid) = input.channel_id.as_deref().filter(|s| !s.is_empty()) {
        assert_channel(&account, cid).await?;
        cid.to_string()
    } else {
        let all = discord_request(
            Method::GET,
            &format!("/guilds/{}/channels", account.account_id),
            None,
            None,
        )
        .await?;
        let existing = all.as_array().and_then(|arr| {
            arr.iter().find(|c| {
                c.get("type").and_then(Value::as_i64) == Some(0)
                    && c.get("name")
                        .and_then(Value::as_str)
                        .map(|n| n.eq_ignore_ascii_case("rules") || n.ends_with("-rules"))
                        .unwrap_or(false)
            })
        });
        if let Some(ch) = existing.and_then(|c| c.get("id").and_then(Value::as_str)) {
            ch.to_string()
        } else {
            let created = create_channel(
                db,
                organization_id,
                account_id,
                ChannelInputDto {
                    name: Some("rules".to_string()),
                    kind: Some("text".to_string()),
                    category_id: None,
                    topic: Some("Read these before posting.".to_string()),
                    slowmode_seconds: None,
                    nsfw: None,
                    position: Some(0),
                    private_to_role_ids: None,
                    read_only: Some(true),
                    posting_role_ids: None,
                },
            )
            .await?;
            created
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string()
        }
    };

    let title: String = input
        .title
        .as_deref()
        .unwrap_or("Server rules")
        .chars()
        .take(200)
        .collect();
    let mut lines = vec![format!("**{title}**"), String::new()];
    for (idx, rule) in rules.iter().enumerate() {
        lines.push(format!("**{}.** {rule}", idx + 1));
    }
    let body_text = lines.join("\n");
    if body_text.chars().count() > MAX_CONTENT {
        return Err(AppError::bad_request(
            "The rules are longer than one Discord message (2000 characters). Shorten them.",
        ));
    }

    let bot_id = env_non_empty("DISCORD_CLIENT_ID").unwrap_or_default();
    let pins = discord_request(
        Method::GET,
        &format!("/channels/{target_channel}/pins"),
        None,
        None,
    )
    .await
    .ok();

    let prev_id = pins
        .as_ref()
        .and_then(Value::as_array)
        .and_then(|arr| {
            arr.iter()
                .find(|m| m.pointer("/author/id").and_then(Value::as_str) == Some(bot_id.as_str()))
        })
        .and_then(|m| m.get("id").and_then(Value::as_str))
        .map(str::to_string);

    let (message_id, replaced) = if let Some(prev) = prev_id {
        discord_request(
            Method::PATCH,
            &format!("/channels/{target_channel}/messages/{prev}"),
            Some(json!({ "content": body_text })),
            None,
        )
        .await?;
        (prev, true)
    } else {
        let msg = discord_request(
            Method::POST,
            &format!("/channels/{target_channel}/messages"),
            Some(json!({
                "content": body_text,
                "allowed_mentions": { "parse": [] }
            })),
            None,
        )
        .await?;
        let mid = msg
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let _ = discord_request(
            Method::PUT,
            &format!("/channels/{target_channel}/pins/{mid}"),
            None,
            None,
        )
        .await;
        (mid, false)
    };

    let _ = discord_request(
        Method::PATCH,
        &format!("/guilds/{}", account.account_id),
        Some(json!({ "rules_channel_id": target_channel })),
        None,
    )
    .await;

    Ok(json!({
        "channelId": target_channel,
        "messageId": message_id,
        "url": message_url(&account.account_id, &target_channel, &message_id),
        "replaced": replaced,
    }))
}

pub async fn list_automod_rules(
    db: &PgPool,
    organization_id: Uuid,
    account_id: Uuid,
) -> AppResult<Value> {
    let account = require_account(db, organization_id, account_id).await?;
    let raw = discord_request(
        Method::GET,
        &format!("/guilds/{}/auto-moderation/rules", account.account_id),
        None,
        None,
    )
    .await?;

    let items: Vec<Value> = raw
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .map(|r| {
            let ttype = r.get("trigger_type").and_then(Value::as_i64).unwrap_or(0);
            let trigger = match ttype {
                1 => json!("keyword"),
                3 => json!("spam"),
                4 => json!("keyword_preset"),
                5 => json!("mention_spam"),
                6 => json!("member_profile"),
                other => json!(other),
            };
            let actions: Vec<Value> = r
                .get("actions")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .map(
                            |a| match a.get("type").and_then(Value::as_i64).unwrap_or(0) {
                                1 => json!("block"),
                                2 => json!("alert"),
                                3 => json!("timeout"),
                                4 => json!("block_interactions"),
                                other => json!(other),
                            },
                        )
                        .collect()
                })
                .unwrap_or_default();
            json!({
                "id": r.get("id"),
                "name": r.get("name"),
                "enabled": r.get("enabled"),
                "trigger": trigger,
                "keywords": r.pointer("/trigger_metadata/keyword_filter"),
                "mentionLimit": r.pointer("/trigger_metadata/mention_total_limit"),
                "actions": actions,
            })
        })
        .collect();
    Ok(Value::Array(items))
}

pub async fn create_automod_rule(
    db: &PgPool,
    organization_id: Uuid,
    account_id: Uuid,
    input: CreateAutoModDto,
) -> AppResult<Value> {
    let account = require_managed_account(db, organization_id, account_id).await?;
    let allow_list: Vec<String> = input.allow.unwrap_or_default();

    let (trigger_type, trigger_metadata, default_name) = match input.preset.as_str() {
        "block_words" => {
            let keywords: Vec<String> = input
                .keywords
                .unwrap_or_default()
                .into_iter()
                .take(1000)
                .map(|k| k.chars().take(60).collect())
                .collect();
            if keywords.is_empty() {
                return Err(AppError::bad_request(
                    "Give the words or phrases to block (use *word* to match inside words).",
                ));
            }
            (
                1,
                json!({
                    "keyword_filter": keywords,
                    "allow_list": allow_list.into_iter().take(100).collect::<Vec<_>>(),
                }),
                "Blocked words",
            )
        }
        "block_links" => (
            1,
            json!({
                "regex_patterns": ["https?://\\S+", "discord\\.gg/\\S+"],
                "allow_list": allow_list.into_iter().take(100).collect::<Vec<_>>(),
            }),
            "No links",
        ),
        "block_spam" => (3, json!({}), "Spam"),
        "block_profanity" => (
            4,
            json!({
                "presets": [1, 2, 3],
                "allow_list": allow_list.into_iter().take(1000).collect::<Vec<_>>(),
            }),
            "Profanity, sexual content and slurs",
        ),
        "block_mention_spam" => (
            5,
            json!({
                "mention_total_limit": input.mention_limit.unwrap_or(5).clamp(1, 50),
                "mention_raid_protection_enabled": true,
            }),
            "Mention spam",
        ),
        _ => {
            return Err(AppError::bad_request(
                "preset must be block_words, block_links, block_spam, block_profanity or block_mention_spam.",
            ));
        }
    };

    let mut actions = vec![json!({
        "type": 1,
        "metadata": { "custom_message": "Blocked by this server's rules." }
    })];
    if let Some(alert_cid) = input
        .alert_channel_id
        .as_deref()
        .filter(|s| !s.trim().is_empty())
    {
        assert_channel(&account, alert_cid).await?;
        actions.push(json!({ "type": 2, "metadata": { "channel_id": alert_cid } }));
    }
    if let Some(mins) = input.timeout_minutes.filter(|&m| m > 0) {
        if matches!(trigger_type, 1 | 5) {
            let secs = (mins as u64 * 60).clamp(60, 2_419_200);
            actions.push(json!({ "type": 3, "metadata": { "duration_seconds": secs } }));
        }
    }

    let rule_name: String = input
        .name
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(default_name)
        .chars()
        .take(100)
        .collect();

    let created = discord_request(
        Method::POST,
        &format!("/guilds/{}/auto-moderation/rules", account.account_id),
        Some(json!({
            "name": rule_name,
            "event_type": 1,
            "trigger_type": trigger_type,
            "trigger_metadata": trigger_metadata,
            "actions": actions,
            "enabled": true,
        })),
        Some("Created via Soocify"),
    )
    .await?;

    Ok(json!({ "id": created.get("id"), "name": created.get("name") }))
}

pub async fn delete_automod_rule(
    db: &PgPool,
    organization_id: Uuid,
    account_id: Uuid,
    rule_id: &str,
) -> AppResult<Value> {
    let account = require_managed_account(db, organization_id, account_id).await?;
    let safe_rule = assert_snowflake(rule_id, "AutoMod rule ID")?;
    discord_request(
        Method::DELETE,
        &format!(
            "/guilds/{}/auto-moderation/rules/{safe_rule}",
            account.account_id
        ),
        None,
        Some("Via Soocify"),
    )
    .await?;
    Ok(json!({ "ok": true }))
}

pub async fn update_server(
    db: &PgPool,
    organization_id: Uuid,
    account_id: Uuid,
    input: UpdateServerDto,
) -> AppResult<Value> {
    let account = require_managed_account(db, organization_id, account_id).await?;
    let mut body = serde_json::Map::new();
    if let Some(ref name) = input.name {
        let trimmed = name.trim();
        if !trimmed.is_empty() {
            body.insert(
                "name".to_string(),
                json!(trimmed.chars().take(100).collect::<String>()),
            );
        }
    }
    if let Some(ref desc) = input.description {
        body.insert(
            "description".to_string(),
            json!(desc.chars().take(120).collect::<String>()),
        );
    }
    if let Some(ref level_str) = input.verification_level {
        let level = match level_str.as_str() {
            "none" => 0,
            "low" => 1,
            "medium" => 2,
            "high" => 3,
            "highest" => 4,
            _ => {
                return Err(AppError::bad_request(
                    "verificationLevel must be none, low, medium, high or highest.",
                ));
            }
        };
        body.insert("verification_level".to_string(), json!(level));
    }
    if let Some(ref welcome) = input.welcome_channel_id {
        body.insert("system_channel_id".to_string(), json!(welcome));
    }
    if let Some(ref icon_url) = input.icon_url {
        let safe_url =
            crate::modules::content_sources::service::validate_public_url_async(icon_url).await?;
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|e| AppError::Internal(e.into()))?;
        let resp = client
            .get(safe_url)
            .send()
            .await
            .map_err(|e| AppError::bad_request(format!("Could not fetch icon: {e}")))?;
        let ct = resp
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("image/png")
            .split(';')
            .next()
            .unwrap_or("image/png")
            .to_string();
        if !matches!(
            ct.as_str(),
            "image/png" | "image/jpeg" | "image/jpg" | "image/gif" | "image/webp"
        ) {
            return Err(AppError::bad_request(
                "The icon must be a PNG, JPG, GIF or WEBP image.",
            ));
        }
        let bytes = resp
            .bytes()
            .await
            .map_err(|e| AppError::bad_request(format!("Could not read icon: {e}")))?;
        if bytes.len() > 8 * 1024 * 1024 {
            return Err(AppError::bad_request("Icon image must be 8 MB or smaller."));
        }
        body.insert(
            "icon".to_string(),
            json!(format!("data:{ct};base64,{}", BASE64_STD.encode(&bytes))),
        );
    }

    if body.is_empty() {
        return Err(AppError::bad_request("Nothing to change."));
    }

    let guild = discord_request(
        Method::PATCH,
        &format!("/guilds/{}", account.account_id),
        Some(Value::Object(body)),
        Some("Updated via Soocify"),
    )
    .await?;

    if let Some(new_name) = guild.get("name").and_then(Value::as_str) {
        if new_name != account.account_name {
            let _ = repo::update_guild_name(
                db,
                account.id,
                organization_id,
                &account.account_id,
                new_name,
            )
            .await;
        }
    }

    let level_label = match guild.get("verification_level").and_then(Value::as_i64) {
        Some(0) => "none",
        Some(1) => "low",
        Some(2) => "medium",
        Some(3) => "high",
        Some(4) => "highest",
        _ => "none",
    };

    Ok(json!({
        "name": guild.get("name"),
        "description": guild.get("description"),
        "verificationLevel": level_label,
    }))
}

pub async fn create_invite(
    db: &PgPool,
    organization_id: Uuid,
    account_id: Uuid,
    input: CreateInviteDto,
) -> AppResult<Value> {
    let account = require_account(db, organization_id, account_id).await?;
    let channel_id = input
        .channel_id
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| account.default_channel_id())
        .ok_or_else(|| AppError::bad_request("Choose a channel for the invite."))?;
    let safe_channel = assert_snowflake(channel_id, "channel ID")?;
    assert_channel(&account, safe_channel).await?;

    let hours = input.max_age_hours.unwrap_or(168).min(168);
    let max_uses = input.max_uses.unwrap_or(0);
    let invite = discord_request(
        Method::POST,
        &format!("/channels/{safe_channel}/invites"),
        Some(json!({
            "max_age": hours * 3600,
            "max_uses": max_uses,
            "unique": true,
        })),
        None,
    )
    .await?;

    let code = invite.get("code").and_then(Value::as_str).unwrap_or("");
    let expires_val = if hours == 0 {
        json!("never")
    } else {
        json!(hours)
    };
    let uses_val = match invite.get("max_uses").and_then(Value::as_u64).unwrap_or(0) {
        0 => json!("unlimited"),
        n => json!(n),
    };
    Ok(json!({
        "url": format!("https://discord.gg/{code}"),
        "expiresInHours": expires_val,
        "maxUses": uses_val,
    }))
}

// ---------------------------------------------------------------------------
// Internal Discord REST Helpers
// ---------------------------------------------------------------------------

async fn require_account(
    db: &PgPool,
    organization_id: Uuid,
    account_id: Uuid,
) -> AppResult<DiscordAccountRow> {
    repo::find_discord_account(db, organization_id, account_id)
        .await?
        .ok_or_else(|| {
            AppError::not_found("That Discord server is not connected to this workspace.")
        })
}

async fn require_managed_account(
    db: &PgPool,
    organization_id: Uuid,
    account_id: Uuid,
) -> AppResult<DiscordAccountRow> {
    let account = require_account(db, organization_id, account_id).await?;
    if !account.manage_enabled() {
        return Err(AppError::forbidden(
            "Server management is off for this Discord server. Reconnect it in Soocify with \"Allow server management\" switched on.",
        ));
    }
    Ok(account)
}

async fn assert_channel(account: &DiscordAccountRow, channel_id: &str) -> AppResult<Value> {
    let safe_id = assert_snowflake(channel_id, "channel ID")?;
    let channel = discord_request(Method::GET, &format!("/channels/{safe_id}"), None, None).await?;
    if channel.get("guild_id").and_then(Value::as_str) != Some(account.account_id.as_str()) {
        return Err(AppError::bad_request("That channel is not in this server."));
    }
    Ok(channel)
}

fn extract_postable_channels(raw: &Value) -> Vec<(String, String, i64, Option<String>, i64)> {
    let mut list: Vec<(String, String, i64, Option<String>, i64)> = raw
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|c| {
            let ctype = c.get("type").and_then(Value::as_i64)?;
            if ctype != 0 && ctype != 5 {
                return None;
            }
            let id = c.get("id").and_then(Value::as_str)?.to_string();
            let name = c.get("name").and_then(Value::as_str)?.to_string();
            let parent_id = c
                .get("parent_id")
                .and_then(Value::as_str)
                .map(str::to_string);
            let position = c.get("position").and_then(Value::as_i64).unwrap_or(0);
            Some((id, name, ctype, parent_id, position))
        })
        .collect();
    list.sort_by_key(|c| c.4);
    list
}

fn build_overwrites(guild_id: &str, input: &ChannelInputDto) -> Vec<Value> {
    let view = pbit(10);
    let send = pbit(11) | pbit(38) | pbit(35);
    let mut overwrites: Vec<(String, u8, u64, u64)> = Vec::new();

    if let Some(ref roles) = input.private_to_role_ids {
        if !roles.is_empty() {
            overwrites.push((guild_id.to_string(), 0, 0, view));
            for rid in roles {
                overwrites.push((rid.clone(), 0, view, 0));
            }
        }
    }

    if input.read_only == Some(true) {
        if let Some(ev) = overwrites.iter_mut().find(|o| o.0 == guild_id) {
            ev.3 |= send;
        } else {
            overwrites.push((guild_id.to_string(), 0, 0, send));
        }
        if let Some(ref posting) = input.posting_role_ids {
            for rid in posting {
                if let Some(ex) = overwrites.iter_mut().find(|o| &o.0 == rid) {
                    ex.2 |= send;
                } else {
                    overwrites.push((rid.clone(), 0, send, 0));
                }
            }
        }
    }

    if !overwrites.is_empty() {
        if let Some(bot_id) = env_non_empty("DISCORD_CLIENT_ID") {
            overwrites.push((bot_id, 1, view | send | pbit(13) | pbit(51), 0));
        }
    }

    overwrites
        .into_iter()
        .map(|(id, kind, allow, deny)| {
            json!({
                "id": id,
                "type": kind,
                "allow": allow.to_string(),
                "deny": deny.to_string(),
            })
        })
        .collect()
}

fn message_url(guild_id: &str, channel_id: &str, message_id: &str) -> String {
    format!("https://discord.com/channels/{guild_id}/{channel_id}/{message_id}")
}

async fn discord_request(
    method: Method,
    path: &str,
    body: Option<Value>,
    reason: Option<&str>,
) -> AppResult<Value> {
    if !path.starts_with('/')
        || path.contains("..")
        || path.contains('\\')
        || path.contains('#')
        || path.contains('\r')
        || path.contains('\n')
    {
        return Err(AppError::bad_request("Invalid Discord API path."));
    }

    let token = env_non_empty("DISCORD_BOT_TOKEN").ok_or_else(|| {
        AppError::bad_request(
            "Discord is not configured on this server. Set DISCORD_BOT_TOKEN and DISCORD_CLIENT_ID.",
        )
    })?;

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| AppError::Internal(e.into()))?;

    let url = format!("{DISCORD_API}{path}");

    for attempt in 0..3 {
        let mut req = client
            .request(method.clone(), &url)
            .header("Authorization", format!("Bot {token}"))
            .header("User-Agent", "SoocifyBot (https://soocify.com, 1.0)");

        if let Some(r) = reason {
            let encoded: String = percent_encode(r).chars().take(500).collect();
            req = req.header("X-Audit-Log-Reason", encoded);
        }
        if let Some(ref payload) = body {
            req = req.json(payload);
        }

        let resp = req
            .send()
            .await
            .map_err(|e| AppError::bad_request(format!("Discord request failed: {e}")))?;

        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        let parsed: Value = serde_json::from_str(&text).unwrap_or(Value::Null);

        if status.as_u16() == 429 && attempt < 2 {
            let retry_after = parsed
                .get("retry_after")
                .and_then(Value::as_f64)
                .unwrap_or(1.0);
            let wait_ms = ((retry_after * 1000.0).ceil() as u64).min(10_000);
            tokio::time::sleep(Duration::from_millis(wait_ms)).await;
            continue;
        }

        if status.is_success() {
            return Ok(parsed);
        }

        let api_msg = parsed.get("message").and_then(Value::as_str);
        return match status.as_u16() {
            403 => Err(AppError::forbidden(format!(
                "Discord refused: the Soocify bot is missing a permission in this server or channel ({}).",
                api_msg.unwrap_or("Missing Permissions")
            ))),
            404 => Err(AppError::not_found(format!(
                "Discord could not find that {}. The bot may have been removed from the server.",
                api_msg
                    .map(|m| m.trim_start_matches("Unknown ").to_ascii_lowercase())
                    .unwrap_or_else(|| "item".to_string())
            ))),
            _ => Err(AppError::bad_request(
                api_msg
                    .map(|m| format!("Discord: {m}"))
                    .unwrap_or_else(|| format!("Discord request failed (HTTP {})", status.as_u16())),
            )),
        };
    }

    Err(AppError::bad_request(
        "Discord kept rate-limiting the request. Try again in a minute.",
    ))
}

fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use chrono::Utc;
    use uuid::Uuid;

    use super::{assert_snowflake, parse_colour_int, sign_state, to_permission_bits, verify_state};
    use crate::modules::discord::model::DiscordOAuthState;

    #[test]
    fn validates_discord_snowflakes() {
        assert_eq!(
            assert_snowflake("123456789012345678", "channel ID").unwrap(),
            "123456789012345678"
        );
        assert!(assert_snowflake("12345", "channel ID").is_err());
        assert!(assert_snowflake("abc123456789012345", "channel ID").is_err());
    }

    #[test]
    fn computes_permission_bitmasks_and_colours() {
        let bits = to_permission_bits(Some(&[
            "view_channel".to_string(),
            "send_messages".to_string(),
        ]))
        .unwrap();
        assert_eq!(bits, ((1u64 << 10) | (1u64 << 11)).to_string());
        assert!(to_permission_bits(Some(&["not_a_perm".to_string()])).is_err());

        assert_eq!(parse_colour_int(Some("#5865F2")).unwrap(), Some(0x5865F2));
        assert!(parse_colour_int(Some("invalid")).is_err());
    }

    #[test]
    fn signs_and_verifies_oauth_state() {
        let secret = "test-discord-secret";
        let state_obj = DiscordOAuthState {
            o: Uuid::new_v4(),
            u: Uuid::new_v4(),
            c: None,
            m: true,
            n: "abcd1234".to_string(),
            t: Utc::now().timestamp_millis(),
        };
        let signed = sign_state(secret, &state_obj).unwrap();
        let verified = verify_state(secret, &signed).unwrap();
        assert_eq!(verified.o, state_obj.o);
        assert!(verified.m);
        assert!(verify_state("wrong-secret", &signed).is_err());
    }
}
