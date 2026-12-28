use serde_json::Value;
use sqlx::PgPool;
use uuid::Uuid;

use crate::error::AppResult;

use super::{
    dto::InboxLeadView,
    model::{
        ActivityThreadRow, CreateLeadFromThreadParams, CreateLeadParams, EmailThreadRow,
        LeadActivityMessage, SettingsRow, ThreadSummaryRow, UpdateLeadParams,
    },
};

const LEAD_COLUMNS: &str = r#"
    id, organization_id, thread_id, name, email, phone, company, job_title,
    linkedin_url, website, platform, channel, avatar_url, status, source,
    value::float8 AS value, currency, notes, tags, assigned_to_user_id,
    created_by_user_id, last_contact_at, created_at, updated_at
"#;

pub async fn list_leads(
    db: &PgPool,
    organization_id: Uuid,
    status: Option<&str>,
    assigned_to_user_id: Option<Uuid>,
    search_pattern: Option<&str>,
    limit: i64,
    offset: i64,
) -> AppResult<Vec<InboxLeadView>> {
    let sql = format!(
        r#"
        SELECT {LEAD_COLUMNS}
          FROM inbox_leads
         WHERE organization_id = $1
           AND ($2::text IS NULL OR status = $2)
           AND ($3::uuid IS NULL OR assigned_to_user_id = $3)
           AND ($4::text IS NULL
                OR name ILIKE $4
                OR email ILIKE $4
                OR phone ILIKE $4
                OR company ILIKE $4)
         ORDER BY last_contact_at DESC NULLS LAST, created_at DESC
         LIMIT $5 OFFSET $6
        "#
    );

    let data: Vec<InboxLeadView> = sqlx::query_as(&sql)
        .bind(organization_id)
        .bind(status)
        .bind(assigned_to_user_id)
        .bind(search_pattern)
        .bind(limit)
        .bind(offset)
        .fetch_all(db)
        .await?;

    Ok(data)
}

pub async fn count_leads(
    db: &PgPool,
    organization_id: Uuid,
    status: Option<&str>,
    assigned_to_user_id: Option<Uuid>,
    search_pattern: Option<&str>,
) -> AppResult<i64> {
    let total: i64 = sqlx::query_scalar(
        r#"
        SELECT COUNT(*)
          FROM inbox_leads
         WHERE organization_id = $1
           AND ($2::text IS NULL OR status = $2)
           AND ($3::uuid IS NULL OR assigned_to_user_id = $3)
           AND ($4::text IS NULL
                OR name ILIKE $4
                OR email ILIKE $4
                OR phone ILIKE $4
                OR company ILIKE $4)
        "#,
    )
    .bind(organization_id)
    .bind(status)
    .bind(assigned_to_user_id)
    .bind(search_pattern)
    .fetch_one(db)
    .await?;

    Ok(total)
}

pub async fn find_lead(
    db: &PgPool,
    organization_id: Uuid,
    id: Uuid,
) -> AppResult<Option<InboxLeadView>> {
    let sql = format!(
        "SELECT {LEAD_COLUMNS} FROM inbox_leads WHERE id = $1 AND organization_id = $2 LIMIT 1"
    );
    let row: Option<InboxLeadView> = sqlx::query_as(&sql)
        .bind(id)
        .bind(organization_id)
        .fetch_optional(db)
        .await?;
    Ok(row)
}

pub async fn find_lead_by_thread(
    db: &PgPool,
    organization_id: Uuid,
    thread_id: Uuid,
) -> AppResult<Option<InboxLeadView>> {
    let sql = format!(
        "SELECT {LEAD_COLUMNS} FROM inbox_leads WHERE organization_id = $1 AND thread_id = $2 LIMIT 1"
    );
    let lead: Option<InboxLeadView> = sqlx::query_as(&sql)
        .bind(organization_id)
        .bind(thread_id)
        .fetch_optional(db)
        .await?;
    Ok(lead)
}

