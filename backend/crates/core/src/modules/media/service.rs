use std::path::PathBuf;

use serde_json::{json, Value};
use sqlx::PgPool;
use uuid::Uuid;

use crate::{
    error::{AppError, AppResult},
    state::AppState,
};

use super::{
    dto::{LibraryQuery, MediaAssetView, RenameCollectionDto, UpdateAssetDto},
    model::MediaOwner,
    repo,
};

pub const MAX_DIRECT_VIDEO_BYTES: i64 = 500 * 1024 * 1024;

pub fn uploads_root() -> PathBuf {
    std::env::var("UPLOAD_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("./uploads"))
}

pub fn is_safe_segment(seg: &str) -> bool {
    !seg.is_empty()
        && seg.len() <= 160
        && !seg.contains("..")
        && !seg.contains('/')
        && !seg.contains('\\')
        && seg
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
}

pub fn guess_mime(filename: &str) -> &'static str {
    match filename
        .rsplit('.')
        .next()
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("png") => "image/png",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("mp4") => "video/mp4",
        Some("webm") => "video/webm",
        Some("m4a") => "audio/mp4",
        Some("mp3") => "audio/mpeg",
        Some("wav") => "audio/wav",
        Some("pdf") => "application/pdf",
        _ => "application/octet-stream",
    }
}

pub async fn storage_summary(db: &PgPool, org_id: Uuid) -> AppResult<Value> {
    let used_bytes = repo::sum_org_storage_bytes(db, org_id).await?;
    let limit_gb: Option<f64> = std::env::var("STORAGE_LIMIT_GB")
        .ok()
        .and_then(|v| v.parse::<f64>().ok())
        .filter(|g| g.is_finite() && *g > 0.0);

    let limit_bytes = limit_gb.map(|g| (g * 1024.0 * 1024.0 * 1024.0) as i64);
    let remaining_bytes = limit_bytes
        .map(|lim| (lim - used_bytes).max(0))
        .unwrap_or(-1);
    let percentage = match limit_bytes {
        Some(lim) if lim > 0 => {
            ((used_bytes as f64 / lim as f64) * 1000.0)
                .round()
                .min(1000.0)
                / 10.0
        }
        _ => 0.0,
    };

    Ok(json!({
        "usedBytes": used_bytes,
        "limitGb": limit_gb.unwrap_or(0.0),
        "limitBytes": limit_bytes,
        "remainingBytes": remaining_bytes,
        "percentage": percentage,
        "unlimited": limit_gb.is_none(),
    }))
}

pub fn upload_mode() -> Value {
    let storage = crate::storage::MediaStorageBackend::from_env();
    let direct = storage.is_direct_upload_enabled();
    json!({
        "mode": storage.provider_name(),
        "direct": direct,
        "directUpload": direct,
        "maxVideoBytes": MAX_DIRECT_VIDEO_BYTES,
        "maxProxyBytes": MAX_DIRECT_VIDEO_BYTES,
    })
}

pub async fn list_library(
    db: &PgPool,
    org_id: Uuid,
    query: &LibraryQuery,
) -> AppResult<Vec<MediaAssetView>> {
    let limit = query.limit.unwrap_or(60).clamp(1, 200);
    let offset = query.offset.unwrap_or(0).max(0);
    let collection = query
        .collection
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let tag = query
        .tag
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let search = query
        .search
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| format!("%{s}%"));
    let mime_prefix = match query
        .kind
        .as_deref()
        .map(str::trim)
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("image") => Some("image/%"),
        Some("video") => Some("video/%"),
        Some("audio") => Some("audio/%"),
        Some("font") => Some("font/%"),
        _ => None,
    };

    let rows = repo::list_assets(
        db,
        org_id,
        collection,
        tag,
        search.as_deref(),
        mime_prefix,
        limit,
        offset,
    )
    .await?;

    Ok(rows.into_iter().map(MediaAssetView::from).collect())
}

pub async fn library_summary(db: &PgPool, org_id: Uuid) -> AppResult<Value> {
    let (count, bytes) = repo::count_and_sum_assets(db, org_id).await?;
    let collections = repo::list_collection_counts(db, org_id).await?;
    let tags = repo::list_tag_counts(db, org_id).await?;

    Ok(json!({
        "totalAssets": count,
        "totalBytes": bytes,
        "collections": collections
            .into_iter()
            .map(|c| json!({ "name": c.collection, "count": c.count }))
            .collect::<Vec<_>>(),
        "tags": tags
            .into_iter()
            .map(|(name, c)| json!({ "name": name, "count": c }))
            .collect::<Vec<_>>(),
    }))
}

pub async fn update_assets(db: &PgPool, org_id: Uuid, body: UpdateAssetDto) -> AppResult<Value> {
    if let Some(ids) = body.ids {
        if ids.is_empty() {
            return Err(AppError::bad_request(
                "Give the ids of the files to change.",
            ));
        }
        let capped: Vec<Uuid> = ids.into_iter().take(500).collect();
        let rows = repo::update_assets_batch(
            db,
            &capped,
            org_id,
            body.name.as_deref(),
            body.collection.as_deref(),
            body.tags.as_deref(),
            body.add_tags.as_deref(),
        )
        .await?;
        let views: Vec<MediaAssetView> = rows.into_iter().map(MediaAssetView::from).collect();
        return serde_json::to_value(views)
            .map_err(|e| AppError::Internal(anyhow::anyhow!("Failed to serialize assets: {e}")));
    }

    let id = body
        .id
        .ok_or_else(|| AppError::bad_request("Give the id or ids of the file(s) to change."))?;

    let row = repo::update_asset_single(
        db,
        id,
        org_id,
        body.name.as_deref(),
        body.collection.as_deref(),
        body.tags.as_deref(),
    )
    .await?
    .ok_or_else(|| AppError::not_found("Media asset not found"))?;

    let view = MediaAssetView::from(row);
    serde_json::to_value(view)
        .map_err(|e| AppError::Internal(anyhow::anyhow!("Failed to serialize asset: {e}")))
}

