use chrono::{DateTime, Utc};
use serde_json::Value;
use sqlx::PgPool;
use uuid::Uuid;

use crate::error::AppResult;

use super::{
    dto::{AiConversationView, AiMessageView, AiPendingActionView},
    model::{BrandProfileRow, CategoryLite, RecentPostLite, SocialAccountLite, TemplateLite},
};

pub async fn list_conversations(
    db: &PgPool,
    organization_id: Uuid,
    limit: i64,
) -> AppResult<Vec<AiConversationView>> {
    let rows = sqlx::query_as(
        r#"
        SELECT id, organization_id, user_id, title, created_at, updated_at
          FROM ai_conversations
         WHERE organization_id = $1
         ORDER BY updated_at DESC
         LIMIT $2
        "#,
    )
    .bind(organization_id)
    .bind(limit)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn find_conversation(
    db: &PgPool,
    organization_id: Uuid,
    id: Uuid,
) -> AppResult<Option<AiConversationView>> {
    let row = sqlx::query_as(
        r#"
        SELECT id, organization_id, user_id, title, created_at, updated_at
          FROM ai_conversations
         WHERE id = $1 AND organization_id = $2
         LIMIT 1
        "#,
    )
    .bind(id)
    .bind(organization_id)
    .fetch_optional(db)
    .await?;
    Ok(row)
}

pub async fn create_conversation(
    db: &PgPool,
    organization_id: Uuid,
    user_id: Option<Uuid>,
    title: Option<&str>,
) -> AppResult<AiConversationView> {
    let row = sqlx::query_as(
        r#"
        INSERT INTO ai_conversations (organization_id, user_id, title)
        VALUES ($1, $2, $3)
        RETURNING id, organization_id, user_id, title, created_at, updated_at
        "#,
    )
    .bind(organization_id)
    .bind(user_id)
    .bind(title)
    .fetch_one(db)
    .await?;
    Ok(row)
}

pub async fn touch_conversation(db: &PgPool, conversation_id: Uuid) -> AppResult<()> {
    sqlx::query("UPDATE ai_conversations SET updated_at = NOW() WHERE id = $1")
        .bind(conversation_id)
        .execute(db)
        .await?;
    Ok(())
}

pub async fn delete_conversation(db: &PgPool, organization_id: Uuid, id: Uuid) -> AppResult<u64> {
    let res = sqlx::query("DELETE FROM ai_conversations WHERE id = $1 AND organization_id = $2")
        .bind(id)
        .bind(organization_id)
        .execute(db)
        .await?;
    Ok(res.rows_affected())
}

pub async fn list_messages(db: &PgPool, conversation_id: Uuid) -> AppResult<Vec<AiMessageView>> {
    let rows = sqlx::query_as(
        r#"
        SELECT id, conversation_id, role, content, tool_calls, tool_call_id, created_at, updated_at
          FROM ai_messages
         WHERE conversation_id = $1
         ORDER BY created_at ASC
        "#,
    )
    .bind(conversation_id)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn insert_message(
    db: &PgPool,
    conversation_id: Uuid,
    role: &str,
    content: Option<&str>,
    tool_calls: Option<&Value>,
    tool_call_id: Option<&str>,
) -> AppResult<AiMessageView> {
    let row = sqlx::query_as(
        r#"
        INSERT INTO ai_messages (conversation_id, role, content, tool_calls, tool_call_id)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING id, conversation_id, role, content, tool_calls, tool_call_id, created_at, updated_at
        "#,
    )
    .bind(conversation_id)
    .bind(role)
    .bind(content)
    .bind(tool_calls)
    .bind(tool_call_id)
    .fetch_one(db)
    .await?;
    Ok(row)
}

pub async fn update_tool_message_content(
    db: &PgPool,
    conversation_id: Uuid,
    tool_call_id: &str,
    content: &str,
) -> AppResult<()> {
    sqlx::query(
        r#"
        UPDATE ai_messages
           SET content = $3, updated_at = NOW()
         WHERE conversation_id = $1 AND tool_call_id = $2 AND role = 'tool'
        "#,
    )
    .bind(conversation_id)
    .bind(tool_call_id)
    .bind(content)
    .execute(db)
    .await?;
    Ok(())
}

pub async fn list_actions(
    db: &PgPool,
    conversation_id: Uuid,
) -> AppResult<Vec<AiPendingActionView>> {
    let rows = sqlx::query_as(
        r#"
        SELECT id, conversation_id, organization_id, user_id, tool, tool_call_id,
               args, summary, status, result, error_message, decided_at, created_at, updated_at
          FROM ai_pending_actions
         WHERE conversation_id = $1
         ORDER BY created_at ASC
        "#,
    )
    .bind(conversation_id)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn find_action(
    db: &PgPool,
    organization_id: Uuid,
    action_id: Uuid,
) -> AppResult<Option<AiPendingActionView>> {
    let row = sqlx::query_as(
        r#"
        SELECT id, conversation_id, organization_id, user_id, tool, tool_call_id,
               args, summary, status, result, error_message, decided_at, created_at, updated_at
          FROM ai_pending_actions
         WHERE id = $1 AND organization_id = $2
         LIMIT 1
        "#,
    )
    .bind(action_id)
    .bind(organization_id)
    .fetch_optional(db)
    .await?;
    Ok(row)
}

#[allow(clippy::too_many_arguments)]
pub async fn insert_pending_action(
    db: &PgPool,
    conversation_id: Uuid,
    organization_id: Uuid,
    user_id: Option<Uuid>,
    tool: &str,
    tool_call_id: Option<&str>,
    args: &Value,
    summary: &str,
) -> AppResult<AiPendingActionView> {
    let row = sqlx::query_as(
        r#"
        INSERT INTO ai_pending_actions (
            conversation_id, organization_id, user_id, tool, tool_call_id, args, summary, status
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending')
        RETURNING id, conversation_id, organization_id, user_id, tool, tool_call_id,
                  args, summary, status, result, error_message, decided_at, created_at, updated_at
        "#,
    )
    .bind(conversation_id)
    .bind(organization_id)
    .bind(user_id)
    .bind(tool)
    .bind(tool_call_id)
    .bind(args)
    .bind(summary)
    .fetch_one(db)
    .await?;
    Ok(row)
}

pub async fn settle_action(
    db: &PgPool,
    action_id: Uuid,
    status: &str,
    result: Option<&Value>,
    error_message: Option<&str>,
) -> AppResult<AiPendingActionView> {
    let row = sqlx::query_as(
        r#"
        UPDATE ai_pending_actions
           SET status = $2,
               result = $3,
               error_message = $4,
               decided_at = NOW(),
               updated_at = NOW()
         WHERE id = $1
        RETURNING id, conversation_id, organization_id, user_id, tool, tool_call_id,
                  args, summary, status, result, error_message, decided_at, created_at, updated_at
        "#,
    )
    .bind(action_id)
    .bind(status)
    .bind(result)
    .bind(error_message)
    .fetch_one(db)
    .await?;
    Ok(row)
}

pub async fn get_brand_profile(
    db: &PgPool,
    organization_id: Uuid,
) -> AppResult<Option<BrandProfileRow>> {
    let row = sqlx::query_as(
        r#"
        SELECT brand_voice, audience, industry, languages, banned_words, default_cta,
               COALESCE(auto_approve_tools, '{}'::text[]) AS auto_approve_tools
          FROM ai_content_profiles
         WHERE organization_id = $1 AND client_id IS NULL AND social_account_id IS NULL
         LIMIT 1
        "#,
    )
    .bind(organization_id)
    .fetch_optional(db)
    .await?;
    Ok(row)
}

pub async fn add_auto_approve_tool(
    db: &PgPool,
    organization_id: Uuid,
    tool: &str,
) -> AppResult<()> {
    let existing: Option<Uuid> = sqlx::query_scalar(
        r#"
        SELECT id
          FROM ai_content_profiles
         WHERE organization_id = $1 AND client_id IS NULL AND social_account_id IS NULL
         LIMIT 1
        "#,
    )
    .bind(organization_id)
    .fetch_optional(db)
    .await?;

    if let Some(id) = existing {
        sqlx::query(
            r#"
            UPDATE ai_content_profiles
               SET auto_approve_tools = CASE
                       WHEN $2 = ANY(COALESCE(auto_approve_tools, '{}'::text[])) THEN auto_approve_tools
                       ELSE array_append(COALESCE(auto_approve_tools, '{}'::text[]), $2)
                   END,
                   updated_at = NOW()
             WHERE id = $1
            "#,
        )
        .bind(id)
        .bind(tool)
        .execute(db)
        .await?;
    } else {
        sqlx::query(
            r#"
            INSERT INTO ai_content_profiles (organization_id, auto_approve_tools)
            VALUES ($1, ARRAY[$2]::text[])
            "#,
        )
        .bind(organization_id)
        .bind(tool)
        .execute(db)
        .await?;
    }
    Ok(())
}

pub async fn list_social_accounts(
    db: &PgPool,
    organization_id: Uuid,
) -> AppResult<Vec<SocialAccountLite>> {
    let rows = sqlx::query_as(
        r#"
        SELECT id, platform::text AS platform, account_name AS name, is_active AS active
          FROM social_accounts
         WHERE organization_id = $1
         ORDER BY created_at DESC
        "#,
    )
    .bind(organization_id)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn list_categories(db: &PgPool, organization_id: Uuid) -> AppResult<Vec<CategoryLite>> {
    let rows = sqlx::query_as(
        r#"
        SELECT id, name, description
          FROM content_categories
         WHERE organization_id = $1
         ORDER BY sort_order ASC, created_at ASC
        "#,
    )
    .bind(organization_id)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn list_recent_posts(
    db: &PgPool,
    organization_id: Uuid,
) -> AppResult<Vec<RecentPostLite>> {
    let rows = sqlx::query_as(
        r#"
        SELECT id, title, content, status::text AS status, created_at
          FROM posts
         WHERE organization_id = $1
         ORDER BY created_at DESC
         LIMIT 10
        "#,
    )
    .bind(organization_id)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn list_templates(db: &PgPool, organization_id: Uuid) -> AppResult<Vec<TemplateLite>> {
    let rows = sqlx::query_as(
        r#"
        SELECT id, name, description, modality
          FROM ai_templates
         WHERE organization_id = $1
         ORDER BY created_at DESC
        "#,
    )
    .bind(organization_id)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn create_category(
    db: &PgPool,
    organization_id: Uuid,
    name: &str,
    description: Option<&str>,
    color: Option<&str>,
) -> AppResult<(Uuid, String)> {
    let color = color.unwrap_or("#1976d2");
    let row: (Uuid, String) = sqlx::query_as(
        r#"
        INSERT INTO content_categories (organization_id, name, description, color)
        VALUES ($1, $2, $3, $4)
        RETURNING id, name
        "#,
    )
    .bind(organization_id)
    .bind(name)
    .bind(description)
    .bind(color)
    .fetch_one(db)
    .await?;
    Ok(row)
}

pub async fn create_generation_record(
    db: &PgPool,
    organization_id: Uuid,
    user_id: Option<Uuid>,
    modality: &str,
    prompt: &str,
    platform: Option<&str>,
    params: &Value,
) -> AppResult<(Uuid, String)> {
    let row: (Uuid, String) = sqlx::query_as(
        r#"
        INSERT INTO ai_generations (
            organization_id, user_id, modality, status, prompt, platform, params
        )
        VALUES ($1, $2, $3, 'pending', $4, $5, $6)
        RETURNING id, status
        "#,
    )
    .bind(organization_id)
    .bind(user_id)
    .bind(modality)
    .bind(prompt)
    .bind(platform)
    .bind(params)
    .fetch_one(db)
    .await?;
    Ok(row)
}

#[allow(clippy::too_many_arguments)]
pub async fn schedule_post(
    db: &PgPool,
    organization_id: Uuid,
    user_id: Option<Uuid>,
    title: &str,
    content: &str,
    scheduled_for: DateTime<Utc>,
    account_ids: &[Uuid],
    category_id: Option<Uuid>,
) -> AppResult<(Uuid, usize)> {
    let mut tx = db.begin().await?;

    let post_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO posts (
            organization_id, created_by, title, content, content_type, status, category_id
        )
        VALUES (
            $1, $2, $3, $4, 'text'::posts_content_type_enum, 'scheduled'::posts_status_enum, $5
        )
        RETURNING id
        "#,
    )
    .bind(organization_id)
    .bind(user_id)
    .bind(title)
    .bind(content)
    .bind(category_id)
    .fetch_one(&mut *tx)
    .await?;

    let mut attached = 0_usize;
    for acc_id in account_ids {
        let valid: Option<Uuid> = sqlx::query_scalar(
            "SELECT id FROM social_accounts WHERE id = $1 AND organization_id = $2 LIMIT 1",
        )
        .bind(acc_id)
        .bind(organization_id)
        .fetch_optional(&mut *tx)
        .await?;

        if valid.is_some() {
            sqlx::query(
                r#"
                INSERT INTO post_platforms (post_id, social_account_id, publish_status)
                VALUES ($1, $2, 'pending'::post_platforms_publish_status_enum)
                ON CONFLICT (post_id, social_account_id) DO NOTHING
                "#,
            )
            .bind(post_id)
            .bind(acc_id)
            .execute(&mut *tx)
            .await?;
            attached += 1;
        }
    }

    sqlx::query(
        r#"
        INSERT INTO post_schedules (post_id, scheduled_for, timezone, frequency, is_active, next_run_at)
        VALUES ($1, $2, 'UTC', 'once'::post_schedules_frequency_enum, true, $2)
        "#,
    )
    .bind(post_id)
    .bind(scheduled_for)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok((post_id, attached))
}

#[allow(clippy::too_many_arguments)]
pub async fn record_chat_usage(
    db: &PgPool,
    organization_id: Uuid,
    user_id: Option<Uuid>,
    conversation_id: Uuid,
    calls: i32,
    model: Option<&str>,
    provider: Option<&str>,
    prompt_tokens: i64,
    completion_tokens: i64,
    total_tokens: i64,
    duration_ms: i32,
) -> AppResult<()> {
    let prompt = format!(
        "AI assistant ({calls} model call{})",
        if calls == 1 { "" } else { "s" }
    );
    let params = serde_json::json!({
        "kind": "assistant_chat",
        "conversationId": conversation_id,
        "calls": calls,
        "provider": provider,
        "promptTokens": prompt_tokens,
        "completionTokens": completion_tokens,
        "totalTokens": total_tokens,
    });
    sqlx::query(
        r#"
        INSERT INTO ai_generations (
            organization_id, user_id, modality, status, prompt, model,
            outputs, credits_spent, cost_usd, duration_ms, params, finished_at
        )
        VALUES ($1, $2, 'text', 'succeeded', $3, $4, '[]'::jsonb, 0, 0, $5, $6, NOW())
        "#,
    )
    .bind(organization_id)
    .bind(user_id)
    .bind(&prompt)
    .bind(model)
    .bind(duration_ms)
    .bind(&params)
    .execute(db)
    .await?;
    Ok(())
}
