use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use serde_json::{json, Value};
use sqlx::PgPool;
use uuid::Uuid;

use crate::error::{AppError, AppResult};

use super::{
    dto::{
        AiConversationView, AiMessageView, AiPendingActionView, AiTranscriptView,
        CreateConversationDto, SendMessageDto,
    },
    model::{
        AiChatProviderConfig, AiChatProviderKind, ProviderToolCall, ProviderTurnResult,
        TokenUsageAccumulator,
    },
    repo,
};

const MAX_TOOL_ROUNDS: usize = 4;

const MUTATING_TOOLS: &[&str] = &["create_category", "generate_content", "schedule_post"];

pub fn is_mutating(tool: &str) -> bool {
    MUTATING_TOOLS.contains(&tool)
}

pub fn describe_settled(status: &str) -> String {
    match status {
        "confirmed" => "That action has already run.".to_string(),
        "rejected" => "That action was already dismissed.".to_string(),
        "failed" => {
            "That action already failed, so it cannot be run again. Ask for it afresh.".to_string()
        }
        other => format!("That action is no longer pending ({other})."),
    }
}

pub fn summarise_action(tool: &str, args: &Value) -> String {
    match tool {
        "create_category" => {
            let name = args
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("Untitled");
            let desc = args
                .get("description")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .map(|d| format!(" — {d}"))
                .unwrap_or_default();
            format!("Create a category called \"{name}\"{desc}.")
        }
        "generate_content" => {
            let variants = args.get("variants").and_then(Value::as_i64).unwrap_or(1);
            let modality = args
                .get("modality")
                .and_then(Value::as_str)
                .unwrap_or("text");
            let kind = if modality == "image" {
                "image"
            } else {
                "caption"
            };
            let platform = args
                .get("platform")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(|p| format!(" for {p}"))
                .unwrap_or_default();
            let prompt: String = args
                .get("prompt")
                .and_then(Value::as_str)
                .unwrap_or("")
                .chars()
                .take(120)
                .collect();
            let count_prefix = if variants > 1 {
                format!("{variants} ")
            } else {
                String::new()
            };
            format!("Generate {count_prefix}{kind}{platform}: \"{prompt}\". This spends credits.")
        }
        "schedule_post" => {
            let scheduled_for = args
                .get("scheduledFor")
                .and_then(Value::as_str)
                .unwrap_or("the requested time");
            let count = args
                .get("socialAccountIds")
                .and_then(Value::as_array)
                .map(Vec::len)
                .unwrap_or(0);
            let media_note = if args
                .get("attachGenerationId")
                .and_then(Value::as_str)
                .is_some()
            {
                " with 1 image(s)"
            } else {
                ""
            };
            let content: String = args
                .get("content")
                .and_then(Value::as_str)
                .unwrap_or("")
                .chars()
                .take(120)
                .collect();
            format!(
                "Schedule a post for {scheduled_for} to {count} account(s){media_note}: \"{content}\"."
            )
        }
        other => format!("Run {other}."),
    }
}

