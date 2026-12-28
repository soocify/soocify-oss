use chrono::{DateTime, Utc};
use serde_json::Value;
use sqlx::PgPool;
use uuid::Uuid;

use crate::error::AppResult;

use super::{
    dto::InboxMessageView,
    model::{ListThreadsFilter, PlatformLastSync, ThreadJoinRow, UnreadRow},
};

const THREAD_SELECT: &str = r#"
    SELECT
        t.id, t.organization_id, t.social_account_id, t.email_account_id,
        t.platform::text AS platform,
        t.channel::text AS channel,
        t.external_id, t.participant_external_id, t.participant_name,
        t.participant_avatar_url, t.subject, t.permalink_url, t.rating,
        t.status::text AS status,
        t.unread_count, t.assigned_to_user_id, t.last_message_at,
        t.last_message_preview, COALESCE(t.metadata, '{}'::jsonb) AS metadata,
        t.created_at, t.updated_at,
        u.first_name AS assignee_first_name,
        u.last_name AS assignee_last_name,
        sa.account_name AS social_account_name,
        COALESCE(ea.display_name, ea.email_address) AS email_account_name
    FROM inbox_threads t
    LEFT JOIN users u ON u.id = t.assigned_to_user_id
    LEFT JOIN social_accounts sa ON sa.id = t.social_account_id
    LEFT JOIN inbox_email_accounts ea ON ea.id = t.email_account_id
"#;

pub async fn list_threads(
    db: &PgPool,
    organization_id: Uuid,
    filter: &ListThreadsFilter,
    limit: i64,
    offset: i64,
) -> AppResult<Vec<ThreadJoinRow>> {
    let sql = format!(
        r#"
        {THREAD_SELECT}
        WHERE t.organization_id = $1
          AND ($2::text IS NULL OR t.platform::text = $2)
          AND ($3::text IS NULL OR t.channel::text = $3)
          AND ($4::text IS NULL OR t.status::text = $4)
          AND ($5::bool = false OR t.unread_count > 0)
          AND ($6::uuid IS NULL OR t.assigned_to_user_id = $6)
          AND ($7::text IS NULL
               OR t.participant_name ILIKE $7
               OR t.last_message_preview ILIKE $7
               OR t.subject ILIKE $7
               OR t.participant_external_id ILIKE $7)
        ORDER BY t.last_message_at DESC NULLS LAST, t.created_at DESC
        LIMIT $8 OFFSET $9
        "#
    );

    let rows: Vec<ThreadJoinRow> = sqlx::query_as(&sql)
        .bind(organization_id)
        .bind(&filter.platform)
        .bind(&filter.channel)
        .bind(&filter.status)
        .bind(filter.unread_only)
        .bind(filter.assigned_to_user_id)
        .bind(&filter.search_pattern)
        .bind(limit)
        .bind(offset)
        .fetch_all(db)
        .await?;

    Ok(rows)
}

pub async fn count_threads(
    db: &PgPool,
    organization_id: Uuid,
    filter: &ListThreadsFilter,
) -> AppResult<i64> {
    let total: i64 = sqlx::query_scalar(
        r#"
        SELECT COUNT(*)
          FROM inbox_threads t
         WHERE t.organization_id = $1
           AND ($2::text IS NULL OR t.platform::text = $2)
           AND ($3::text IS NULL OR t.channel::text = $3)
           AND ($4::text IS NULL OR t.status::text = $4)
           AND ($5::bool = false OR t.unread_count > 0)
           AND ($6::uuid IS NULL OR t.assigned_to_user_id = $6)
           AND ($7::text IS NULL
                OR t.participant_name ILIKE $7
                OR t.last_message_preview ILIKE $7
                OR t.subject ILIKE $7
                OR t.participant_external_id ILIKE $7)
        "#,
    )
    .bind(organization_id)
    .bind(&filter.platform)
    .bind(&filter.channel)
    .bind(&filter.status)
    .bind(filter.unread_only)
    .bind(filter.assigned_to_user_id)
    .bind(&filter.search_pattern)
    .fetch_one(db)
    .await?;

    Ok(total)
}

pub async fn find_thread(
    db: &PgPool,
    organization_id: Uuid,
    thread_id: Uuid,
) -> AppResult<Option<ThreadJoinRow>> {
    let sql = format!(
        r#"
        {THREAD_SELECT}
        WHERE t.id = $1 AND t.organization_id = $2
        LIMIT 1
        "#
    );

    let row: Option<ThreadJoinRow> = sqlx::query_as(&sql)
        .bind(thread_id)
        .bind(organization_id)
        .fetch_optional(db)
        .await?;

    Ok(row)
}

