use chrono::{DateTime, Utc};
use sqlx::PgPool;
use uuid::Uuid;

use crate::error::AppResult;

use super::model::{
    CreateEmailAccountParams, EmailAccountRow, ResolvedOAuthMailbox, SendEmailRecordParams,
    UpdateEmailAccountParams,
};

const ACCOUNT_COLUMNS: &str = r#"
    id, organization_id, email_address, display_name, auth_type,
    imap_host, imap_port, imap_secure, imap_user, imap_password,
    smtp_host, smtp_port, smtp_secure, smtp_user, smtp_password,
    oauth_refresh_token, oauth_tenant, signature,
    COALESCE(signature_links, '[]'::jsonb) AS signature_links,
    import_mode, is_active, last_synced_at, last_error, history_import,
    created_at, updated_at
"#;

pub async fn list_accounts(db: &PgPool, organization_id: Uuid) -> AppResult<Vec<EmailAccountRow>> {
    let sql = format!(
        "SELECT {ACCOUNT_COLUMNS} FROM inbox_email_accounts WHERE organization_id = $1 ORDER BY created_at ASC"
    );
    let rows: Vec<EmailAccountRow> = sqlx::query_as(&sql)
        .bind(organization_id)
        .fetch_all(db)
        .await?;
    Ok(rows)
}

pub async fn find_account(
    db: &PgPool,
    organization_id: Uuid,
    id: Uuid,
) -> AppResult<Option<EmailAccountRow>> {
    let sql = format!(
        "SELECT {ACCOUNT_COLUMNS} FROM inbox_email_accounts WHERE id = $1 AND organization_id = $2 LIMIT 1"
    );
    let row: Option<EmailAccountRow> = sqlx::query_as(&sql)
        .bind(id)
        .bind(organization_id)
        .fetch_optional(db)
        .await?;
    Ok(row)
}

pub async fn insert_account(
    db: &PgPool,
    params: &CreateEmailAccountParams,
) -> AppResult<EmailAccountRow> {
    let sql = format!(
        r#"
        INSERT INTO inbox_email_accounts (
            organization_id, email_address, display_name, auth_type,
            imap_host, imap_port, imap_secure, imap_user, imap_password,
            smtp_host, smtp_port, smtp_secure, smtp_user, smtp_password,
            signature, signature_links, import_mode, is_active, created_by_user_id
        )
        VALUES (
            $1, $2, $3, 'password',
            $4, $5, $6, $7, $8,
            $9, $10, $11, $12, $13,
            $14, $15, $16, true, $17
        )
        RETURNING {ACCOUNT_COLUMNS}
        "#
    );

    let row: EmailAccountRow = sqlx::query_as(&sql)
        .bind(params.organization_id)
        .bind(&params.email_address)
        .bind(&params.display_name)
        .bind(&params.imap_host)
        .bind(params.imap_port)
        .bind(params.imap_secure)
        .bind(&params.imap_user)
        .bind(&params.imap_password)
        .bind(&params.smtp_host)
        .bind(params.smtp_port)
        .bind(params.smtp_secure)
        .bind(&params.smtp_user)
        .bind(&params.smtp_password)
        .bind(&params.signature)
        .bind(&params.signature_links)
        .bind(params.import_mode)
        .bind(params.created_by_user_id)
        .fetch_one(db)
        .await?;

    Ok(row)
}

pub async fn update_account(
    db: &PgPool,
    params: &UpdateEmailAccountParams,
) -> AppResult<EmailAccountRow> {
    let sql = format!(
        r#"
        UPDATE inbox_email_accounts
           SET display_name = $3,
               imap_host = $4,
               imap_port = $5,
               imap_secure = $6,
               imap_user = $7,
               imap_password = $8,
               smtp_host = $9,
               smtp_port = $10,
               smtp_secure = $11,
               smtp_user = $12,
               smtp_password = $13,
               signature = $14,
               signature_links = $15,
               import_mode = $16,
               is_active = $17,
               uid_validity = CASE WHEN $18 THEN NULL ELSE uid_validity END,
               last_uid = CASE WHEN $18 THEN 0 ELSE last_uid END,
               last_error = CASE WHEN $18 THEN NULL ELSE last_error END,
               updated_at = NOW()
         WHERE id = $1 AND organization_id = $2
        RETURNING {ACCOUNT_COLUMNS}
        "#
    );

    let row: EmailAccountRow = sqlx::query_as(&sql)
        .bind(params.id)
        .bind(params.organization_id)
        .bind(&params.display_name)
        .bind(&params.imap_host)
        .bind(params.imap_port)
        .bind(params.imap_secure)
        .bind(&params.imap_user)
        .bind(&params.imap_password)
        .bind(&params.smtp_host)
        .bind(params.smtp_port)
        .bind(params.smtp_secure)
        .bind(&params.smtp_user)
        .bind(&params.smtp_password)
        .bind(&params.signature)
        .bind(&params.signature_links)
        .bind(&params.import_mode)
        .bind(params.is_active)
        .bind(params.imap_changed)
        .fetch_one(db)
        .await?;

    Ok(row)
}