pub fn chat_tools_schema() -> Value {
    json!([
        {
            "type": "function",
            "function": {
                "name": "list_social_accounts",
                "description": "The social accounts connected to this organization, with their id, platform and name.",
                "parameters": { "type": "object", "properties": {}, "required": [] }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "list_categories",
                "description": "The content categories (queues) this organization has, with ids and names.",
                "parameters": { "type": "object", "properties": {}, "required": [] }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "list_recent_posts",
                "description": "This organization's ten most recent posts, with their text and status.",
                "parameters": { "type": "object", "properties": {}, "required": [] }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "list_post_templates",
                "description": "This organization's AI prompt/post templates.",
                "parameters": { "type": "object", "properties": {}, "required": [] }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "read_brand_profile",
                "description": "The organization's brand parameters: voice, audience, industry, languages, banned words and call to action.",
                "parameters": { "type": "object", "properties": {}, "required": [] }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "create_category",
                "description": "Propose creating a content category. Requires the user to confirm.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "name": { "type": "string" },
                        "description": { "type": "string" },
                        "color": { "type": "string" }
                    },
                    "required": ["name"]
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "generate_content",
                "description": "Propose generating a caption or an image. Requires the user to confirm.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "modality": { "type": "string", "enum": ["text", "image"] },
                        "prompt": { "type": "string" },
                        "platform": { "type": "string" },
                        "variants": { "type": "integer", "minimum": 1, "maximum": 4 },
                        "templateId": { "type": "string" }
                    },
                    "required": ["modality", "prompt"]
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "schedule_post",
                "description": "Propose scheduling a post. Requires the user to confirm.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "title": { "type": "string" },
                        "content": { "type": "string" },
                        "scheduledFor": { "type": "string" },
                        "socialAccountIds": { "type": "array", "items": { "type": "string" } },
                        "categoryId": { "type": "string" },
                        "attachGenerationId": { "type": "string" }
                    },
                    "required": ["content", "scheduledFor", "socialAccountIds"]
                }
            }
        }
    ])
}

pub async fn list_conversations(
    db: &PgPool,
    organization_id: Uuid,
) -> AppResult<Vec<AiConversationView>> {
    repo::list_conversations(db, organization_id, 50).await
}

pub async fn create_conversation(
    db: &PgPool,
    organization_id: Uuid,
    user_id: Uuid,
    body: CreateConversationDto,
) -> AppResult<AiConversationView> {
    let title = body
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(200).collect::<String>());
    repo::create_conversation(db, organization_id, Some(user_id), title.as_deref()).await
}

pub async fn get_transcript(
    db: &PgPool,
    organization_id: Uuid,
    conversation_id: Uuid,
) -> AppResult<AiTranscriptView> {
    let conversation = repo::find_conversation(db, organization_id, conversation_id)
        .await?
        .ok_or_else(|| AppError::not_found("Conversation not found"))?;
    let messages = repo::list_messages(db, conversation.id).await?;
    let actions = repo::list_actions(db, conversation.id).await?;
    Ok(AiTranscriptView {
        conversation,
        messages,
        actions,
    })
}

pub async fn delete_conversation(
    db: &PgPool,
    organization_id: Uuid,
    conversation_id: Uuid,
) -> AppResult<()> {
    let deleted = repo::delete_conversation(db, organization_id, conversation_id).await?;
    if deleted == 0 {
        return Err(AppError::not_found("Conversation not found"));
    }
    Ok(())
}

pub async fn send_message(
    db: &PgPool,
    organization_id: Uuid,
    user_id: Uuid,
    body: SendMessageDto,
) -> AppResult<AiTranscriptView> {
    let message_text = body.message.trim();
    if message_text.is_empty() {
        return Err(AppError::bad_request("Message is required"));
    }

    let conversation = if let Some(conv_id) = body.conversation_id {
        repo::find_conversation(db, organization_id, conv_id)
            .await?
            .ok_or_else(|| AppError::not_found("Conversation not found"))?
    } else {
        let title: String = message_text.chars().take(200).collect();
        repo::create_conversation(db, organization_id, Some(user_id), Some(&title)).await?
    };

    repo::insert_message(db, conversation.id, "user", Some(message_text), None, None).await?;

    run_turns(db, conversation.id, organization_id, Some(user_id)).await?;
    repo::touch_conversation(db, conversation.id).await?;

    get_transcript(db, organization_id, conversation.id).await
}

pub async fn remember_always_allow(
    db: &PgPool,
    organization_id: Uuid,
    action_id: Uuid,
) -> AppResult<()> {
    if let Some(action) = repo::find_action(db, organization_id, action_id).await? {
        repo::add_auto_approve_tool(db, organization_id, &action.tool).await?;
    }
    Ok(())
}

