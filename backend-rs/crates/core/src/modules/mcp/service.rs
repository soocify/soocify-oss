use chrono::{DateTime, Utc};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use uuid::Uuid;

use crate::{auth::resolve_session_user, config::AppConfig};

use super::{
    dto::{rpc_error, rpc_result, JsonRpcRequest, RpcExecutionResult, ToolSpec, PROTOCOL_VERSION},
    model::{CategorySlotRow, CreateDraftPostParams, McpCaller, SchedulePostParams},
    repo,
};

pub fn tool_specs() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: "get_workspace",
            scope: "posts:read",
            description: "Get the current workspace name, timezone, and current UTC timestamp. Check this before scheduling posts.",
            input_schema: || json!({
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "list_social_accounts",
            scope: "social_accounts:read",
            description: "List social accounts connected to this Soocify workspace with platform, display name, and status.",
            input_schema: || json!({
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "list_posts",
            scope: "posts:read",
            description: "List posts in this workspace, optionally filtered by status (draft, pending_approval, approved, scheduled, published, failed).",
            input_schema: || json!({
                "type": "object",
                "properties": {
                    "status": {
                        "type": "string",
                        "enum": ["draft", "pending_approval", "approved", "rejected", "scheduled", "published", "failed", "partially_published", "archived"],
                        "description": "Filter by post status."
                    },
                    "limit": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 100,
                        "description": "Maximum number of posts to return (default 25)."
                    }
                },
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "create_post",
            scope: "posts:write",
            description: "Create a new post saved as a DRAFT only (never auto-published). A human reviews and publishes or schedules it in Soocify.",
            input_schema: || json!({
                "type": "object",
                "properties": {
                    "content": { "type": "string", "description": "The post body text." },
                    "title": { "type": "string", "description": "Internal title (not published)." },
                    "contentType": {
                        "type": "string",
                        "enum": ["text", "image", "video", "carousel", "story", "reel"],
                        "description": "Defaults to text."
                    },
                    "mediaUrls": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Media URLs attached to the post."
                    },
                    "hashtags": {
                        "type": "array",
                        "items": { "type": "string" }
                    },
                    "linkUrl": { "type": "string" },
                    "firstComment": { "type": "string" },
                    "categoryId": { "type": "string", "description": "Optional content category UUID." },
                    "socialAccountIds": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Target social account UUIDs from list_social_accounts."
                    },
                    "platforms": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Alias for socialAccountIds."
                    }
                },
                "required": ["content"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "schedule_post",
            scope: "posts:schedule",
            description: "Create and schedule a post for a specific ISO 8601 timestamp on target social accounts.",
            input_schema: || json!({
                "type": "object",
                "properties": {
                    "content": { "type": "string", "description": "The post body text." },
                    "title": { "type": "string", "description": "Internal title." },
                    "scheduledFor": {
                        "type": "string",
                        "description": "ISO 8601 UTC timestamp, e.g. 2026-12-30T14:00:00Z."
                    },
                    "platforms": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Social account UUIDs from list_social_accounts."
                    },
                    "socialAccountIds": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Alias for platforms."
                    },
                    "mediaUrls": {
                        "type": "array",
                        "items": { "type": "string" }
                    },
                    "timezone": { "type": "string", "description": "IANA timezone (defaults to workspace timezone)." },
                    "frequency": {
                        "type": "string",
                        "enum": ["once", "daily", "weekly", "monthly", "custom"],
                        "description": "Defaults to once."
                    },
                    "categoryId": { "type": "string" },
                    "firstComment": { "type": "string" },
                    "linkUrl": { "type": "string" }
                },
                "required": ["content", "scheduledFor"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "list_content_categories",
            scope: "categories:read",
            description: "List content categories and their configured posting time slots for this workspace.",
            input_schema: || json!({
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: "list_short_links",
            scope: "posts:read",
            description: "List tracked short links created in this workspace along with click statistics.",
            input_schema: || json!({
                "type": "object",
                "properties": {
                    "limit": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 200,
                        "description": "Maximum number of links to return (default 50)."
                    }
                },
                "additionalProperties": false
            }),
        },
    ]
}

pub fn tool_list_json() -> Vec<Value> {
    tool_specs()
        .into_iter()
        .map(|spec| {
            json!({
                "name": spec.name,
                "description": spec.description,
                "inputSchema": (spec.input_schema)(),
            })
        })
        .collect()
}

pub fn describe_metadata() -> Value {
    let tool_names: Vec<&str> = tool_specs().into_iter().map(|t| t.name).collect();
    json!({
        "name": "soocify",
        "version": "1.0.0",
        "protocolVersion": PROTOCOL_VERSION,
        "transport": "streamable-http",
        "capabilities": {
            "tools": { "listChanged": false }
        },
        "authentication": "Authorization: Bearer <Soocify API key or JWT>",
        "tools": tool_names,
    })
}

pub async fn authenticate_token(
    pool: &PgPool,
    config: &AppConfig,
    token: Option<&str>,
) -> Result<McpCaller, String> {
    let token = token.ok_or_else(|| "Missing Authorization: Bearer token".to_string())?;

    if token.starts_with("sk_") {
        let key_hash = sha256_hex(token);
        let row = repo::find_active_api_key(pool, &key_hash)
            .await
            .map_err(|e| format!("Authentication lookup failed: {e}"))?;

        let row = row.ok_or_else(|| "Invalid or revoked API key".to_string())?;
        if let Some(exp) = row.expires_at {
            if exp < Utc::now() {
                return Err("API key has expired".to_string());
            }
        }

        // Fire-and-forget last_used_at update
        let bg_pool = pool.clone();
        let key_id = row.id;
        tokio::spawn(async move {
            let _ = repo::touch_api_key_last_used(&bg_pool, key_id).await;
        });

        return Ok(McpCaller {
            organization_id: row.organization_id,
            user_id: row.created_by_id,
            scopes: row.scopes,
        });
    }

    // Standard Bearer JWT fallback
    let user = resolve_session_user(pool, config, token)
        .await
        .map_err(|_| "Invalid or expired Bearer token".to_string())?;

    Ok(McpCaller {
        organization_id: user.organization_id,
        user_id: Some(user.id),
        scopes: vec!["*".to_string()],
    })
}

pub async fn handle_rpc_payload(
    pool: &PgPool,
    config: &AppConfig,
    caller: &McpCaller,
    body: Value,
) -> RpcExecutionResult {
    let mut changed_events = Vec::new();

    if let Some(batch) = body.as_array() {
        let mut replies = Vec::new();
        for item in batch {
            if let Some(reply) =
                dispatch_single(pool, config, caller, item.clone(), &mut changed_events).await
            {
                replies.push(reply);
            }
        }
        return RpcExecutionResult {
            body: Value::Array(replies),
            changed_events,
        };
    }

    let reply = dispatch_single(pool, config, caller, body, &mut changed_events)
        .await
        .unwrap_or(Value::Null);

    RpcExecutionResult {
        body: reply,
        changed_events,
    }
}

async fn dispatch_single(
    pool: &PgPool,
    config: &AppConfig,
    caller: &McpCaller,
    raw: Value,
    changed_events: &mut Vec<&'static [&'static str]>,
) -> Option<Value> {
    let req: JsonRpcRequest = match serde_json::from_value(raw) {
        Ok(r) => r,
        Err(_) => {
            return Some(rpc_error(
                Value::Null,
                -32600,
                "Invalid JSON-RPC 2.0 request".to_string(),
            ));
        }
    };

    let is_notification = req.id.is_none() || matches!(req.id, Some(Value::Null));
    let id = req.id.clone().unwrap_or(Value::Null);

    match req.method.as_str() {
        "initialize" => Some(rpc_result(
            id,
            json!({
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {
                    "tools": { "listChanged": false }
                },
                "serverInfo": {
                    "name": "soocify",
                    "title": "Soocify",
                    "version": "1.0.0",
                    "websiteUrl": config.frontend_url,
                },
                "instructions": "Soocify manages social media publishing. Call get_workspace for the workspace timezone and list_social_accounts to discover connected accounts. create_post saves a draft only; schedule_post schedules a post for publishing.",
            }),
        )),

        "notifications/initialized" => None,

        "ping" => Some(rpc_result(id, json!({}))),

        "tools/list" => Some(rpc_result(
            id,
            json!({
                "tools": tool_list_json(),
            }),
        )),

        "tools/call" => {
            let params = req.params.unwrap_or_else(|| json!({}));
            let tool_name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));

            match execute_tool(pool, config, caller, tool_name, &args, changed_events).await {
                Ok(result) => {
                    let text = serde_json::to_string_pretty(&result)
                        .unwrap_or_else(|_| result.to_string());
                    Some(rpc_result(
                        id,
                        json!({
                            "content": [
                                { "type": "text", "text": text }
                            ]
                        }),
                    ))
                }
                Err(err_msg) => {
                    tracing::warn!(tool = %tool_name, error = %err_msg, "MCP tool call failed");
                    Some(rpc_result(
                        id,
                        json!({
                            "isError": true,
                            "content": [
                                { "type": "text", "text": err_msg }
                            ]
                        }),
                    ))
                }
            }
        }

        other => {
            if is_notification {
                None
            } else {
                Some(rpc_error(id, -32601, format!("Method not found: {other}")))
            }
        }
    }
}

async fn execute_tool(
    pool: &PgPool,
    config: &AppConfig,
    caller: &McpCaller,
    name: &str,
    args: &Value,
    changed_events: &mut Vec<&'static [&'static str]>,
) -> Result<Value, String> {
    // Allow "list_categories" as an alias for "list_content_categories"
    let canonical = if name == "list_categories" {
        "list_content_categories"
    } else {
        name
    };

    let spec = tool_specs()
        .into_iter()
        .find(|t| t.name == canonical)
        .ok_or_else(|| format!("Unknown tool: {name}"))?;

    caller.assert_scope(spec.scope)?;

    match canonical {
        "get_workspace" => tool_get_workspace(pool, caller).await,
        "list_social_accounts" => tool_list_social_accounts(pool, caller).await,
        "list_posts" => tool_list_posts(pool, caller, args).await,
        "create_post" => {
            let res = tool_create_post(pool, caller, args).await?;
            changed_events.push(&["posts"]);
            Ok(res)
        }
        "schedule_post" => {
            let res = tool_schedule_post(pool, caller, args).await?;
            changed_events.push(&["posts", "schedules"]);
            Ok(res)
        }
        "list_content_categories" => tool_list_content_categories(pool, caller).await,
        "list_short_links" => tool_list_short_links(pool, config, caller, args).await,
        _ => Err(format!("Tool {name} is not implemented")),
    }
}