pub async fn delete_account(db: &PgPool, organization_id: Uuid, id: Uuid) -> AppResult<u64> {
    let res =
        sqlx::query("DELETE FROM inbox_email_accounts WHERE id = $1 AND organization_id = $2")
            .bind(id)
            .bind(organization_id)
            .execute(db)
            .await?;
    Ok(res.rows_affected())
}

pub async fn touch_account_synced(
    db: &PgPool,
    organization_id: Uuid,
    id: Uuid,
    now: DateTime<Utc>,
) -> AppResult<u64> {
    let res = sqlx::query(
        r#"
        UPDATE inbox_email_accounts
           SET last_synced_at = $3, updated_at = NOW()
         WHERE id = $1 AND organization_id = $2
        "#,
    )
    .bind(id)
    .bind(organization_id)
    .bind(now)
    .execute(db)
    .await?;
    Ok(res.rows_affected())
}

pub async fn find_account_id_by_id(
    db: &PgPool,
    organization_id: Uuid,
    id: Uuid,
) -> AppResult<Option<Uuid>> {
    let existing_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM inbox_email_accounts WHERE id = $1 AND organization_id = $2 LIMIT 1",
    )
    .bind(id)
    .bind(organization_id)
    .fetch_optional(db)
    .await?;
    Ok(existing_id)
}

pub async fn find_account_id_by_email(
    db: &PgPool,
    organization_id: Uuid,
    email_address: &str,
) -> AppResult<Option<Uuid>> {
    let existing_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM inbox_email_accounts WHERE organization_id = $1 AND LOWER(email_address) = LOWER($2) LIMIT 1",
    )
    .bind(organization_id)
    .bind(email_address)
    .fetch_optional(db)
    .await?;
    Ok(existing_id)
}

pub async fn update_oauth_account(
    db: &PgPool,
    account_id: Uuid,
    organization_id: Uuid,
    auth_type: &str,
    resolved: &ResolvedOAuthMailbox,
) -> AppResult<()> {
    sqlx::query(
        r#"
        UPDATE inbox_email_accounts
           SET email_address = $3,
               display_name = COALESCE(display_name, $4),
               auth_type = $5,
               imap_host = $6,
               imap_port = $7,
               imap_secure = $8,
               imap_user = $3,
               imap_password = NULL,
               smtp_host = $9,
               smtp_port = $10,
               smtp_secure = $11,
               smtp_user = $3,
               smtp_password = NULL,
               oauth_access_token = $12,
               oauth_refresh_token = COALESCE($13, oauth_refresh_token),
               oauth_token_expires_at = $14,
               oauth_tenant = $15,
               last_error = NULL,
               is_active = true,
               updated_at = NOW()
         WHERE id = $1 AND organization_id = $2
        "#,
    )
    .bind(account_id)
    .bind(organization_id)
    .bind(&resolved.email_address)
    .bind(&resolved.display_name)
    .bind(auth_type)
    .bind(&resolved.imap_host)
    .bind(resolved.imap_port)
    .bind(resolved.imap_secure)
    .bind(&resolved.smtp_host)
    .bind(resolved.smtp_port)
    .bind(resolved.smtp_secure)
    .bind(&resolved.access_token)
    .bind(&resolved.refresh_token)
    .bind(resolved.expires_at)
    .bind(&resolved.oauth_tenant)
    .execute(db)
    .await?;

    Ok(())
}