pub async fn confirm_action(
    db: &PgPool,
    organization_id: Uuid,
    user_id: Uuid,
    action_id: Uuid,
) -> AppResult<AiPendingActionView> {
    let action = repo::find_action(db, organization_id, action_id)
        .await?
        .ok_or_else(|| AppError::not_found("Action not found"))?;
    if action.status != "pending" {
        return Err(AppError::bad_request(describe_settled(&action.status)));
    }

    match execute_action(db, organization_id, Some(user_id), &action).await {
        Ok(result) => {
            let settled =
                repo::settle_action(db, action.id, "confirmed", Some(&result), None).await?;
            if let Some(ref tc_id) = settled.tool_call_id {
                let payload = json!({ "status": "approved_and_done", "result": result });
                let _ = repo::update_tool_message_content(
                    db,
                    settled.conversation_id,
                    tc_id,
                    &payload.to_string(),
                )
                .await;
            }
            if let Err(err) =
                run_turns(db, settled.conversation_id, organization_id, Some(user_id)).await
            {
                tracing::warn!(error = %err, action_id = %settled.id, "Could not run closing assistant turn");
            }
            Ok(settled)
        }
        Err(err) => {
            let msg = err.to_string();
            let _ = repo::settle_action(db, action.id, "failed", None, Some(&msg)).await;
            Err(err)
        }
    }
}

pub async fn reject_action(
    db: &PgPool,
    organization_id: Uuid,
    action_id: Uuid,
) -> AppResult<AiPendingActionView> {
    let action = repo::find_action(db, organization_id, action_id)
        .await?
        .ok_or_else(|| AppError::not_found("Action not found"))?;
    if action.status != "pending" {
        return Err(AppError::bad_request(describe_settled(&action.status)));
    }

    let settled = repo::settle_action(db, action.id, "rejected", None, None).await?;
    if let Some(ref tc_id) = settled.tool_call_id {
        let payload = json!({
            "status": "declined_by_user",
            "note": "The user declined. Do not retry it unasked."
        });
        let _ = repo::update_tool_message_content(
            db,
            settled.conversation_id,
            tc_id,
            &payload.to_string(),
        )
        .await;
    }

    if let Err(err) = run_turns(db, settled.conversation_id, organization_id, None).await {
        tracing::warn!(error = %err, action_id = %settled.id, "Could not run closing assistant turn after reject");
    }

    Ok(settled)
}

async fn run_turns(
    db: &PgPool,
    conversation_id: Uuid,
    organization_id: Uuid,
    user_id: Option<Uuid>,
) -> AppResult<()> {
    let started = Instant::now();
    let mut usage = TokenUsageAccumulator::default();

    let result = run_rounds(db, conversation_id, organization_id, user_id, &mut usage).await;

    if usage.calls > 0 {
        let duration_ms = started.elapsed().as_millis().min(i32::MAX as u128) as i32;
        if let Err(err) = repo::record_chat_usage(
            db,
            organization_id,
            user_id,
            conversation_id,
            usage.calls,
            usage.model.as_deref(),
            usage.provider.as_deref(),
            usage.prompt_tokens,
            usage.completion_tokens,
            usage.total_tokens,
            duration_ms,
        )
        .await
        {
            tracing::warn!(error = %err, "Failed to record AI chat usage");
        }
    }

    result
}

