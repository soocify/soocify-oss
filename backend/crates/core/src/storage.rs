//! Unified media storage backend supporting Cloudflare R2, generic S3-compatible
//! object stores (via pure-Rust AWS Signature Version 4), and local disk fallback.
//!
//! Environment variable precedence:
//! 1. Cloudflare R2: `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`,
//!    `R2_BUCKET_NAME`, `R2_PUBLIC_URL` (region `auto`, endpoint
//!    `https://{account_id}.r2.cloudflarestorage.com`).
//! 2. Generic S3: `S3_ENDPOINT`, `S3_REGION` (default `us-east-1`),
//!    `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_BUCKET`, `S3_PUBLIC_URL`.
//! 3. Local filesystem fallback: `LOCAL_UPLOADS_DIR` (fallback `UPLOAD_DIR`,
//!    default `uploads`).

use std::{
    collections::BTreeMap,
    path::{Component, Path, PathBuf},
    time::Duration,
};

use chrono::{DateTime, Utc};
use hmac::{Hmac, Mac};
use reqwest::Client;
use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::error::{AppError, AppResult};

type HmacSha256 = Hmac<Sha256>;

const EMPTY_PAYLOAD_SHA256: &str =
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const UNSIGNED_PAYLOAD: &str = "UNSIGNED-PAYLOAD";
const MAX_PRESIGN_EXPIRY_SECS: u64 = 7 * 24 * 3600;
const MAX_LIST_PAGES: usize = 1000;

/// Configuration for an S3-compatible object store (Cloudflare R2 or generic S3).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct S3Config {
    pub provider: String,
    pub endpoint: String,
    pub region: String,
    pub access_key_id: String,
    pub secret_access_key: String,
    pub bucket: String,
    pub public_url: String,
}

impl S3Config {
    /// Builds a Cloudflare R2 configuration, normalizing `public_url` to HTTPS.
    pub fn r2(
        account_id: impl Into<String>,
        access_key_id: impl Into<String>,
        secret_access_key: impl Into<String>,
        bucket: impl Into<String>,
        public_url: impl Into<String>,
    ) -> Self {
        let account_id = account_id.into();
        let trimmed_account = account_id.trim();
        Self {
            provider: "r2".to_string(),
            endpoint: format!("https://{trimmed_account}.r2.cloudflarestorage.com"),
            region: "auto".to_string(),
            access_key_id: access_key_id.into().trim().to_string(),
            secret_access_key: secret_access_key.into().trim().to_string(),
            bucket: bucket.into().trim().to_string(),
            public_url: normalize_public_url(&public_url.into()),
        }
    }

    /// Builds a generic S3-compatible configuration.
    pub fn s3(
        endpoint: impl Into<String>,
        region: impl Into<String>,
        access_key_id: impl Into<String>,
        secret_access_key: impl Into<String>,
        bucket: impl Into<String>,
        public_url: Option<String>,
    ) -> Self {
        let endpoint_norm = normalize_public_url(&endpoint.into());
        let bucket_trimmed = bucket.into().trim().to_string();
        let public_norm = match public_url {
            Some(url) if !url.trim().is_empty() => normalize_public_url(&url),
            _ => format!("{endpoint_norm}/{bucket_trimmed}"),
        };
        Self {
            provider: "s3".to_string(),
            endpoint: endpoint_norm,
            region: region.into().trim().to_string(),
            access_key_id: access_key_id.into().trim().to_string(),
            secret_access_key: secret_access_key.into().trim().to_string(),
            bucket: bucket_trimmed,
            public_url: public_norm,
        }
    }

    fn host_header(&self) -> AppResult<String> {
        extract_host_header(&self.endpoint)
    }
}

/// Presigned direct-upload target returned by [`MediaStorageBackend::presign_put`].
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PresignedPut {
    pub upload_url: String,
    pub key: String,
    pub public_url: String,
    pub expires_in_seconds: u64,
    pub headers: BTreeMap<String, String>,
}

/// Metadata returned by [`MediaStorageBackend::head_object`].
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ObjectHead {
    pub size: u64,
    pub mime_type: Option<String>,
    pub etag: Option<String>,
}

/// Entry returned by [`MediaStorageBackend::list_keys`].
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StoredObjectInfo {
    pub key: String,
    pub size: u64,
    pub last_modified: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone)]
enum BackendKind {
    Local {
        uploads_dir: PathBuf,
        public_base_url: String,
    },
    S3 {
        config: S3Config,
        client: Client,
    },
}

/// Unified media storage client supporting Local disk, Cloudflare R2, and S3.
#[derive(Debug, Clone)]
pub struct MediaStorageBackend {
    kind: BackendKind,
}

impl MediaStorageBackend {
    /// Selects and initializes the storage backend from environment variables
    /// (R2 -> S3 -> Local).
    pub fn from_env() -> Self {
        Self::from_lookup(|k| std::env::var(k).ok())
    }

