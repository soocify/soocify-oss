use sqlx::PgPool;
use uuid::Uuid;

use super::model::{
    ApiKeyAuthRow, CategoryRow, CategorySlotRow, CreateDraftPostParams, CreatedPostRow,
    PostSummaryRow, SchedulePostParams, ShortLinkRow, SocialAccountRow, WorkspaceRow,
};

pub async fn find_active_api_key(
    pool: &PgPool,
    key_hash: &str,
) -> Result<Option<ApiKeyAuthRow>, sqlx::Error> {
    sqlx::query_as(
        r#"
        SELECT id, organization_id, created_by_id, scopes, expires_at
          FROM api_keys
         WHERE key_hash = $1
           AND revoked_at IS NULL
           AND COALESCE(is_active, true) = true
         LIMIT 1
        "#,
    )
    .bind(key_hash)
    .fetch_optional(pool)
    .await
}

pub async fn touch_api_key_last_used(pool: &PgPool, key_id: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE api_keys SET last_used_at = NOW() WHERE id = $1")
        .bind(key_id)
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn find_workspace(
    pool: &PgPool,
    organization_id: Uuid,
) -> Result<Option<WorkspaceRow>, sqlx::Error> {
    sqlx::query_as(
        r#"
        SELECT id, name, slug, account_type, timezone, language, website
          FROM organizations
         WHERE id = $1
         LIMIT 1
        "#,
    )
    .bind(organization_id)
    .fetch_optional(pool)
    .await
}

pub async fn find_workspace_timezone(
    pool: &PgPool,
    organization_id: Uuid,
) -> Result<Option<String>, sqlx::Error> {
    sqlx::query_scalar("SELECT timezone FROM organizations WHERE id = $1 LIMIT 1")
        .bind(organization_id)
        .fetch_optional(pool)
        .await
}

pub async fn list_social_accounts(
    pool: &PgPool,
    organization_id: Uuid,
) -> Result<Vec<SocialAccountRow>, sqlx::Error> {
    sqlx::query_as(
        r#"
        SELECT id, platform::text AS platform, account_name, account_id,
               profile_image_url, follower_count, is_active, needs_reconnect
          FROM social_accounts
         WHERE organization_id = $1
         ORDER BY created_at DESC
        "#,
    )
    .bind(organization_id)
    .fetch_all(pool)
    .await
}

pub async fn list_posts(
    pool: &PgPool,
    organization_id: Uuid,
    status: Option<&str>,
    limit: i64,
) -> Result<Vec<PostSummaryRow>, sqlx::Error> {
    sqlx::query_as(
        r#"
        SELECT id, title, content, content_type::text AS content_type, status::text AS status,
               media_urls, hashtags, link_url, category_id, first_comment, created_at, updated_at
          FROM posts
         WHERE organization_id = $1
           AND ($2::text IS NULL OR status::text = $2)
         ORDER BY created_at DESC
         LIMIT $3
        "#,
    )
    .bind(organization_id)
    .bind(status)
    .bind(limit)
    .fetch_all(pool)
    .await
}

pub async fn create_draft_post_with_platforms(
    pool: &PgPool,
    params: CreateDraftPostParams<'_>,
) -> Result<(CreatedPostRow, Vec<Uuid>), sqlx::Error> {
    let mut tx = pool.begin().await?;

    // Always draft-only for create_post (OSS safety model)
    let post: CreatedPostRow = sqlx::query_as(
        r#"
        INSERT INTO posts (
            organization_id, created_by, title, content, content_type,
            media_urls, hashtags, link_url, status, category_id, first_comment
        )
        VALUES (
            $1, $2, $3, $4, $5::posts_content_type_enum,
            $6, $7, $8, 'draft'::posts_status_enum, $9, $10
        )
        RETURNING id, organization_id, title, content, content_type::text AS content_type,
                  status::text AS status, media_urls, hashtags, link_url, category_id,
                  first_comment, created_at
        "#,
    )
    .bind(params.organization_id)
    .bind(params.user_id)
    .bind(params.title)
    .bind(params.content)
    .bind(params.content_type)
    .bind(params.media_urls)
    .bind(params.hashtags)
    .bind(params.link_url)
    .bind(params.category_id)
    .bind(params.first_comment)
    .fetch_one(&mut *tx)
    .await?;

    let mut attached_accounts = Vec::new();
    for acc_id in params.account_ids {
        let belongs: Option<Uuid> = sqlx::query_scalar(
            "SELECT id FROM social_accounts WHERE id = $1 AND organization_id = $2 LIMIT 1",
        )
        .bind(acc_id)
        .bind(params.organization_id)
        .fetch_optional(&mut *tx)
        .await?;

        if belongs.is_some() {
            sqlx::query(
                r#"
                INSERT INTO post_platforms (post_id, social_account_id, publish_status)
                VALUES ($1, $2, 'pending'::post_platforms_publish_status_enum)
                ON CONFLICT (post_id, social_account_id) DO NOTHING
                "#,
            )
            .bind(post.id)
            .bind(acc_id)
            .execute(&mut *tx)
            .await?;
            attached_accounts.push(acc_id);
        }
    }

    tx.commit().await?;
    Ok((post, attached_accounts))
}

pub async fn schedule_post_with_platforms(
    pool: &PgPool,
    params: SchedulePostParams<'_>,
) -> Result<(Uuid, Uuid, Vec<Uuid>), sqlx::Error> {
    let mut tx = pool.begin().await?;

    let post_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO posts (
            organization_id, created_by, title, content, content_type,
            media_urls, link_url, status, category_id, first_comment
        )
        VALUES (
            $1, $2, $3, $4, 'text'::posts_content_type_enum,
            $5, $6, 'scheduled'::posts_status_enum, $7, $8
        )
        RETURNING id
        "#,
    )
    .bind(params.organization_id)
    .bind(params.user_id)
    .bind(&params.title)
    .bind(params.content)
    .bind(&params.media_urls)
    .bind(&params.link_url)
    .bind(params.category_id)
    .bind(&params.first_comment)
    .fetch_one(&mut *tx)
    .await?;

    let mut attached_accounts = Vec::new();
    for acc_id in params.account_ids {
        let belongs: Option<Uuid> = sqlx::query_scalar(
            "SELECT id FROM social_accounts WHERE id = $1 AND organization_id = $2 LIMIT 1",
        )
        .bind(acc_id)
        .bind(params.organization_id)
        .fetch_optional(&mut *tx)
        .await?;

        if belongs.is_some() {
            sqlx::query(
                r#"
                INSERT INTO post_platforms (post_id, social_account_id, publish_status)
                VALUES ($1, $2, 'pending'::post_platforms_publish_status_enum)
                ON CONFLICT (post_id, social_account_id) DO NOTHING
                "#,
            )
            .bind(post_id)
            .bind(acc_id)
            .execute(&mut *tx)
            .await?;
            attached_accounts.push(acc_id);
        }
    }

    let schedule_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO post_schedules (post_id, scheduled_for, timezone, frequency, is_active, next_run_at)
        VALUES ($1, $2, $3, $4::post_schedules_frequency_enum, true, $2)
        RETURNING id
        "#,
    )
    .bind(post_id)
    .bind(params.scheduled_for)
    .bind(params.timezone)
    .bind(params.frequency)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok((post_id, schedule_id, attached_accounts))
}