async fn tool_get_workspace(pool: &PgPool, caller: &McpCaller) -> Result<Value, String> {
    let row = repo::find_workspace(pool, caller.organization_id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Workspace not found".to_string())?;

    Ok(json!({
        "id": row.id,
        "name": row.name,
        "slug": row.slug,
        "accountType": row.account_type,
        "timezone": row.timezone,
        "language": row.language,
        "website": row.website,
        "currentUtcTime": Utc::now().to_rfc3339(),
        "note": "Schedule timestamps in ISO 8601 format (UTC or with explicit offset).",
    }))
}

async fn tool_list_social_accounts(pool: &PgPool, caller: &McpCaller) -> Result<Value, String> {
    let rows = repo::list_social_accounts(pool, caller.organization_id)
        .await
        .map_err(|e| e.to_string())?;

    serde_json::to_value(rows).map_err(|e| e.to_string())
}

async fn tool_list_posts(pool: &PgPool, caller: &McpCaller, args: &Value) -> Result<Value, String> {
    let status = args
        .get("status")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let limit = args
        .get("limit")
        .and_then(Value::as_i64)
        .unwrap_or(25)
        .clamp(1, 100);

    let rows = repo::list_posts(pool, caller.organization_id, status, limit)
        .await
        .map_err(|e| e.to_string())?;

    serde_json::to_value(rows).map_err(|e| e.to_string())
}

async fn tool_create_post(
    pool: &PgPool,
    caller: &McpCaller,
    args: &Value,
) -> Result<Value, String> {
    let content = args
        .get("content")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "content is required".to_string())?;

    let title = args
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let content_type = normalize_content_type(args.get("contentType").and_then(Value::as_str));
    let media_urls = extract_string_array(args.get("mediaUrls"));
    let hashtags = extract_string_array(args.get("hashtags"));
    let link_url = args
        .get("linkUrl")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let first_comment = args
        .get("firstComment")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let category_id = parse_optional_uuid(args.get("categoryId"), "categoryId")?;
    let account_ids = extract_uuid_array(
        args.get("socialAccountIds")
            .or_else(|| args.get("platforms")),
        "socialAccountIds",
    )?;

    let (post, attached_accounts) = repo::create_draft_post_with_platforms(
        pool,
        CreateDraftPostParams {
            organization_id: caller.organization_id,
            user_id: caller.user_id,
            title,
            content,
            content_type,
            media_urls,
            hashtags,
            link_url,
            category_id,
            first_comment,
            account_ids,
        },
    )
    .await
    .map_err(|e| e.to_string())?;

    Ok(json!({
        "post": post,
        "platforms": attached_accounts,
        "note": "Saved as draft. Review and publish or schedule it in Soocify.",
    }))
}

