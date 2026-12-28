use chrono::{DateTime, NaiveDate, Utc};
use serde_json::Value;
use sqlx::{PgPool, Postgres, Transaction};
use uuid::Uuid;

use crate::error::AppError;

use super::{
    dto::{CreateContentPlanDto, UpdateContentPlanDto},
    model::{ContentPlanView, PostPlatformView, PostRow, PostScheduleView, ScheduledPostJoinedRow},
};

pub struct InsertPostParams {
    pub organization_id: Uuid,
    pub client_id: Option<Uuid>,
    pub created_by: Uuid,
    pub title: Option<String>,
    pub content: Option<String>,
    pub content_type: &'static str,
    pub media_urls: Option<Vec<String>>,
    pub hashtags: Option<Vec<String>>,
    pub mentions: Option<Vec<String>>,
    pub link_url: Option<String>,
    pub status: &'static str,
    pub category_id: Option<Uuid>,
    pub first_comment: Option<String>,
    pub metadata: Option<Value>,
}

pub struct UpdatePostParams {
    pub title: Option<String>,
    pub content: Option<String>,
    pub content_type: Option<&'static str>,
    pub media_urls: Option<Vec<String>>,
    pub hashtags: Option<Vec<String>>,
    pub mentions: Option<Vec<String>>,
    pub link_url: Option<String>,
    pub status: Option<String>,
    pub category_id: Option<Uuid>,
    pub first_comment: Option<String>,
    pub metadata: Option<Value>,
}