pub async fn insert_oauth_account(
    db: &PgPool,
    organization_id: Uuid,
    user_id: Uuid,
    auth_type: &str,
    resolved: &ResolvedOAuthMailbox,
) -> AppResult<()> {
    sqlx::query(
        r#"
        INSERT INTO inbox_email_accounts (
            organization_id, email_address, display_name, auth_type,
            imap_host, imap_port, imap_secure, imap_user,
            smtp_host, smtp_port, smtp_secure, smtp_user,
            oauth_access_token, oauth_refresh_token, oauth_token_expires_at, oauth_tenant,
            import_mode, is_active, created_by_user_id
        )
        VALUES (
            $1, $2, $3, $4,
            $5, $6, $7, $2,
            $8, $9, $10, $2,
            $11, $12, $13, $14,
            'replies', true, $15
        )
        "#,
    )
    .bind(organization_id)
    .bind(&resolved.email_address)
    .bind(&resolved.display_name)
    .bind(auth_type)
    .bind(&resolved.imap_host)
    .bind(resolved.imap_port)
    .bind(resolved.imap_secure)
    .bind(&resolved.smtp_host)
    .bind(resolved.smtp_port)
    .bind(resolved.smtp_secure)
    .bind(&resolved.access_token)
    .bind(&resolved.refresh_token)
    .bind(resolved.expires_at)
    .bind(&resolved.oauth_tenant)
    .bind(user_id)
    .execute(db)
    .await?;

    Ok(())
}

pub async fn find_lead_brief(
    db: &PgPool,
    organization_id: Uuid,
    lead_id: Uuid,
) -> AppResult<Option<(Uuid, String, Option<String>)>> {
    let row: Option<(Uuid, String, Option<String>)> = sqlx::query_as(
        "SELECT id, name, avatar_url FROM inbox_leads WHERE id = $1 AND organization_id = $2 LIMIT 1",
    )
    .bind(lead_id)
    .bind(organization_id)
    .fetch_optional(db)
    .await?;
    Ok(row)
}

pub async fn record_sent_email(
    db: &PgPool,
    params: &SendEmailRecordParams,
) -> AppResult<(Uuid, Uuid)> {
    let mut tx = db.begin().await?;

    let thread_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO inbox_threads (
            organization_id, email_account_id, social_account_id,
            platform, channel, external_id,
            participant_external_id, participant_name, participant_avatar_url,
            subject, status, unread_count, last_message_at, last_message_preview, metadata
        )
        VALUES (
            $1, $2, NULL,
            'email'::social_accounts_platform_enum, 'email'::inbox_channel_enum, $3,
            $4, $5, $6,
            $7, 'pending'::inbox_thread_status_enum, 0, $8, $9, $10
        )
        RETURNING id
        "#,
    )
    .bind(params.organization_id)
    .bind(params.account_id)
    .bind(&params.message_external_id)
    .bind(&params.to)
    .bind(&params.participant_name)
    .bind(&params.participant_avatar)
    .bind(&params.subject)
    .bind(params.now)
    .bind(&params.preview)
    .bind(&params.thread_meta)
    .fetch_one(&mut *tx)
    .await?;

    let message_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO inbox_messages (
            thread_id, organization_id, external_id, direction,
            author_name, author_external_id, text, media_urls,
            status, sent_by_user_id, sent_at, metadata
        )
        VALUES (
            $1, $2, $3, 'outbound'::inbox_message_direction_enum,
            $4, $5, $6, '[]'::jsonb,
            'sent'::inbox_message_status_enum, $7, $8, $9
        )
        RETURNING id
        "#,
    )
    .bind(thread_id)
    .bind(params.organization_id)
    .bind(&params.message_external_id)
    .bind(&params.author_name)
    .bind(&params.author_email)
    .bind(&params.text)
    .bind(params.sent_by_user_id)
    .bind(params.now)
    .bind(&params.message_meta)
    .fetch_one(&mut *tx)
    .await?;

    if let Some(lid) = params.lead_id {
        sqlx::query(
            "UPDATE inbox_leads SET last_contact_at = $3, updated_at = NOW() WHERE id = $1 AND organization_id = $2",
        )
        .bind(lid)
        .bind(params.organization_id)
        .bind(params.now)
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;

    Ok((thread_id, message_id))
}
