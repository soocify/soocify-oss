use std::{
    future::Future,
    sync::{Arc, OnceLock},
};

use chrono::{DateTime, Duration, Utc};
use dashmap::DashMap;
use sqlx::PgPool;
use tokio::sync::Mutex;
use uuid::Uuid;

use super::types::{AccountCredentials, TokenRefreshOutcome};
use crate::{
    crypto::{decrypt_token, encrypt_token},
    error::{AppError, AppResult},
};

static ACCOUNT_REFRESH_LOCKS: OnceLock<DashMap<Uuid, Arc<Mutex<()>>>> = OnceLock::new();

/// Returns the per-account async mutex used to deduplicate concurrent OAuth token refreshes
/// (preventing single-use rotating refresh tokens from being replayed concurrently).
pub fn account_refresh_lock(account_id: Uuid) -> Arc<Mutex<()>> {
    let locks = ACCOUNT_REFRESH_LOCKS.get_or_init(DashMap::new);
    let entry = locks
        .entry(account_id)
        .or_insert_with(|| Arc::new(Mutex::new(())));
    Arc::clone(entry.value())
}

/// Executes an async operation while holding the per-account refresh deduplication lock.
pub async fn with_account_refresh_lock<F, Fut, T>(account_id: Uuid, work: F) -> T
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = T>,
{
    let lock = account_refresh_lock(account_id);
    let _guard = lock.lock().await;
    work().await
}

/// Returns `true` if `expires_at` is set and falls within `window_secs` seconds of now
/// (or is already in the past). Returns `false` when `expires_at` is `None`.
pub fn is_token_expiring_soon(expires_at: Option<DateTime<Utc>>, window_secs: i64) -> bool {
    let Some(ts) = expires_at else {
        return false;
    };
    ts <= Utc::now() + Duration::seconds(window_secs)
}

/// Encrypts and persists newly refreshed OAuth tokens, expiry, and optional metadata patch,
/// clearing any `needs_reconnect` flag on the account.
pub async fn persist_refreshed_token(
    db: &PgPool,
    account_id: Uuid,
    outcome: &TokenRefreshOutcome,
) -> AppResult<()> {
    let encrypted_access = encrypt_token(&outcome.access_token);
    let encrypted_refresh = outcome.refresh_token.as_deref().map(encrypt_token);

    sqlx::query(
        r#"
        UPDATE social_accounts
           SET access_token = $2,
               refresh_token = COALESCE($3, refresh_token),
               token_expires_at = COALESCE($4, token_expires_at),
               metadata = CASE
                   WHEN $5::jsonb IS NOT NULL THEN COALESCE(metadata, '{}'::jsonb) || $5::jsonb
                   ELSE metadata
               END,
               needs_reconnect = false,
               reconnect_reason = NULL,
               reconnect_since = NULL,
               updated_at = NOW()
         WHERE id = $1
        "#,
    )
    .bind(account_id)
    .bind(encrypted_access)
    .bind(encrypted_refresh)
    .bind(outcome.expires_at)
    .bind(&outcome.metadata_patch)
    .execute(db)
    .await?;

    Ok(())
}

/// Flags a social account as requiring user reconnection with an explanatory reason.
pub async fn mark_needs_reconnect(db: &PgPool, account_id: Uuid, reason: &str) -> AppResult<()> {
    sqlx::query(
        r#"
        UPDATE social_accounts
           SET needs_reconnect = true,
               reconnect_reason = $2,
               reconnect_since = COALESCE(reconnect_since, NOW()),
               updated_at = NOW()
         WHERE id = $1
        "#,
    )
    .bind(account_id)
    .bind(reason)
    .execute(db)
    .await?;

    Ok(())
}

/// Loads a social account's credentials from PostgreSQL and decrypts stored tokens.
pub async fn load_account_credentials(
    db: &PgPool,
    account_id: Uuid,
) -> AppResult<AccountCredentials> {
    let mut row: AccountCredentials = sqlx::query_as(
        r#"
        SELECT id, organization_id, platform::text AS platform, account_id, account_name,
               access_token, refresh_token, token_expires_at, metadata, is_active, needs_reconnect
          FROM social_accounts
         WHERE id = $1
         LIMIT 1
        "#,
    )
    .bind(account_id)
    .fetch_optional(db)
    .await?
    .ok_or_else(|| AppError::not_found("Social account not found"))?;

    row.access_token = row.access_token.as_deref().map(decrypt_token);
    row.refresh_token = row.refresh_token.as_deref().map(decrypt_token);

    Ok(row)
}

/// Finds all active accounts (not already flagged `needs_reconnect`) whose OAuth tokens
/// expire within `within_minutes` minutes, with decrypted tokens.
pub async fn find_expiring_accounts(
    db: &PgPool,
    within_minutes: i64,
) -> AppResult<Vec<AccountCredentials>> {
    let cutoff = Utc::now() + Duration::minutes(within_minutes.max(0));

    let mut rows: Vec<AccountCredentials> = sqlx::query_as(
        r#"
        SELECT id, organization_id, platform::text AS platform, account_id, account_name,
               access_token, refresh_token, token_expires_at, metadata, is_active, needs_reconnect
          FROM social_accounts
         WHERE is_active = true
           AND needs_reconnect = false
           AND token_expires_at IS NOT NULL
           AND token_expires_at <= $1
         ORDER BY token_expires_at ASC
        "#,
    )
    .bind(cutoff)
    .fetch_all(db)
    .await?;

    for row in &mut rows {
        row.access_token = row.access_token.as_deref().map(decrypt_token);
        row.refresh_token = row.refresh_token.as_deref().map(decrypt_token);
    }

    Ok(rows)
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use chrono::{Duration, Utc};
    use uuid::Uuid;

    use super::{account_refresh_lock, is_token_expiring_soon};

    #[test]
    fn is_token_expiring_soon_handles_none_past_within_and_future() {
        assert!(!is_token_expiring_soon(None, 300));

        let past = Utc::now() - Duration::seconds(60);
        assert!(is_token_expiring_soon(Some(past), 0));
        assert!(is_token_expiring_soon(Some(past), 300));

        let soon = Utc::now() + Duration::seconds(120);
        assert!(is_token_expiring_soon(Some(soon), 300));
        assert!(!is_token_expiring_soon(Some(soon), 30));

        let far_future = Utc::now() + Duration::hours(24);
        assert!(!is_token_expiring_soon(Some(far_future), 1800));
    }

    #[test]
    fn account_refresh_lock_reuses_same_mutex_per_account() {
        let a = Uuid::new_v4();
        let b = Uuid::new_v4();
        let lock_a1 = account_refresh_lock(a);
        let lock_a2 = account_refresh_lock(a);
        let lock_b = account_refresh_lock(b);

        assert!(Arc::ptr_eq(&lock_a1, &lock_a2));
        assert!(!Arc::ptr_eq(&lock_a1, &lock_b));
    }
}
