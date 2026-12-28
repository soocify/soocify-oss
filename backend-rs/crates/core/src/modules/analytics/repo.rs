use chrono::{DateTime, NaiveDate, Utc};
use sqlx::PgPool;
use uuid::Uuid;

use crate::error::AppResult;

use super::model::{
    AccountInfoRow, AccountPostRow, InsightPostRow, PlatformMetricRow, PostDetailRow,
    PostPlatformDetailRow, PostWithPlatformRow, PublishedPostRow, SnapshotAggRow, SnapshotRow,
    UpcomingRow,
};

pub async fn fetch_dashboard_post_counts(
    db: &PgPool,
    org_id: Uuid,
    client_id: Option<Uuid>,
    month_ago: DateTime<Utc>,
    now: DateTime<Utc>,
    two_months_ago: DateTime<Utc>,
) -> AppResult<(i64, i64, i64)> {
    let counts: (i64, i64, i64) = sqlx::query_as(
        r#"
        SELECT
            COUNT(*)::bigint AS total_posts,
            COUNT(*) FILTER (WHERE created_at >= $3 AND created_at <= $4)::bigint AS posts_this_month,
            COUNT(*) FILTER (WHERE created_at >= $5 AND created_at < $3)::bigint AS posts_prev_month
          FROM posts
         WHERE organization_id = $1
           AND is_template = false
           AND ($2::uuid IS NULL OR client_id = $2)
        "#,
    )
    .bind(org_id)
    .bind(client_id)
    .bind(month_ago)
    .bind(now)
    .bind(two_months_ago)
    .fetch_one(db)
    .await?;

    Ok(counts)
}

pub async fn count_upcoming_schedules(
    db: &PgPool,
    org_id: Uuid,
    client_id: Option<Uuid>,
) -> AppResult<i64> {
    let count: i64 = sqlx::query_scalar(
        r#"
        SELECT COUNT(*)::bigint
          FROM post_schedules s
          JOIN posts p ON p.id = s.post_id
         WHERE p.organization_id = $1
           AND ($2::uuid IS NULL OR p.client_id = $2)
           AND s.is_active = true
           AND s.scheduled_for > NOW()
        "#,
    )
    .bind(org_id)
    .bind(client_id)
    .fetch_one(db)
    .await?;

    Ok(count)
}

pub async fn fetch_connected_account_stats(
    db: &PgPool,
    org_id: Uuid,
    client_id: Option<Uuid>,
) -> AppResult<(i64, i64)> {
    let stats: (i64, i64) = sqlx::query_as(
        r#"
        SELECT COUNT(*)::bigint, COALESCE(SUM(follower_count), 0)::bigint
          FROM social_accounts
         WHERE organization_id = $1
           AND is_active = true
           AND ($2::uuid IS NULL OR client_id = $2)
        "#,
    )
    .bind(org_id)
    .bind(client_id)
    .fetch_one(db)
    .await?;

    Ok(stats)
}

pub async fn fetch_unread_inbox_stats(db: &PgPool, org_id: Uuid) -> (i64, i64) {
    sqlx::query_as(
        r#"
        SELECT COUNT(*)::bigint, COALESCE(SUM(unread_count), 0)::bigint
          FROM inbox_threads
         WHERE organization_id = $1
           AND unread_count > 0
        "#,
    )
    .bind(org_id)
    .fetch_one(db)
    .await
    .unwrap_or((0, 0))
}

pub async fn fetch_upcoming_schedules(
    db: &PgPool,
    org_id: Uuid,
    client_id: Option<Uuid>,
) -> AppResult<Vec<UpcomingRow>> {
    let rows = sqlx::query_as(
        r#"
        SELECT
            s.id AS schedule_id,
            p.id AS post_id,
            p.title,
            p.content,
            s.scheduled_for,
            c.id AS client_id,
            c.name AS client_name
          FROM post_schedules s
          JOIN posts p ON p.id = s.post_id
          LEFT JOIN clients c ON c.id = p.client_id
         WHERE p.organization_id = $1
           AND ($2::uuid IS NULL OR p.client_id = $2)
           AND s.is_active = true
           AND s.scheduled_for > NOW()
         ORDER BY s.scheduled_for ASC
         LIMIT 5
        "#,
    )
    .bind(org_id)
    .bind(client_id)
    .fetch_all(db)
    .await?;

    Ok(rows)
}

