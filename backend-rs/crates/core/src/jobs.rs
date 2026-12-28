//! Background job ownership switches and PostgreSQL advisory-lock helpers.
//!
//! During a gradual migration from NestJS to Rust, background jobs must have
//! exactly one active owner so scheduled posts, sync runs, and cleanup sweeps
//! never execute twice.
//!
//! Ownership resolution order for a job named `job_name`:
//! 1. `JOB_OWNER_<UPPER_SNAKE>` (e.g. `JOB_OWNER_POSTS_SCHEDULER=rust|node`)
//! 2. `JOB_OWNER_DEFAULT` (`rust|node`)
//! 3. `JobOwner::Rust` (default for standalone Rust deployments)

use std::future::Future;

use sha2::{Digest, Sha256};
use sqlx::PgPool;

/// Which backend runtime owns execution of a background job.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum JobOwner {
    Rust,
    Node,
}

/// Normalizes a job name (e.g. `"posts-scheduler"` or `"posts.scheduler"`) into
/// canonical `UPPER_SNAKE_CASE` (e.g. `"POSTS_SCHEDULER"`).
pub fn canonical_job_name(job_name: &str) -> String {
    let mut out = String::with_capacity(job_name.len());
    let mut prev_underscore = true;

    for ch in job_name.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_uppercase());
            prev_underscore = false;
        } else if !prev_underscore {
            out.push('_');
            prev_underscore = true;
        }
    }

    if out.ends_with('_') {
        out.pop();
    }

    out
}

/// Returns the environment variable name controlling ownership of `job_name`
/// (for example `"posts-scheduler"` -> `"JOB_OWNER_POSTS_SCHEDULER"`).
pub fn job_owner_env_var(job_name: &str) -> String {
    format!("JOB_OWNER_{}", canonical_job_name(job_name))
}

fn parse_job_owner(raw: &str) -> Option<JobOwner> {
    let normalized = raw.trim();
    if normalized.eq_ignore_ascii_case("rust") {
        Some(JobOwner::Rust)
    } else if normalized.eq_ignore_ascii_case("node") {
        Some(JobOwner::Node)
    } else {
        None
    }
}

fn resolve_job_owner_with<F>(job_name: &str, mut lookup: F) -> JobOwner
where
    F: FnMut(&str) -> Option<String>,
{
    let specific_key = job_owner_env_var(job_name);
    if let Some(raw) = lookup(&specific_key) {
        if let Some(owner) = parse_job_owner(&raw) {
            return owner;
        }
        if !raw.trim().is_empty() {
            tracing::warn!(
                env_var = %specific_key,
                value = %raw,
                "Ignoring unrecognized job owner value; expected 'rust' or 'node'"
            );
        }
    }

    if let Some(raw) = lookup("JOB_OWNER_DEFAULT") {
        if let Some(owner) = parse_job_owner(&raw) {
            return owner;
        }
        if !raw.trim().is_empty() {
            tracing::warn!(
                env_var = "JOB_OWNER_DEFAULT",
                value = %raw,
                "Ignoring unrecognized JOB_OWNER_DEFAULT value; expected 'rust' or 'node'"
            );
        }
    }

    JobOwner::Rust
}

/// Resolves the active owner for `job_name` from environment variables.
///
/// Checks `JOB_OWNER_<UPPER_SNAKE>` first, then `JOB_OWNER_DEFAULT`, and
/// defaults to [`JobOwner::Rust`] when neither is set.
pub fn job_owner(job_name: &str) -> JobOwner {
    resolve_job_owner_with(job_name, |key| std::env::var(key).ok())
}

/// Returns `true` when the Rust backend owns `job_name`.
pub fn is_rust_job_owner(job_name: &str) -> bool {
    matches!(job_owner(job_name), JobOwner::Rust)
}

/// Deterministic 64-bit key for PostgreSQL session advisory locks.
///
/// Uses SHA-256 over a namespaced canonical job identifier so the lock key is
/// stable across Rust versions, platforms, and punctuation variants
/// (`"posts-scheduler"` and `"posts_scheduler"` produce the same key).
pub fn job_lock_key(job_name: &str) -> i64 {
    let mut hasher = Sha256::new();
    hasher.update(b"soocify:job:");
    hasher.update(canonical_job_name(job_name).as_bytes());
    let digest = hasher.finalize();
    let bytes: [u8; 8] = [
        digest[0], digest[1], digest[2], digest[3], digest[4], digest[5], digest[6], digest[7],
    ];
    i64::from_be_bytes(bytes)
}