    /// Selects and initializes the storage backend from a custom lookup function.
    pub fn from_lookup<F>(lookup: F) -> Self
    where
        F: Fn(&str) -> Option<String>,
    {
        let get = |key: &str| -> Option<String> {
            lookup(key)
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
        };

        if let (
            Some(account_id),
            Some(access_key_id),
            Some(secret_access_key),
            Some(bucket),
            Some(public_url),
        ) = (
            get("R2_ACCOUNT_ID"),
            get("R2_ACCESS_KEY_ID"),
            get("R2_SECRET_ACCESS_KEY"),
            get("R2_BUCKET_NAME"),
            get("R2_PUBLIC_URL"),
        ) {
            return Self::s3(S3Config::r2(
                account_id,
                access_key_id,
                secret_access_key,
                bucket,
                public_url,
            ));
        }

        if let (Some(endpoint), Some(access_key_id), Some(secret_access_key), Some(bucket)) = (
            get("S3_ENDPOINT"),
            get("S3_ACCESS_KEY_ID"),
            get("S3_SECRET_ACCESS_KEY"),
            get("S3_BUCKET"),
        ) {
            let region = get("S3_REGION").unwrap_or_else(|| "us-east-1".to_string());
            let public_url = get("S3_PUBLIC_URL");
            return Self::s3(S3Config::s3(
                endpoint,
                region,
                access_key_id,
                secret_access_key,
                bucket,
                public_url,
            ));
        }

        let uploads_dir = get("LOCAL_UPLOADS_DIR")
            .or_else(|| get("UPLOAD_DIR"))
            .unwrap_or_else(|| "uploads".to_string());
        let api_url = get("API_URL")
            .unwrap_or_else(|| "http://localhost:3001".to_string())
            .trim_end_matches('/')
            .to_string();
        let api_prefix = get("API_PREFIX")
            .unwrap_or_else(|| "api/v1".to_string())
            .trim_matches('/')
            .to_string();
        let public_base_url = format!("{api_url}/{api_prefix}/media/files");

        Self::local(PathBuf::from(uploads_dir), public_base_url)
    }

    /// Creates a local-disk storage backend.
    pub fn local(uploads_dir: impl Into<PathBuf>, public_base_url: impl Into<String>) -> Self {
        Self {
            kind: BackendKind::Local {
                uploads_dir: uploads_dir.into(),
                public_base_url: public_base_url.into().trim_end_matches('/').to_string(),
            },
        }
    }

    /// Creates an S3 / R2 storage backend.
    pub fn s3(config: S3Config) -> Self {
        let client = Client::builder()
            .timeout(Duration::from_secs(120))
            .build()
            .unwrap_or_else(|_| Client::new());
        Self {
            kind: BackendKind::S3 { config, client },
        }
    }

    /// Returns `"r2"`, `"s3"`, or `"local"`.
    pub fn provider_name(&self) -> &str {
        match &self.kind {
            BackendKind::Local { .. } => "local",
            BackendKind::S3 { config, .. } => &config.provider,
        }
    }

    /// Returns `true` when direct presigned uploads (R2 / S3) are supported.
    pub fn is_direct_upload_enabled(&self) -> bool {
        matches!(self.kind, BackendKind::S3 { .. })
    }

    /// Computes the public URL for `key`.
    pub fn public_url_for(&self, key: &str) -> String {
        let clean = key.trim_start_matches('/');
        match &self.kind {
            BackendKind::Local {
                public_base_url, ..
            } => format!("{public_base_url}/{clean}"),
            BackendKind::S3 { config, .. } => format!("{}/{clean}", config.public_url),
        }
    }

    /// Recovers the storage key from a URL produced by this backend, if it matches.
    pub fn key_from_url(&self, url: &str) -> Option<String> {
        let prefix = match &self.kind {
            BackendKind::Local {
                public_base_url, ..
            } => format!("{public_base_url}/"),
            BackendKind::S3 { config, .. } => format!("{}/", config.public_url),
        };
        let rest = url.strip_prefix(&prefix)?;
        let without_query = rest.split('?').next().unwrap_or(rest);
        let decoded = urlencoding::decode(without_query).ok()?.into_owned();
        if validate_storage_key(&decoded).is_ok() {
            Some(decoded)
        } else {
            None
        }
    }

