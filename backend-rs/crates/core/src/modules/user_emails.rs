use axum::{
    extract::{Path, State},
    routing::{delete, get, post},
    Json, Router,
};
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    auth::{random_hex, AuthUser},
    error::{AppError, AppResult},
    response::ApiResponse,
    state::AppState,
};

/// How long a verification link stays valid.
const TOKEN_TTL_HOURS: i64 = 24;
/// Minimum seconds between two verification emails for the same address.
const RESEND_COOLDOWN_SECONDS: i64 = 60;
/// Maximum email addresses allowed per user account.
const MAX_ADDRESSES: usize = 5;

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UserEmailView {
    pub id: Uuid,
    pub user_id: Uuid,
    pub email: String,
    pub is_primary: bool,
    pub is_verified: bool,
    pub verification_expires_at: Option<DateTime<Utc>>,
    pub verification_sent_at: Option<DateTime<Utc>>,
    pub verified_at: Option<DateTime<Utc>>,
    pub label: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AddEmailDto {
    pub email: String,
    pub label: Option<String>,
    /// Optional hint ('contact' | 'primary') controlling verification email wording.
    pub intent: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct VerifyEmailDto {
    pub token: String,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct VerifyEmailResponse {
    pub email: String,
    pub is_primary: bool,
    pub message: String,
}

#[derive(sqlx::FromRow)]
struct UserEmailTokenRow {
    id: Uuid,
    user_id: Uuid,
    email: String,
    is_primary: bool,
    verification_expires_at: Option<DateTime<Utc>>,
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/users/me/emails", get(list_emails).post(add_email))
        .route("/users/me/emails/{id}/resend", post(resend_verification))
        .route("/users/me/emails/{id}/primary", post(set_primary))
        .route("/users/me/emails/{id}", delete(remove_email))
        .route("/emails/verify", post(verify_email))
}

fn normalize_email(raw: &str) -> String {
    raw.trim().to_lowercase()
}

fn is_valid_email(email: &str) -> bool {
    if email.len() > 255 || email.contains(char::is_whitespace) {
        return false;
    }
    let mut parts = email.split('@');
    let Some(local) = parts.next() else {
        return false;
    };
    let Some(domain) = parts.next() else {
        return false;
    };
    if parts.next().is_some() || local.is_empty() || domain.is_empty() {
        return false;
    }
    if domain.starts_with('.') || domain.ends_with('.') || !domain.contains('.') {
        return false;
    }
    true
}

fn hash_token(token: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(token.as_bytes());
    hex::encode(hasher.finalize())
}

async fn fetch_user_emails(db: &PgPool, user_id: Uuid) -> Result<Vec<UserEmailView>, AppError> {
    let rows: Vec<UserEmailView> = sqlx::query_as(
        r#"
        SELECT id, user_id, email, is_primary, is_verified,
               verification_expires_at, verification_sent_at, verified_at,
               label, created_at, updated_at
          FROM user_emails
         WHERE user_id = $1
         ORDER BY is_primary DESC, created_at ASC
        "#,
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;

    if !rows.is_empty() {
        return Ok(rows);
    }

    // Self-heal accounts that predate the user_emails table by writing their sign-in address.
    let user_row: Option<(String, bool)> =
        sqlx::query_as("SELECT email, is_verified FROM users WHERE id = $1 LIMIT 1")
            .bind(user_id)
            .fetch_optional(db)
            .await?;

    let Some((email, is_verified)) = user_row else {
        return Ok(Vec::new());
    };

    let normalized = normalize_email(&email);
    let verified_at = if is_verified { Some(Utc::now()) } else { None };

    let inserted: Option<UserEmailView> = sqlx::query_as(
        r#"
        INSERT INTO user_emails (user_id, email, is_primary, is_verified, verified_at)
        VALUES ($1, $2, true, $3, $4)
        ON CONFLICT DO NOTHING
        RETURNING id, user_id, email, is_primary, is_verified,
                  verification_expires_at, verification_sent_at, verified_at,
                  label, created_at, updated_at
        "#,
    )
    .bind(user_id)
    .bind(&normalized)
    .bind(is_verified)
    .bind(verified_at)
    .fetch_optional(db)
    .await?;

    if let Some(primary) = inserted {
        return Ok(vec![primary]);
    }

    let retry: Vec<UserEmailView> = sqlx::query_as(
        r#"
        SELECT id, user_id, email, is_primary, is_verified,
               verification_expires_at, verification_sent_at, verified_at,
               label, created_at, updated_at
          FROM user_emails
         WHERE user_id = $1
         ORDER BY is_primary DESC, created_at ASC
        "#,
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;

    Ok(retry)
}

async fn find_owned_email(
    db: &PgPool,
    user_id: Uuid,
    email_id: Uuid,
) -> Result<UserEmailView, AppError> {
    sqlx::query_as(
        r#"
        SELECT id, user_id, email, is_primary, is_verified,
               verification_expires_at, verification_sent_at, verified_at,
               label, created_at, updated_at
          FROM user_emails
         WHERE id = $1 AND user_id = $2
         LIMIT 1
        "#,
    )
    .bind(email_id)
    .bind(user_id)
    .fetch_optional(db)
    .await?
    .ok_or_else(|| AppError::not_found("Email address not found on this account."))
}

async fn assert_address_free(db: &PgPool, email: &str) -> Result<(), AppError> {
    let taken_as_sign_in: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM users WHERE LOWER(email) = $1")
            .bind(email)
            .fetch_one(db)
            .await?;

    let taken_as_contact: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM user_emails WHERE LOWER(email) = $1")
            .bind(email)
            .fetch_one(db)
            .await?;

    if taken_as_sign_in > 0 || taken_as_contact > 0 {
        return Err(AppError::conflict(
            "That address is already in use on another account.",
        ));
    }

    Ok(())
}

async fn refresh_verification_token(
    db: &PgPool,
    frontend_url: &str,
    row: &UserEmailView,
    is_primary_intent: bool,
) -> Result<(), AppError> {
    if row.is_verified {
        return Err(AppError::bad_request("That address is already verified."));
    }

    if let Some(sent_at) = row.verification_sent_at {
        let elapsed = (Utc::now() - sent_at).num_seconds();
        if elapsed < RESEND_COOLDOWN_SECONDS {
            let wait = (RESEND_COOLDOWN_SECONDS - elapsed).max(1);
            return Err(AppError::bad_request(format!(
                "Please wait {wait} seconds before asking for another link."
            )));
        }
    }

    let raw_token = random_hex(32);
    let token_hash = hash_token(&raw_token);
    let now = Utc::now();
    let expires_at = now + Duration::hours(TOKEN_TTL_HOURS);

    sqlx::query(
        r#"
        UPDATE user_emails
           SET verification_token = $2,
               verification_expires_at = $3,
               verification_sent_at = $4,
               updated_at = NOW()
         WHERE id = $1
        "#,
    )
    .bind(row.id)
    .bind(&token_hash)
    .bind(expires_at)
    .bind(now)
    .execute(db)
    .await?;

    let base = frontend_url.trim_end_matches('/');
    tracing::info!(
        email = %row.email,
        is_primary_intent,
        verify_url = %format!("{base}/verify-email?token={raw_token}"),
        "Issued secondary email verification token"
    );

    Ok(())
}

#[utoipa::path(
    get,
    path = "/api/v1/users/me/emails",
    tag = "user-emails",
    responses((status = 200, description = "Every email address on the signed-in account", body = Vec<UserEmailView>))
)]
pub async fn list_emails(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<UserEmailView>>> {
    let emails = fetch_user_emails(&state.db, auth.id).await?;
    Ok(ApiResponse::ok(emails))
}

#[utoipa::path(
    post,
    path = "/api/v1/users/me/emails",
    tag = "user-emails",
    request_body = AddEmailDto,
    responses((status = 201, description = "Address added and verification link issued", body = Vec<UserEmailView>))
)]
pub async fn add_email(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<AddEmailDto>,
) -> AppResult<ApiResponse<Vec<UserEmailView>>> {
    let email = normalize_email(&body.email);
    if !is_valid_email(&email) {
        return Err(AppError::bad_request("Enter a valid email address."));
    }

    if let Some(ref intent) = body.intent {
        if intent != "contact" && intent != "primary" {
            return Err(AppError::bad_request(
                "Intent must be either 'contact' or 'primary'.",
            ));
        }
    }

    let label = body
        .label
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    if let Some(ref lbl) = label {
        if lbl.chars().count() > 50 {
            return Err(AppError::bad_request(
                "Label must be at most 50 characters.",
            ));
        }
    }

    let existing = fetch_user_emails(&state.db, auth.id).await?;
    if existing.len() >= MAX_ADDRESSES {
        return Err(AppError::bad_request(format!(
            "An account can hold at most {MAX_ADDRESSES} email addresses."
        )));
    }

    let is_primary_intent = body.intent.as_deref() == Some("primary");

    if let Some(mine) = existing.iter().find(|row| row.email == email) {
        if !mine.is_verified {
            refresh_verification_token(
                &state.db,
                &state.config.frontend_url,
                mine,
                is_primary_intent,
            )
            .await?;
            let list = fetch_user_emails(&state.db, auth.id).await?;
            return Ok(ApiResponse::created(list));
        }
        return Err(AppError::conflict(
            "That address is already on your account.",
        ));
    }

    assert_address_free(&state.db, &email).await?;

    let raw_token = random_hex(32);
    let token_hash = hash_token(&raw_token);
    let now = Utc::now();
    let expires_at = now + Duration::hours(TOKEN_TTL_HOURS);

    sqlx::query(
        r#"
        INSERT INTO user_emails (
            user_id, email, label, is_primary, is_verified,
            verification_token, verification_expires_at, verification_sent_at
        )
        VALUES ($1, $2, $3, false, false, $4, $5, $6)
        "#,
    )
    .bind(auth.id)
    .bind(&email)
    .bind(&label)
    .bind(&token_hash)
    .bind(expires_at)
    .bind(now)
    .execute(&state.db)
    .await?;

    let base = state.config.frontend_url.trim_end_matches('/');
    tracing::info!(
        email = %email,
        is_primary_intent,
        verify_url = %format!("{base}/verify-email?token={raw_token}"),
        "Issued verification link for new email address"
    );

    let list = fetch_user_emails(&state.db, auth.id).await?;
    Ok(ApiResponse::created(list))
}

#[utoipa::path(
    post,
    path = "/api/v1/users/me/emails/{id}/resend",
    tag = "user-emails",
    responses((status = 200, description = "Verification link re-sent", body = Vec<UserEmailView>))
)]
pub async fn resend_verification(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Vec<UserEmailView>>> {
    let row = find_owned_email(&state.db, auth.id, id).await?;
    refresh_verification_token(&state.db, &state.config.frontend_url, &row, false).await?;
    let list = fetch_user_emails(&state.db, auth.id).await?;
    Ok(ApiResponse::ok(list))
}

#[utoipa::path(
    post,
    path = "/api/v1/users/me/emails/{id}/primary",
    tag = "user-emails",
    responses((status = 200, description = "Promoted verified address to primary sign-in email", body = Vec<UserEmailView>))
)]
pub async fn set_primary(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Vec<UserEmailView>>> {
    let row = find_owned_email(&state.db, auth.id, id).await?;

    if !row.is_verified {
        return Err(AppError::bad_request(
            "Verify this address before making it your sign-in address.",
        ));
    }

    if row.is_primary {
        let list = fetch_user_emails(&state.db, auth.id).await?;
        return Ok(ApiResponse::ok(list));
    }

    let previous = fetch_user_emails(&state.db, auth.id)
        .await?
        .into_iter()
        .find(|item| item.is_primary);

    let mut tx = state.db.begin().await?;

    // Clear existing primary first so the partial unique index (user_id WHERE is_primary) never collides.
    sqlx::query(
        r#"
        UPDATE user_emails
           SET is_primary = false,
               updated_at = NOW()
         WHERE user_id = $1 AND is_primary = true
        "#,
    )
    .bind(auth.id)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        UPDATE user_emails
           SET is_primary = true,
               updated_at = NOW()
         WHERE id = $1
        "#,
    )
    .bind(row.id)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        UPDATE users
           SET email = $2,
               is_verified = true,
               updated_at = NOW()
         WHERE id = $1
        "#,
    )
    .bind(auth.id)
    .bind(&row.email)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    if let Some(prev) = previous {
        if prev.email != row.email {
            tracing::info!(
                user_id = %auth.id,
                previous_email = %prev.email,
                new_email = %row.email,
                "Primary sign-in address changed"
            );
        }
    }

    state.emit_org_changed(auth.organization_id, &["users"]);
    let list = fetch_user_emails(&state.db, auth.id).await?;
    Ok(ApiResponse::ok(list))
}