/// Attempts to acquire a PostgreSQL session advisory lock for `job_name` on a
/// dedicated pooled connection, runs `f` if acquired, and guarantees the lock
/// is released on that same connection before returning.
///
/// Returns `Ok(None)` without running `f` if another instance already holds the
/// lock, or `Ok(Some(value))` when `f` completes successfully.
pub async fn try_run_with_advisory_lock<F, Fut, T>(
    pool: &PgPool,
    job_name: &str,
    f: F,
) -> anyhow::Result<Option<T>>
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = anyhow::Result<T>>,
{
    let key = job_lock_key(job_name);
    let mut conn = pool.acquire().await?;

    let acquired: bool = sqlx::query_scalar("SELECT pg_try_advisory_lock($1)")
        .bind(key)
        .fetch_one(&mut *conn)
        .await?;

    if !acquired {
        tracing::debug!(
            job = job_name,
            lock_key = key,
            "Job advisory lock held elsewhere; skipping"
        );
        return Ok(None);
    }

    let outcome = f().await;

    let unlock_res: Result<bool, sqlx::Error> = sqlx::query_scalar("SELECT pg_advisory_unlock($1)")
        .bind(key)
        .fetch_one(&mut *conn)
        .await;

    match unlock_res {
        Ok(true) => {}
        Ok(false) => {
            tracing::warn!(
                job = job_name,
                lock_key = key,
                "pg_advisory_unlock returned false for job lock"
            );
        }
        Err(err) => {
            tracing::warn!(
                job = job_name,
                lock_key = key,
                error = %err,
                "Failed to release PostgreSQL advisory lock"
            );
        }
    }

    outcome.map(Some)
}

/// Convenience wrapper combining [`is_rust_job_owner`] with
/// [`try_run_with_advisory_lock`].
pub async fn run_if_owned<F, Fut, T>(
    pool: &PgPool,
    job_name: &str,
    f: F,
) -> anyhow::Result<Option<T>>
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = anyhow::Result<T>>,
{
    if !is_rust_job_owner(job_name) {
        tracing::debug!(
            job = job_name,
            "Job owned by Node runtime; skipping in Rust"
        );
        return Ok(None);
    }
    try_run_with_advisory_lock(pool, job_name, f).await
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::Mutex;

    use super::*;

    static ENV_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn canonicalizes_job_names_and_env_vars() {
        assert_eq!(canonical_job_name("posts-scheduler"), "POSTS_SCHEDULER");
        assert_eq!(canonical_job_name("posts_scheduler"), "POSTS_SCHEDULER");
        assert_eq!(canonical_job_name("  inbox.sync / all  "), "INBOX_SYNC_ALL");
        assert_eq!(
            job_owner_env_var("posts-scheduler"),
            "JOB_OWNER_POSTS_SCHEDULER"
        );
    }

    #[test]
    fn resolves_owner_with_specific_default_and_fallback() {
        let empty: HashMap<&str, &str> = HashMap::new();
        assert_eq!(
            resolve_job_owner_with("posts-scheduler", |k| empty
                .get(k)
                .map(|v| (*v).to_string())),
            JobOwner::Rust
        );

        let default_node = HashMap::from([("JOB_OWNER_DEFAULT", "node")]);
        assert_eq!(
            resolve_job_owner_with("posts-scheduler", |k| {
                default_node.get(k).map(|v| (*v).to_string())
            }),
            JobOwner::Node
        );

        let specific_override = HashMap::from([
            ("JOB_OWNER_DEFAULT", "node"),
            ("JOB_OWNER_POSTS_SCHEDULER", "  RUST "),
        ]);
        assert_eq!(
            resolve_job_owner_with("posts-scheduler", |k| {
                specific_override.get(k).map(|v| (*v).to_string())
            }),
            JobOwner::Rust
        );

        let invalid_falls_back_to_default = HashMap::from([
            ("JOB_OWNER_DEFAULT", "node"),
            ("JOB_OWNER_POSTS_SCHEDULER", "invalid"),
        ]);
        assert_eq!(
            resolve_job_owner_with("posts-scheduler", |k| {
                invalid_falls_back_to_default
                    .get(k)
                    .map(|v| (*v).to_string())
            }),
            JobOwner::Node
        );
    }

    #[test]
    fn reads_process_environment_variables() {
        let _guard = ENV_LOCK.lock().expect("env lock poisoned");
        let job = "wave1_unit_test_job";
        let key = job_owner_env_var(job);

        let prev_specific = std::env::var(&key).ok();
        let prev_default = std::env::var("JOB_OWNER_DEFAULT").ok();

        std::env::remove_var(&key);
        std::env::remove_var("JOB_OWNER_DEFAULT");
        assert_eq!(job_owner(job), JobOwner::Rust);
        assert!(is_rust_job_owner(job));

        std::env::set_var(&key, "node");
        assert_eq!(job_owner(job), JobOwner::Node);
        assert!(!is_rust_job_owner(job));

        std::env::set_var(&key, "rust");
        assert_eq!(job_owner(job), JobOwner::Rust);
        assert!(is_rust_job_owner(job));

        match prev_specific {
            Some(v) => std::env::set_var(&key, v),
            None => std::env::remove_var(&key),
        }
        match prev_default {
            Some(v) => std::env::set_var("JOB_OWNER_DEFAULT", v),
            None => std::env::remove_var("JOB_OWNER_DEFAULT"),
        }
    }

    #[test]
    fn job_lock_key_is_deterministic_and_distinct() {
        let a = job_lock_key("posts-scheduler");
        let b = job_lock_key("posts_scheduler");
        let c = job_lock_key("inbox-sync");

        assert_eq!(a, b);
        assert_ne!(a, c);
        assert_ne!(a, 0);
    }
}