pub async fn list_thread_messages(
    db: &PgPool,
    organization_id: Uuid,
    thread_id: Uuid,
) -> AppResult<Vec<InboxMessageView>> {
    let messages: Vec<InboxMessageView> = sqlx::query_as(
        r#"
        SELECT id, thread_id, organization_id, external_id,
               direction::text AS direction,
               author_name, author_external_id, text,
               COALESCE(media_urls, '[]'::jsonb) AS media_urls,
               parent_external_id,
               status::text AS status,
               error_message, sent_by_user_id, sent_at,
               COALESCE(metadata, '{}'::jsonb) AS metadata,
               created_at, updated_at
          FROM inbox_messages
         WHERE thread_id = $1 AND organization_id = $2
         ORDER BY sent_at ASC, created_at ASC
        "#,
    )
    .bind(thread_id)
    .bind(organization_id)
    .fetch_all(db)
    .await?;

    Ok(messages)
}

pub async fn reset_thread_unread(
    db: &PgPool,
    organization_id: Uuid,
    thread_id: Uuid,
) -> AppResult<u64> {
    let res = sqlx::query(
        "UPDATE inbox_threads SET unread_count = 0, updated_at = NOW() WHERE id = $1 AND organization_id = $2",
    )
    .bind(thread_id)
    .bind(organization_id)
    .execute(db)
    .await?;

    Ok(res.rows_affected())
}

#[allow(clippy::too_many_arguments)]
pub async fn insert_reply_and_update_thread(
    db: &PgPool,
    organization_id: Uuid,
    thread_id: Uuid,
    author_name: &str,
    author_external_id: &str,
    text: &str,
    media_urls_json: &Value,
    sent_by_user_id: Uuid,
    now: DateTime<Utc>,
    preview: &str,
) -> AppResult<InboxMessageView> {
    let mut tx = db.begin().await?;

    let message: InboxMessageView = sqlx::query_as(
        r#"
        INSERT INTO inbox_messages (
            thread_id, organization_id, direction, author_name, author_external_id,
            text, media_urls, status, sent_by_user_id, sent_at, metadata
        )
        VALUES (
            $1, $2, 'outbound'::inbox_message_direction_enum, $3, $4,
            $5, $6, 'sent'::inbox_message_status_enum, $7, $8, '{}'::jsonb
        )
        RETURNING id, thread_id, organization_id, external_id,
                  direction::text AS direction,
                  author_name, author_external_id, text,
                  COALESCE(media_urls, '[]'::jsonb) AS media_urls,
                  parent_external_id,
                  status::text AS status,
                  error_message, sent_by_user_id, sent_at,
                  COALESCE(metadata, '{}'::jsonb) AS metadata,
                  created_at, updated_at
        "#,
    )
    .bind(thread_id)
    .bind(organization_id)
    .bind(author_name)
    .bind(author_external_id)
    .bind(text)
    .bind(media_urls_json)
    .bind(sent_by_user_id)
    .bind(now)
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        UPDATE inbox_threads
           SET last_message_at = $3,
               last_message_preview = $4,
               unread_count = 0,
               status = 'pending'::inbox_thread_status_enum,
               metadata = COALESCE(metadata, '{}'::jsonb) - 'aiSuggestion',
               updated_at = NOW()
         WHERE id = $1 AND organization_id = $2
        "#,
    )
    .bind(thread_id)
    .bind(organization_id)
    .bind(now)
    .bind(preview)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    Ok(message)
}

pub async fn update_thread_status(
    db: &PgPool,
    organization_id: Uuid,
    thread_id: Uuid,
    status: &str,
) -> AppResult<u64> {
    let res = sqlx::query(
        r#"
        UPDATE inbox_threads
           SET status = $3::inbox_thread_status_enum,
               updated_at = NOW()
         WHERE id = $1 AND organization_id = $2
        "#,
    )
    .bind(thread_id)
    .bind(organization_id)
    .bind(status)
    .execute(db)
    .await?;

    Ok(res.rows_affected())
}

pub async fn is_org_member(db: &PgPool, organization_id: Uuid, user_id: Uuid) -> AppResult<bool> {
    let found: Option<(i32,)> = sqlx::query_as(
        r#"
        SELECT 1
          FROM users u
         WHERE u.id = $1
           AND u.is_active = true
           AND u.is_deleted = false
           AND (
               u.organization_id = $2
               OR EXISTS (
                   SELECT 1 FROM organization_members m
                    WHERE m.user_id = u.id
                      AND m.organization_id = $2
                      AND m.is_active = true
                      AND m.status = 'accepted'
               )
           )
         LIMIT 1
        "#,
    )
    .bind(user_id)
    .bind(organization_id)
    .fetch_optional(db)
    .await?;

    Ok(found.is_some())
}