pub async fn find_posts(
    db: &PgPool,
    organization_id: Uuid,
    status: Option<&str>,
    client_id: Option<Uuid>,
    search_pattern: Option<&str>,
    limit: i64,
    offset: i64,
) -> Result<Vec<PostRow>, AppError> {
    let rows: Vec<PostRow> = sqlx::query_as(
        r#"
        SELECT id, organization_id, client_id, created_by, title, content,
               content_type::text AS content_type, media_urls, hashtags, mentions, link_url,
               status::text AS status, is_template, template_name, category_id, first_comment,
               metadata, created_at, updated_at
          FROM posts
         WHERE organization_id = $1
           AND ($2::text IS NULL OR status::text = $2)
           AND ($3::uuid IS NULL OR client_id = $3)
           AND ($4::text IS NULL OR title ILIKE $4 OR content ILIKE $4)
         ORDER BY created_at DESC
         LIMIT $5 OFFSET $6
        "#,
    )
    .bind(organization_id)
    .bind(status)
    .bind(client_id)
    .bind(search_pattern)
    .bind(limit)
    .bind(offset)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn count_posts(
    db: &PgPool,
    organization_id: Uuid,
    status: Option<&str>,
    client_id: Option<Uuid>,
    search_pattern: Option<&str>,
) -> Result<i64, AppError> {
    let total: i64 = sqlx::query_scalar(
        r#"
        SELECT COUNT(*)
          FROM posts
         WHERE organization_id = $1
           AND ($2::text IS NULL OR status::text = $2)
           AND ($3::uuid IS NULL OR client_id = $3)
           AND ($4::text IS NULL OR title ILIKE $4 OR content ILIKE $4)
        "#,
    )
    .bind(organization_id)
    .bind(status)
    .bind(client_id)
    .bind(search_pattern)
    .fetch_one(db)
    .await?;
    Ok(total)
}

pub async fn find_post_by_id(
    db: &PgPool,
    post_id: Uuid,
    organization_id: Uuid,
) -> Result<Option<PostRow>, AppError> {
    let row: Option<PostRow> = sqlx::query_as(
        r#"
        SELECT id, organization_id, client_id, created_by, title, content,
               content_type::text AS content_type, media_urls, hashtags, mentions, link_url,
               status::text AS status, is_template, template_name, category_id, first_comment,
               metadata, created_at, updated_at
          FROM posts
         WHERE id = $1 AND organization_id = $2
         LIMIT 1
        "#,
    )
    .bind(post_id)
    .bind(organization_id)
    .fetch_optional(db)
    .await?;
    Ok(row)
}

pub async fn insert_post_tx(
    tx: &mut Transaction<'_, Postgres>,
    params: InsertPostParams,
) -> Result<PostRow, AppError> {
    let post: PostRow = sqlx::query_as(
        r#"
        INSERT INTO posts (
            organization_id, client_id, created_by, title, content, content_type,
            media_urls, hashtags, mentions, link_url, status, category_id, first_comment, metadata
        )
        VALUES (
            $1, $2, $3, $4, $5, $6::posts_content_type_enum,
            $7, $8, $9, $10, $11::posts_status_enum, $12, $13, COALESCE($14, '{}'::jsonb)
        )
        RETURNING id, organization_id, client_id, created_by, title, content,
                  content_type::text AS content_type, media_urls, hashtags, mentions, link_url,
                  status::text AS status, is_template, template_name, category_id, first_comment,
                  metadata, created_at, updated_at
        "#,
    )
    .bind(params.organization_id)
    .bind(params.client_id)
    .bind(params.created_by)
    .bind(params.title)
    .bind(params.content)
    .bind(params.content_type)
    .bind(params.media_urls)
    .bind(params.hashtags)
    .bind(params.mentions)
    .bind(params.link_url)
    .bind(params.status)
    .bind(params.category_id)
    .bind(params.first_comment)
    .bind(params.metadata)
    .fetch_one(&mut **tx)
    .await?;
    Ok(post)
}

pub async fn insert_post_platform_ignore_conflict_tx(
    tx: &mut Transaction<'_, Postgres>,
    post_id: Uuid,
    social_account_id: Uuid,
) -> Result<(), AppError> {
    sqlx::query(
        r#"
        INSERT INTO post_platforms (post_id, social_account_id, publish_status)
        VALUES ($1, $2, 'pending'::post_platforms_publish_status_enum)
        ON CONFLICT (post_id, social_account_id) DO NOTHING
        "#,
    )
    .bind(post_id)
    .bind(social_account_id)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn delete_post_platforms_tx(
    tx: &mut Transaction<'_, Postgres>,
    post_id: Uuid,
) -> Result<(), AppError> {
    sqlx::query("DELETE FROM post_platforms WHERE post_id = $1")
        .bind(post_id)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

pub async fn insert_post_platform_tx(
    tx: &mut Transaction<'_, Postgres>,
    post_id: Uuid,
    social_account_id: Uuid,
) -> Result<(), AppError> {
    sqlx::query(
        r#"
        INSERT INTO post_platforms (post_id, social_account_id, publish_status)
        VALUES ($1, $2, 'pending'::post_platforms_publish_status_enum)
        "#,
    )
    .bind(post_id)
    .bind(social_account_id)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn insert_post_schedule_tx(
    tx: &mut Transaction<'_, Postgres>,
    post_id: Uuid,
    scheduled_for: DateTime<Utc>,
    timezone: &str,
    frequency: &str,
    frequency_details: Option<Value>,
    end_date: Option<NaiveDate>,
) -> Result<(), AppError> {
    sqlx::query(
        r#"
        INSERT INTO post_schedules (post_id, scheduled_for, timezone, frequency, frequency_details, end_date, is_active, next_run_at)
        VALUES ($1, $2, $3, $4::post_schedules_frequency_enum, COALESCE($5, '{}'::jsonb), $6, true, $2)
        "#,
    )
    .bind(post_id)
    .bind(scheduled_for)
    .bind(timezone)
    .bind(frequency)
    .bind(frequency_details)
    .bind(end_date)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn upsert_post_schedule_tx(
    tx: &mut Transaction<'_, Postgres>,
    post_id: Uuid,
    scheduled_for: DateTime<Utc>,
    timezone: &str,
    frequency: &str,
) -> Result<(), AppError> {
    let updated = sqlx::query(
        r#"
        UPDATE post_schedules
           SET scheduled_for = $2, next_run_at = $2, timezone = $3,
               frequency = $4::post_schedules_frequency_enum, is_active = true, updated_at = NOW()
         WHERE post_id = $1
        "#,
    )
    .bind(post_id)
    .bind(scheduled_for)
    .bind(timezone)
    .bind(frequency)
    .execute(&mut **tx)
    .await?;

    if updated.rows_affected() == 0 {
        sqlx::query(
            r#"
            INSERT INTO post_schedules (post_id, scheduled_for, timezone, frequency, is_active, next_run_at)
            VALUES ($1, $2, $3, $4::post_schedules_frequency_enum, true, $2)
            "#,
        )
        .bind(post_id)
        .bind(scheduled_for)
        .bind(timezone)
        .bind(frequency)
        .execute(&mut **tx)
        .await?;
    }
    Ok(())
}

pub async fn find_scheduled_joined(
    db: &PgPool,
    org_id: Uuid,
    client_id: Option<Uuid>,
    start_date: Option<DateTime<Utc>>,
    end_date: Option<DateTime<Utc>>,
    status: Option<&str>,
) -> Result<Vec<ScheduledPostJoinedRow>, AppError> {
    let rows: Vec<ScheduledPostJoinedRow> = sqlx::query_as(
        r#"
        SELECT
            p.id, p.title, p.content, p.status::text AS status,
            s.scheduled_for, s.frequency::text AS frequency, s.frequency_details, s.end_date, s.timezone,
            c.id AS client_id, c.name AS client_name, c.company_name AS client_company_name,
            cat.id AS category_id, cat.name AS category_name, cat.color AS category_color,
            p.created_at, p.updated_at
        FROM posts p
        JOIN post_schedules s ON s.post_id = p.id AND s.is_active = true
        LEFT JOIN clients c ON c.id = p.client_id
        LEFT JOIN content_categories cat ON cat.id = p.category_id
        WHERE p.organization_id = $1
          AND ($2::uuid IS NULL OR p.client_id = $2)
          AND ($3::timestamptz IS NULL OR s.scheduled_for >= $3)
          AND ($4::timestamptz IS NULL OR s.scheduled_for <= $4)
          AND ($5::text IS NULL OR p.status::text = $5)
        ORDER BY s.scheduled_for ASC
        "#,
    )
    .bind(org_id)
    .bind(client_id)
    .bind(start_date)
    .bind(end_date)
    .bind(status)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn find_enabled_platform_pairs(
    db: &PgPool,
    post_ids: &[Uuid],
) -> Result<Vec<(Uuid, Option<Uuid>)>, AppError> {
    let pairs: Vec<(Uuid, Option<Uuid>)> = sqlx::query_as(
        "SELECT post_id, social_account_id FROM post_platforms WHERE post_id = ANY($1) AND is_enabled = true",
    )
    .bind(post_ids)
    .fetch_all(db)
    .await?;
    Ok(pairs)
}

pub async fn update_post_tx(
    tx: &mut Transaction<'_, Postgres>,
    post_id: Uuid,
    organization_id: Uuid,
    params: UpdatePostParams,
) -> Result<Option<PostRow>, AppError> {
    let post: Option<PostRow> = sqlx::query_as(
        r#"
        UPDATE posts
           SET title = COALESCE($3, title),
               content = COALESCE($4, content),
               content_type = COALESCE($5::posts_content_type_enum, content_type),
               media_urls = COALESCE($6, media_urls),
               hashtags = COALESCE($7, hashtags),
               mentions = COALESCE($8, mentions),
               link_url = COALESCE($9, link_url),
               status = COALESCE($10::posts_status_enum, status),
               category_id = COALESCE($11, category_id),
               first_comment = COALESCE($12, first_comment),
               metadata = COALESCE($13, metadata),
               updated_at = NOW()
         WHERE id = $1 AND organization_id = $2
        RETURNING id, organization_id, client_id, created_by, title, content,
                  content_type::text AS content_type, media_urls, hashtags, mentions, link_url,
                  status::text AS status, is_template, template_name, category_id, first_comment,
                  metadata, created_at, updated_at
        "#,
    )
    .bind(post_id)
    .bind(organization_id)
    .bind(params.title)
    .bind(params.content)
    .bind(params.content_type)
    .bind(params.media_urls)
    .bind(params.hashtags)
    .bind(params.mentions)
    .bind(params.link_url)
    .bind(params.status)
    .bind(params.category_id)
    .bind(params.first_comment)
    .bind(params.metadata)
    .fetch_optional(&mut **tx)
    .await?;
    Ok(post)
}

pub async fn set_post_status_tx(
    tx: &mut Transaction<'_, Postgres>,
    post_id: Uuid,
    organization_id: Uuid,
    status: &str,
) -> Result<u64, AppError> {
    let res = sqlx::query(
        "UPDATE posts SET status = $3::posts_status_enum, updated_at = NOW() WHERE id = $1 AND organization_id = $2",
    )
    .bind(post_id)
    .bind(organization_id)
    .bind(status)
    .execute(&mut **tx)
    .await?;
    Ok(res.rows_affected())
}

pub async fn set_post_status(
    db: &PgPool,
    post_id: Uuid,
    organization_id: Uuid,
    status: &str,
) -> Result<u64, AppError> {
    let res = sqlx::query(
        "UPDATE posts SET status = $3::posts_status_enum, updated_at = NOW() WHERE id = $1 AND organization_id = $2",
    )
    .bind(post_id)
    .bind(organization_id)
    .bind(status)
    .execute(db)
    .await?;
    Ok(res.rows_affected())
}

pub async fn set_post_schedules_active_tx(
    tx: &mut Transaction<'_, Postgres>,
    post_id: Uuid,
    is_active: bool,
) -> Result<(), AppError> {
    sqlx::query("UPDATE post_schedules SET is_active = $2, updated_at = NOW() WHERE post_id = $1")
        .bind(post_id)
        .bind(is_active)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

pub async fn delete_post(
    db: &PgPool,
    post_id: Uuid,
    organization_id: Uuid,
) -> Result<u64, AppError> {
    let res = sqlx::query("DELETE FROM posts WHERE id = $1 AND organization_id = $2")
        .bind(post_id)
        .bind(organization_id)
        .execute(db)
        .await?;
    Ok(res.rows_affected())
}

pub async fn find_pending_approval_posts(
    db: &PgPool,
    organization_id: Uuid,
) -> Result<Vec<PostRow>, AppError> {
    let rows: Vec<PostRow> = sqlx::query_as(
        r#"
        SELECT id, organization_id, client_id, created_by, title, content,
               content_type::text AS content_type, media_urls, hashtags, mentions, link_url,
               status::text AS status, is_template, template_name, category_id, first_comment,
               metadata, created_at, updated_at
          FROM posts
         WHERE organization_id = $1 AND status = 'pending_approval'::posts_status_enum
         ORDER BY updated_at DESC
        "#,
    )
    .bind(organization_id)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn has_post_schedule_tx(
    tx: &mut Transaction<'_, Postgres>,
    post_id: Uuid,
) -> Result<bool, AppError> {
    let has_schedule: Option<(i32,)> =
        sqlx::query_as("SELECT 1 FROM post_schedules WHERE post_id = $1 LIMIT 1")
            .bind(post_id)
            .fetch_optional(&mut **tx)
            .await?;
    Ok(has_schedule.is_some())
}

pub async fn reject_post_tx(
    tx: &mut Transaction<'_, Postgres>,
    post_id: Uuid,
    organization_id: Uuid,
    meta_patch: Value,
) -> Result<u64, AppError> {
    let res = sqlx::query(
        r#"
        UPDATE posts
           SET status = 'rejected'::posts_status_enum,
               metadata = metadata || $3::jsonb,
               updated_at = NOW()
         WHERE id = $1 AND organization_id = $2
        "#,
    )
    .bind(post_id)
    .bind(organization_id)
    .bind(meta_patch)
    .execute(&mut **tx)
    .await?;
    Ok(res.rows_affected())
}

pub async fn find_content_plans(
    db: &PgPool,
    organization_id: Uuid,
) -> Result<Vec<ContentPlanView>, AppError> {
    let rows: Vec<ContentPlanView> = sqlx::query_as(
        r#"
        SELECT id, organization_id, client_id, created_by_id, planned_date, title, description,
               platforms, is_fulfilled, fulfilled_by_post_id, fulfilled_at, timezone,
               frequency::text AS frequency, frequency_details, end_date, is_active, created_at, updated_at
          FROM content_plans
         WHERE organization_id = $1
         ORDER BY planned_date ASC
        "#,
    )
    .bind(organization_id)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn find_content_plans_by_client(
    db: &PgPool,
    organization_id: Uuid,
    client_id: Uuid,
) -> Result<Vec<ContentPlanView>, AppError> {
    let rows: Vec<ContentPlanView> = sqlx::query_as(
        r#"
        SELECT id, organization_id, client_id, created_by_id, planned_date, title, description,
               platforms, is_fulfilled, fulfilled_by_post_id, fulfilled_at, timezone,
               frequency::text AS frequency, frequency_details, end_date, is_active, created_at, updated_at
          FROM content_plans
         WHERE organization_id = $1 AND client_id = $2
         ORDER BY planned_date ASC
        "#,
    )
    .bind(organization_id)
    .bind(client_id)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn insert_content_plan(
    db: &PgPool,
    organization_id: Uuid,
    created_by_id: Uuid,
    body: CreateContentPlanDto,
    timezone: &str,
    frequency: &str,
) -> Result<ContentPlanView, AppError> {
    let row: ContentPlanView = sqlx::query_as(
        r#"
        INSERT INTO content_plans (
            organization_id, client_id, created_by_id, planned_date, title, description,
            platforms, timezone, frequency, frequency_details, end_date
        )
        VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7, '[]'::jsonb), $8, $9::post_schedules_frequency_enum, COALESCE($10, '{}'::jsonb), $11)
        RETURNING id, organization_id, client_id, created_by_id, planned_date, title, description,
                  platforms, is_fulfilled, fulfilled_by_post_id, fulfilled_at, timezone,
                  frequency::text AS frequency, frequency_details, end_date, is_active, created_at, updated_at
        "#,
    )
    .bind(organization_id)
    .bind(body.client_id)
    .bind(created_by_id)
    .bind(body.planned_date)
    .bind(body.title)
    .bind(body.description)
    .bind(body.platforms)
    .bind(timezone)
    .bind(frequency)
    .bind(body.frequency_details)
    .bind(body.end_date)
    .fetch_one(db)
    .await?;
    Ok(row)
}

pub async fn update_content_plan(
    db: &PgPool,
    plan_id: Uuid,
    organization_id: Uuid,
    body: UpdateContentPlanDto,
    normalized_frequency: Option<&str>,
) -> Result<Option<ContentPlanView>, AppError> {
    let row: Option<ContentPlanView> = sqlx::query_as(
        r#"
        UPDATE content_plans
           SET planned_date = COALESCE($3, planned_date),
               title = COALESCE($4, title),
               description = COALESCE($5, description),
               platforms = COALESCE($6, platforms),
               timezone = COALESCE($7, timezone),
               frequency = COALESCE($8::post_schedules_frequency_enum, frequency),
               is_active = COALESCE($9, is_active),
               updated_at = NOW()
         WHERE id = $1 AND organization_id = $2
        RETURNING id, organization_id, client_id, created_by_id, planned_date, title, description,
                  platforms, is_fulfilled, fulfilled_by_post_id, fulfilled_at, timezone,
                  frequency::text AS frequency, frequency_details, end_date, is_active, created_at, updated_at
        "#,
    )
    .bind(plan_id)
    .bind(organization_id)
    .bind(body.planned_date)
    .bind(body.title)
    .bind(body.description)
    .bind(body.platforms)
    .bind(body.timezone)
    .bind(normalized_frequency)
    .bind(body.is_active)
    .fetch_optional(db)
    .await?;
    Ok(row)
}

pub async fn fulfill_content_plan(
    db: &PgPool,
    plan_id: Uuid,
    organization_id: Uuid,
    post_id: Uuid,
) -> Result<Option<ContentPlanView>, AppError> {
    let row: Option<ContentPlanView> = sqlx::query_as(
        r#"
        UPDATE content_plans
           SET is_fulfilled = true, fulfilled_by_post_id = $3, fulfilled_at = NOW(), updated_at = NOW()
         WHERE id = $1 AND organization_id = $2
        RETURNING id, organization_id, client_id, created_by_id, planned_date, title, description,
                  platforms, is_fulfilled, fulfilled_by_post_id, fulfilled_at, timezone,
                  frequency::text AS frequency, frequency_details, end_date, is_active, created_at, updated_at
        "#,
    )
    .bind(plan_id)
    .bind(organization_id)
    .bind(post_id)
    .fetch_optional(db)
    .await?;
    Ok(row)
}

pub async fn delete_content_plan(
    db: &PgPool,
    plan_id: Uuid,
    organization_id: Uuid,
) -> Result<u64, AppError> {
    let res = sqlx::query("DELETE FROM content_plans WHERE id = $1 AND organization_id = $2")
        .bind(plan_id)
        .bind(organization_id)
        .execute(db)
        .await?;
    Ok(res.rows_affected())
}

pub async fn find_post_platforms_by_post_ids(
    db: &PgPool,
    ids: &[Uuid],
) -> Result<Vec<PostPlatformView>, AppError> {
    let platforms: Vec<PostPlatformView> = sqlx::query_as(
        r#"
        SELECT id, post_id, social_account_id, platform_specific_content, is_enabled,
               platform_post_id, published_at, publish_status::text AS publish_status,
               error_message, published_url
          FROM post_platforms
         WHERE post_id = ANY($1)
        "#,
    )
    .bind(ids)
    .fetch_all(db)
    .await?;
    Ok(platforms)
}

pub async fn find_post_schedules_by_post_ids(
    db: &PgPool,
    ids: &[Uuid],
) -> Result<Vec<PostScheduleView>, AppError> {
    let schedules: Vec<PostScheduleView> = sqlx::query_as(
        r#"
        SELECT id, post_id, scheduled_for, timezone, frequency::text AS frequency,
               frequency_details, end_date, is_active, last_run_at, next_run_at
          FROM post_schedules
         WHERE post_id = ANY($1)
         ORDER BY scheduled_for ASC
        "#,
    )
    .bind(ids)
    .fetch_all(db)
    .await?;
    Ok(schedules)
}
