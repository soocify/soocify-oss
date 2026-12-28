use chrono::Utc;
use serde_json::Value;
use sqlx::PgPool;
use uuid::Uuid;

use crate::error::{AppError, AppResult};

use super::{
    dto::{
        AssignThreadDto, InboxMessageView, InboxThreadDetailView, InboxThreadView,
        ListThreadsQuery, PlatformCapabilityView, ReplyThreadDto, SetAiPausedDto,
        SetThreadStatusDto, SyncInboxDto,
    },
    model::ListThreadsFilter,
    repo,
};

pub async fn list_threads(
    db: &PgPool,
    organization_id: Uuid,
    user_id: Uuid,
    query: ListThreadsQuery,
) -> AppResult<Value> {
    let limit = query.limit.unwrap_or(25).clamp(1, 100);
    let offset = if let Some(off) = query.offset {
        off.max(0)
    } else if let Some(page) = query.page {
        (page.max(1) - 1) * limit
    } else {
        0
    };
    let page = (offset / limit) + 1;

    let filter = ListThreadsFilter {
        platform: query
            .platform
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_ascii_lowercase),
        channel: query
            .channel
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_ascii_lowercase),
        status: query
            .status
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_ascii_lowercase),
        unread_only: query.unread.unwrap_or(false) || query.unread_only.unwrap_or(false),
        assigned_to_user_id: if query.assigned_to_me.unwrap_or(false) {
            Some(user_id)
        } else {
            None
        },
        search_pattern: query
            .search
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| format!("%{s}%")),
    };

    let rows = repo::list_threads(db, organization_id, &filter, limit, offset).await?;
    let total = repo::count_threads(db, organization_id, &filter).await?;

    let threads: Vec<InboxThreadView> = rows.into_iter().map(InboxThreadView::from).collect();
    let total_pages = if total == 0 {
        0
    } else {
        (total + limit - 1) / limit
    };

    Ok(serde_json::json!({
        "data": threads,
        "total": total,
        "limit": limit,
        "offset": offset,
        "meta": {
            "total": total,
            "page": page,
            "limit": limit,
            "totalPages": total_pages,
        }
    }))
}

pub async fn get_thread(
    db: &PgPool,
    organization_id: Uuid,
    id: Uuid,
) -> AppResult<InboxThreadDetailView> {
    let mut thread = fetch_thread_view(db, organization_id, id).await?;
    let messages = repo::list_thread_messages(db, organization_id, id).await?;

    if thread.unread_count > 0 {
        repo::reset_thread_unread(db, organization_id, id).await?;
        thread.unread_count = 0;
    }

    Ok(InboxThreadDetailView { thread, messages })
}

#[allow(clippy::too_many_arguments)]
pub async fn reply_thread(
    db: &PgPool,
    organization_id: Uuid,
    user_id: Uuid,
    user_first_name: &str,
    user_last_name: &str,
    user_email: &str,
    id: Uuid,
    body: ReplyThreadDto,
) -> AppResult<InboxMessageView> {
    let text = body.text.trim();
    if text.is_empty() {
        return Err(AppError::bad_request("A reply cannot be empty"));
    }

    let thread = fetch_thread_view(db, organization_id, id).await?;
    let now = Utc::now();
    let preview: String = text.chars().take(200).collect();

    let author_name = thread
        .account
        .as_ref()
        .map(|a| a.name.clone())
        .unwrap_or_else(|| {
            let full = format!("{user_first_name} {user_last_name}")
                .trim()
                .to_string();
            if full.is_empty() {
                user_email.to_string()
            } else {
                full
            }
        });

    let media_urls_json = serde_json::to_value(body.media_urls.unwrap_or_default())
        .unwrap_or_else(|_| Value::Array(Vec::new()));

    repo::insert_reply_and_update_thread(
        db,
        organization_id,
        thread.id,
        &author_name,
        user_email,
        text,
        &media_urls_json,
        user_id,
        now,
        &preview,
    )
    .await
}

pub async fn mark_read(db: &PgPool, organization_id: Uuid, id: Uuid) -> AppResult<Value> {
    let affected = repo::reset_thread_unread(db, organization_id, id).await?;
    if affected == 0 {
        return Err(AppError::not_found("Conversation not found"));
    }

    Ok(serde_json::json!({
        "message": "Conversation marked as read"
    }))
}

pub async fn set_status(
    db: &PgPool,
    organization_id: Uuid,
    id: Uuid,
    body: SetThreadStatusDto,
) -> AppResult<InboxThreadView> {
    let status = body.status.trim().to_ascii_lowercase();
    if !matches!(status.as_str(), "open" | "pending" | "closed") {
        return Err(AppError::bad_request(
            "status must be one of: open, pending, closed",
        ));
    }

    let affected = repo::update_thread_status(db, organization_id, id, &status).await?;
    if affected == 0 {
        return Err(AppError::not_found("Conversation not found"));
    }

    fetch_thread_view(db, organization_id, id).await
}