    /// Stores `bytes` under `key` with MIME type `mime` and returns the object's public URL.
    pub async fn save_object(&self, key: &str, bytes: &[u8], mime: &str) -> AppResult<String> {
        let clean_key = validate_storage_key(key)?;
        match &self.kind {
            BackendKind::Local {
                uploads_dir,
                public_base_url,
            } => {
                let target = resolve_local_path(uploads_dir, &clean_key)?;
                if let Some(parent) = target.parent() {
                    tokio::fs::create_dir_all(parent)
                        .await
                        .map_err(|e| AppError::Internal(e.into()))?;
                }
                tokio::fs::write(&target, bytes)
                    .await
                    .map_err(|e| AppError::Internal(e.into()))?;
                Ok(format!("{public_base_url}/{clean_key}"))
            }
            BackendKind::S3 { config, client } => {
                let now = Utc::now();
                let payload_hash = sha256_hex(bytes);
                let host = config.host_header()?;
                let canonical_uri = canonical_object_uri(&config.bucket, &clean_key);

                let mut headers = BTreeMap::new();
                headers.insert("content-disposition".to_string(), "inline".to_string());
                headers.insert("content-type".to_string(), mime.to_string());
                headers.insert("host".to_string(), host);
                headers.insert("x-amz-content-sha256".to_string(), payload_hash.clone());

                let signed = sign_request_headers(
                    config,
                    "PUT",
                    &canonical_uri,
                    &BTreeMap::new(),
                    &headers,
                    &payload_hash,
                    now,
                )?;

                let url = format!("{}{}", config.endpoint, canonical_uri);
                let resp = client
                    .put(&url)
                    .header("Content-Type", mime)
                    .header("Content-Disposition", "inline")
                    .header("x-amz-content-sha256", payload_hash)
                    .header("x-amz-date", signed.amz_date)
                    .header("Authorization", signed.authorization)
                    .body(bytes.to_vec())
                    .send()
                    .await
                    .map_err(|e| {
                        AppError::Internal(anyhow::anyhow!("S3 PUT failed for '{clean_key}': {e}"))
                    })?;

                if !resp.status().is_success() {
                    let status = resp.status();
                    let body = resp.text().await.unwrap_or_default();
                    return Err(AppError::Internal(anyhow::anyhow!(
                        "S3 PUT failed for '{clean_key}' with status {status}: {body}"
                    )));
                }

                Ok(format!("{}/{clean_key}", config.public_url))
            }
        }
    }

    /// Generates an AWS SigV4 presigned PUT URL for direct client uploads.
    pub fn presign_put(
        &self,
        key: &str,
        mime: &str,
        expires_secs: u64,
        content_length: Option<u64>,
    ) -> AppResult<PresignedPut> {
        self.presign_put_at(key, mime, expires_secs, content_length, Utc::now())
    }

    /// Deterministic variant of [`Self::presign_put`] accepting an explicit timestamp.
    pub fn presign_put_at(
        &self,
        key: &str,
        mime: &str,
        expires_secs: u64,
        content_length: Option<u64>,
        now: DateTime<Utc>,
    ) -> AppResult<PresignedPut> {
        let clean_key = validate_storage_key(key)?;
        let BackendKind::S3 { config, .. } = &self.kind else {
            return Err(AppError::bad_request(
                "Direct presigned uploads require R2 or S3 storage",
            ));
        };

        let clamped_expires = expires_secs.clamp(1, MAX_PRESIGN_EXPIRY_SECS);
        let host = config.host_header()?;
        let canonical_uri = canonical_object_uri(&config.bucket, &clean_key);

        let mut signed_header_map = BTreeMap::new();
        signed_header_map.insert("content-disposition".to_string(), "inline".to_string());
        if let Some(len) = content_length {
            signed_header_map.insert("content-length".to_string(), len.to_string());
        }
        signed_header_map.insert("content-type".to_string(), mime.to_string());
        signed_header_map.insert("host".to_string(), host);

        let upload_url = presign_url_sigv4(
            config,
            "PUT",
            &canonical_uri,
            &signed_header_map,
            clamped_expires,
            now,
        )?;

        let mut client_headers = BTreeMap::new();
        client_headers.insert("Content-Type".to_string(), mime.to_string());
        client_headers.insert("Content-Disposition".to_string(), "inline".to_string());

        Ok(PresignedPut {
            upload_url,
            key: clean_key.clone(),
            public_url: format!("{}/{clean_key}", config.public_url),
            expires_in_seconds: clamped_expires,
            headers: client_headers,
        })
    }

    /// Checks whether an object exists and returns its size and MIME type.
    pub async fn head_object(&self, key: &str) -> AppResult<Option<ObjectHead>> {
        let clean_key = validate_storage_key(key)?;
        match &self.kind {
            BackendKind::Local { uploads_dir, .. } => {
                let target = resolve_local_path(uploads_dir, &clean_key)?;
                match tokio::fs::metadata(&target).await {
                    Ok(meta) if meta.is_file() => Ok(Some(ObjectHead {
                        size: meta.len(),
                        mime_type: Some(guess_mime_type(&clean_key).to_string()),
                        etag: None,
                    })),
                    Ok(_) => Ok(None),
                    Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
                    Err(err) => Err(AppError::Internal(err.into())),
                }
            }
            BackendKind::S3 { config, client } => {
                let now = Utc::now();
                let host = config.host_header()?;
                let canonical_uri = canonical_object_uri(&config.bucket, &clean_key);

                let mut headers = BTreeMap::new();
                headers.insert("host".to_string(), host);
                headers.insert(
                    "x-amz-content-sha256".to_string(),
                    EMPTY_PAYLOAD_SHA256.to_string(),
                );

                let signed = sign_request_headers(
                    config,
                    "HEAD",
                    &canonical_uri,
                    &BTreeMap::new(),
                    &headers,
                    EMPTY_PAYLOAD_SHA256,
                    now,
                )?;

                let url = format!("{}{}", config.endpoint, canonical_uri);
                let resp = client
                    .head(&url)
                    .header("x-amz-content-sha256", EMPTY_PAYLOAD_SHA256)
                    .header("x-amz-date", signed.amz_date)
                    .header("Authorization", signed.authorization)
                    .send()
                    .await
                    .map_err(|e| {
                        AppError::Internal(anyhow::anyhow!("S3 HEAD failed for '{clean_key}': {e}"))
                    })?;

                if resp.status() == reqwest::StatusCode::NOT_FOUND {
                    return Ok(None);
                }
                if !resp.status().is_success() {
                    return Err(AppError::Internal(anyhow::anyhow!(
                        "S3 HEAD failed for '{clean_key}' with status {}",
                        resp.status()
                    )));
                }

                let size = resp
                    .headers()
                    .get(reqwest::header::CONTENT_LENGTH)
                    .and_then(|v| v.to_str().ok())
                    .and_then(|s| s.parse::<u64>().ok())
                    .unwrap_or(0);
                let mime_type = resp
                    .headers()
                    .get(reqwest::header::CONTENT_TYPE)
                    .and_then(|v| v.to_str().ok())
                    .map(str::to_string);
                let etag = resp
                    .headers()
                    .get(reqwest::header::ETAG)
                    .and_then(|v| v.to_str().ok())
                    .map(|s| s.trim_matches('"').to_string());

                Ok(Some(ObjectHead {
                    size,
                    mime_type,
                    etag,
                }))
            }
        }
    }

