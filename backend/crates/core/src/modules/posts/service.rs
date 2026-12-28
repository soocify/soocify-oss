use chrono::{DateTime, Utc};
use serde_json::Value;
use sqlx::PgPool;
use uuid::Uuid;

use crate::error::{AppError, AppResult};

use super::{
    dto::{
        CreateContentPlanDto, CreatePostDto, ListPostsQuery, PostWithRelations, RejectDto,
        SchedulePostDto, ScheduledQuery, UpdateContentPlanDto, UpdatePostDto,
    },
    model::{ContentPlanView, PostRow},
    repo::{self, InsertPostParams, UpdatePostParams},
};

pub async fn list_posts(
    db: &PgPool,
    organization_id: Uuid,
    query: ListPostsQuery,
) -> AppResult<Value> {
    let limit = query.limit.unwrap_or(25).clamp(1, 100);
    let page = query.page.unwrap_or(1).max(1);
    let offset = (page - 1) * limit;
    let status = query
        .status
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let search_pattern = query
        .search
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| format!("%{s}%"));

    let rows = repo::find_posts(
        db,
        organization_id,
        status,
        query.client_id,
        search_pattern.as_deref(),
        limit,
        offset,
    )
    .await?;

    let total = repo::count_posts(
        db,
        organization_id,
        status,
        query.client_id,
        search_pattern.as_deref(),
    )
    .await?;

    let hydrated = hydrate_posts(db, rows).await?;
    Ok(serde_json::json!({
        "posts": hydrated,
        "total": total,
        "page": page,
        "limit": limit,
    }))
}

pub async fn get_post(
    db: &PgPool,
    organization_id: Uuid,
    post_id: Uuid,
) -> AppResult<PostWithRelations> {
    let row = repo::find_post_by_id(db, post_id, organization_id)
        .await?
        .ok_or_else(|| AppError::not_found("Post not found"))?;

    let mut list = hydrate_posts(db, vec![row]).await?;
    Ok(list.remove(0))
}

pub async fn create_post(
    db: &PgPool,
    organization_id: Uuid,
    user_id: Uuid,
    body: CreatePostDto,
) -> AppResult<PostWithRelations> {
    let content_type = normalize_content_type(body.content_type.as_deref());
    let mut tx = db.begin().await?;

    let post = repo::insert_post_tx(
        &mut tx,
        InsertPostParams {
            organization_id,
            client_id: body.client_id,
            created_by: user_id,
            title: body.title,
            content: body.content,
            content_type,
            media_urls: body.media_urls,
            hashtags: body.hashtags,
            mentions: body.mentions,
            link_url: body.link_url,
            status: "draft",
            category_id: body.category_id,
            first_comment: body.first_comment,
            metadata: body.metadata,
        },
    )
    .await?;

    if let Some(account_ids) = body.platforms {
        for account_id in account_ids {
            repo::insert_post_platform_ignore_conflict_tx(&mut tx, post.id, account_id).await?;
        }
    }

    tx.commit().await?;
    let mut list = hydrate_posts(db, vec![post]).await?;
    Ok(list.remove(0))
}

pub async fn schedule_post(
    db: &PgPool,
    organization_id: Uuid,
    user_id: Uuid,
    body: SchedulePostDto,
) -> AppResult<PostWithRelations> {
    let content_type = normalize_content_type(body.content_type.as_deref());
    let frequency = normalize_frequency(body.frequency.as_deref());
    let timezone = body.timezone.unwrap_or_else(|| "UTC".into());

    let mut tx = db.begin().await?;

    let post = repo::insert_post_tx(
        &mut tx,
        InsertPostParams {
            organization_id,
            client_id: body.client_id,
            created_by: user_id,
            title: body.title,
            content: body.content,
            content_type,
            media_urls: body.media_urls,
            hashtags: body.hashtags,
            mentions: body.mentions,
            link_url: body.link_url,
            status: "scheduled",
            category_id: body.category_id,
            first_comment: body.first_comment,
            metadata: body.metadata,
        },
    )
    .await?;

    if let Some(account_ids) = body.platforms {
        for account_id in account_ids {
            repo::insert_post_platform_ignore_conflict_tx(&mut tx, post.id, account_id).await?;
        }
    }

    repo::insert_post_schedule_tx(
        &mut tx,
        post.id,
        body.scheduled_for,
        &timezone,
        frequency,
        body.frequency_details,
        body.end_date,
    )
    .await?;

    tx.commit().await?;
    let mut list = hydrate_posts(db, vec![post]).await?;
    Ok(list.remove(0))
}

pub async fn list_scheduled(
    db: &PgPool,
    organization_id: Uuid,
    query: ScheduledQuery,
) -> AppResult<Vec<Value>> {
    fetch_scheduled_flattened(
        db,
        organization_id,
        query.client_id,
        query.start_date,
        query.end_date,
        query.status.as_deref(),
    )
    .await
}