pub async fn assign_thread(
    db: &PgPool,
    organization_id: Uuid,
    id: Uuid,
    body: AssignThreadDto,
) -> AppResult<InboxThreadView> {
    if let Some(target_user_id) = body.user_id {
        if !repo::is_org_member(db, organization_id, target_user_id).await? {
            return Err(AppError::bad_request(
                "That person is not a member of this organization",
            ));
        }
    }

    let affected = repo::update_thread_assignee(db, organization_id, id, body.user_id).await?;
    if affected == 0 {
        return Err(AppError::not_found("Conversation not found"));
    }

    fetch_thread_view(db, organization_id, id).await
}

pub async fn set_ai_paused(
    db: &PgPool,
    organization_id: Uuid,
    id: Uuid,
    dto: SetAiPausedDto,
) -> AppResult<Value> {
    let meta = repo::get_thread_metadata(db, organization_id, id)
        .await?
        .ok_or_else(|| AppError::not_found("Conversation not found"))?;
    let current_paused = meta
        .get("aiPaused")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let next_paused = dto.paused.unwrap_or(!current_paused);

    let updated_meta = repo::set_thread_ai_paused(db, organization_id, id, next_paused).await?;

    Ok(serde_json::json!({
        "id": id,
        "aiPaused": next_paused,
        "metadata": updated_meta,
    }))
}

pub async fn delete_failed_message(
    db: &PgPool,
    organization_id: Uuid,
    id: Uuid,
) -> AppResult<Value> {
    let status = repo::get_message_status(db, organization_id, id)
        .await?
        .ok_or_else(|| AppError::not_found("Message not found"))?;
    if status != "failed" {
        return Err(AppError::bad_request(
            "Only failed messages can be deleted.",
        ));
    }

    repo::delete_message(db, organization_id, id).await?;

    Ok(serde_json::json!({
        "deleted": true,
        "id": id,
    }))
}

pub async fn unread_count(db: &PgPool, organization_id: Uuid) -> AppResult<Value> {
    let rows = repo::list_unread_by_channel(db, organization_id).await?;

    let mut total_threads = 0_i64;
    let mut total_messages = 0_i64;
    let mut comment = 0_i64;
    let mut dm = 0_i64;
    let mut review = 0_i64;
    let mut email = 0_i64;

    for r in rows {
        total_threads += r.threads;
        total_messages += r.messages;
        match r.channel.as_str() {
            "comment" => comment = r.threads,
            "dm" => dm = r.threads,
            "review" => review = r.threads,
            "email" => email = r.threads,
            _ => {}
        }
    }

    Ok(serde_json::json!({
        "total": total_threads,
        "unreadMessages": total_messages,
        "comment": comment,
        "dm": dm,
        "review": review,
        "email": email,
    }))
}

pub fn capabilities() -> Vec<PlatformCapabilityView> {
    vec![
        cap("facebook", &["comment", "dm"]),
        cap("instagram", &["comment", "dm"]),
        cap("twitter", &["comment"]),
        cap("tiktok", &["comment"]),
        cap("linkedin", &["comment"]),
        cap("youtube", &["comment"]),
        cap("threads", &["comment"]),
        cap("bluesky", &["comment"]),
        cap("mastodon", &["comment"]),
        cap("pinterest", &[]),
        cap("google_business", &["review"]),
        cap("whatsapp", &["dm"]),
        cap("discord", &[]),
        cap("email", &["email"]),
    ]
}

pub async fn delivery_status(db: &PgPool, organization_id: Uuid) -> AppResult<Vec<Value>> {
    let rows = repo::list_platform_last_sync(db, organization_id).await?;

    let out: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            serde_json::json!({
                "platform": r.platform,
                "delivery": "polling",
                "intervalMinutes": 10,
                "lastCheckedAt": r.last_synced_at,
            })
        })
        .collect();

    Ok(out)
}

pub async fn sync_inbox(db: &PgPool, organization_id: Uuid, dto: SyncInboxDto) -> AppResult<Value> {
    let platform_filter = dto
        .platform
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty());

    let social_count =
        repo::count_active_social_accounts(db, organization_id, platform_filter.as_deref()).await?;

    let email_count = if platform_filter.is_none() || platform_filter.as_deref() == Some("email") {
        repo::count_active_email_accounts(db, organization_id).await?
    } else {
        0
    };

    let now = Utc::now();

    Ok(serde_json::json!({
        "synced": 0,
        "accountsChecked": social_count + email_count,
        "socialAccounts": social_count,
        "emailAccounts": email_count,
        "checkedAt": now,
    }))
}

fn cap(platform: &str, channels: &[&str]) -> PlatformCapabilityView {
    PlatformCapabilityView {
        platform: platform.to_string(),
        channels: channels.iter().map(|c| (*c).to_string()).collect(),
    }
}

async fn fetch_thread_view(
    db: &PgPool,
    organization_id: Uuid,
    thread_id: Uuid,
) -> AppResult<InboxThreadView> {
    let row = repo::find_thread(db, organization_id, thread_id)
        .await?
        .ok_or_else(|| AppError::not_found("Conversation not found"))?;

    Ok(InboxThreadView::from(row))
}
