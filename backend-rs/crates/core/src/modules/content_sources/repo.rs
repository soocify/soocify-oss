use chrono::{DateTime, Utc};
use serde_json::Value;
use sqlx::PgPool;
use uuid::Uuid;

use crate::error::AppError;

use super::model::{
    HashtagCollectionRow, HashtagSetCompactRow, PostHashtagSourceRow, RssFeedItemRow, RssFeedRow,
};

// ---------------------------------------------------------------------------
// Hashtag collections
// ---------------------------------------------------------------------------

pub async fn list_hashtags(
    db: &PgPool,
    org_id: Uuid,
    client_id: Option<Uuid>,
) -> Result<Vec<HashtagCollectionRow>, AppError> {
    let rows = if let Some(cid) = client_id {
        sqlx::query_as(
            r#"
            SELECT h.id, h.organization_id, h.client_id, h.name, h.hashtags, h.use_count,
                   h.created_at, h.updated_at,
                   c.name AS client_name, c.logo_url AS client_logo_url
              FROM hashtag_collections h
              LEFT JOIN clients c ON c.id = h.client_id
             WHERE h.organization_id = $1 AND h.client_id = $2
             ORDER BY h.use_count DESC, h.name ASC
            "#,
        )
        .bind(org_id)
        .bind(cid)
        .fetch_all(db)
        .await?
    } else {
        sqlx::query_as(
            r#"
            SELECT h.id, h.organization_id, h.client_id, h.name, h.hashtags, h.use_count,
                   h.created_at, h.updated_at,
                   c.name AS client_name, c.logo_url AS client_logo_url
              FROM hashtag_collections h
              LEFT JOIN clients c ON c.id = h.client_id
             WHERE h.organization_id = $1
             ORDER BY h.use_count DESC, h.name ASC
            "#,
        )
        .bind(org_id)
        .fetch_all(db)
        .await?
    };

    Ok(rows)
}

pub async fn list_hashtag_sets_compact(
    db: &PgPool,
    org_id: Uuid,
) -> Result<Vec<HashtagSetCompactRow>, AppError> {
    let rows = sqlx::query_as(
        r#"
        SELECT hashtags, use_count
          FROM hashtag_collections
         WHERE organization_id = $1
        "#,
    )
    .bind(org_id)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn list_recent_post_hashtags(
    db: &PgPool,
    org_id: Uuid,
) -> Result<Vec<PostHashtagSourceRow>, AppError> {
    let rows = sqlx::query_as(
        r#"
        SELECT p.content AS post_content,
               p.hashtags AS post_hashtags,
               sa.platform::text AS account_platform
          FROM post_platforms pp
          JOIN posts p ON p.id = pp.post_id
          LEFT JOIN social_accounts sa ON sa.id = pp.social_account_id
         WHERE p.organization_id = $1
         ORDER BY pp.created_at DESC
         LIMIT 500
        "#,
    )
    .bind(org_id)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn find_hashtag_set(
    db: &PgPool,
    org_id: Uuid,
    id: Uuid,
) -> Result<Option<HashtagCollectionRow>, AppError> {
    let row = sqlx::query_as(
        r#"
        SELECT h.id, h.organization_id, h.client_id, h.name, h.hashtags, h.use_count,
               h.created_at, h.updated_at,
               c.name AS client_name, c.logo_url AS client_logo_url
          FROM hashtag_collections h
          LEFT JOIN clients c ON c.id = h.client_id
         WHERE h.id = $1 AND h.organization_id = $2
         LIMIT 1
        "#,
    )
    .bind(id)
    .bind(org_id)
    .fetch_optional(db)
    .await?;
    Ok(row)
}

pub async fn create_hashtag_set(
    db: &PgPool,
    org_id: Uuid,
    client_id: Option<Uuid>,
    name: &str,
    hashtags: &[String],
) -> Result<HashtagCollectionRow, AppError> {
    let id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO hashtag_collections (organization_id, client_id, name, hashtags)
        VALUES ($1, $2, $3, $4)
        RETURNING id
        "#,
    )
    .bind(org_id)
    .bind(client_id)
    .bind(name)
    .bind(hashtags)
    .fetch_one(db)
    .await?;

    find_hashtag_set(db, org_id, id)
        .await?
        .ok_or_else(|| AppError::not_found("Hashtag set not found"))
}

pub async fn update_hashtag_set(
    db: &PgPool,
    org_id: Uuid,
    id: Uuid,
    name: &str,
    hashtags: &[String],
    client_id: Option<Uuid>,
) -> Result<HashtagCollectionRow, AppError> {
    sqlx::query(
        r#"
        UPDATE hashtag_collections
           SET name = $3,
               hashtags = $4,
               client_id = $5,
               updated_at = NOW()
         WHERE id = $1 AND organization_id = $2
        "#,
    )
    .bind(id)
    .bind(org_id)
    .bind(name)
    .bind(hashtags)
    .bind(client_id)
    .execute(db)
    .await?;

    find_hashtag_set(db, org_id, id)
        .await?
        .ok_or_else(|| AppError::not_found("Hashtag set not found"))
}

pub async fn delete_hashtag_set(db: &PgPool, org_id: Uuid, id: Uuid) -> Result<u64, AppError> {
    let res = sqlx::query("DELETE FROM hashtag_collections WHERE id = $1 AND organization_id = $2")
        .bind(id)
        .bind(org_id)
        .execute(db)
        .await?;
    Ok(res.rows_affected())
}

pub async fn increment_hashtag_use(db: &PgPool, id: Uuid) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE hashtag_collections SET use_count = use_count + 1, updated_at = NOW() WHERE id = $1",
    )
    .bind(id)
    .execute(db)
    .await?;
    Ok(())
}

