use sqlx::PgPool;
use uuid::Uuid;

use crate::error::AppResult;

use super::model::{CollectionCountRow, MediaAssetRow};

pub async fn sum_org_storage_bytes(db: &PgPool, org_id: Uuid) -> AppResult<i64> {
    let used_bytes: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(size_bytes), 0)::bigint FROM media_assets WHERE organization_id = $1",
    )
    .bind(org_id)
    .fetch_one(db)
    .await?;
    Ok(used_bytes)
}

#[allow(clippy::too_many_arguments)]
pub async fn list_assets(
    db: &PgPool,
    org_id: Uuid,
    collection: Option<&str>,
    tag: Option<&str>,
    search: Option<&str>,
    mime_prefix: Option<&str>,
    limit: i64,
    offset: i64,
) -> AppResult<Vec<MediaAssetRow>> {
    let rows: Vec<MediaAssetRow> = sqlx::query_as(
        r#"
        SELECT id, organization_id, storage_key, url, size_bytes, mime_type, source, name, collection, tags, created_at
          FROM media_assets
         WHERE organization_id = $1
           AND ($2::text IS NULL OR collection = $2)
           AND ($3::text IS NULL OR $3 = ANY(tags))
           AND ($4::text IS NULL OR name ILIKE $4)
           AND ($5::text IS NULL OR mime_type LIKE $5)
         ORDER BY created_at DESC
         LIMIT $6 OFFSET $7
        "#,
    )
    .bind(org_id)
    .bind(collection)
    .bind(tag)
    .bind(search)
    .bind(mime_prefix)
    .bind(limit)
    .bind(offset)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn count_and_sum_assets(db: &PgPool, org_id: Uuid) -> AppResult<(i64, i64)> {
    let counts: (i64, i64) = sqlx::query_as(
        "SELECT COUNT(*)::bigint, COALESCE(SUM(size_bytes), 0)::bigint FROM media_assets WHERE organization_id = $1",
    )
    .bind(org_id)
    .fetch_one(db)
    .await?;
    Ok(counts)
}

pub async fn list_collection_counts(
    db: &PgPool,
    org_id: Uuid,
) -> AppResult<Vec<CollectionCountRow>> {
    let rows: Vec<CollectionCountRow> = sqlx::query_as(
        r#"
        SELECT collection, COUNT(*)::bigint AS count
          FROM media_assets
         WHERE organization_id = $1 AND collection IS NOT NULL AND collection <> ''
         GROUP BY collection
         ORDER BY collection ASC
        "#,
    )
    .bind(org_id)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn list_tag_counts(db: &PgPool, org_id: Uuid) -> AppResult<Vec<(String, i64)>> {
    let rows: Vec<(String, i64)> = sqlx::query_as(
        r#"
        SELECT tag, COUNT(*)::bigint AS count
          FROM media_assets, unnest(tags) AS tag
         WHERE organization_id = $1 AND tag <> ''
         GROUP BY tag
         ORDER BY tag ASC
        "#,
    )
    .bind(org_id)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn update_asset_single(
    db: &PgPool,
    id: Uuid,
    org_id: Uuid,
    name: Option<&str>,
    collection: Option<&str>,
    tags: Option<&[String]>,
) -> AppResult<Option<MediaAssetRow>> {
    let row: Option<MediaAssetRow> = sqlx::query_as(
        r#"
        UPDATE media_assets
           SET name = COALESCE($3, name),
               collection = COALESCE($4, collection),
               tags = COALESCE($5, tags),
               updated_at = NOW()
         WHERE id = $1 AND organization_id = $2
        RETURNING id, organization_id, storage_key, url, size_bytes, mime_type, source, name, collection, tags, created_at
        "#,
    )
    .bind(id)
    .bind(org_id)
    .bind(name)
    .bind(collection)
    .bind(tags)
    .fetch_optional(db)
    .await?;
    Ok(row)
}

#[allow(clippy::too_many_arguments)]
pub async fn update_assets_batch(
    db: &PgPool,
    ids: &[Uuid],
    org_id: Uuid,
    name: Option<&str>,
    collection: Option<&str>,
    tags: Option<&[String]>,
    add_tags: Option<&[String]>,
) -> AppResult<Vec<MediaAssetRow>> {
    let rows: Vec<MediaAssetRow> = sqlx::query_as(
        r#"
        UPDATE media_assets
           SET name = COALESCE($3, name),
               collection = COALESCE($4, collection),
               tags = CASE
                   WHEN $5::text[] IS NOT NULL THEN $5
                   WHEN $6::text[] IS NOT NULL THEN ARRAY(SELECT DISTINCT unnest(tags || $6))
                   ELSE tags
               END,
               updated_at = NOW()
         WHERE id = ANY($1) AND organization_id = $2
        RETURNING id, organization_id, storage_key, url, size_bytes, mime_type, source, name, collection, tags, created_at
        "#,
    )
    .bind(ids)
    .bind(org_id)
    .bind(name)
    .bind(collection)
    .bind(tags)
    .bind(add_tags)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn rename_collection(
    db: &PgPool,
    org_id: Uuid,
    from: &str,
    to: Option<&str>,
) -> AppResult<u64> {
    let res = sqlx::query(
        r#"
        UPDATE media_assets
           SET collection = $3,
               updated_at = NOW()
         WHERE organization_id = $1 AND collection = $2
        "#,
    )
    .bind(org_id)
    .bind(from)
    .bind(to)
    .execute(db)
    .await?;
    Ok(res.rows_affected())
}

#[allow(clippy::too_many_arguments)]
pub async fn insert_asset(
    db: &PgPool,
    org_id: Uuid,
    storage_key: &str,
    url: &str,
    size_bytes: i64,
    mime_type: Option<&str>,
    source: &str,
    created_by_id: Option<Uuid>,
    name: Option<&str>,
    collection: Option<&str>,
) -> AppResult<MediaAssetRow> {
    let row: MediaAssetRow = sqlx::query_as(
        r#"
        INSERT INTO media_assets (
            organization_id, storage_key, url, size_bytes, mime_type,
            source, created_by_id, name, collection
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        RETURNING id, organization_id, storage_key, url, size_bytes, mime_type, source, name, collection, tags, created_at
        "#,
    )
    .bind(org_id)
    .bind(storage_key)
    .bind(url)
    .bind(size_bytes)
    .bind(mime_type)
    .bind(source)
    .bind(created_by_id)
    .bind(name)
    .bind(collection)
    .fetch_one(db)
    .await?;
    Ok(row)
}

pub async fn delete_by_storage_key(db: &PgPool, org_id: Uuid, storage_key: &str) -> AppResult<u64> {
    let res =
        sqlx::query("DELETE FROM media_assets WHERE storage_key = $1 AND organization_id = $2")
            .bind(storage_key)
            .bind(org_id)
            .execute(db)
            .await?;
    Ok(res.rows_affected())
}

pub async fn find_owner_by_url(db: &PgPool, url: &str) -> AppResult<Option<(Uuid, String)>> {
    let row: Option<(Uuid, String)> = sqlx::query_as(
        "SELECT organization_id, storage_key FROM media_assets WHERE url = $1 LIMIT 1",
    )
    .bind(url)
    .fetch_optional(db)
    .await?;
    Ok(row)
}