async fn tool_schedule_post(
    pool: &PgPool,
    caller: &McpCaller,
    args: &Value,
) -> Result<Value, String> {
    let content = args
        .get("content")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "content is required".to_string())?;

    let scheduled_for_raw = args
        .get("scheduledFor")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "scheduledFor (ISO 8601 timestamp) is required".to_string())?;

    let scheduled_for: DateTime<Utc> = DateTime::parse_from_rfc3339(scheduled_for_raw)
        .map(|dt| dt.with_timezone(&Utc))
        .map_err(|_| {
            "scheduledFor must be a valid RFC 3339 / ISO 8601 timestamp (e.g. 2026-12-30T14:00:00Z)"
                .to_string()
        })?;

    let title = args
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let media_urls = extract_string_array(args.get("mediaUrls"));
    let link_url = args
        .get("linkUrl")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let first_comment = args
        .get("firstComment")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let category_id = parse_optional_uuid(args.get("categoryId"), "categoryId")?;
    let account_ids = extract_uuid_array(
        args.get("platforms")
            .or_else(|| args.get("socialAccountIds")),
        "platforms",
    )?;
    let frequency = normalize_frequency(args.get("frequency").and_then(Value::as_str));

    let workspace_tz = repo::find_workspace_timezone(pool, caller.organization_id)
        .await
        .map_err(|e| e.to_string())?
        .unwrap_or_else(|| "UTC".to_string());

    let timezone = args
        .get("timezone")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or(workspace_tz);

    let (post_id, schedule_id, attached_accounts) = repo::schedule_post_with_platforms(
        pool,
        SchedulePostParams {
            organization_id: caller.organization_id,
            user_id: caller.user_id,
            title: title.clone(),
            content,
            media_urls,
            link_url,
            category_id,
            first_comment,
            scheduled_for,
            timezone: &timezone,
            frequency,
            account_ids,
        },
    )
    .await
    .map_err(|e| e.to_string())?;

    Ok(json!({
        "postId": post_id,
        "scheduleId": schedule_id,
        "status": "scheduled",
        "title": title,
        "content": content,
        "scheduledFor": scheduled_for.to_rfc3339(),
        "timezone": timezone,
        "frequency": frequency,
        "platforms": attached_accounts,
    }))
}