// ---------------------------------------------------------------------------
// RSS / Atom feeds & items
// ---------------------------------------------------------------------------

pub async fn list_feeds(db: &PgPool, org_id: Uuid) -> Result<Vec<RssFeedRow>, AppError> {
    let rows = sqlx::query_as(
        r#"
        SELECT f.id, f.organization_id, f.client_id, f.name, f.url, f.template,
               f.category_id, f.social_account_ids, f.max_age_days, f.is_active,
               f.last_fetched_at, f.last_error, f.imported_count,
               f.created_at, f.updated_at,
               (SELECT COUNT(*) FROM rss_feed_items i WHERE i.feed_id = f.id) AS recent_items
          FROM rss_feeds f
         WHERE f.organization_id = $1
         ORDER BY f.created_at DESC
        "#,
    )
    .bind(org_id)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn find_feed(
    db: &PgPool,
    org_id: Uuid,
    id: Uuid,
) -> Result<Option<RssFeedRow>, AppError> {
    let row = sqlx::query_as(
        r#"
        SELECT f.id, f.organization_id, f.client_id, f.name, f.url, f.template,
               f.category_id, f.social_account_ids, f.max_age_days, f.is_active,
               f.last_fetched_at, f.last_error, f.imported_count,
               f.created_at, f.updated_at,
               (SELECT COUNT(*) FROM rss_feed_items i WHERE i.feed_id = f.id) AS recent_items
          FROM rss_feeds f
         WHERE f.id = $1 AND f.organization_id = $2
         LIMIT 1
        "#,
    )
    .bind(id)
    .bind(org_id)
    .fetch_optional(db)
    .await?;
    Ok(row)
}

#[allow(clippy::too_many_arguments)]
pub async fn create_feed(
    db: &PgPool,
    org_id: Uuid,
    client_id: Option<Uuid>,
    name: &str,
    url: &str,
    template: &str,
    category_id: Option<Uuid>,
    social_account_ids: &Value,
    max_age_days: i32,
) -> Result<RssFeedRow, AppError> {
    let id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO rss_feeds (
            organization_id, client_id, name, url, template,
            category_id, social_account_ids, max_age_days
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING id
        "#,
    )
    .bind(org_id)
    .bind(client_id)
    .bind(name)
    .bind(url)
    .bind(template)
    .bind(category_id)
    .bind(social_account_ids)
    .bind(max_age_days)
    .fetch_one(db)
    .await?;

    find_feed(db, org_id, id)
        .await?
        .ok_or_else(|| AppError::not_found("Feed not found"))
}

#[allow(clippy::too_many_arguments)]
pub async fn update_feed(
    db: &PgPool,
    org_id: Uuid,
    id: Uuid,
    name: &str,
    template: &str,
    category_id: Option<Uuid>,
    social_account_ids: &Value,
    max_age_days: i32,
    is_active: bool,
) -> Result<RssFeedRow, AppError> {
    sqlx::query(
        r#"
        UPDATE rss_feeds
           SET name = $3,
               template = $4,
               category_id = $5,
               social_account_ids = $6,
               max_age_days = $7,
               is_active = $8,
               updated_at = NOW()
         WHERE id = $1 AND organization_id = $2
        "#,
    )
    .bind(id)
    .bind(org_id)
    .bind(name)
    .bind(template)
    .bind(category_id)
    .bind(social_account_ids)
    .bind(max_age_days)
    .bind(is_active)
    .execute(db)
    .await?;

    find_feed(db, org_id, id)
        .await?
        .ok_or_else(|| AppError::not_found("Feed not found"))
}

pub async fn delete_feed(db: &PgPool, org_id: Uuid, id: Uuid) -> Result<u64, AppError> {
    let res = sqlx::query("DELETE FROM rss_feeds WHERE id = $1 AND organization_id = $2")
        .bind(id)
        .bind(org_id)
        .execute(db)
        .await?;
    Ok(res.rows_affected())
}

pub async fn record_feed_fetch_success(
    db: &PgPool,
    feed_id: Uuid,
    imported_delta: i32,
) -> Result<(), AppError> {
    sqlx::query(
        r#"
        UPDATE rss_feeds
           SET last_fetched_at = NOW(),
               last_error = NULL,
               imported_count = imported_count + $2,
               updated_at = NOW()
         WHERE id = $1
        "#,
    )
    .bind(feed_id)
    .bind(imported_delta)
    .execute(db)
    .await?;
    Ok(())
}

pub async fn record_feed_fetch_error(
    db: &PgPool,
    feed_id: Uuid,
    error_message: &str,
) -> Result<(), AppError> {
    sqlx::query(
        r#"
        UPDATE rss_feeds
           SET last_fetched_at = NOW(),
               last_error = $2,
               updated_at = NOW()
         WHERE id = $1
        "#,
    )
    .bind(feed_id)
    .bind(error_message)
    .execute(db)
    .await?;
    Ok(())
}

pub async fn list_feed_items(db: &PgPool, feed_id: Uuid) -> Result<Vec<RssFeedItemRow>, AppError> {
    let rows = sqlx::query_as(
        r#"
        SELECT id, feed_id, guid, title, link, published_at, post_id, created_at, updated_at
          FROM rss_feed_items
         WHERE feed_id = $1
         ORDER BY published_at DESC NULLS LAST, created_at DESC
         LIMIT 50
        "#,
    )
    .bind(feed_id)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn feed_item_exists(db: &PgPool, feed_id: Uuid, guid: &str) -> Result<bool, AppError> {
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM rss_feed_items WHERE feed_id = $1 AND guid = $2)",
    )
    .bind(feed_id)
    .bind(guid)
    .fetch_one(db)
    .await?;
    Ok(exists)
}