pub async fn insert_lead(db: &PgPool, params: &CreateLeadParams) -> AppResult<InboxLeadView> {
    let sql = format!(
        r#"
        INSERT INTO inbox_leads (
            organization_id, thread_id, name, email, phone, company, job_title,
            linkedin_url, website, platform, channel, avatar_url, status, source,
            value, currency, notes, tags, assigned_to_user_id, created_by_user_id, last_contact_at
        )
        VALUES (
            $1, $2, $3, $4, $5, $6, $7,
            $8, $9, $10, $11, $12, $13, $14,
            $15::float8::numeric, $16, $17, $18, $19, $20, NOW()
        )
        RETURNING {LEAD_COLUMNS}
        "#
    );

    let lead: InboxLeadView = sqlx::query_as(&sql)
        .bind(params.organization_id)
        .bind(params.thread_id)
        .bind(&params.name)
        .bind(&params.email)
        .bind(&params.phone)
        .bind(&params.company)
        .bind(&params.job_title)
        .bind(&params.linkedin_url)
        .bind(&params.website)
        .bind(&params.platform)
        .bind(&params.channel)
        .bind(&params.avatar_url)
        .bind(&params.status)
        .bind(params.source)
        .bind(params.value)
        .bind(&params.currency)
        .bind(&params.notes)
        .bind(&params.tags)
        .bind(params.assigned_to_user_id)
        .bind(params.created_by_user_id)
        .fetch_one(db)
        .await?;

    Ok(lead)
}

pub async fn update_lead(db: &PgPool, params: &UpdateLeadParams) -> AppResult<InboxLeadView> {
    let sql = format!(
        r#"
        UPDATE inbox_leads
           SET name = $3,
               email = $4,
               phone = $5,
               company = $6,
               job_title = $7,
               linkedin_url = $8,
               website = $9,
               status = $10,
               value = $11::float8::numeric,
               currency = $12,
               notes = $13,
               tags = $14,
               assigned_to_user_id = $15,
               last_contact_at = $16,
               updated_at = NOW()
         WHERE id = $1 AND organization_id = $2
        RETURNING {LEAD_COLUMNS}
        "#
    );

    let updated: InboxLeadView = sqlx::query_as(&sql)
        .bind(params.id)
        .bind(params.organization_id)
        .bind(&params.name)
        .bind(&params.email)
        .bind(&params.phone)
        .bind(&params.company)
        .bind(&params.job_title)
        .bind(&params.linkedin_url)
        .bind(&params.website)
        .bind(&params.status)
        .bind(params.value)
        .bind(&params.currency)
        .bind(&params.notes)
        .bind(&params.tags)
        .bind(params.assigned_to_user_id)
        .bind(params.last_contact_at)
        .fetch_one(db)
        .await?;

    Ok(updated)
}

pub async fn delete_lead(db: &PgPool, organization_id: Uuid, id: Uuid) -> AppResult<u64> {
    let res = sqlx::query("DELETE FROM inbox_leads WHERE id = $1 AND organization_id = $2")
        .bind(id)
        .bind(organization_id)
        .execute(db)
        .await?;

    Ok(res.rows_affected())
}

pub async fn find_lead_settings(
    db: &PgPool,
    organization_id: Uuid,
) -> AppResult<Option<SettingsRow>> {
    let row: Option<SettingsRow> = sqlx::query_as(
        "SELECT auto_capture, stages, ignored, flows FROM inbox_lead_settings WHERE organization_id = $1 LIMIT 1",
    )
    .bind(organization_id)
    .fetch_optional(db)
    .await?;

    Ok(row)
}

#[allow(clippy::too_many_arguments)]
pub async fn save_lead_settings(
    db: &PgPool,
    organization_id: Uuid,
    auto_capture: bool,
    stages_json: &Value,
    ignored_json: &Value,
    flows: &Value,
    move_from: &[String],
    move_target: Option<&str>,
) -> AppResult<()> {
    let mut tx = db.begin().await?;

    if !move_from.is_empty() {
        if let Some(target) = move_target {
            sqlx::query(
                r#"
                UPDATE inbox_leads
                   SET status = $3, updated_at = NOW()
                 WHERE organization_id = $1 AND status = ANY($2)
                "#,
            )
            .bind(organization_id)
            .bind(move_from)
            .bind(target)
            .execute(&mut *tx)
            .await?;
        }
    }

    sqlx::query(
        r#"
        INSERT INTO inbox_lead_settings (organization_id, auto_capture, stages, ignored, flows)
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (organization_id) DO UPDATE
           SET auto_capture = EXCLUDED.auto_capture,
               stages = EXCLUDED.stages,
               ignored = EXCLUDED.ignored,
               flows = EXCLUDED.flows,
               updated_at = NOW()
        "#,
    )
    .bind(organization_id)
    .bind(auto_capture)
    .bind(stages_json)
    .bind(ignored_json)
    .bind(flows)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(())
}