pub async fn list_scheduled_by_client(
    db: &PgPool,
    organization_id: Uuid,
    client_id: Uuid,
    query: ScheduledQuery,
) -> AppResult<Vec<Value>> {
    fetch_scheduled_flattened(
        db,
        organization_id,
        Some(client_id),
        query.start_date,
        query.end_date,
        query.status.as_deref(),
    )
    .await
}

async fn fetch_scheduled_flattened(
    db: &PgPool,
    org_id: Uuid,
    client_id: Option<Uuid>,
    start_date: Option<DateTime<Utc>>,
    end_date: Option<DateTime<Utc>>,
    status: Option<&str>,
) -> AppResult<Vec<Value>> {
    let normalized_status = status.map(str::trim).filter(|s| !s.is_empty());
    let rows = repo::find_scheduled_joined(
        db,
        org_id,
        client_id,
        start_date,
        end_date,
        normalized_status,
    )
    .await?;

    let post_ids: Vec<Uuid> = rows.iter().map(|r| r.id).collect();
    let platform_pairs = if post_ids.is_empty() {
        Vec::new()
    } else {
        repo::find_enabled_platform_pairs(db, &post_ids).await?
    };

    let out = rows
        .into_iter()
        .map(|r| {
            let platforms: Vec<Uuid> = platform_pairs
                .iter()
                .filter(|(pid, _)| *pid == r.id)
                .filter_map(|(_, sid)| *sid)
                .collect();
            let client = r.client_id.map(|cid| {
                serde_json::json!({
                    "id": cid,
                    "name": r.client_name,
                    "companyName": r.client_company_name,
                })
            });
            let category = r.category_id.map(|cid| {
                serde_json::json!({
                    "id": cid,
                    "name": r.category_name,
                    "color": r.category_color,
                })
            });
            serde_json::json!({
                "id": r.id,
                "title": r.title,
                "content": r.content.unwrap_or_default(),
                "scheduledFor": r.scheduled_for,
                "frequency": r.frequency,
                "frequencyDetails": r.frequency_details,
                "endDate": r.end_date,
                "timezone": r.timezone,
                "status": r.status,
                "platforms": platforms,
                "client": client,
                "category": category,
                "createdAt": r.created_at,
                "updatedAt": r.updated_at,
            })
        })
        .collect();

    Ok(out)
}

pub async fn update_post(
    db: &PgPool,
    organization_id: Uuid,
    post_id: Uuid,
    body: UpdatePostDto,
) -> AppResult<PostWithRelations> {
    let mut tx = db.begin().await?;

    let content_type = body
        .content_type
        .as_deref()
        .map(|s| normalize_content_type(Some(s)));
    let post = repo::update_post_tx(
        &mut tx,
        post_id,
        organization_id,
        UpdatePostParams {
            title: body.title,
            content: body.content,
            content_type,
            media_urls: body.media_urls,
            hashtags: body.hashtags,
            mentions: body.mentions,
            link_url: body.link_url,
            status: body.status,
            category_id: body.category_id,
            first_comment: body.first_comment,
            metadata: body.metadata,
        },
    )
    .await?
    .ok_or_else(|| AppError::not_found("Post not found"))?;

    if let Some(account_ids) = body.platforms {
        repo::delete_post_platforms_tx(&mut tx, post.id).await?;
        for account_id in account_ids {
            repo::insert_post_platform_tx(&mut tx, post.id, account_id).await?;
        }
    }

    if let Some(scheduled_for) = body.scheduled_for {
        let freq = normalize_frequency(body.frequency.as_deref());
        let tz = body.timezone.unwrap_or_else(|| "UTC".into());
        repo::upsert_post_schedule_tx(&mut tx, post.id, scheduled_for, &tz, freq).await?;
    }

    tx.commit().await?;
    let mut list = hydrate_posts(db, vec![post]).await?;
    Ok(list.remove(0))
}

pub async fn cancel_schedule(db: &PgPool, organization_id: Uuid, post_id: Uuid) -> AppResult<()> {
    let mut tx = db.begin().await?;

    let affected = repo::set_post_status_tx(&mut tx, post_id, organization_id, "draft").await?;
    if affected == 0 {
        return Err(AppError::not_found("Post not found"));
    }

    repo::set_post_schedules_active_tx(&mut tx, post_id, false).await?;
    tx.commit().await?;
    Ok(())
}

pub async fn delete_post(db: &PgPool, organization_id: Uuid, post_id: Uuid) -> AppResult<()> {
    let affected = repo::delete_post(db, post_id, organization_id).await?;
    if affected == 0 {
        return Err(AppError::not_found("Post not found"));
    }
    Ok(())
}

pub async fn list_pending_approvals(
    db: &PgPool,
    organization_id: Uuid,
) -> AppResult<Vec<PostWithRelations>> {
    let rows = repo::find_pending_approval_posts(db, organization_id).await?;
    hydrate_posts(db, rows).await
}

