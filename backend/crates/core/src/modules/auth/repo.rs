use chrono::{DateTime, Utc};
use sqlx::{PgPool, Postgres, Transaction};
use uuid::Uuid;

use crate::error::AppError;

use super::model::{LoginUserRow, RawSessionRow, RawUserRow, TemplateRoleRow};

/// Stable advisory lock key used to serialize initial workspace creation so a
/// self-hosted instance can never race and create more than one root organization.
const SINGLE_WORKSPACE_LOCK_KEY: i64 = 0x534F_4F43_4946_5901;

pub async fn count_root_organizations(db: &PgPool) -> Result<i64, AppError> {
    let count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM organizations WHERE parent_org_id IS NULL")
            .fetch_one(db)
            .await?;
    Ok(count)
}

pub async fn acquire_single_workspace_lock_tx(
    tx: &mut Transaction<'_, Postgres>,
) -> Result<(), AppError> {
    sqlx::query("SELECT pg_advisory_xact_lock($1)")
        .bind(SINGLE_WORKSPACE_LOCK_KEY)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

pub async fn count_root_organizations_tx(
    tx: &mut Transaction<'_, Postgres>,
) -> Result<i64, AppError> {
    let count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM organizations WHERE parent_org_id IS NULL")
            .fetch_one(&mut **tx)
            .await?;
    Ok(count)
}

pub async fn email_exists_tx(
    tx: &mut Transaction<'_, Postgres>,
    email: &str,
) -> Result<bool, AppError> {
    let exists: Option<(i32,)> =
        sqlx::query_as("SELECT 1 FROM users WHERE LOWER(email) = $1 LIMIT 1")
            .bind(email)
            .fetch_optional(&mut **tx)
            .await?;
    Ok(exists.is_some())
}

pub async fn org_slug_exists_tx(
    tx: &mut Transaction<'_, Postgres>,
    slug: &str,
) -> Result<bool, AppError> {
    let exists: Option<(i32,)> =
        sqlx::query_as("SELECT 1 FROM organizations WHERE LOWER(slug) = LOWER($1) LIMIT 1")
            .bind(slug)
            .fetch_optional(&mut **tx)
            .await?;
    Ok(exists.is_some())
}

pub async fn org_slug_exists(db: &PgPool, slug: &str) -> Result<bool, AppError> {
    let taken: Option<(i32,)> =
        sqlx::query_as("SELECT 1 FROM organizations WHERE LOWER(slug) = LOWER($1) LIMIT 1")
            .bind(slug)
            .fetch_optional(db)
            .await?;
    Ok(taken.is_some())
}

pub async fn insert_organization_tx(
    tx: &mut Transaction<'_, Postgres>,
    name: &str,
    slug: &str,
    account_type: &str,
    timezone: &str,
) -> Result<Uuid, AppError> {
    let org_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO organizations (name, slug, account_type, timezone, is_active, is_on_trial, subscription_status, approval_status)
        VALUES ($1, $2, $3, $4, true, false, 'active', 'approved')
        RETURNING id
        "#,
    )
    .bind(name)
    .bind(slug)
    .bind(account_type)
    .bind(timezone)
    .fetch_one(&mut **tx)
    .await?;
    Ok(org_id)
}

pub async fn fetch_template_roles_tx(
    tx: &mut Transaction<'_, Postgres>,
) -> Result<Vec<TemplateRoleRow>, AppError> {
    let templates: Vec<TemplateRoleRow> = sqlx::query_as(
        r#"
        SELECT name, slug, description, base_role::text AS base_role, is_default, sort_order, applies_to_account_types
          FROM roles
         WHERE organization_id IS NULL
         ORDER BY sort_order ASC
        "#,
    )
    .fetch_all(&mut **tx)
    .await?;
    Ok(templates)
}