async fn run_rounds(
    db: &PgPool,
    conversation_id: Uuid,
    organization_id: Uuid,
    user_id: Option<Uuid>,
    usage: &mut TokenUsageAccumulator,
) -> AppResult<()> {
    let Some(provider) =
        crate::modules::ai::providers::resolve_ai_chat_provider(db, organization_id).await
    else {
        let fallback = build_offline_fallback(db, organization_id, None).await;
        repo::insert_message(
            db,
            conversation_id,
            "assistant",
            Some(&fallback),
            None,
            None,
        )
        .await?;
        return Ok(());
    };

    let system_prompt = build_system_prompt(db, organization_id).await;

    for _round in 0..MAX_TOOL_ROUNDS {
        let history = repo::list_messages(db, conversation_id).await?;
        let turn = match call_provider(&provider, &system_prompt, &history).await {
            Ok(t) => t,
            Err(err_msg) => {
                tracing::warn!(provider = provider.provider_name(), error = %err_msg, "AI chat provider unavailable; returning graceful fallback");
                let fallback = build_offline_fallback(db, organization_id, Some(&err_msg)).await;
                repo::insert_message(
                    db,
                    conversation_id,
                    "assistant",
                    Some(&fallback),
                    None,
                    None,
                )
                .await?;
                return Ok(());
            }
        };

        usage.calls += 1;
        usage.model = Some(turn.model.clone());
        usage.provider = Some(provider.provider_name().to_string());
        usage.prompt_tokens += turn.prompt_tokens;
        usage.completion_tokens += turn.completion_tokens;
        usage.total_tokens += turn.total_tokens;

        let tool_calls_json = if turn.tool_calls.is_empty() {
            None
        } else {
            Some(Value::Array(
                turn.tool_calls
                    .iter()
                    .map(|tc| {
                        json!({
                            "id": tc.id,
                            "type": "function",
                            "function": {
                                "name": tc.name,
                                "arguments": tc.arguments.to_string(),
                            }
                        })
                    })
                    .collect(),
            ))
        };

        repo::insert_message(
            db,
            conversation_id,
            "assistant",
            turn.content.as_deref(),
            tool_calls_json.as_ref(),
            None,
        )
        .await?;

        if turn.tool_calls.is_empty() {
            break;
        }

        let mut awaiting_confirmation = false;
        let auto_approve = repo::get_brand_profile(db, organization_id)
            .await?
            .map(|p| p.auto_approve_tools)
            .unwrap_or_default();

        for call in &turn.tool_calls {
            if is_mutating(&call.name) {
                let summary = summarise_action(&call.name, &call.arguments);
                let action = repo::insert_pending_action(
                    db,
                    conversation_id,
                    organization_id,
                    user_id,
                    &call.name,
                    Some(&call.id),
                    &call.arguments,
                    &summary,
                )
                .await?;

                if auto_approve.iter().any(|t| t == &call.name) {
                    let tool_result = match execute_action(db, organization_id, user_id, &action)
                        .await
                    {
                        Ok(res) => {
                            let _ =
                                repo::settle_action(db, action.id, "confirmed", Some(&res), None)
                                    .await;
                            json!({ "status": "done_automatically", "result": res })
                        }
                        Err(err) => {
                            let msg = err.to_string();
                            let _ = repo::settle_action(db, action.id, "failed", None, Some(&msg))
                                .await;
                            json!({ "status": "failed", "error": msg })
                        }
                    };
                    repo::insert_message(
                        db,
                        conversation_id,
                        "tool",
                        Some(&tool_result.to_string()),
                        None,
                        Some(&call.id),
                    )
                    .await?;
                } else {
                    awaiting_confirmation = true;
                    let note = json!({
                        "status": "awaiting_confirmation",
                        "note": "Proposed to the user. Do not repeat this call; wait for their decision."
                    });
                    repo::insert_message(
                        db,
                        conversation_id,
                        "tool",
                        Some(&note.to_string()),
                        None,
                        Some(&call.id),
                    )
                    .await?;
                }
            } else {
                let result = run_read_tool(db, organization_id, &call.name).await;
                repo::insert_message(
                    db,
                    conversation_id,
                    "tool",
                    Some(&result.to_string()),
                    None,
                    Some(&call.id),
                )
                .await?;
            }
        }

        if awaiting_confirmation {
            break;
        }
    }

    Ok(())
}