    /// Deletes an object by key. Deleting a non-existent key succeeds idempotently.
    pub async fn delete_object(&self, key: &str) -> AppResult<()> {
        let clean_key = validate_storage_key(key)?;
        match &self.kind {
            BackendKind::Local { uploads_dir, .. } => {
                let target = resolve_local_path(uploads_dir, &clean_key)?;
                match tokio::fs::remove_file(&target).await {
                    Ok(()) => Ok(()),
                    Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
                    Err(err) => Err(AppError::Internal(err.into())),
                }
            }
            BackendKind::S3 { config, client } => {
                let now = Utc::now();
                let host = config.host_header()?;
                let canonical_uri = canonical_object_uri(&config.bucket, &clean_key);

                let mut headers = BTreeMap::new();
                headers.insert("host".to_string(), host);
                headers.insert(
                    "x-amz-content-sha256".to_string(),
                    EMPTY_PAYLOAD_SHA256.to_string(),
                );

                let signed = sign_request_headers(
                    config,
                    "DELETE",
                    &canonical_uri,
                    &BTreeMap::new(),
                    &headers,
                    EMPTY_PAYLOAD_SHA256,
                    now,
                )?;

                let url = format!("{}{}", config.endpoint, canonical_uri);
                let resp = client
                    .delete(&url)
                    .header("x-amz-content-sha256", EMPTY_PAYLOAD_SHA256)
                    .header("x-amz-date", signed.amz_date)
                    .header("Authorization", signed.authorization)
                    .send()
                    .await
                    .map_err(|e| {
                        AppError::Internal(anyhow::anyhow!(
                            "S3 DELETE failed for '{clean_key}': {e}"
                        ))
                    })?;

                if resp.status().is_success() || resp.status() == reqwest::StatusCode::NOT_FOUND {
                    Ok(())
                } else {
                    let status = resp.status();
                    let body = resp.text().await.unwrap_or_default();
                    Err(AppError::Internal(anyhow::anyhow!(
                        "S3 DELETE failed for '{clean_key}' with status {status}: {body}"
                    )))
                }
            }
        }
    }