pub async fn insert_org_role_from_template_tx(
    tx: &mut Transaction<'_, Postgres>,
    org_id: Uuid,
    tpl: &TemplateRoleRow,
) -> Result<Uuid, AppError> {
    let new_role_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO roles (organization_id, name, slug, description, base_role, is_system, is_default, sort_order, applies_to_account_types)
        VALUES ($1, $2, $3, $4, $5::users_role_enum, true, $6, $7, $8)
        RETURNING id
        "#,
    )
    .bind(org_id)
    .bind(&tpl.name)
    .bind(&tpl.slug)
    .bind(&tpl.description)
    .bind(&tpl.base_role)
    .bind(tpl.is_default)
    .bind(tpl.sort_order)
    .bind(&tpl.applies_to_account_types)
    .fetch_one(&mut **tx)
    .await?;
    Ok(new_role_id)
}

pub async fn copy_template_role_permissions_tx(
    tx: &mut Transaction<'_, Postgres>,
    new_role_id: Uuid,
    org_id: Uuid,
    base_role: &str,
) -> Result<(), AppError> {
    sqlx::query(
        r#"
        INSERT INTO role_permissions (role, role_id, permission_id, organization_id, is_granted)
        SELECT role, $1, permission_id, $2, is_granted
          FROM role_permissions
         WHERE organization_id IS NULL AND role::text = $3 AND is_granted = true
        "#,
    )
    .bind(new_role_id)
    .bind(org_id)
    .bind(base_role)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn insert_user_tx(
    tx: &mut Transaction<'_, Postgres>,
    org_id: Uuid,
    email: &str,
    password_hash: &str,
    first_name: &str,
    last_name: &str,
) -> Result<Uuid, AppError> {
    let user_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO users (organization_id, email, password_hash, first_name, last_name, is_active, is_verified, last_login_at)
        VALUES ($1, $2, $3, $4, $5, true, true, NOW())
        RETURNING id
        "#,
    )
    .bind(org_id)
    .bind(email)
    .bind(password_hash)
    .bind(first_name)
    .bind(last_name)
    .fetch_one(&mut **tx)
    .await?;
    Ok(user_id)
}