async fn tool_list_content_categories(pool: &PgPool, caller: &McpCaller) -> Result<Value, String> {
    let categories = repo::list_content_categories(pool, caller.organization_id)
        .await
        .map_err(|e| e.to_string())?;

    let cat_ids: Vec<Uuid> = categories.iter().map(|c| c.id).collect();
    let slots = if cat_ids.is_empty() {
        Vec::new()
    } else {
        repo::list_category_slots(pool, &cat_ids)
            .await
            .map_err(|e| e.to_string())?
    };

    let out: Vec<Value> = categories
        .into_iter()
        .map(|cat| {
            let cat_slots: Vec<&CategorySlotRow> =
                slots.iter().filter(|s| s.category_id == cat.id).collect();
            json!({
                "id": cat.id,
                "name": cat.name,
                "description": cat.description,
                "color": cat.color,
                "recycle": cat.recycle,
                "isActive": cat.is_active,
                "sortOrder": cat.sort_order,
                "slots": cat_slots,
            })
        })
        .collect();

    Ok(Value::Array(out))
}

async fn tool_list_short_links(
    pool: &PgPool,
    config: &AppConfig,
    caller: &McpCaller,
    args: &Value,
) -> Result<Value, String> {
    let limit = args
        .get("limit")
        .and_then(Value::as_i64)
        .unwrap_or(50)
        .clamp(1, 200);

    let rows = repo::list_short_links(pool, caller.organization_id, limit)
        .await
        .map_err(|e| e.to_string())?;

    let api_url = config.api_url.trim_end_matches('/');
    let out: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            json!({
                "id": r.id,
                "code": r.code,
                "shortUrl": format!("{api_url}/s/{}", r.code),
                "targetUrl": r.target_url,
                "originalUrl": r.original_url,
                "postId": r.post_id,
                "label": r.label,
                "clickCount": r.click_count,
                "lastClickedAt": r.last_clicked_at,
                "isActive": r.is_active,
                "createdAt": r.created_at,
            })
        })
        .collect();

    Ok(Value::Array(out))
}