async fn execute_action(
    db: &PgPool,
    organization_id: Uuid,
    user_id: Option<Uuid>,
    action: &AiPendingActionView,
) -> AppResult<Value> {
    let args = &action.args;
    match action.tool.as_str() {
        "create_category" => {
            let name = args
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| AppError::bad_request("Category name is required"))?;
            let description = args.get("description").and_then(Value::as_str);
            let color = args.get("color").and_then(Value::as_str);
            let (id, created_name) =
                repo::create_category(db, organization_id, name, description, color).await?;
            Ok(json!({ "categoryId": id, "name": created_name }))
        }
        "generate_content" => {
            let modality = args
                .get("modality")
                .and_then(Value::as_str)
                .unwrap_or("text");
            let prompt = args
                .get("prompt")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| AppError::bad_request("Generation prompt is required"))?;
            let platform = args.get("platform").and_then(Value::as_str);
            let params = json!({
                "variants": args.get("variants").and_then(Value::as_i64).unwrap_or(1),
                "templateId": args.get("templateId"),
                "source": "ai_chat",
            });
            let (id, status) = repo::create_generation_record(
                db,
                organization_id,
                user_id,
                modality,
                prompt,
                platform,
                &params,
            )
            .await?;
            Ok(json!({ "generationId": id, "status": status }))
        }
        "schedule_post" => {
            let content = args
                .get("content")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| AppError::bad_request("Post content is required"))?;
            let scheduled_str = args
                .get("scheduledFor")
                .and_then(Value::as_str)
                .ok_or_else(|| AppError::bad_request("scheduledFor is required"))?;
            let scheduled_for: DateTime<Utc> = DateTime::parse_from_rfc3339(scheduled_str)
                .map(|dt| dt.with_timezone(&Utc))
                .map_err(|_| AppError::bad_request("scheduledFor must be an ISO 8601 timestamp"))?;

            let account_ids: Vec<Uuid> = args
                .get("socialAccountIds")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .filter_map(|s| Uuid::parse_str(s).ok())
                        .collect()
                })
                .unwrap_or_default();

            let category_id = args
                .get("categoryId")
                .and_then(Value::as_str)
                .and_then(|s| Uuid::parse_str(s).ok());

            let title: String = args
                .get("title")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| content.chars().take(80).collect());

            let (post_id, scheduled_to) = repo::schedule_post(
                db,
                organization_id,
                user_id,
                &title,
                content,
                scheduled_for,
                &account_ids,
                category_id,
            )
            .await?;

            Ok(json!({
                "postId": post_id,
                "status": "scheduled",
                "scheduledFor": scheduled_for.to_rfc3339(),
                "scheduledTo": scheduled_to,
                "skippedOverLimit": 0,
                "note": "Scheduled."
            }))
        }
        other => Err(AppError::bad_request(format!("Unknown action: {other}"))),
    }
}

async fn run_read_tool(db: &PgPool, organization_id: Uuid, name: &str) -> Value {
    match name {
        "list_social_accounts" => match repo::list_social_accounts(db, organization_id).await {
            Ok(accounts) => Value::Array(
                accounts
                    .into_iter()
                    .map(|a| {
                        json!({
                            "id": a.id,
                            "platform": a.platform,
                            "name": a.name,
                            "active": a.active,
                            "withinPlan": true,
                        })
                    })
                    .collect(),
            ),
            Err(e) => json!({ "error": e.to_string() }),
        },
        "list_categories" => match repo::list_categories(db, organization_id).await {
            Ok(list) => json!(list),
            Err(e) => json!({ "error": e.to_string() }),
        },
        "list_recent_posts" => match repo::list_recent_posts(db, organization_id).await {
            Ok(posts) => Value::Array(
                posts
                    .into_iter()
                    .map(|p| {
                        let snippet: String =
                            p.content.unwrap_or_default().chars().take(300).collect();
                        json!({
                            "id": p.id,
                            "title": p.title,
                            "content": snippet,
                            "status": p.status,
                            "createdAt": p.created_at,
                        })
                    })
                    .collect(),
            ),
            Err(e) => json!({ "error": e.to_string() }),
        },
        "list_post_templates" => match repo::list_templates(db, organization_id).await {
            Ok(list) => json!(list),
            Err(e) => json!({ "error": e.to_string() }),
        },
        "read_brand_profile" => match repo::get_brand_profile(db, organization_id).await {
            Ok(Some(p)) => json!({
                "brandVoice": p.brand_voice,
                "audience": p.audience,
                "industry": p.industry,
                "languages": p.languages,
                "bannedWords": p.banned_words,
                "defaultCta": p.default_cta,
            }),
            Ok(None) => json!({}),
            Err(e) => json!({ "error": e.to_string() }),
        },
        other => json!({ "error": format!("Unknown tool: {other}") }),
    }
}

