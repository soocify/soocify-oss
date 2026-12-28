use chrono::{DateTime, NaiveDate, Utc};
use serde_json::Value;
use sqlx::PgPool;
use uuid::Uuid;

use crate::error::AppResult;

use super::{
    dto::{CompetitorAccountView, CompetitorSnapshotView, CreateCompetitorDto},
    model::{CompetitorPostRow, OwnAccountIdFollowersRow, OwnAccountRow},
};

pub async fn fetch_connected_platforms(db: &PgPool, org_id: Uuid) -> AppResult<Vec<String>> {
    let rows: Vec<(String,)> = sqlx::query_as(
        r#"
        SELECT DISTINCT platform::text AS platform
          FROM social_accounts
         WHERE organization_id = $1 AND is_active = true
        "#,
    )
    .bind(org_id)
    .fetch_all(db)
    .await?;

    Ok(rows.into_iter().map(|(p,)| p).collect())
}

pub async fn list_competitors(
    db: &PgPool,
    org_id: Uuid,
    client_id: Option<Uuid>,
    platform: Option<&str>,
) -> AppResult<Vec<CompetitorAccountView>> {
    let rows: Vec<CompetitorAccountView> = sqlx::query_as(
        r#"
        SELECT id, organization_id, client_id, platform, handle, display_name,
               profile_url, avatar_url, follower_count, following_count, posts_count,
               engagement_rate::double precision AS engagement_rate,
               is_active, last_synced_at, last_sync_error, metadata, created_at, updated_at
          FROM competitor_accounts
         WHERE organization_id = $1
           AND ($2::uuid IS NULL OR client_id = $2)
           AND ($3::text IS NULL OR platform = $3)
         ORDER BY platform ASC, handle ASC
        "#,
    )
    .bind(org_id)
    .bind(client_id)
    .bind(platform)
    .fetch_all(db)
    .await?;

    Ok(rows)
}

pub async fn find_duplicate_competitor(
    db: &PgPool,
    org_id: Uuid,
    client_id: Option<Uuid>,
    platform: &str,
    handle: &str,
) -> AppResult<Option<Uuid>> {
    let existing: Option<(Uuid,)> = sqlx::query_as(
        r#"
        SELECT id
          FROM competitor_accounts
         WHERE organization_id = $1
           AND client_id IS NOT DISTINCT FROM $2
           AND platform = $3
           AND LOWER(handle) = LOWER($4)
         LIMIT 1
        "#,
    )
    .bind(org_id)
    .bind(client_id)
    .bind(platform)
    .bind(handle)
    .fetch_optional(db)
    .await?;

    Ok(existing.map(|(id,)| id))
}

pub async fn insert_competitor(
    db: &PgPool,
    org_id: Uuid,
    platform: &str,
    handle: &str,
    body: CreateCompetitorDto,
) -> AppResult<CompetitorAccountView> {
    let row: CompetitorAccountView = sqlx::query_as(
        r#"
        INSERT INTO competitor_accounts (
            organization_id, client_id, platform, handle, display_name,
            profile_url, avatar_url, follower_count, following_count, posts_count,
            engagement_rate, is_active, metadata
        )
        VALUES (
            $1, $2, $3, $4, $5,
            $6, $7, COALESCE($8, 0), COALESCE($9, 0), COALESCE($10, 0),
            COALESCE($11::double precision, 0.0::double precision)::numeric, true, COALESCE($12, '{}'::jsonb)
        )
        RETURNING id, organization_id, client_id, platform, handle, display_name,
                  profile_url, avatar_url, follower_count, following_count, posts_count,
                  engagement_rate::double precision AS engagement_rate,
                  is_active, last_synced_at, last_sync_error, metadata, created_at, updated_at
        "#,
    )
    .bind(org_id)
    .bind(body.client_id)
    .bind(platform)
    .bind(handle)
    .bind(body.display_name)
    .bind(body.profile_url)
    .bind(body.avatar_url)
    .bind(body.follower_count)
    .bind(body.following_count)
    .bind(body.posts_count)
    .bind(body.engagement_rate)
    .bind(body.metadata)
    .fetch_one(db)
    .await?;

    Ok(row)
}

pub async fn delete_competitor(db: &PgPool, id: Uuid, org_id: Uuid) -> AppResult<u64> {
    let res = sqlx::query("DELETE FROM competitor_accounts WHERE id = $1 AND organization_id = $2")
        .bind(id)
        .bind(org_id)
        .execute(db)
        .await?;

    Ok(res.rows_affected())
}

pub async fn find_competitor_by_id(
    db: &PgPool,
    id: Uuid,
    org_id: Uuid,
) -> AppResult<Option<CompetitorAccountView>> {
    let row: Option<CompetitorAccountView> = sqlx::query_as(
        r#"
        SELECT id, organization_id, client_id, platform, handle, display_name,
               profile_url, avatar_url, follower_count, following_count, posts_count,
               engagement_rate::double precision AS engagement_rate,
               is_active, last_synced_at, last_sync_error, metadata, created_at, updated_at
          FROM competitor_accounts
         WHERE id = $1 AND organization_id = $2
         LIMIT 1
        "#,
    )
    .bind(id)
    .bind(org_id)
    .fetch_optional(db)
    .await?;

    Ok(row)
}

pub async fn fetch_competitor_post_engagements(
    db: &PgPool,
    competitor_id: Uuid,
    org_id: Uuid,
    since: DateTime<Utc>,
    until: DateTime<Utc>,
) -> AppResult<Vec<(i32, i32, i32)>> {
    let posts: Vec<(i32, i32, i32)> = sqlx::query_as(
        r#"
        SELECT likes, comments, shares
          FROM competitor_posts
         WHERE competitor_id = $1
           AND organization_id = $2
           AND published_at >= $3
           AND published_at <= $4
        "#,
    )
    .bind(competitor_id)
    .bind(org_id)
    .bind(since)
    .bind(until)
    .fetch_all(db)
    .await?;

    Ok(posts)
}

