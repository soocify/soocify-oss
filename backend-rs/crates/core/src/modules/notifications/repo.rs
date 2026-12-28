use chrono::{DateTime, Utc};
use serde_json::Value;
use sqlx::PgPool;
use uuid::Uuid;

use crate::error::AppResult;

use super::{dto::NotificationDeviceView, model::InAppNotificationRow};

pub async fn list_in_app_notifications(
    db: &PgPool,
    user_id: Uuid,
    org_id: Uuid,
    before: Option<DateTime<Utc>>,
    unread_only: bool,
    limit_plus_one: i64,
    offset: i64,
) -> AppResult<Vec<InAppNotificationRow>> {
    let rows: Vec<InAppNotificationRow> = sqlx::query_as(
        r#"
        SELECT id, organization_id, user_id, type AS notification_type, title, body, link,
               read_at, metadata, created_at, updated_at
          FROM in_app_notifications
         WHERE user_id = $1
           AND organization_id = $2
           AND ($3::timestamptz IS NULL OR created_at < $3)
           AND (NOT $4::boolean OR read_at IS NULL)
         ORDER BY created_at DESC
         LIMIT $5 OFFSET $6
        "#,
    )
    .bind(user_id)
    .bind(org_id)
    .bind(before)
    .bind(unread_only)
    .bind(limit_plus_one)
    .bind(offset)
    .fetch_all(db)
    .await?;

    Ok(rows)
}

pub async fn count_in_app_totals(
    db: &PgPool,
    user_id: Uuid,
    org_id: Uuid,
) -> AppResult<(i64, i64)> {
    let counts: (i64, i64) = sqlx::query_as(
        r#"
        SELECT
            COUNT(*)::bigint AS total,
            COUNT(*) FILTER (WHERE read_at IS NULL)::bigint AS unread_count
          FROM in_app_notifications
         WHERE user_id = $1 AND organization_id = $2
        "#,
    )
    .bind(user_id)
    .bind(org_id)
    .fetch_one(db)
    .await?;

    Ok(counts)
}

pub async fn fetch_unread_count(
    db: &PgPool,
    user_id: Uuid,
    organization_id: Uuid,
) -> AppResult<i64> {
    let count: i64 = sqlx::query_scalar(
        r#"
        SELECT COUNT(*)::bigint
          FROM in_app_notifications
         WHERE user_id = $1 AND organization_id = $2 AND read_at IS NULL
        "#,
    )
    .bind(user_id)
    .bind(organization_id)
    .fetch_one(db)
    .await?;
    Ok(count)
}

pub async fn mark_notification_read(
    db: &PgPool,
    id: Uuid,
    user_id: Uuid,
    org_id: Uuid,
) -> AppResult<u64> {
    let res = sqlx::query(
        r#"
        UPDATE in_app_notifications
           SET read_at = COALESCE(read_at, NOW()), updated_at = NOW()
         WHERE id = $1 AND user_id = $2 AND organization_id = $3
        "#,
    )
    .bind(id)
    .bind(user_id)
    .bind(org_id)
    .execute(db)
    .await?;

    Ok(res.rows_affected())
}

pub async fn mark_all_notifications_read(
    db: &PgPool,
    user_id: Uuid,
    org_id: Uuid,
) -> AppResult<u64> {
    let res = sqlx::query(
        r#"
        UPDATE in_app_notifications
           SET read_at = NOW(), updated_at = NOW()
         WHERE user_id = $1 AND organization_id = $2 AND read_at IS NULL
        "#,
    )
    .bind(user_id)
    .bind(org_id)
    .execute(db)
    .await?;

    Ok(res.rows_affected())
}

pub async fn fetch_user_notification_preferences_raw(
    db: &PgPool,
    user_id: Uuid,
) -> AppResult<Option<Value>> {
    let raw: Option<Option<Value>> =
        sqlx::query_scalar("SELECT notification_preferences FROM users WHERE id = $1 LIMIT 1")
            .bind(user_id)
            .fetch_optional(db)
            .await?;

    Ok(raw.flatten())
}

pub async fn update_user_notification_preferences_raw(
    db: &PgPool,
    user_id: Uuid,
    serialized: &Value,
) -> AppResult<()> {
    sqlx::query("UPDATE users SET notification_preferences = $2, updated_at = NOW() WHERE id = $1")
        .bind(user_id)
        .bind(serialized)
        .execute(db)
        .await?;

    Ok(())
}