pub async fn fetch_enabled_post_platforms(
    db: &PgPool,
    post_ids: &[Uuid],
) -> AppResult<Vec<(Uuid, String)>> {
    if post_ids.is_empty() {
        return Ok(Vec::new());
    }

    let rows = sqlx::query_as(
        r#"
        SELECT pp.post_id, sa.platform::text AS platform
          FROM post_platforms pp
          JOIN social_accounts sa ON sa.id = pp.social_account_id
         WHERE pp.post_id = ANY($1) AND pp.is_enabled = true
        "#,
    )
    .bind(post_ids)
    .fetch_all(db)
    .await?;

    Ok(rows)
}

pub async fn fetch_published_posts(
    db: &PgPool,
    org_id: Uuid,
    client_id: Option<Uuid>,
) -> AppResult<Vec<PublishedPostRow>> {
    let rows = sqlx::query_as(
        r#"
        SELECT
            p.id,
            p.title,
            p.content,
            p.status::text AS status,
            p.created_at,
            c.id AS client_id,
            c.name AS client_name
          FROM posts p
          LEFT JOIN clients c ON c.id = p.client_id
         WHERE p.organization_id = $1
           AND p.status IN ('published'::posts_status_enum, 'partially_published'::posts_status_enum)
           AND ($2::uuid IS NULL OR p.client_id = $2)
         ORDER BY p.created_at DESC
        "#,
    )
    .bind(org_id)
    .bind(client_id)
    .fetch_all(db)
    .await?;

    Ok(rows)
}

pub async fn fetch_post_platform_metrics(
    db: &PgPool,
    post_ids: &[Uuid],
) -> AppResult<Vec<PlatformMetricRow>> {
    if post_ids.is_empty() {
        return Ok(Vec::new());
    }

    let rows = sqlx::query_as(
        r#"
        SELECT
            pp.post_id,
            sa.platform::text AS platform,
            sa.account_name,
            pp.analytics
          FROM post_platforms pp
          LEFT JOIN social_accounts sa ON sa.id = pp.social_account_id
         WHERE pp.post_id = ANY($1)
        "#,
    )
    .bind(post_ids)
    .fetch_all(db)
    .await?;

    Ok(rows)
}

pub async fn find_post_detail(
    db: &PgPool,
    post_id: Uuid,
    org_id: Uuid,
) -> AppResult<Option<PostDetailRow>> {
    let row = sqlx::query_as(
        r#"
        SELECT
            p.id, p.title, p.content, p.content_type::text AS content_type,
            p.media_urls, p.created_at,
            c.id AS client_id, c.name AS client_name, c.company_name AS client_company_name
          FROM posts p
          LEFT JOIN clients c ON c.id = p.client_id
         WHERE p.id = $1 AND p.organization_id = $2
         LIMIT 1
        "#,
    )
    .bind(post_id)
    .bind(org_id)
    .fetch_optional(db)
    .await?;

    Ok(row)
}

pub async fn fetch_post_platform_details(
    db: &PgPool,
    post_id: Uuid,
) -> AppResult<Vec<PostPlatformDetailRow>> {
    let rows = sqlx::query_as(
        r#"
        SELECT
            pp.id,
            pp.social_account_id,
            sa.platform::text AS platform,
            sa.account_name,
            pp.platform_post_id,
            pp.published_at,
            pp.publish_status::text AS publish_status,
            pp.analytics
          FROM post_platforms pp
          LEFT JOIN social_accounts sa ON sa.id = pp.social_account_id
         WHERE pp.post_id = $1
         ORDER BY pp.created_at ASC
        "#,
    )
    .bind(post_id)
    .fetch_all(db)
    .await?;

    Ok(rows)
}