    /// Lists stored objects, optionally filtered by key prefix.
    pub async fn list_keys(&self, prefix: Option<&str>) -> AppResult<Vec<StoredObjectInfo>> {
        let normalized_prefix = prefix
            .map(|p| p.trim_start_matches('/').to_string())
            .filter(|p| !p.is_empty());

        match &self.kind {
            BackendKind::Local { uploads_dir, .. } => {
                list_local_objects(uploads_dir, normalized_prefix.as_deref()).await
            }
            BackendKind::S3 { config, client } => {
                list_s3_objects(config, client, normalized_prefix.as_deref()).await
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Public URL normalization & key validation
// ---------------------------------------------------------------------------

/// Normalizes a public base URL: trims whitespace, removes trailing slashes,
/// and prepends `https://` when no `http://` or `https://` scheme is present.
pub fn normalize_public_url(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches('/');
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("https://") || lower.starts_with("http://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    }
}

fn validate_storage_key(key: &str) -> AppResult<String> {
    let trimmed = key.trim().trim_start_matches('/');
    if trimmed.is_empty()
        || trimmed.contains('\0')
        || trimmed.contains('\\')
        || trimmed
            .split('/')
            .any(|seg| seg.is_empty() || seg == "." || seg == "..")
    {
        return Err(AppError::bad_request("Invalid storage key"));
    }
    Ok(trimmed.to_string())
}

fn resolve_local_path(root: &Path, clean_key: &str) -> AppResult<PathBuf> {
    let mut path = root.to_path_buf();
    for part in clean_key.split('/') {
        let comp = Path::new(part);
        if comp.components().count() != 1
            || !matches!(comp.components().next(), Some(Component::Normal(_)))
        {
            return Err(AppError::bad_request("Invalid storage key path"));
        }
        path.push(part);
    }
    Ok(path)
}

fn guess_mime_type(key: &str) -> &'static str {
    match key
        .rsplit('.')
        .next()
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("png") => "image/png",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("mp4") => "video/mp4",
        Some("webm") => "video/webm",
        Some("mov") => "video/quicktime",
        Some("m4a") => "audio/mp4",
        Some("mp3") => "audio/mpeg",
        Some("wav") => "audio/wav",
        Some("pdf") => "application/pdf",
        _ => "application/octet-stream",
    }
}

async fn list_local_objects(root: &Path, prefix: Option<&str>) -> AppResult<Vec<StoredObjectInfo>> {
    if !tokio::fs::try_exists(root).await.unwrap_or(false) {
        return Ok(Vec::new());
    }

    let mut results = Vec::new();
    let mut stack = vec![(root.to_path_buf(), String::new())];

    while let Some((dir, rel_prefix)) = stack.pop() {
        let mut entries = match tokio::fs::read_dir(&dir).await {
            Ok(rd) => rd,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
            Err(err) => return Err(AppError::Internal(err.into())),
        };

        while let Some(entry) = entries
            .next_entry()
            .await
            .map_err(|e| AppError::Internal(e.into()))?
        {
            let name = entry.file_name().to_string_lossy().into_owned();
            let key = if rel_prefix.is_empty() {
                name
            } else {
                format!("{rel_prefix}/{name}")
            };
            let file_type = entry
                .file_type()
                .await
                .map_err(|e| AppError::Internal(e.into()))?;
            if file_type.is_dir() {
                stack.push((entry.path(), key));
            } else if file_type.is_file() {
                if let Some(pref) = prefix {
                    if !key.starts_with(pref) {
                        continue;
                    }
                }
                let meta = entry
                    .metadata()
                    .await
                    .map_err(|e| AppError::Internal(e.into()))?;
                let last_modified = meta.modified().ok().map(DateTime::<Utc>::from);
                results.push(StoredObjectInfo {
                    key,
                    size: meta.len(),
                    last_modified,
                });
            }
        }
    }

    results.sort_by(|a, b| a.key.cmp(&b.key));
    Ok(results)
}

async fn list_s3_objects(
    config: &S3Config,
    client: &Client,
    prefix: Option<&str>,
) -> AppResult<Vec<StoredObjectInfo>> {
    let host = config.host_header()?;
    let canonical_uri = format!("/{}", aws_uri_encode(&config.bucket));
    let mut objects = Vec::new();
    let mut continuation_token: Option<String> = None;

    for _ in 0..MAX_LIST_PAGES {
        let now = Utc::now();
        let mut query = BTreeMap::new();
        query.insert("list-type".to_string(), "2".to_string());
        if let Some(pref) = prefix {
            query.insert("prefix".to_string(), pref.to_string());
        }
        if let Some(ref token) = continuation_token {
            query.insert("continuation-token".to_string(), token.clone());
        }

        let mut headers = BTreeMap::new();
        headers.insert("host".to_string(), host.clone());
        headers.insert(
            "x-amz-content-sha256".to_string(),
            EMPTY_PAYLOAD_SHA256.to_string(),
        );

        let signed = sign_request_headers(
            config,
            "GET",
            &canonical_uri,
            &query,
            &headers,
            EMPTY_PAYLOAD_SHA256,
            now,
        )?;

        let canonical_qs = canonical_query_string(&query);
        let url = format!("{}{}?{}", config.endpoint, canonical_uri, canonical_qs);

        let resp = client
            .get(&url)
            .header("x-amz-content-sha256", EMPTY_PAYLOAD_SHA256)
            .header("x-amz-date", signed.amz_date)
            .header("Authorization", signed.authorization)
            .send()
            .await
            .map_err(|e| AppError::Internal(anyhow::anyhow!("S3 ListObjectsV2 failed: {e}")))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(AppError::Internal(anyhow::anyhow!(
                "S3 ListObjectsV2 failed with status {status}: {body}"
            )));
        }

        let xml = resp.text().await.map_err(|e| {
            AppError::Internal(anyhow::anyhow!("Failed to read S3 list response: {e}"))
        })?;

        let page = parse_list_objects_v2_xml(&xml);
        objects.extend(page.objects);

        if page.is_truncated {
            match page.next_continuation_token {
                Some(next) if continuation_token.as_deref() != Some(next.as_str()) => {
                    continuation_token = Some(next);
                }
                _ => break,
            }
        } else {
            break;
        }
    }

    Ok(objects)
}

// ---------------------------------------------------------------------------
// AWS Signature Version 4 (pure Rust)
// ---------------------------------------------------------------------------

struct SignedHeaders {
    amz_date: String,
    authorization: String,
}

/// Encodes a single URI component per AWS SigV4 / RFC 3986 unreserved set.
pub fn aws_uri_encode(input: &str) -> String {
    urlencoding::encode(input).into_owned()
}

fn canonical_object_uri(bucket: &str, key: &str) -> String {
    let encoded_bucket = aws_uri_encode(bucket);
    let encoded_key = key
        .split('/')
        .map(aws_uri_encode)
        .collect::<Vec<_>>()
        .join("/");
    format!("/{encoded_bucket}/{encoded_key}")
}

fn canonical_query_string(params: &BTreeMap<String, String>) -> String {
    let mut encoded: Vec<(String, String)> = params
        .iter()
        .map(|(k, v)| (aws_uri_encode(k), aws_uri_encode(v)))
        .collect();
    encoded.sort();
    encoded
        .into_iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("&")
}

fn extract_host_header(endpoint: &str) -> AppResult<String> {
    let trimmed = endpoint.trim();
    let (default_port, rest) = if let Some(r) = trimmed.strip_prefix("https://") {
        (Some("443"), r)
    } else if let Some(r) = trimmed.strip_prefix("http://") {
        (Some("80"), r)
    } else {
        (None, trimmed)
    };

    let authority = rest.split('/').next().unwrap_or_default().trim();
    if authority.is_empty() {
        return Err(AppError::Internal(anyhow::anyhow!(
            "Invalid S3 endpoint URL: '{endpoint}'"
        )));
    }

    if let Some(def_port) = default_port {
        if let Some((host, port)) = authority.rsplit_once(':') {
            if port == def_port && !host.is_empty() {
                return Ok(host.to_ascii_lowercase());
            }
        }
    }

    Ok(authority.to_ascii_lowercase())
}

fn sha256_hex(data: &[u8]) -> String {
    let digest = Sha256::digest(data);
    hex::encode(digest)
}

fn hmac_sha256(key: &[u8], data: &[u8]) -> AppResult<[u8; 32]> {
    let mut mac = HmacSha256::new_from_slice(key)
        .map_err(|err| AppError::Internal(anyhow::anyhow!("HMAC init failed: {err}")))?;
    mac.update(data);
    Ok(mac.finalize().into_bytes().into())
}

/// Derives the AWS SigV4 signing key (`kSigning`).
pub fn derive_sigv4_signing_key(
    secret_access_key: &str,
    date_stamp: &str,
    region: &str,
    service: &str,
) -> AppResult<[u8; 32]> {
    let secret = format!("AWS4{secret_access_key}");
    let k_date = hmac_sha256(secret.as_bytes(), date_stamp.as_bytes())?;
    let k_region = hmac_sha256(&k_date, region.as_bytes())?;
    let k_service = hmac_sha256(&k_region, service.as_bytes())?;
    hmac_sha256(&k_service, b"aws4_request")
}

fn sign_request_headers(
    config: &S3Config,
    method: &str,
    canonical_uri: &str,
    query: &BTreeMap<String, String>,
    extra_headers: &BTreeMap<String, String>,
    payload_hash: &str,
    now: DateTime<Utc>,
) -> AppResult<SignedHeaders> {
    let amz_date = now.format("%Y%m%dT%H%M%SZ").to_string();
    let date_stamp = now.format("%Y%m%d").to_string();
    let credential_scope = format!("{date_stamp}/{}/s3/aws4_request", config.region);

    let mut headers = BTreeMap::new();
    for (k, v) in extra_headers {
        headers.insert(k.to_ascii_lowercase(), v.trim().to_string());
    }
    headers.insert("x-amz-date".to_string(), amz_date.clone());

    let canonical_headers = headers
        .iter()
        .map(|(k, v)| format!("{k}:{v}\n"))
        .collect::<String>();
    let signed_headers = headers.keys().cloned().collect::<Vec<_>>().join(";");
    let canonical_qs = canonical_query_string(query);

    let canonical_request = format!(
        "{method}\n{canonical_uri}\n{canonical_qs}\n{canonical_headers}\n{signed_headers}\n{payload_hash}"
    );
    let string_to_sign = format!(
        "AWS4-HMAC-SHA256\n{amz_date}\n{credential_scope}\n{}",
        sha256_hex(canonical_request.as_bytes())
    );

    let signing_key =
        derive_sigv4_signing_key(&config.secret_access_key, &date_stamp, &config.region, "s3")?;
    let signature = hex::encode(hmac_sha256(&signing_key, string_to_sign.as_bytes())?);

    let authorization = format!(
        "AWS4-HMAC-SHA256 Credential={}/{credential_scope}, SignedHeaders={signed_headers}, Signature={signature}",
        config.access_key_id
    );

    Ok(SignedHeaders {
        amz_date,
        authorization,
    })
}

fn presign_url_sigv4(
    config: &S3Config,
    method: &str,
    canonical_uri: &str,
    signed_headers_map: &BTreeMap<String, String>,
    expires_secs: u64,
    now: DateTime<Utc>,
) -> AppResult<String> {
    let amz_date = now.format("%Y%m%dT%H%M%SZ").to_string();
    let date_stamp = now.format("%Y%m%d").to_string();
    let credential_scope = format!("{date_stamp}/{}/s3/aws4_request", config.region);
    let credential = format!("{}/{credential_scope}", config.access_key_id);

    let mut headers = BTreeMap::new();
    for (k, v) in signed_headers_map {
        headers.insert(k.to_ascii_lowercase(), v.trim().to_string());
    }

    let canonical_headers = headers
        .iter()
        .map(|(k, v)| format!("{k}:{v}\n"))
        .collect::<String>();
    let signed_headers = headers.keys().cloned().collect::<Vec<_>>().join(";");

    let mut query = BTreeMap::new();
    query.insert(
        "X-Amz-Algorithm".to_string(),
        "AWS4-HMAC-SHA256".to_string(),
    );
    query.insert("X-Amz-Credential".to_string(), credential);
    query.insert("X-Amz-Date".to_string(), amz_date.clone());
    query.insert("X-Amz-Expires".to_string(), expires_secs.to_string());
    query.insert("X-Amz-SignedHeaders".to_string(), signed_headers.clone());

    let canonical_qs = canonical_query_string(&query);
    let canonical_request = format!(
        "{method}\n{canonical_uri}\n{canonical_qs}\n{canonical_headers}\n{signed_headers}\n{UNSIGNED_PAYLOAD}"
    );
    let string_to_sign = format!(
        "AWS4-HMAC-SHA256\n{amz_date}\n{credential_scope}\n{}",
        sha256_hex(canonical_request.as_bytes())
    );

    let signing_key =
        derive_sigv4_signing_key(&config.secret_access_key, &date_stamp, &config.region, "s3")?;
    let signature = hex::encode(hmac_sha256(&signing_key, string_to_sign.as_bytes())?);

    Ok(format!(
        "{}{}?{}&X-Amz-Signature={}",
        config.endpoint, canonical_uri, canonical_qs, signature
    ))
}

// ---------------------------------------------------------------------------
// Minimal S3 ListObjectsV2 XML parser
// ---------------------------------------------------------------------------

struct ListObjectsV2Page {
    objects: Vec<StoredObjectInfo>,
    is_truncated: bool,
    next_continuation_token: Option<String>,
}

fn unescape_xml(raw: &str) -> String {
    raw.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
}

fn extract_xml_tag<'a>(xml: &'a str, tag: &str) -> Option<&'a str> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let start = xml.find(&open)? + open.len();
    let end = xml[start..].find(&close)? + start;
    Some(&xml[start..end])
}

