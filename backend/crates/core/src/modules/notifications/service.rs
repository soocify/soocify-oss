use serde_json::{json, Value};
use sqlx::PgPool;
use uuid::Uuid;

use crate::{
    error::{AppError, AppResult},
    state::AppState,
};

use super::{
    dto::{
        InAppNotificationView, ListNotificationsQuery, NotificationDeviceView,
        NotificationPreferences, RegisterDeviceDto, UnregisterDeviceDto,
        UpdateNotificationPreferencesDto,
    },
    repo,
};

pub async fn list_in_app(
    db: &PgPool,
    user_id: Uuid,
    org_id: Uuid,
    query: &ListNotificationsQuery,
) -> AppResult<Value> {
    let limit = query.limit.unwrap_or(20).clamp(1, 100);
    let page = query.page.unwrap_or(1).max(1);
    let offset = if query.before.is_some() {
        0
    } else {
        (page - 1) * limit
    };
    let unread_only = query.unread_only.unwrap_or(false);

    let rows = repo::list_in_app_notifications(
        db,
        user_id,
        org_id,
        query.before,
        unread_only,
        limit + 1,
        offset,
    )
    .await?;

    let has_more = rows.len() as i64 > limit;
    let items: Vec<InAppNotificationView> = rows
        .into_iter()
        .take(limit as usize)
        .map(InAppNotificationView::from)
        .collect();
    let next_cursor = if has_more {
        items.last().map(|item| item.created_at.to_rfc3339())
    } else {
        None
    };

    let (total, unread_count) = repo::count_in_app_totals(db, user_id, org_id).await?;

    Ok(json!({
        "items": items,
        "nextCursor": next_cursor,
        "unreadCount": unread_count,
        "total": total,
        "page": page,
        "limit": limit,
    }))
}

pub async fn unread_count(db: &PgPool, user_id: Uuid, org_id: Uuid) -> AppResult<Value> {
    let count = repo::fetch_unread_count(db, user_id, org_id).await?;
    Ok(json!({ "unreadCount": count }))
}

pub async fn mark_read(
    state: &AppState,
    user_id: Uuid,
    org_id: Uuid,
    id: Uuid,
) -> AppResult<Value> {
    let rows_affected = repo::mark_notification_read(&state.db, id, user_id, org_id).await?;
    if rows_affected == 0 {
        return Err(AppError::not_found("Notification not found"));
    }

    let unread = repo::fetch_unread_count(&state.db, user_id, org_id).await?;
    emit_notifications_read(state, user_id, org_id, unread);

    Ok(json!({
        "id": id,
        "read": true,
        "unreadCount": unread,
    }))
}

pub async fn mark_all_read(state: &AppState, user_id: Uuid, org_id: Uuid) -> AppResult<Value> {
    let marked_read = repo::mark_all_notifications_read(&state.db, user_id, org_id).await?;

    let unread = repo::fetch_unread_count(&state.db, user_id, org_id).await?;
    emit_notifications_read(state, user_id, org_id, unread);

    Ok(json!({
        "markedRead": marked_read,
        "unreadCount": unread,
    }))
}

pub async fn get_preferences(db: &PgPool, user_id: Uuid) -> AppResult<NotificationPreferences> {
    let raw = repo::fetch_user_notification_preferences_raw(db, user_id).await?;

    let prefs = raw
        .and_then(|v| serde_json::from_value::<NotificationPreferences>(v).ok())
        .unwrap_or_default();

    Ok(prefs)
}

pub async fn update_preferences(
    db: &PgPool,
    user_id: Uuid,
    body: UpdateNotificationPreferencesDto,
) -> AppResult<NotificationPreferences> {
    let existing_raw = repo::fetch_user_notification_preferences_raw(db, user_id).await?;

    let mut prefs = existing_raw
        .and_then(|v| serde_json::from_value::<NotificationPreferences>(v).ok())
        .unwrap_or_default();

    prefs.apply_patch(body);

    let serialized = serde_json::to_value(&prefs)
        .map_err(|e| AppError::Internal(anyhow::anyhow!("Failed to serialize preferences: {e}")))?;

    repo::update_user_notification_preferences_raw(db, user_id, &serialized).await?;

    Ok(prefs)
}

pub async fn list_devices(db: &PgPool, user_id: Uuid) -> AppResult<Vec<NotificationDeviceView>> {
    repo::list_active_devices(db, user_id).await
}

pub async fn register_device(
    db: &PgPool,
    user_id: Uuid,
    org_id: Uuid,
    body: RegisterDeviceDto,
) -> AppResult<NotificationDeviceView> {
    let endpoint = body.endpoint.trim();
    if endpoint.is_empty() {
        return Err(AppError::bad_request(
            "Device endpoint or token is required",
        ));
    }

    let platform = body
        .platform
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("web")
        .to_ascii_lowercase();

    repo::upsert_notification_device(
        db,
        user_id,
        org_id,
        endpoint,
        &platform,
        body.keys,
        body.device_name,
        body.app_version,
    )
    .await
}

pub async fn unregister_device(
    db: &PgPool,
    user_id: Uuid,
    query: UnregisterDeviceDto,
    raw_body: &str,
) -> AppResult<Value> {
    let body_dto = if raw_body.trim().is_empty() {
        UnregisterDeviceDto::default()
    } else {
        serde_json::from_str::<UnregisterDeviceDto>(raw_body)
            .map_err(|e| AppError::bad_request(format!("Invalid request body: {e}")))?
    };
    let endpoint = body_dto
        .endpoint
        .or(query.endpoint)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let device_id = body_dto.id.or(query.id);

    let removed = if let Some(ep) = endpoint {
        repo::delete_device_by_endpoint(db, user_id, &ep).await?
    } else if let Some(id) = device_id {
        repo::delete_device_by_id(db, user_id, id).await?
    } else {
        return Err(AppError::bad_request(
            "Provide an endpoint, token, or device id to unregister",
        ));
    };

    Ok(json!({
        "removed": removed > 0,
        "count": removed,
    }))
}

pub async fn remove_device_by_id(db: &PgPool, user_id: Uuid, id: Uuid) -> AppResult<Value> {
    let removed = repo::delete_device_by_id(db, user_id, id).await?;

    if removed == 0 {
        return Err(AppError::not_found("Notification device not found"));
    }

    Ok(json!({
        "removed": true,
        "count": removed,
    }))
}

pub async fn push_status(db: &PgPool, user_id: Uuid) -> AppResult<Value> {
    let vapid_public = std::env::var("VAPID_PUBLIC_KEY")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let vapid_private = std::env::var("VAPID_PRIVATE_KEY")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let fcm_configured = std::env::var("FIREBASE_SERVICE_ACCOUNT")
        .ok()
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);

    let vapid_configured = vapid_public.is_some() && vapid_private.is_some();
    let configured = vapid_configured || fcm_configured;
    let provider = if vapid_configured {
        Some("webpush")
    } else if fcm_configured {
        Some("fcm")
    } else {
        None
    };

    let device_count = repo::count_active_devices(db, user_id).await?;

    Ok(json!({
        "configured": configured,
        "provider": provider,
        "deviceCount": device_count,
        "vapidPublicKey": vapid_public,
    }))
}

fn emit_notifications_read(state: &AppState, user_id: Uuid, org_id: Uuid, unread_count: i64) {
    let payload = json!({
        "organizationId": org_id,
        "unreadCount": unread_count,
    });
    let room = format!("user:{user_id}");
    let io = state.io.clone();
    tokio::spawn(async move {
        let _ = io.to(room).emit("notifications:read", &payload).await;
    });
}