pub async fn submit_approval(db: &PgPool, organization_id: Uuid, post_id: Uuid) -> AppResult<()> {
    let affected = repo::set_post_status(db, post_id, organization_id, "pending_approval").await?;
    if affected == 0 {
        return Err(AppError::not_found("Post not found"));
    }
    Ok(())
}

pub async fn approve_post(db: &PgPool, organization_id: Uuid, post_id: Uuid) -> AppResult<()> {
    let mut tx = db.begin().await?;
    let has_schedule = repo::has_post_schedule_tx(&mut tx, post_id).await?;

    let next_status = if has_schedule {
        "scheduled"
    } else {
        "approved"
    };
    let affected = repo::set_post_status_tx(&mut tx, post_id, organization_id, next_status).await?;
    if affected == 0 {
        return Err(AppError::not_found("Post not found"));
    }

    if has_schedule {
        repo::set_post_schedules_active_tx(&mut tx, post_id, true).await?;
    }
    tx.commit().await?;
    Ok(())
}

pub async fn reject_post(
    db: &PgPool,
    organization_id: Uuid,
    post_id: Uuid,
    body: RejectDto,
) -> AppResult<()> {
    let mut tx = db.begin().await?;
    let meta_patch = serde_json::json!({ "rejectionReason": body.reason });
    let affected = repo::reject_post_tx(&mut tx, post_id, organization_id, meta_patch).await?;
    if affected == 0 {
        return Err(AppError::not_found("Post not found"));
    }
    repo::set_post_schedules_active_tx(&mut tx, post_id, false).await?;
    tx.commit().await?;
    Ok(())
}

pub async fn list_plans(db: &PgPool, organization_id: Uuid) -> AppResult<Vec<ContentPlanView>> {
    repo::find_content_plans(db, organization_id).await
}

pub async fn list_plans_by_client(
    db: &PgPool,
    organization_id: Uuid,
    client_id: Uuid,
) -> AppResult<Vec<ContentPlanView>> {
    repo::find_content_plans_by_client(db, organization_id, client_id).await
}

pub async fn create_plan(
    db: &PgPool,
    organization_id: Uuid,
    user_id: Uuid,
    body: CreateContentPlanDto,
) -> AppResult<ContentPlanView> {
    let freq = normalize_frequency(body.frequency.as_deref());
    let tz = body.timezone.clone().unwrap_or_else(|| "UTC".into());
    repo::insert_content_plan(db, organization_id, user_id, body, &tz, freq).await
}

pub async fn update_plan(
    db: &PgPool,
    organization_id: Uuid,
    plan_id: Uuid,
    body: UpdateContentPlanDto,
) -> AppResult<ContentPlanView> {
    let normalized_freq = body
        .frequency
        .as_deref()
        .map(|f| normalize_frequency(Some(f)));
    repo::update_content_plan(db, plan_id, organization_id, body, normalized_freq)
        .await?
        .ok_or_else(|| AppError::not_found("Content plan not found"))
}

pub async fn fulfill_plan(
    db: &PgPool,
    organization_id: Uuid,
    plan_id: Uuid,
    post_id: Uuid,
) -> AppResult<ContentPlanView> {
    repo::fulfill_content_plan(db, plan_id, organization_id, post_id)
        .await?
        .ok_or_else(|| AppError::not_found("Content plan not found"))
}

pub async fn delete_plan(db: &PgPool, organization_id: Uuid, plan_id: Uuid) -> AppResult<()> {
    let affected = repo::delete_content_plan(db, plan_id, organization_id).await?;
    if affected == 0 {
        return Err(AppError::not_found("Content plan not found"));
    }
    Ok(())
}

async fn hydrate_posts(
    db: &PgPool,
    posts: Vec<PostRow>,
) -> Result<Vec<PostWithRelations>, AppError> {
    if posts.is_empty() {
        return Ok(Vec::new());
    }
    let ids: Vec<Uuid> = posts.iter().map(|p| p.id).collect();
    let platforms = repo::find_post_platforms_by_post_ids(db, &ids).await?;
    let schedules = repo::find_post_schedules_by_post_ids(db, &ids).await?;

    Ok(posts
        .into_iter()
        .map(|post| {
            let pid = post.id;
            let p_list = platforms
                .iter()
                .filter(|x| x.post_id == pid)
                .cloned()
                .collect();
            let s_list = schedules
                .iter()
                .filter(|x| x.post_id == pid)
                .cloned()
                .collect();
            PostWithRelations {
                post,
                platforms: p_list,
                schedules: s_list,
            }
        })
        .collect())
}

fn normalize_content_type(raw: Option<&str>) -> &'static str {
    match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("image") => "image",
        Some("video") => "video",
        Some("carousel") => "carousel",
        Some("story") => "story",
        Some("reel") => "reel",
        _ => "text",
    }
}

fn normalize_frequency(raw: Option<&str>) -> &'static str {
    match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("daily") => "daily",
        Some("weekly") => "weekly",
        Some("monthly") => "monthly",
        Some("custom") => "custom",
        _ => "once",
    }
}