pub async fn count_leads_by_status(
    db: &PgPool,
    organization_id: Uuid,
) -> AppResult<Vec<(String, i64)>> {
    let rows: Vec<(String, i64)> = sqlx::query_as(
        "SELECT status, COUNT(*)::bigint FROM inbox_leads WHERE organization_id = $1 GROUP BY status",
    )
    .bind(organization_id)
    .fetch_all(db)
    .await?;

    Ok(rows)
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

pub async fn list_lead_email_threads(
    db: &PgPool,
    organization_id: Uuid,
    email: &str,
    lead_id_str: &str,
) -> AppResult<Vec<EmailThreadRow>> {
    let threads: Vec<EmailThreadRow> = sqlx::query_as(
        r#"
        SELECT id, subject, status::text AS status,
               participant_name, participant_external_id, last_message_at
          FROM inbox_threads
         WHERE organization_id = $1
           AND platform = 'email'::social_accounts_platform_enum
           AND (
               LOWER(participant_external_id) = $2
               OR metadata->>'leadId' = $3
           )
         ORDER BY last_message_at DESC NULLS LAST, created_at DESC
         LIMIT 20
        "#,
    )
    .bind(organization_id)
    .bind(email)
    .bind(lead_id_str)
    .fetch_all(db)
    .await?;

    Ok(threads)
}

pub async fn list_lead_activity_threads(
    db: &PgPool,
    organization_id: Uuid,
    lead_id_str: &str,
    thread_id: Option<Uuid>,
    email_lower: Option<&str>,
) -> AppResult<Vec<ActivityThreadRow>> {
    let threads: Vec<ActivityThreadRow> = sqlx::query_as(
        r#"
        SELECT id, platform::text AS platform, channel::text AS channel,
               subject, participant_name, status::text AS status, last_message_at
          FROM inbox_threads
         WHERE organization_id = $1
           AND (
               metadata->>'leadId' = $2
               OR ($3::uuid IS NOT NULL AND id = $3)
               OR ($4::text IS NOT NULL AND platform = 'email'::social_accounts_platform_enum AND LOWER(participant_external_id) = $4)
           )
         ORDER BY last_message_at DESC NULLS LAST, created_at DESC
         LIMIT 10
        "#,
    )
    .bind(organization_id)
    .bind(lead_id_str)
    .bind(thread_id)
    .bind(email_lower)
    .fetch_all(db)
    .await?;

    Ok(threads)
}

pub async fn fetch_thread_messages_batch(
    db: &PgPool,
    thread_ids: &[Uuid],
) -> AppResult<Vec<LeadActivityMessage>> {
    let rows: Vec<LeadActivityMessage> = sqlx::query_as(
        r#"
        SELECT id, thread_id, direction::text AS direction, text, sent_at, author_name, status::text AS status
          FROM (
              SELECT m.*,
                     ROW_NUMBER() OVER (PARTITION BY m.thread_id ORDER BY m.sent_at DESC) AS rn
                FROM inbox_messages m
               WHERE m.thread_id = ANY($1)
          ) sub
         WHERE rn <= 30
         ORDER BY sent_at ASC
        "#,
    )
    .bind(thread_ids)
    .fetch_all(db)
    .await?;

    Ok(rows)
}

pub async fn find_thread_summary(
    db: &PgPool,
    organization_id: Uuid,
    thread_id: Uuid,
) -> AppResult<Option<ThreadSummaryRow>> {
    let thread: Option<ThreadSummaryRow> = sqlx::query_as(
        r#"
        SELECT id, platform::text AS platform, channel::text AS channel,
               participant_name, participant_external_id, participant_avatar_url, last_message_at
          FROM inbox_threads
         WHERE id = $1 AND organization_id = $2
         LIMIT 1
        "#,
    )
    .bind(thread_id)
    .bind(organization_id)
    .fetch_optional(db)
    .await?;

    Ok(thread)
}

pub async fn insert_lead_from_thread(
    db: &PgPool,
    params: &CreateLeadFromThreadParams,
) -> AppResult<InboxLeadView> {
    let sql = format!(
        r#"
        INSERT INTO inbox_leads (
            organization_id, thread_id, name, email, platform, channel, avatar_url,
            status, source, tags, created_by_user_id, last_contact_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'manual', '{{}}'::text[], $9, COALESCE($10, NOW()))
        RETURNING {LEAD_COLUMNS}
        "#
    );

    let lead: InboxLeadView = sqlx::query_as(&sql)
        .bind(params.organization_id)
        .bind(params.thread_id)
        .bind(&params.name)
        .bind(&params.email)
        .bind(&params.platform)
        .bind(&params.channel)
        .bind(&params.avatar_url)
        .bind(&params.status)
        .bind(params.created_by_user_id)
        .bind(params.last_message_at)
        .fetch_one(db)
        .await?;

    Ok(lead)
}