pub async fn insert_feed_item(
    db: &PgPool,
    feed_id: Uuid,
    guid: &str,
    title: Option<&str>,
    link: Option<&str>,
    published_at: Option<DateTime<Utc>>,
    post_id: Option<Uuid>,
) -> Result<(), AppError> {
    sqlx::query(
        r#"
        INSERT INTO rss_feed_items (feed_id, guid, title, link, published_at, post_id)
        VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (feed_id, guid) DO NOTHING
        "#,
    )
    .bind(feed_id)
    .bind(guid)
    .bind(title)
    .bind(link)
    .bind(published_at)
    .bind(post_id)
    .execute(db)
    .await?;
    Ok(())
}

pub async fn find_feed_item(
    db: &PgPool,
    feed_id: Uuid,
    item_id: Uuid,
) -> Result<Option<RssFeedItemRow>, AppError> {
    let row = sqlx::query_as(
        r#"
        SELECT id, feed_id, guid, title, link, published_at, post_id, created_at, updated_at
          FROM rss_feed_items
         WHERE id = $1 AND feed_id = $2
         LIMIT 1
        "#,
    )
    .bind(item_id)
    .bind(feed_id)
    .fetch_optional(db)
    .await?;
    Ok(row)
}

pub async fn delete_feed_item(db: &PgPool, feed_id: Uuid, item_id: Uuid) -> Result<u64, AppError> {
    let res = sqlx::query("DELETE FROM rss_feed_items WHERE id = $1 AND feed_id = $2")
        .bind(item_id)
        .bind(feed_id)
        .execute(db)
        .await?;
    Ok(res.rows_affected())
}