pub async fn insert_org_member_admin_tx(
    tx: &mut Transaction<'_, Postgres>,
    user_id: Uuid,
    org_id: Uuid,
    role_id: Option<Uuid>,
) -> Result<(), AppError> {
    sqlx::query(
        r#"
        INSERT INTO organization_members (user_id, organization_id, role, role_id, is_active, status, joined_at)
        VALUES ($1, $2, 'admin'::users_role_enum, $3, true, 'accepted', NOW())
        "#,
    )
    .bind(user_id)
    .bind(org_id)
    .bind(role_id)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn insert_session_tx(
    tx: &mut Transaction<'_, Postgres>,
    user_id: Uuid,
    access_token: &str,
    refresh_token: &str,
    user_agent: Option<String>,
    expires_at: DateTime<Utc>,
) -> Result<(), AppError> {
    sqlx::query(
        r#"
        INSERT INTO user_sessions (user_id, token, refresh_token, user_agent, expires_at, last_active_at)
        VALUES ($1, $2, $3, $4, $5, NOW())
        "#,
    )
    .bind(user_id)
    .bind(access_token)
    .bind(refresh_token)
    .bind(user_agent)
    .bind(expires_at)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn insert_session(
    db: &PgPool,
    user_id: Uuid,
    access_token: &str,
    refresh_token: &str,
    user_agent: Option<String>,
    expires_at: DateTime<Utc>,
) -> Result<(), AppError> {
    sqlx::query(
        r#"
        INSERT INTO user_sessions (user_id, token, refresh_token, user_agent, expires_at, last_active_at)
        VALUES ($1, $2, $3, $4, $5, NOW())
        "#,
    )
    .bind(user_id)
    .bind(access_token)
    .bind(refresh_token)
    .bind(user_agent)
    .bind(expires_at)
    .execute(db)
    .await?;
    Ok(())
}

pub async fn find_login_user_by_email(
    db: &PgPool,
    email: &str,
) -> Result<Option<LoginUserRow>, AppError> {
    let user: Option<LoginUserRow> = sqlx::query_as(
        "SELECT id, email, password_hash, organization_id, is_active, is_deleted FROM users WHERE LOWER(email) = $1 LIMIT 1",
    )
    .bind(email)
    .fetch_optional(db)
    .await?;
    Ok(user)
}

pub async fn find_membership_by_slug(
    db: &PgPool,
    user_id: Uuid,
    slug: &str,
) -> Result<Option<(Uuid, String, Option<Uuid>)>, AppError> {
    let membership: Option<(Uuid, String, Option<Uuid>)> = sqlx::query_as(
        r#"
        SELECT m.organization_id, m.role::text, m.role_id
          FROM organization_members m
          JOIN organizations o ON o.id = m.organization_id
         WHERE m.user_id = $1 AND LOWER(o.slug) = LOWER($2) AND m.is_active = true AND o.is_active = true
         LIMIT 1
        "#,
    )
    .bind(user_id)
    .bind(slug)
    .fetch_optional(db)
    .await?;
    Ok(membership)
}

pub async fn find_default_membership(
    db: &PgPool,
    user_id: Uuid,
    home_org_id: Uuid,
) -> Result<Option<(Uuid, String, Option<Uuid>)>, AppError> {
    let membership: Option<(Uuid, String, Option<Uuid>)> = sqlx::query_as(
        r#"
        SELECT m.organization_id, m.role::text, m.role_id
          FROM organization_members m
          JOIN organizations o ON o.id = m.organization_id
         WHERE m.user_id = $1 AND m.is_active = true AND o.is_active = true
         ORDER BY (m.organization_id = $2) DESC, m.created_at ASC
         LIMIT 1
        "#,
    )
    .bind(user_id)
    .bind(home_org_id)
    .fetch_optional(db)
    .await?;
    Ok(membership)
}

pub async fn touch_user_last_login(db: &PgPool, user_id: Uuid) -> Result<(), AppError> {
    sqlx::query("UPDATE users SET last_login_at = NOW() WHERE id = $1")
        .bind(user_id)
        .execute(db)
        .await?;
    Ok(())
}

pub async fn delete_session_by_token(
    db: &PgPool,
    user_id: Uuid,
    token: &str,
) -> Result<(), AppError> {
    sqlx::query("DELETE FROM user_sessions WHERE user_id = $1 AND token = $2")
        .bind(user_id)
        .bind(token)
        .execute(db)
        .await?;
    Ok(())
}

pub async fn find_active_session_by_refresh(
    db: &PgPool,
    refresh_token: &str,
    user_id: Uuid,
) -> Result<Option<Uuid>, AppError> {
    let session_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM user_sessions WHERE refresh_token = $1 AND user_id = $2 AND expires_at > NOW() LIMIT 1",
    )
    .bind(refresh_token)
    .bind(user_id)
    .fetch_optional(db)
    .await?;
    Ok(session_id)
}

pub async fn find_active_membership(
    db: &PgPool,
    user_id: Uuid,
    organization_id: Uuid,
) -> Result<Option<(String, Option<Uuid>)>, AppError> {
    let row: Option<(String, Option<Uuid>)> = sqlx::query_as(
        "SELECT role::text, role_id FROM organization_members WHERE user_id = $1 AND organization_id = $2 AND is_active = true LIMIT 1",
    )
    .bind(user_id)
    .bind(organization_id)
    .fetch_optional(db)
    .await?;
    Ok(row)
}

pub async fn update_session_tokens(
    db: &PgPool,
    session_id: Uuid,
    access_token: &str,
    refresh_token: &str,
    expires_at: DateTime<Utc>,
) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE user_sessions SET token = $2, refresh_token = $3, expires_at = $4, updated_at = NOW() WHERE id = $1",
    )
    .bind(session_id)
    .bind(access_token)
    .bind(refresh_token)
    .bind(expires_at)
    .execute(db)
    .await?;
    Ok(())
}