pub async fn find_social_account_info(
    db: &PgPool,
    social_account_id: Uuid,
    org_id: Uuid,
) -> AppResult<Option<AccountInfoRow>> {
    let row = sqlx::query_as(
        r#"
        SELECT id, platform::text AS platform, account_name, follower_count, profile_image_url
          FROM social_accounts
         WHERE id = $1 AND organization_id = $2
         LIMIT 1
        "#,
    )
    .bind(social_account_id)
    .bind(org_id)
    .fetch_optional(db)
    .await?;

    Ok(row)
}

pub async fn fetch_social_account_posts(
    db: &PgPool,
    social_account_id: Uuid,
    org_id: Uuid,
    start_date: Option<DateTime<Utc>>,
    end_date: Option<DateTime<Utc>>,
) -> AppResult<Vec<AccountPostRow>> {
    let rows = sqlx::query_as(
        r#"
        SELECT
            p.id AS post_id,
            p.title,
            p.content,
            p.content_type::text AS content_type,
            p.media_urls,
            pp.published_at,
            p.created_at,
            pp.platform_post_id,
            pp.publish_status::text AS publish_status,
            pp.analytics,
            c.id AS client_id,
            c.name AS client_name,
            c.company_name AS client_company_name
          FROM post_platforms pp
          JOIN posts p ON p.id = pp.post_id
          LEFT JOIN clients c ON c.id = p.client_id
         WHERE pp.social_account_id = $1
           AND p.organization_id = $2
           AND ($3::timestamptz IS NULL OR COALESCE(pp.published_at, p.created_at) >= $3)
           AND ($4::timestamptz IS NULL OR COALESCE(pp.published_at, p.created_at) <= $4)
         ORDER BY COALESCE(pp.published_at, p.created_at) DESC
        "#,
    )
    .bind(social_account_id)
    .bind(org_id)
    .bind(start_date)
    .bind(end_date)
    .fetch_all(db)
    .await?;

    Ok(rows)
}

pub async fn fetch_account_snapshots(
    db: &PgPool,
    org_id: Uuid,
    social_account_id: Uuid,
    start_naive: Option<NaiveDate>,
    end_naive: Option<NaiveDate>,
) -> AppResult<Vec<SnapshotRow>> {
    let rows = sqlx::query_as(
        r#"
        SELECT snapshot_date, followers, following, posts_count, impressions, reach, engagements
          FROM account_snapshots
         WHERE organization_id = $1
           AND social_account_id = $2
           AND ($3::date IS NULL OR snapshot_date >= $3)
           AND ($4::date IS NULL OR snapshot_date <= $4)
         ORDER BY snapshot_date ASC
        "#,
    )
    .bind(org_id)
    .bind(social_account_id)
    .bind(start_naive)
    .bind(end_naive)
    .fetch_all(db)
    .await?;

    Ok(rows)
}

pub async fn fetch_insight_posts(
    db: &PgPool,
    org_id: Uuid,
    since: DateTime<Utc>,
) -> AppResult<Vec<InsightPostRow>> {
    let rows = sqlx::query_as(
        r#"
        SELECT
            p.content_type::text AS content_type,
            p.hashtags,
            COALESCE(pp.published_at, p.created_at) AS published_at,
            pp.analytics
          FROM post_platforms pp
          JOIN posts p ON p.id = pp.post_id
         WHERE p.organization_id = $1
           AND (
                pp.publish_status = 'published'::post_platforms_publish_status_enum
                OR p.status IN ('published'::posts_status_enum, 'partially_published'::posts_status_enum)
           )
           AND COALESCE(pp.published_at, p.created_at) >= $2
         ORDER BY COALESCE(pp.published_at, p.created_at) DESC
        "#,
    )
    .bind(org_id)
    .bind(since)
    .fetch_all(db)
    .await?;

    Ok(rows)
}