pub async fn link_feed_item_post(
    db: &PgPool,
    item_id: Uuid,
    post_id: Uuid,
) -> Result<(), AppError> {
    sqlx::query("UPDATE rss_feed_items SET post_id = $2, updated_at = NOW() WHERE id = $1")
        .bind(item_id)
        .bind(post_id)
        .execute(db)
        .await?;
    Ok(())
}

pub async fn category_default_hashtags(
    db: &PgPool,
    category_id: Uuid,
) -> Result<Vec<String>, AppError> {
    let row: Option<(Vec<String>,)> = sqlx::query_as(
        r#"
        SELECT hc.hashtags
          FROM content_categories cc
          JOIN hashtag_collections hc ON hc.id = cc.hashtag_collection_id
         WHERE cc.id = $1
         LIMIT 1
        "#,
    )
    .bind(category_id)
    .fetch_optional(db)
    .await?;
    Ok(row.map(|(tags,)| tags).unwrap_or_default())
}

#[allow(clippy::too_many_arguments)]
pub async fn create_post_for_feed_item(
    db: &PgPool,
    org_id: Uuid,
    client_id: Option<Uuid>,
    feed_id: Uuid,
    feed_name: &str,
    category_id: Option<Uuid>,
    social_account_ids: &[Uuid],
    title: Option<&str>,
    content: &str,
    media_urls: &[String],
    link_url: Option<&str>,
    hashtags: &[String],
) -> Result<Uuid, AppError> {
    let content_type = if media_urls.is_empty() {
        "text"
    } else {
        "image"
    };
    let queued_at = category_id.map(|_| Utc::now());
    let metadata = serde_json::json!({
        "source": "rss",
        "feedId": feed_id,
        "feedName": feed_name,
    });

    let mut tx = db.begin().await?;

    let post_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO posts (
            organization_id, client_id, title, content, content_type,
            media_urls, link_url, hashtags, category_id, queued_at, status, metadata
        )
        VALUES (
            $1, $2, $3, $4, $5::posts_content_type_enum,
            $6, $7, $8, $9, $10, 'draft'::posts_status_enum, $11
        )
        RETURNING id
        "#,
    )
    .bind(org_id)
    .bind(client_id)
    .bind(title)
    .bind(content)
    .bind(content_type)
    .bind(media_urls)
    .bind(link_url)
    .bind(hashtags)
    .bind(category_id)
    .bind(queued_at)
    .bind(&metadata)
    .fetch_one(&mut *tx)
    .await?;

    for account_id in social_account_ids {
        sqlx::query(
            r#"
            INSERT INTO post_platforms (post_id, social_account_id, is_enabled, publish_status)
            VALUES ($1, $2, true, 'pending'::post_platforms_publish_status_enum)
            ON CONFLICT (post_id, social_account_id) DO NOTHING
            "#,
        )
        .bind(post_id)
        .bind(account_id)
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;
    Ok(post_id)
}