pub async fn rename_collection(
    db: &PgPool,
    org_id: Uuid,
    body: RenameCollectionDto,
) -> AppResult<Value> {
    let from = body.from.trim();
    if from.is_empty() {
        return Err(AppError::bad_request("Name the collection to change."));
    }
    let to = body.to.as_deref().map(str::trim).filter(|s| !s.is_empty());
    repo::rename_collection(db, org_id, from, to).await?;
    Ok(json!({ "success": true }))
}

/// Persists uploaded or rendered bytes to local storage and registers a `media_assets` row.
pub async fn save_media_bytes(
    state: &AppState,
    owner: Option<&MediaOwner>,
    orig_name: &str,
    mime: Option<&str>,
    bytes: &[u8],
) -> AppResult<StoredMediaResult> {
    let mime_str = mime.unwrap_or("application/octet-stream");
    let subdir = if mime_str.starts_with("video/") {
        "videos"
    } else if mime_str.starts_with("audio/") {
        "audio"
    } else {
        "images"
    };

    let ext = orig_name
        .rsplit('.')
        .next()
        .filter(|e| e.len() <= 10 && e.chars().all(|c| c.is_ascii_alphanumeric()))
        .unwrap_or("bin");
    let safe_filename = format!("{}.{}", Uuid::new_v4(), ext.to_ascii_lowercase());
    let dir = uploads_root().join(subdir);
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| AppError::Internal(e.into()))?;
    let full_path = dir.join(&safe_filename);
    tokio::fs::write(&full_path, bytes)
        .await
        .map_err(|e| AppError::Internal(e.into()))?;

    let storage_key = format!("{subdir}/{safe_filename}");
    let url = format!(
        "{}/{}/media/files/{}/{}",
        state.config.api_url, state.config.api_prefix, subdir, safe_filename
    );

    if let Some(owner) = owner {
        let row = repo::insert_asset(
            &state.db,
            owner.organization_id,
            &storage_key,
            &url,
            bytes.len() as i64,
            mime,
            &owner.source,
            owner.user_id,
            Some(orig_name),
            owner.collection.as_deref(),
        )
        .await?;
        state.emit_org_changed(owner.organization_id, &["media"]);
        return Ok(StoredMediaResult {
            url,
            asset: Some(MediaAssetView::from(row)),
        });
    }

    Ok(StoredMediaResult { url, asset: None })
}

#[derive(Debug, Clone)]
pub struct StoredMediaResult {
    pub url: String,
    pub asset: Option<MediaAssetView>,
}

pub async fn read_local_file(subdir: &str, filename: &str) -> AppResult<(Vec<u8>, &'static str)> {
    if !is_safe_segment(subdir) || !is_safe_segment(filename) {
        return Err(AppError::bad_request("Invalid file path"));
    }
    let path = uploads_root().join(subdir).join(filename);
    let data = tokio::fs::read(&path)
        .await
        .map_err(|_| AppError::not_found("File not found"))?;
    Ok((data, guess_mime(filename)))
}

pub async fn delete_local_file(
    state: &AppState,
    org_id: Uuid,
    subdir: &str,
    filename: &str,
) -> AppResult<()> {
    if !is_safe_segment(subdir) || !is_safe_segment(filename) {
        return Err(AppError::bad_request("Invalid file path"));
    }
    let storage_key = format!("{subdir}/{filename}");
    let affected = repo::delete_by_storage_key(&state.db, org_id, &storage_key).await?;
    if affected == 0 {
        return Err(AppError::not_found("File not found"));
    }
    let _ = tokio::fs::remove_file(uploads_root().join(subdir).join(filename)).await;
    state.emit_org_changed(org_id, &["media"]);
    Ok(())
}

pub async fn delete_by_url(state: &AppState, org_id: Uuid, url: &str) -> AppResult<Value> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err(AppError::bad_request("A url query parameter is required"));
    }

    let Some((owner_org_id, storage_key)) = repo::find_owner_by_url(&state.db, trimmed).await?
    else {
        return Ok(json!({
            "success": true,
            "deleted": false,
            "message": "That URL is not stored by this app",
        }));
    };

    if owner_org_id != org_id {
        return Err(AppError::forbidden(
            "That file belongs to another workspace.",
        ));
    }

    let affected = repo::delete_by_storage_key(&state.db, org_id, &storage_key).await?;
    if affected > 0 {
        if let Some((subdir, filename)) = storage_key.split_once('/') {
            if is_safe_segment(subdir) && is_safe_segment(filename) {
                let _ = tokio::fs::remove_file(uploads_root().join(subdir).join(filename)).await;
            }
        }
        state.emit_org_changed(org_id, &["media"]);
    }

    Ok(json!({
        "success": true,
        "deleted": affected > 0,
        "message": if affected > 0 { "File deleted successfully" } else { "That URL is not stored by this app" },
    }))
}