pub async fn fetch_org_posts_with_platforms(
    db: &PgPool,
    org_id: Uuid,
    client_id: Option<Uuid>,
    social_account_id: Option<Uuid>,
    platform: Option<&str>,
    start_date: Option<DateTime<Utc>>,
    end_date: Option<DateTime<Utc>>,
) -> AppResult<Vec<PostWithPlatformRow>> {
    let rows = sqlx::query_as(
        r#"
        SELECT
            p.id AS post_id,
            p.title,
            p.content,
            p.content_type::text AS content_type,
            p.media_urls,
            p.created_at AS post_created_at,
            c.id AS client_id,
            c.name AS client_name,
            c.company_name AS client_company_name,
            pp.id AS pp_id,
            pp.social_account_id,
            sa.platform::text AS platform,
            sa.account_name,
            pp.platform_post_id,
            pp.published_at,
            pp.analytics
          FROM posts p
          JOIN post_platforms pp ON pp.post_id = p.id
          LEFT JOIN social_accounts sa ON sa.id = pp.social_account_id
          LEFT JOIN clients c ON c.id = p.client_id
         WHERE p.organization_id = $1
           AND p.status IN ('published'::posts_status_enum, 'partially_published'::posts_status_enum)
           AND ($2::uuid IS NULL OR p.client_id = $2)
           AND ($3::uuid IS NULL OR pp.social_account_id = $3)
           AND ($4::text IS NULL OR sa.platform::text = $4)
           AND ($5::timestamptz IS NULL OR COALESCE(pp.published_at, p.created_at) >= $5)
           AND ($6::timestamptz IS NULL OR COALESCE(pp.published_at, p.created_at) <= $6)
         ORDER BY p.created_at DESC, pp.created_at ASC
        "#,
    )
    .bind(org_id)
    .bind(client_id)
    .bind(social_account_id)
    .bind(platform)
    .bind(start_date)
    .bind(end_date)
    .fetch_all(db)
    .await?;

    Ok(rows)
}

pub async fn fetch_org_snapshot_aggregates(
    db: &PgPool,
    org_id: Uuid,
    client_id: Option<Uuid>,
    social_account_id: Option<Uuid>,
    platform: Option<&str>,
    start_naive: Option<NaiveDate>,
    end_naive: Option<NaiveDate>,
) -> AppResult<Vec<SnapshotAggRow>> {
    let rows = sqlx::query_as(
        r#"
        SELECT
            s.snapshot_date,
            COALESCE(SUM(s.followers), 0)::bigint AS followers,
            COALESCE(SUM(s.following), 0)::bigint AS following,
            COALESCE(SUM(s.posts_count), 0)::bigint AS posts_count,
            COALESCE(SUM(s.impressions), 0)::bigint AS impressions,
            COALESCE(SUM(s.reach), 0)::bigint AS reach,
            COALESCE(SUM(s.engagements), 0)::bigint AS engagements
          FROM account_snapshots s
          JOIN social_accounts sa ON sa.id = s.social_account_id
         WHERE s.organization_id = $1
           AND ($2::uuid IS NULL OR sa.client_id = $2)
           AND ($3::uuid IS NULL OR s.social_account_id = $3)
           AND ($4::text IS NULL OR sa.platform::text = $4)
           AND ($5::date IS NULL OR s.snapshot_date >= $5)
           AND ($6::date IS NULL OR s.snapshot_date <= $6)
         GROUP BY s.snapshot_date
         ORDER BY s.snapshot_date ASC
        "#,
    )
    .bind(org_id)
    .bind(client_id)
    .bind(social_account_id)
    .bind(platform)
    .bind(start_naive)
    .bind(end_naive)
    .fetch_all(db)
    .await?;

    Ok(rows)
}