pub async fn fetch_own_accounts_for_platform(
    db: &PgPool,
    org_id: Uuid,
    platform: &str,
    client_id: Option<Uuid>,
) -> AppResult<Vec<OwnAccountRow>> {
    let accounts: Vec<OwnAccountRow> = sqlx::query_as(
        r#"
        SELECT id, account_name, follower_count
          FROM social_accounts
         WHERE organization_id = $1
           AND platform::text = $2
           AND is_active = true
           AND ($3::uuid IS NULL OR client_id = $3)
        "#,
    )
    .bind(org_id)
    .bind(platform)
    .bind(client_id)
    .fetch_all(db)
    .await?;

    Ok(accounts)
}

pub async fn fetch_own_post_analytics_window(
    db: &PgPool,
    account_ids: &[Uuid],
    since: DateTime<Utc>,
    until: DateTime<Utc>,
) -> AppResult<Vec<(Value,)>> {
    let rows: Vec<(Value,)> = sqlx::query_as(
        r#"
        SELECT pp.analytics
          FROM post_platforms pp
          JOIN posts p ON p.id = pp.post_id
         WHERE pp.social_account_id = ANY($1)
           AND COALESCE(pp.published_at, p.created_at) >= $2
           AND COALESCE(pp.published_at, p.created_at) <= $3
        "#,
    )
    .bind(account_ids)
    .bind(since)
    .bind(until)
    .fetch_all(db)
    .await?;

    Ok(rows)
}

pub async fn fetch_own_account_followers(
    db: &PgPool,
    org_id: Uuid,
    platform_filter: Option<&str>,
    client_id: Option<Uuid>,
) -> AppResult<Vec<OwnAccountIdFollowersRow>> {
    let rows: Vec<OwnAccountIdFollowersRow> = sqlx::query_as(
        r#"
        SELECT id, follower_count
          FROM social_accounts
         WHERE organization_id = $1
           AND is_active = true
           AND ($2::text IS NULL OR platform::text = $2)
           AND ($3::uuid IS NULL OR client_id = $3)
        "#,
    )
    .bind(org_id)
    .bind(platform_filter)
    .bind(client_id)
    .fetch_all(db)
    .await?;

    Ok(rows)
}

pub async fn fetch_own_post_analytics_since(
    db: &PgPool,
    account_ids: &[Uuid],
    since: DateTime<Utc>,
) -> AppResult<Vec<(DateTime<Utc>, Value)>> {
    let rows: Vec<(DateTime<Utc>, Value)> = sqlx::query_as(
        r#"
        SELECT COALESCE(pp.published_at, p.created_at) AS ts, pp.analytics
          FROM post_platforms pp
          JOIN posts p ON p.id = pp.post_id
         WHERE pp.social_account_id = ANY($1)
           AND COALESCE(pp.published_at, p.created_at) >= $2
        "#,
    )
    .bind(account_ids)
    .bind(since)
    .fetch_all(db)
    .await?;

    Ok(rows)
}

pub async fn fetch_competitor_post_timeseries(
    db: &PgPool,
    competitor_id: Uuid,
    org_id: Uuid,
    since: DateTime<Utc>,
) -> AppResult<Vec<(DateTime<Utc>, i32, i32, i32, i64)>> {
    let posts: Vec<(DateTime<Utc>, i32, i32, i32, i64)> = sqlx::query_as(
        r#"
        SELECT published_at, likes, comments, shares, views
          FROM competitor_posts
         WHERE competitor_id = $1
           AND organization_id = $2
           AND published_at >= $3
         ORDER BY published_at ASC
        "#,
    )
    .bind(competitor_id)
    .bind(org_id)
    .bind(since)
    .fetch_all(db)
    .await?;

    Ok(posts)
}

pub async fn fetch_competitor_snapshots_since(
    db: &PgPool,
    competitor_id: Uuid,
    since_date: NaiveDate,
) -> AppResult<Vec<CompetitorSnapshotView>> {
    let snapshots: Vec<CompetitorSnapshotView> = sqlx::query_as(
        r#"
        SELECT id, competitor_id, snapshot_date, follower_count, posts_count,
               engagement_rate::double precision AS engagement_rate,
               avg_likes::double precision AS avg_likes,
               avg_comments::double precision AS avg_comments,
               created_at
          FROM competitor_snapshots
         WHERE competitor_id = $1 AND snapshot_date >= $2
         ORDER BY snapshot_date ASC
        "#,
    )
    .bind(competitor_id)
    .bind(since_date)
    .fetch_all(db)
    .await?;

    Ok(snapshots)
}

pub async fn fetch_competitor_posts_since(
    db: &PgPool,
    competitor_id: Uuid,
    org_id: Uuid,
    since: DateTime<Utc>,
) -> AppResult<Vec<CompetitorPostRow>> {
    let rows: Vec<CompetitorPostRow> = sqlx::query_as(
        r#"
        SELECT id, competitor_id, organization_id, external_id, caption, permalink,
               media_url, likes, comments, shares, views, published_at, created_at, updated_at
          FROM competitor_posts
         WHERE competitor_id = $1
           AND organization_id = $2
           AND published_at >= $3
         ORDER BY published_at DESC
        "#,
    )
    .bind(competitor_id)
    .bind(org_id)
    .bind(since)
    .fetch_all(db)
    .await?;

    Ok(rows)
}