fn parse_list_objects_v2_xml(xml: &str) -> ListObjectsV2Page {
    let mut objects = Vec::new();
    let mut cursor = 0;

    while let Some(rel_start) = xml[cursor..].find("<Contents>") {
        let block_start = cursor + rel_start + "<Contents>".len();
        let Some(rel_end) = xml[block_start..].find("</Contents>") else {
            break;
        };
        let block = &xml[block_start..block_start + rel_end];
        cursor = block_start + rel_end + "</Contents>".len();

        if let Some(raw_key) = extract_xml_tag(block, "Key") {
            let key = unescape_xml(raw_key);
            let size = extract_xml_tag(block, "Size")
                .and_then(|s| s.trim().parse::<u64>().ok())
                .unwrap_or(0);
            let last_modified = extract_xml_tag(block, "LastModified")
                .and_then(|s| DateTime::parse_from_rfc3339(s.trim()).ok())
                .map(|dt| dt.with_timezone(&Utc));

            objects.push(StoredObjectInfo {
                key,
                size,
                last_modified,
            });
        }
    }

    let is_truncated = extract_xml_tag(xml, "IsTruncated")
        .map(|v| v.trim().eq_ignore_ascii_case("true"))
        .unwrap_or(false);
    let next_continuation_token =
        extract_xml_tag(xml, "NextContinuationToken").map(|v| unescape_xml(v.trim()));

    ListObjectsV2Page {
        objects,
        is_truncated,
        next_continuation_token,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;
    use std::collections::HashMap;

    fn lookup_from<'a>(pairs: &'a [(&'a str, &'a str)]) -> impl Fn(&str) -> Option<String> + 'a {
        let map: HashMap<&str, &str> = pairs.iter().copied().collect();
        move |k: &str| map.get(k).map(|v| (*v).to_string())
    }

    #[test]
    fn normalizes_r2_public_url() {
        assert_eq!(
            normalize_public_url("media.example.com/"),
            "https://media.example.com"
        );
        assert_eq!(
            normalize_public_url("  https://cdn.example.com///  "),
            "https://cdn.example.com"
        );
        assert_eq!(
            normalize_public_url("http://localhost:9000/bucket/"),
            "http://localhost:9000/bucket"
        );
    }

    #[test]
    fn backend_selection_from_env_precedence() {
        let r2 = MediaStorageBackend::from_lookup(lookup_from(&[
            ("R2_ACCOUNT_ID", "acct123"),
            ("R2_ACCESS_KEY_ID", "ak_r2"),
            ("R2_SECRET_ACCESS_KEY", "sk_r2"),
            ("R2_BUCKET_NAME", "soocify-media"),
            ("R2_PUBLIC_URL", "media.soocify.com/"),
        ]));
        assert_eq!(r2.provider_name(), "r2");
        assert!(r2.is_direct_upload_enabled());
        assert_eq!(
            r2.public_url_for("images/test.png"),
            "https://media.soocify.com/images/test.png"
        );
        assert_eq!(
            r2.key_from_url("https://media.soocify.com/images/test.png?v=1"),
            Some("images/test.png".to_string())
        );

        let s3 = MediaStorageBackend::from_lookup(lookup_from(&[
            ("S3_ENDPOINT", "https://s3.us-west-2.amazonaws.com"),
            ("S3_REGION", "us-west-2"),
            ("S3_ACCESS_KEY_ID", "ak_s3"),
            ("S3_SECRET_ACCESS_KEY", "sk_s3"),
            ("S3_BUCKET", "my-bucket"),
        ]));
        assert_eq!(s3.provider_name(), "s3");
        assert!(s3.is_direct_upload_enabled());

        let local = MediaStorageBackend::from_lookup(lookup_from(&[
            ("LOCAL_UPLOADS_DIR", "/tmp/soocify-uploads"),
            ("API_URL", "http://localhost:3001"),
        ]));
        assert_eq!(local.provider_name(), "local");
        assert!(!local.is_direct_upload_enabled());
        assert!(local
            .presign_put("images/a.png", "image/png", 300, Some(1024))
            .is_err());
    }

    #[test]
    fn sigv4_signing_key_matches_aws_official_test_vector() {
        // Official AWS SigV4 documentation test vector (s3, us-east-1, 20130524)
        let key = derive_sigv4_signing_key(
            "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
            "20130524",
            "us-east-1",
            "s3",
        )
        .expect("derive key");
        // Verify against AWS official SigV4 GET Object example signature
        let amz_date = "20130524T000000Z";
        let canonical_request = concat!(
            "GET\n",
            "/test.txt\n",
            "\n",
            "host:examplebucket.s3.amazonaws.com\n",
            "range:bytes=0-9\n",
            "x-amz-content-sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855\n",
            "x-amz-date:20130524T000000Z\n",
            "\n",
            "host;range;x-amz-content-sha256;x-amz-date\n",
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        let string_to_sign = format!(
            "AWS4-HMAC-SHA256\n{amz_date}\n20130524/us-east-1/s3/aws4_request\n{}",
            sha256_hex(canonical_request.as_bytes())
        );
        let sig = hex::encode(hmac_sha256(&key, string_to_sign.as_bytes()).expect("sign"));
        assert_eq!(
            sig,
            "f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41"
        );
    }

    #[test]
    fn presign_put_produces_valid_sigv4_query_parameters() {
        let cfg = S3Config::r2(
            "abc123account",
            "AKIAEXAMPLE",
            "SECRETEXAMPLEKEY",
            "soocify-bucket",
            "cdn.soocify.com/",
        );
        let backend = MediaStorageBackend::s3(cfg);
        let ts = Utc
            .with_ymd_and_hms(2026, 12, 28, 15, 0, 0)
            .single()
            .expect("valid timestamp");

        let presigned = backend
            .presign_put_at("videos/my clip.mp4", "video/mp4", 900, Some(12_345_678), ts)
            .expect("presign");

        assert_eq!(presigned.key, "videos/my clip.mp4");
        assert_eq!(
            presigned.public_url,
            "https://cdn.soocify.com/videos/my clip.mp4"
        );
        assert_eq!(presigned.expires_in_seconds, 900);
        assert_eq!(
            presigned.headers.get("Content-Type").map(String::as_str),
            Some("video/mp4")
        );
        assert_eq!(
            presigned
                .headers
                .get("Content-Disposition")
                .map(String::as_str),
            Some("inline")
        );

        let url = &presigned.upload_url;
        assert!(url.starts_with(
            "https://abc123account.r2.cloudflarestorage.com/soocify-bucket/videos/my%20clip.mp4?"
        ));
        assert!(url.contains("X-Amz-Algorithm=AWS4-HMAC-SHA256"));
        assert!(url.contains("X-Amz-Credential=AKIAEXAMPLE%2F20261228%2Fauto%2Fs3%2Faws4_request"));
        assert!(url.contains("X-Amz-Date=20261228T150000Z"));
        assert!(url.contains("X-Amz-Expires=900"));
        assert!(url.contains(
            "X-Amz-SignedHeaders=content-disposition%3Bcontent-length%3Bcontent-type%3Bhost"
        ));

        let sig = url
            .split("X-Amz-Signature=")
            .nth(1)
            .expect("signature param");
        assert_eq!(sig.len(), 64);
        assert!(sig.bytes().all(|b| b.is_ascii_hexdigit()));
    }

    #[test]
    fn parses_list_objects_v2_xml() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
        <ListBucketResult>
          <IsTruncated>true</IsTruncated>
          <NextContinuationToken>tok&amp;2</NextContinuationToken>
          <Contents>
            <Key>images/a &amp; b.png</Key>
            <LastModified>2026-12-28T10:15:30.000Z</LastModified>
            <Size>4096</Size>
          </Contents>
        </ListBucketResult>"#;

        let page = parse_list_objects_v2_xml(xml);
        assert!(page.is_truncated);
        assert_eq!(page.next_continuation_token.as_deref(), Some("tok&2"));
        assert_eq!(page.objects.len(), 1);
        assert_eq!(page.objects[0].key, "images/a & b.png");
        assert_eq!(page.objects[0].size, 4096);
        assert!(page.objects[0].last_modified.is_some());
    }

    #[test]
    fn rejects_path_traversal_keys() {
        assert!(validate_storage_key("../etc/passwd").is_err());
        assert!(validate_storage_key("images/../../secret").is_err());
        assert!(validate_storage_key("images\\file.png").is_err());
        assert!(validate_storage_key("").is_err());
        assert_eq!(
            validate_storage_key("/images/ok.png").expect("valid"),
            "images/ok.png"
        );
    }
}