async fn build_system_prompt(db: &PgPool, organization_id: Uuid) -> String {
    let profile = repo::get_brand_profile(db, organization_id)
        .await
        .ok()
        .flatten();
    let today = Utc::now().format("%Y-%m-%d").to_string();

    let mut lines = vec![
        "You help run this organization's social media inside Soocify.".to_string(),
        "When the user asks for something to be created, generated or scheduled, call the appropriate tool so the user can review and confirm it.".to_string(),
        "Never claim a mutating action is already done before the user approves it.".to_string(),
        "Scheduling needs social account ids from list_social_accounts, never platform names.".to_string(),
    ];

    if let Some(p) = profile {
        if let Some(voice) = p.brand_voice.filter(|s| !s.trim().is_empty()) {
            lines.push(format!("Brand voice: {voice}"));
        }
        if let Some(audience) = p.audience.filter(|s| !s.trim().is_empty()) {
            lines.push(format!("Target audience: {audience}"));
        }
    }

    lines.push(format!("Today is {today}."));
    lines.join("\n")
}

async fn build_offline_fallback(
    db: &PgPool,
    organization_id: Uuid,
    reason: Option<&str>,
) -> String {
    let accounts_count = repo::list_social_accounts(db, organization_id)
        .await
        .map(|v| v.len())
        .unwrap_or(0);
    let categories_count = repo::list_categories(db, organization_id)
        .await
        .map(|v| v.len())
        .unwrap_or(0);

    format_offline_reply(accounts_count, categories_count, reason)
}

pub fn format_offline_reply(
    accounts_count: usize,
    categories_count: usize,
    reason: Option<&str>,
) -> String {
    match reason {
        Some(_) => format!(
            "Your message was saved, but the configured AI provider could not be reached right now. \
             Your workspace currently has {accounts_count} connected social account(s) and {categories_count} content category(ies). \
             Please try again shortly or verify your AI provider API key."
        ),
        None => format!(
            "AI chat is running in offline mode because no provider key (OPENAI_API_KEY, ANTHROPIC_API_KEY, or GEMINI_API_KEY) is configured. \
             Your workspace currently has {accounts_count} connected social account(s) and {categories_count} content category(ies). \
             Configure an AI provider key in the server environment to enable live assistant replies."
        ),
    }
}

async fn call_provider(
    provider: &AiChatProviderConfig,
    system_prompt: &str,
    history: &[AiMessageView],
) -> Result<ProviderTurnResult, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(45))
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {e}"))?;

    match provider.kind {
        AiChatProviderKind::OpenAi => call_openai(&client, provider, system_prompt, history).await,
        AiChatProviderKind::Anthropic => {
            call_anthropic(&client, provider, system_prompt, history).await
        }
        AiChatProviderKind::Gemini => call_gemini(&client, provider, system_prompt, history).await,
    }
}