fn sha256_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    hex::encode(hasher.finalize())
}

fn extract_string_array(val: Option<&Value>) -> Option<Vec<String>> {
    val.and_then(Value::as_array).map(|arr| {
        arr.iter()
            .filter_map(Value::as_str)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect()
    })
}

fn parse_optional_uuid(val: Option<&Value>, field: &str) -> Result<Option<Uuid>, String> {
    let Some(s) = val
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return Ok(None);
    };
    Uuid::parse_str(s)
        .map(Some)
        .map_err(|_| format!("{field} must be a valid UUID"))
}

fn extract_uuid_array(val: Option<&Value>, field: &str) -> Result<Vec<Uuid>, String> {
    let Some(arr) = val.and_then(Value::as_array) else {
        return Ok(Vec::new());
    };
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let s = item
            .as_str()
            .ok_or_else(|| format!("{field} items must be UUID strings"))?;
        let id = Uuid::parse_str(s.trim()).map_err(|_| format!("Invalid UUID '{s}' in {field}"))?;
        out.push(id);
    }
    Ok(out)
}

fn normalize_content_type(raw: Option<&str>) -> &'static str {
    match raw.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
        Some("image") => "image",
        Some("video") => "video",
        Some("carousel") => "carousel",
        Some("story") => "story",
        Some("reel") => "reel",
        _ => "text",
    }
}

fn normalize_frequency(raw: Option<&str>) -> &'static str {
    match raw.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
        Some("daily") => "daily",
        Some("weekly") => "weekly",
        Some("monthly") => "monthly",
        Some("custom") => "custom",
        _ => "once",
    }
}