#[utoipa::path(
    delete,
    path = "/api/v1/users/me/emails/{id}",
    tag = "user-emails",
    responses((status = 200, description = "Secondary email removed", body = Vec<UserEmailView>))
)]
pub async fn remove_email(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Vec<UserEmailView>>> {
    let row = find_owned_email(&state.db, auth.id, id).await?;

    if row.is_primary {
        return Err(AppError::bad_request(
            "This is your sign-in address. Make another address primary before removing it.",
        ));
    }

    sqlx::query("DELETE FROM user_emails WHERE id = $1 AND user_id = $2")
        .bind(row.id)
        .bind(auth.id)
        .execute(&state.db)
        .await?;

    let list = fetch_user_emails(&state.db, auth.id).await?;
    Ok(ApiResponse::ok(list))
}

#[utoipa::path(
    post,
    path = "/api/v1/emails/verify",
    tag = "user-emails",
    request_body = VerifyEmailDto,
    responses((status = 200, description = "Email address confirmed via token", body = VerifyEmailResponse))
)]
pub async fn verify_email(
    State(state): State<AppState>,
    Json(body): Json<VerifyEmailDto>,
) -> AppResult<ApiResponse<VerifyEmailResponse>> {
    let token = body.token.trim();
    if token.is_empty() {
        return Err(AppError::bad_request("This link is not valid."));
    }

    let token_hash = hash_token(token);
    let row: Option<UserEmailTokenRow> = sqlx::query_as(
        r#"
        SELECT id, user_id, email, is_primary, verification_expires_at
          FROM user_emails
         WHERE verification_token = $1
         LIMIT 1
        "#,
    )
    .bind(&token_hash)
    .fetch_optional(&state.db)
    .await?;

    let row = row
        .ok_or_else(|| AppError::bad_request("This link is not valid or has already been used."))?;

    if let Some(expires_at) = row.verification_expires_at {
        if expires_at < Utc::now() {
            return Err(AppError::bad_request(
                "This link has expired. Ask for a new one from Settings.",
            ));
        }
    }

    let mut tx = state.db.begin().await?;

    sqlx::query(
        r#"
        UPDATE user_emails
           SET is_verified = true,
               verified_at = NOW(),
               verification_token = NULL,
               verification_expires_at = NULL,
               updated_at = NOW()
         WHERE id = $1
        "#,
    )
    .bind(row.id)
    .execute(&mut *tx)
    .await?;

    if row.is_primary {
        sqlx::query("UPDATE users SET is_verified = true, updated_at = NOW() WHERE id = $1")
            .bind(row.user_id)
            .execute(&mut *tx)
            .await?;
    }

    tx.commit().await?;

    let message = if row.is_primary {
        "Your sign-in address is confirmed."
    } else {
        "This address is confirmed and added to your account."
    }
    .to_string();

    Ok(ApiResponse::ok(VerifyEmailResponse {
        email: row.email,
        is_primary: row.is_primary,
        message,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_and_validates_emails() {
        assert_eq!(normalize_email("  Alice@Example.COM "), "alice@example.com");
        assert!(is_valid_email("alice@example.com"));
        assert!(is_valid_email("alice+work@sub.example.co"));
        assert!(!is_valid_email("not-an-email"));
        assert!(!is_valid_email("@example.com"));
        assert!(!is_valid_email("alice@localhost"));
        assert!(!is_valid_email("alice@.example.com"));
        assert!(!is_valid_email("alice@example.com."));
        assert!(!is_valid_email("alice smith@example.com"));
    }

    #[test]
    fn hashes_verification_tokens_deterministically() {
        let h1 = hash_token("secret-token");
        let h2 = hash_token("secret-token");
        assert_eq!(h1, h2);
        assert_eq!(h1.len(), 64);
        assert_ne!(h1, hash_token("other-token"));
    }
}