pub async fn find_password_hash(db: &PgPool, user_id: Uuid) -> Result<String, AppError> {
    let hash: String = sqlx::query_scalar("SELECT password_hash FROM users WHERE id = $1 LIMIT 1")
        .bind(user_id)
        .fetch_one(db)
        .await?;
    Ok(hash)
}

pub async fn update_password_hash(
    db: &PgPool,
    user_id: Uuid,
    new_hash: &str,
) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE users SET password_hash = $2, must_change_password = false, updated_at = NOW() WHERE id = $1",
    )
    .bind(user_id)
    .bind(new_hash)
    .execute(db)
    .await?;
    Ok(())
}

pub async fn find_latest_notification_timestamp_ms(
    db: &PgPool,
    user_id: Uuid,
    organization_id: Uuid,
) -> Option<f64> {
    sqlx::query_scalar(
        r#"
        SELECT EXTRACT(EPOCH FROM MAX(GREATEST(created_at, COALESCE(read_at, created_at)))) * 1000.0
          FROM in_app_notifications
         WHERE user_id = $1 AND organization_id = $2
        "#,
    )
    .bind(user_id)
    .bind(organization_id)
    .fetch_optional(db)
    .await
    .ok()
    .flatten()
}

pub async fn find_accepted_membership(
    db: &PgPool,
    user_id: Uuid,
    organization_id: Uuid,
) -> Result<Option<(String, Option<Uuid>)>, AppError> {
    let membership: Option<(String, Option<Uuid>)> = sqlx::query_as(
        r#"
        SELECT m.role::text, m.role_id
          FROM organization_members m
          JOIN organizations o ON o.id = m.organization_id
         WHERE m.user_id = $1
           AND m.organization_id = $2
           AND m.is_active = true
           AND m.status = 'accepted'
           AND o.is_active = true
         LIMIT 1
        "#,
    )
    .bind(user_id)
    .bind(organization_id)
    .fetch_optional(db)
    .await?;
    Ok(membership)
}

pub async fn update_session_timeout(
    db: &PgPool,
    user_id: Uuid,
    timeout: i32,
) -> Result<(), AppError> {
    sqlx::query("UPDATE users SET session_timeout_minutes = $2, updated_at = NOW() WHERE id = $1")
        .bind(user_id)
        .bind(timeout)
        .execute(db)
        .await?;
    Ok(())
}

pub async fn list_active_sessions(
    db: &PgPool,
    user_id: Uuid,
) -> Result<Vec<RawSessionRow>, AppError> {
    let rows: Vec<RawSessionRow> = sqlx::query_as(
        r#"
        SELECT id, ip_address::text AS ip_address, user_agent, created_at, last_active_at, expires_at
          FROM user_sessions
         WHERE user_id = $1 AND expires_at > NOW()
         ORDER BY created_at DESC
        "#,
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn delete_other_sessions(
    db: &PgPool,
    user_id: Uuid,
    current_session_id: Uuid,
) -> Result<(), AppError> {
    sqlx::query("DELETE FROM user_sessions WHERE user_id = $1 AND id <> $2")
        .bind(user_id)
        .bind(current_session_id)
        .execute(db)
        .await?;
    Ok(())
}

pub async fn delete_session_by_id(
    db: &PgPool,
    session_id: Uuid,
    user_id: Uuid,
) -> Result<u64, AppError> {
    let res = sqlx::query("DELETE FROM user_sessions WHERE id = $1 AND user_id = $2")
        .bind(session_id)
        .bind(user_id)
        .execute(db)
        .await?;
    Ok(res.rows_affected())
}

pub async fn find_raw_user_by_id(db: &PgPool, user_id: Uuid) -> Result<RawUserRow, AppError> {
    let u: RawUserRow = sqlx::query_as(
        r#"
        SELECT id, email, first_name, last_name, avatar_url, is_active, is_verified,
               two_factor_enabled, must_change_password, last_login_at, created_at, updated_at
          FROM users
         WHERE id = $1
         LIMIT 1
        "#,
    )
    .bind(user_id)
    .fetch_one(db)
    .await?;
    Ok(u)
}