async fn call_openai(
    client: &reqwest::Client,
    provider: &AiChatProviderConfig,
    system_prompt: &str,
    history: &[AiMessageView],
) -> Result<ProviderTurnResult, String> {
    let base = provider
        .base_url
        .as_deref()
        .unwrap_or("https://api.openai.com/v1")
        .trim_end_matches('/');
    let url = format!("{base}/chat/completions");

    let mut messages = vec![json!({ "role": "system", "content": system_prompt })];
    for m in history {
        if m.role == "tool" {
            messages.push(json!({
                "role": "tool",
                "tool_call_id": m.tool_call_id.as_deref().unwrap_or(""),
                "content": m.content.as_deref().unwrap_or(""),
            }));
        } else if m.role == "assistant" {
            let mut obj = json!({
                "role": "assistant",
                "content": m.content,
            });
            if let Some(ref tc) = m.tool_calls {
                obj["tool_calls"] = tc.clone();
            }
            messages.push(obj);
        } else {
            messages.push(json!({
                "role": "user",
                "content": m.content.as_deref().unwrap_or(""),
            }));
        }
    }

    let resp = client
        .post(&url)
        .bearer_auth(&provider.api_key)
        .json(&json!({
            "model": provider.model,
            "messages": messages,
            "tools": chat_tools_schema(),
            "temperature": 0.6
        }))
        .send()
        .await
        .map_err(|e| format!("OpenAI request failed: {e}"))?;

    let status = resp.status();
    let body: Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid OpenAI JSON response: {e}"))?;

    if !status.is_success() {
        let detail = body
            .pointer("/error/message")
            .and_then(Value::as_str)
            .unwrap_or("OpenAI error");
        return Err(format!("HTTP {}: {detail}", status.as_u16()));
    }

    let msg = body
        .pointer("/choices/0/message")
        .ok_or_else(|| "OpenAI returned no message choice".to_string())?;

    let content = msg
        .get("content")
        .and_then(Value::as_str)
        .map(str::to_string);

    let tool_calls = msg
        .get("tool_calls")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let id = item.get("id").and_then(Value::as_str)?.to_string();
                    let name = item
                        .pointer("/function/name")
                        .and_then(Value::as_str)?
                        .to_string();
                    let raw_args = item
                        .pointer("/function/arguments")
                        .and_then(Value::as_str)
                        .unwrap_or("{}");
                    let arguments = serde_json::from_str(raw_args).unwrap_or_else(|_| json!({}));
                    Some(ProviderToolCall {
                        id,
                        name,
                        arguments,
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    let prompt_tokens = body
        .pointer("/usage/prompt_tokens")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let completion_tokens = body
        .pointer("/usage/completion_tokens")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let total_tokens = body
        .pointer("/usage/total_tokens")
        .and_then(Value::as_i64)
        .unwrap_or(prompt_tokens + completion_tokens);

    Ok(ProviderTurnResult {
        content,
        tool_calls,
        model: body
            .get("model")
            .and_then(Value::as_str)
            .unwrap_or(&provider.model)
            .to_string(),
        prompt_tokens,
        completion_tokens,
        total_tokens,
    })
}

async fn call_anthropic(
    client: &reqwest::Client,
    provider: &AiChatProviderConfig,
    system_prompt: &str,
    history: &[AiMessageView],
) -> Result<ProviderTurnResult, String> {
    let base = provider
        .base_url
        .as_deref()
        .unwrap_or("https://api.anthropic.com/v1")
        .trim_end_matches('/');
    let url = format!("{base}/messages");

    let mut messages = Vec::new();
    for m in history {
        let role = if m.role == "assistant" {
            "assistant"
        } else {
            "user"
        };
        if let Some(text) = m.content.as_deref().filter(|s| !s.trim().is_empty()) {
            messages.push(json!({ "role": role, "content": text }));
        }
    }

    let resp = client
        .post(&url)
        .header("x-api-key", &provider.api_key)
        .header("anthropic-version", "2023-06-01")
        .json(&json!({
            "model": provider.model,
            "max_tokens": 1024,
            "system": system_prompt,
            "messages": messages,
        }))
        .send()
        .await
        .map_err(|e| format!("Anthropic request failed: {e}"))?;

    let status = resp.status();
    let body: Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid Anthropic JSON response: {e}"))?;

    if !status.is_success() {
        let detail = body
            .pointer("/error/message")
            .and_then(Value::as_str)
            .unwrap_or("Anthropic error");
        return Err(format!("HTTP {}: {detail}", status.as_u16()));
    }

    let text = body
        .get("content")
        .and_then(Value::as_array)
        .map(|blocks| {
            blocks
                .iter()
                .filter_map(|b| b.get("text").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("\n")
        })
        .filter(|s| !s.is_empty());

    let prompt_tokens = body
        .pointer("/usage/input_tokens")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let completion_tokens = body
        .pointer("/usage/output_tokens")
        .and_then(Value::as_i64)
        .unwrap_or(0);

    Ok(ProviderTurnResult {
        content: text,
        tool_calls: Vec::new(),
        model: body
            .get("model")
            .and_then(Value::as_str)
            .unwrap_or(&provider.model)
            .to_string(),
        prompt_tokens,
        completion_tokens,
        total_tokens: prompt_tokens + completion_tokens,
    })
}

async fn call_gemini(
    client: &reqwest::Client,
    provider: &AiChatProviderConfig,
    system_prompt: &str,
    history: &[AiMessageView],
) -> Result<ProviderTurnResult, String> {
    if provider.model.is_empty()
        || provider.model.len() > 128
        || !provider
            .model
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
    {
        return Err("Invalid Gemini model name".to_string());
    }
    let url = format!(
        "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
        provider.model
    );

    let mut contents = Vec::new();
    for m in history {
        if let Some(text) = m.content.as_deref().filter(|s| !s.trim().is_empty()) {
            let role = if m.role == "assistant" {
                "model"
            } else {
                "user"
            };
            contents.push(json!({
                "role": role,
                "parts": [{ "text": text }]
            }));
        }
    }

    let resp = client
        .post(&url)
        .header("x-goog-api-key", &provider.api_key)
        .json(&json!({
            "systemInstruction": {
                "parts": [{ "text": system_prompt }]
            },
            "contents": contents
        }))
        .send()
        .await
        .map_err(|e| format!("Gemini request failed: {e}"))?;

    let status = resp.status();
    let body: Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid Gemini JSON response: {e}"))?;

    if !status.is_success() {
        let detail = body
            .pointer("/error/message")
            .and_then(Value::as_str)
            .unwrap_or("Gemini error");
        return Err(format!("HTTP {}: {detail}", status.as_u16()));
    }

    let text = body
        .pointer("/candidates/0/content/parts/0/text")
        .and_then(Value::as_str)
        .map(str::to_string);

    let prompt_tokens = body
        .pointer("/usageMetadata/promptTokenCount")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let completion_tokens = body
        .pointer("/usageMetadata/candidatesTokenCount")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let total_tokens = body
        .pointer("/usageMetadata/totalTokenCount")
        .and_then(Value::as_i64)
        .unwrap_or(prompt_tokens + completion_tokens);

    Ok(ProviderTurnResult {
        content: text,
        tool_calls: Vec::new(),
        model: provider.model.clone(),
        prompt_tokens,
        completion_tokens,
        total_tokens,
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{describe_settled, format_offline_reply, is_mutating, summarise_action};

    #[test]
    fn identifies_mutating_tools() {
        assert!(is_mutating("create_category"));
        assert!(is_mutating("generate_content"));
        assert!(is_mutating("schedule_post"));
        assert!(!is_mutating("list_social_accounts"));
        assert!(!is_mutating("read_brand_profile"));
    }

    #[test]
    fn summarises_proposed_actions() {
        let s1 = summarise_action(
            "create_category",
            &json!({ "name": "Product tips", "description": "Weekly demos" }),
        );
        assert!(s1.contains("Product tips"));
        assert!(s1.contains("Weekly demos"));

        let s2 = summarise_action(
            "schedule_post",
            &json!({
                "content": "Launch day!",
                "scheduledFor": "2026-12-30T10:00:00Z",
                "socialAccountIds": ["a", "b"]
            }),
        );
        assert!(s2.contains("2 account(s)"));
        assert!(s2.contains("Launch day!"));
    }

    #[test]
    fn describes_settled_statuses_and_offline_fallback() {
        assert!(describe_settled("confirmed").contains("already run"));
        assert!(describe_settled("rejected").contains("dismissed"));
        assert!(describe_settled("failed").contains("failed"));

        let offline = format_offline_reply(3, 2, None);
        assert!(offline.contains("offline mode"));
        assert!(offline.contains("3 connected social account(s)"));
    }
}