pub async fn list_active_devices(
    db: &PgPool,
    user_id: Uuid,
) -> AppResult<Vec<NotificationDeviceView>> {
    let rows: Vec<NotificationDeviceView> = sqlx::query_as(
        r#"
        SELECT id, user_id, organization_id, endpoint, platform, keys,
               device_name, app_version, is_active, last_seen_at, created_at, updated_at
          FROM notification_devices
         WHERE user_id = $1 AND is_active = true
         ORDER BY last_seen_at DESC
        "#,
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;

    Ok(rows)
}

#[allow(clippy::too_many_arguments)]
pub async fn upsert_notification_device(
    db: &PgPool,
    user_id: Uuid,
    org_id: Uuid,
    endpoint: &str,
    platform: &str,
    keys: Option<Value>,
    device_name: Option<String>,
    app_version: Option<String>,
) -> AppResult<NotificationDeviceView> {
    let row: NotificationDeviceView = sqlx::query_as(
        r#"
        INSERT INTO notification_devices (
            user_id, organization_id, endpoint, platform, keys,
            device_name, app_version, is_active, last_seen_at
        )
        VALUES (
            $1, $2, $3, $4, COALESCE($5, '{}'::jsonb),
            $6, $7, true, NOW()
        )
        ON CONFLICT (user_id, endpoint) DO UPDATE SET
            organization_id = EXCLUDED.organization_id,
            platform = EXCLUDED.platform,
            keys = COALESCE(EXCLUDED.keys, notification_devices.keys),
            device_name = COALESCE(EXCLUDED.device_name, notification_devices.device_name),
            app_version = COALESCE(EXCLUDED.app_version, notification_devices.app_version),
            is_active = true,
            last_seen_at = NOW(),
            updated_at = NOW()
        RETURNING id, user_id, organization_id, endpoint, platform, keys,
                  device_name, app_version, is_active, last_seen_at, created_at, updated_at
        "#,
    )
    .bind(user_id)
    .bind(org_id)
    .bind(endpoint)
    .bind(platform)
    .bind(keys)
    .bind(device_name)
    .bind(app_version)
    .fetch_one(db)
    .await?;

    Ok(row)
}

pub async fn delete_device_by_endpoint(
    db: &PgPool,
    user_id: Uuid,
    endpoint: &str,
) -> AppResult<u64> {
    let removed =
        sqlx::query("DELETE FROM notification_devices WHERE user_id = $1 AND endpoint = $2")
            .bind(user_id)
            .bind(endpoint)
            .execute(db)
            .await?
            .rows_affected();

    Ok(removed)
}

pub async fn delete_device_by_id(db: &PgPool, user_id: Uuid, id: Uuid) -> AppResult<u64> {
    let removed = sqlx::query("DELETE FROM notification_devices WHERE user_id = $1 AND id = $2")
        .bind(user_id)
        .bind(id)
        .execute(db)
        .await?
        .rows_affected();

    Ok(removed)
}

pub async fn count_active_devices(db: &PgPool, user_id: Uuid) -> AppResult<i64> {
    let device_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM notification_devices WHERE user_id = $1 AND is_active = true",
    )
    .bind(user_id)
    .fetch_one(db)
    .await?;

    Ok(device_count)
}

#[allow(clippy::too_many_arguments)]
pub async fn insert_in_app_notification(
    db: &PgPool,
    organization_id: Uuid,
    user_id: Uuid,
    notification_type: &str,
    title: &str,
    body: Option<&str>,
    link: Option<&str>,
    metadata: &Value,
) -> AppResult<InAppNotificationRow> {
    let row: InAppNotificationRow = sqlx::query_as(
        r#"
        INSERT INTO in_app_notifications (
            organization_id, user_id, type, title, body, link, metadata
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING id, organization_id, user_id, type AS notification_type, title, body, link,
                  read_at, metadata, created_at, updated_at
        "#,
    )
    .bind(organization_id)
    .bind(user_id)
    .bind(notification_type)
    .bind(title)
    .bind(body)
    .bind(link)
    .bind(metadata)
    .fetch_one(db)
    .await?;

    Ok(row)
}

pub async fn fetch_user_email_and_prefs(
    db: &PgPool,
    user_id: Uuid,
) -> AppResult<Option<(String, bool, Option<Value>)>> {
    let row: Option<(String, bool, Option<Value>)> = sqlx::query_as(
        r#"
        SELECT email, is_active, notification_preferences
          FROM users
         WHERE id = $1 AND is_deleted = false
         LIMIT 1
        "#,
    )
    .bind(user_id)
    .fetch_optional(db)
    .await?;

    Ok(row)
}