pub async fn update_thread_assignee(
    db: &PgPool,
    organization_id: Uuid,
    thread_id: Uuid,
    user_id: Option<Uuid>,
) -> AppResult<u64> {
    let res = sqlx::query(
        r#"
        UPDATE inbox_threads
           SET assigned_to_user_id = $3,
               updated_at = NOW()
         WHERE id = $1 AND organization_id = $2
        "#,
    )
    .bind(thread_id)
    .bind(organization_id)
    .bind(user_id)
    .execute(db)
    .await?;

    Ok(res.rows_affected())
}

pub async fn get_thread_metadata(
    db: &PgPool,
    organization_id: Uuid,
    thread_id: Uuid,
) -> AppResult<Option<Value>> {
    let current_meta: Option<(Value,)> = sqlx::query_as(
        "SELECT COALESCE(metadata, '{}'::jsonb) FROM inbox_threads WHERE id = $1 AND organization_id = $2 LIMIT 1",
    )
    .bind(thread_id)
    .bind(organization_id)
    .fetch_optional(db)
    .await?;

    Ok(current_meta.map(|(m,)| m))
}

pub async fn set_thread_ai_paused(
    db: &PgPool,
    organization_id: Uuid,
    thread_id: Uuid,
    paused: bool,
) -> AppResult<Value> {
    let updated_meta: Value = sqlx::query_scalar(
        r#"
        UPDATE inbox_threads
           SET metadata = jsonb_set(COALESCE(metadata, '{}'::jsonb), '{aiPaused}', to_jsonb($3::boolean), true),
               updated_at = NOW()
         WHERE id = $1 AND organization_id = $2
        RETURNING metadata
        "#,
    )
    .bind(thread_id)
    .bind(organization_id)
    .bind(paused)
    .fetch_one(db)
    .await?;

    Ok(updated_meta)
}

pub async fn get_message_status(
    db: &PgPool,
    organization_id: Uuid,
    message_id: Uuid,
) -> AppResult<Option<String>> {
    let row: Option<(String,)> = sqlx::query_as(
        "SELECT status::text FROM inbox_messages WHERE id = $1 AND organization_id = $2 LIMIT 1",
    )
    .bind(message_id)
    .bind(organization_id)
    .fetch_optional(db)
    .await?;

    Ok(row.map(|(s,)| s))
}

pub async fn delete_message(db: &PgPool, organization_id: Uuid, message_id: Uuid) -> AppResult<()> {
    sqlx::query("DELETE FROM inbox_messages WHERE id = $1 AND organization_id = $2")
        .bind(message_id)
        .bind(organization_id)
        .execute(db)
        .await?;

    Ok(())
}

pub async fn list_unread_by_channel(
    db: &PgPool,
    organization_id: Uuid,
) -> AppResult<Vec<UnreadRow>> {
    let rows: Vec<UnreadRow> = sqlx::query_as(
        r#"
        SELECT channel::text AS channel,
               COUNT(*)::bigint AS threads,
               COALESCE(SUM(unread_count), 0)::bigint AS messages
          FROM inbox_threads
         WHERE organization_id = $1
           AND unread_count > 0
         GROUP BY channel
        "#,
    )
    .bind(organization_id)
    .fetch_all(db)
    .await?;

    Ok(rows)
}

pub async fn list_platform_last_sync(
    db: &PgPool,
    organization_id: Uuid,
) -> AppResult<Vec<PlatformLastSync>> {
    let rows: Vec<PlatformLastSync> = sqlx::query_as(
        r#"
        SELECT platform::text AS platform, MAX(last_synced_at) AS last_synced_at
          FROM social_accounts
         WHERE organization_id = $1 AND is_active = true
         GROUP BY platform
        "#,
    )
    .bind(organization_id)
    .fetch_all(db)
    .await?;

    Ok(rows)
}

pub async fn count_active_social_accounts(
    db: &PgPool,
    organization_id: Uuid,
    platform_filter: Option<&str>,
) -> AppResult<i64> {
    let count: i64 = sqlx::query_scalar(
        r#"
        SELECT COUNT(*)
          FROM social_accounts
         WHERE organization_id = $1
           AND is_active = true
           AND ($2::text IS NULL OR platform::text = $2)
        "#,
    )
    .bind(organization_id)
    .bind(platform_filter)
    .fetch_one(db)
    .await?;

    Ok(count)
}

pub async fn count_active_email_accounts(db: &PgPool, organization_id: Uuid) -> AppResult<i64> {
    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM inbox_email_accounts WHERE organization_id = $1 AND is_active = true",
    )
    .bind(organization_id)
    .fetch_one(db)
    .await?;

    Ok(count)
}