pub async fn list_content_categories(
    pool: &PgPool,
    organization_id: Uuid,
) -> Result<Vec<CategoryRow>, sqlx::Error> {
    sqlx::query_as(
        r#"
        SELECT id, name, description, color, recycle, is_active, sort_order
          FROM content_categories
         WHERE organization_id = $1
         ORDER BY sort_order ASC, created_at ASC
        "#,
    )
    .bind(organization_id)
    .fetch_all(pool)
    .await
}

pub async fn list_category_slots(
    pool: &PgPool,
    category_ids: &[Uuid],
) -> Result<Vec<CategorySlotRow>, sqlx::Error> {
    sqlx::query_as(
        r#"
        SELECT id, category_id, day_of_week, time_of_day, is_active
          FROM category_time_slots
         WHERE category_id = ANY($1)
         ORDER BY day_of_week ASC, time_of_day ASC
        "#,
    )
    .bind(category_ids)
    .fetch_all(pool)
    .await
}

pub async fn list_short_links(
    pool: &PgPool,
    organization_id: Uuid,
    limit: i64,
) -> Result<Vec<ShortLinkRow>, sqlx::Error> {
    sqlx::query_as(
        r#"
        SELECT id, code, target_url, original_url, post_id, label,
               click_count, last_clicked_at, is_active, created_at
          FROM short_links
         WHERE organization_id = $1
         ORDER BY created_at DESC
         LIMIT $2
        "#,
    )
    .bind(organization_id)
    .bind(limit)
    .fetch_all(pool)
    .await
}
