use axum::{
    extract::FromRequestParts,
    http::{header, request::Parts},
};
use chrono::{DateTime, Utc};
use jsonwebtoken::{decode, encode, DecodingKey, EncodingKey, Header, Validation};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use uuid::Uuid;

use crate::{config::AppConfig, error::AppError, state::AppState};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JwtClaims {
    pub sub: Uuid,
    pub email: String,
    pub organization_id: Uuid,
    pub role: String,
    pub jti: String,
    pub iat: usize,
    pub exp: usize,
}

#[derive(Debug, Clone)]
pub struct AuthUser {
    pub id: Uuid,
    pub email: String,
    pub first_name: String,
    pub last_name: String,
    pub avatar_url: Option<String>,
    pub organization_id: Uuid,
    pub organization_account_type: String,
    pub role: String,
    pub role_id: Option<Uuid>,
    pub is_active: bool,
    pub is_verified: bool,
    pub two_factor_enabled: bool,
    pub must_change_password: bool,
    pub session_timeout_minutes: i32,
    pub permissions_revision: i32,
    pub last_login_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub token: String,
    pub session_id: Uuid,
}

impl AuthUser {
    pub fn require_roles(&self, allowed: &[&str]) -> Result<(), AppError> {
        if allowed.iter().any(|r| r.eq_ignore_ascii_case(&self.role)) {
            Ok(())
        } else {
            Err(AppError::forbidden(
                "You do not have permission to perform this action.",
            ))
        }
    }

    pub async fn require_permission(
        &self,
        db: &PgPool,
        resource: &str,
        action: &str,
    ) -> Result<(), AppError> {
        if self.role == "super_admin" {
            return Ok(());
        }
        let granted = has_permission(
            db,
            self.id,
            self.organization_id,
            &self.role,
            self.role_id,
            resource,
            action,
        )
        .await?;
        if granted {
            Ok(())
        } else {
            Err(AppError::forbidden(format!(
                "Missing required permission: {resource}:{action}"
            )))
        }
    }
}

pub fn mint_tokens(
    config: &AppConfig,
    user_id: Uuid,
    email: &str,
    organization_id: Uuid,
    role: &str,
) -> Result<(String, String), AppError> {
    let now = Utc::now().timestamp();
    let jti_access = random_hex(16);
    let jti_refresh = random_hex(16);

    let access_claims = JwtClaims {
        sub: user_id,
        email: email.to_string(),
        organization_id,
        role: role.to_string(),
        jti: jti_access,
        iat: now as usize,
        exp: (now + config.jwt_expires_secs) as usize,
    };

    let refresh_claims = JwtClaims {
        sub: user_id,
        email: email.to_string(),
        organization_id,
        role: role.to_string(),
        jti: jti_refresh,
        iat: now as usize,
        exp: (now + config.jwt_refresh_expires_secs) as usize,
    };

    let access = encode(
        &Header::default(),
        &access_claims,
        &EncodingKey::from_secret(config.jwt_secret.as_bytes()),
    )
    .map_err(|e| AppError::Internal(e.into()))?;

    let refresh = encode(
        &Header::default(),
        &refresh_claims,
        &EncodingKey::from_secret(config.jwt_refresh_secret.as_bytes()),
    )
    .map_err(|e| AppError::Internal(e.into()))?;

    Ok((access, refresh))
}

pub fn decode_access_token(config: &AppConfig, token: &str) -> Result<JwtClaims, AppError> {
    decode::<JwtClaims>(
        token,
        &DecodingKey::from_secret(config.jwt_secret.as_bytes()),
        &Validation::default(),
    )
    .map(|d| d.claims)
    .map_err(|_| AppError::unauthorized("Invalid or expired session token"))
}

pub fn decode_refresh_token(config: &AppConfig, token: &str) -> Result<JwtClaims, AppError> {
    decode::<JwtClaims>(
        token,
        &DecodingKey::from_secret(config.jwt_refresh_secret.as_bytes()),
        &Validation::default(),
    )
    .map(|d| d.claims)
    .map_err(|_| AppError::unauthorized("Invalid or expired refresh token"))
}

pub fn random_hex(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    rand::fill(&mut buf[..]);
    hex::encode(buf)
}

#[derive(sqlx::FromRow)]
struct SessionUserRow {
    session_id: Uuid,
    last_active_at: Option<DateTime<Utc>>,
    user_id: Uuid,
    email: String,
    first_name: String,
    last_name: String,
    avatar_url: Option<String>,
    is_active: bool,
    is_verified: bool,
    two_factor_enabled: bool,
    must_change_password: bool,
    session_timeout_minutes: i32,
    permissions_version: i32,
    last_login_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    member_role: String,
    member_role_id: Option<Uuid>,
    org_account_type: String,
}

pub async fn resolve_session_user(
    db: &PgPool,
    config: &AppConfig,
    token: &str,
) -> Result<AuthUser, AppError> {
    let claims = decode_access_token(config, token)?;

    let row: Option<SessionUserRow> = sqlx::query_as(
        r#"
        SELECT
            s.id AS session_id,
            s.last_active_at,
            u.id AS user_id,
            u.email,
            u.first_name,
            u.last_name,
            u.avatar_url,
            u.is_active,
            u.is_verified,
            u.two_factor_enabled,
            u.must_change_password,
            u.session_timeout_minutes,
            u.permissions_version,
            u.last_login_at,
            u.created_at,
            u.updated_at,
            m.role::text AS member_role,
            m.role_id AS member_role_id,
            o.account_type AS org_account_type
        FROM user_sessions s
        JOIN users u ON u.id = s.user_id
        JOIN organization_members m
          ON m.user_id = u.id AND m.organization_id = $2
        JOIN organizations o ON o.id = m.organization_id
        WHERE s.token = $1
          AND s.user_id = $3
          AND s.expires_at > NOW()
          AND u.is_active = true
          AND u.is_deleted = false
          AND m.is_active = true
          AND o.is_active = true
        LIMIT 1
        "#,
    )
    .bind(token)
    .bind(claims.organization_id)
    .bind(claims.sub)
    .fetch_optional(db)
    .await?;

    let row = row.ok_or_else(|| AppError::unauthorized("Session expired or revoked"))?;

    // Throttle last_active_at bookkeeping to at most once every 5 minutes.
    let should_touch = match row.last_active_at {
        None => true,
        Some(prev) => (Utc::now() - prev).num_seconds() >= 300,
    };
    if should_touch {
        let pool = db.clone();
        let sid = row.session_id;
        tokio::spawn(async move {
            let _ = sqlx::query("UPDATE user_sessions SET last_active_at = NOW() WHERE id = $1")
                .bind(sid)
                .execute(&pool)
                .await;
        });
    }

    Ok(AuthUser {
        id: row.user_id,
        email: row.email,
        first_name: row.first_name,
        last_name: row.last_name,
        avatar_url: row.avatar_url,
        organization_id: claims.organization_id,
        organization_account_type: row.org_account_type,
        role: row.member_role,
        role_id: row.member_role_id,
        is_active: row.is_active,
        is_verified: row.is_verified,
        two_factor_enabled: row.two_factor_enabled,
        must_change_password: row.must_change_password,
        session_timeout_minutes: row.session_timeout_minutes,
        permissions_revision: row.permissions_version,
        last_login_at: row.last_login_at,
        created_at: row.created_at,
        updated_at: row.updated_at,
        token: token.to_string(),
        session_id: row.session_id,
    })
}

impl FromRequestParts<AppState> for AuthUser {
    type Rejection = AppError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let token = extract_bearer_or_cookie(parts)
            .ok_or_else(|| AppError::unauthorized("Missing authentication token"))?;
        resolve_session_user(&state.db, &state.config, &token).await
    }
}

pub fn extract_bearer_or_cookie(parts: &Parts) -> Option<String> {
    if let Some(auth) = parts
        .headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
    {
        if let Some(token) = auth
            .strip_prefix("Bearer ")
            .or_else(|| auth.strip_prefix("bearer "))
        {
            let trimmed = token.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }

    if let Some(cookie_hdr) = parts
        .headers
        .get(header::COOKIE)
        .and_then(|v| v.to_str().ok())
    {
        for part in cookie_hdr.split(';') {
            let trimmed = part.trim();
            if let Some(val) = trimmed.strip_prefix("access_token=") {
                if !val.is_empty() {
                    return Some(val.to_string());
                }
            }
        }
    }

    None
}

/// Checks effective permission for a user: per-user exception wins over role grant.
pub async fn has_permission(
    db: &PgPool,
    user_id: Uuid,
    org_id: Uuid,
    role: &str,
    role_id: Option<Uuid>,
    resource: &str,
    action: &str,
) -> Result<bool, AppError> {
    if role == "super_admin" {
        return Ok(true);
    }

    // 1. Check explicit per-user override in user_permissions
    let override_row: Option<(bool,)> = sqlx::query_as(
        r#"
        SELECT up.is_granted
          FROM user_permissions up
          JOIN permissions p ON p.id = up.permission_id
         WHERE up.user_id = $1
           AND up.organization_id = $2
           AND p.resource = $3
           AND p.action = $4
           AND p.is_active = true
         LIMIT 1
        "#,
    )
    .bind(user_id)
    .bind(org_id)
    .bind(resource)
    .bind(action)
    .fetch_optional(db)
    .await?;

    if let Some((granted,)) = override_row {
        return Ok(granted);
    }

    // 2. Prefer explicit role_id grants when assigned, otherwise fall back to enum + org/template grants
    let granted: Option<(bool,)> = if let Some(rid) = role_id {
        sqlx::query_as(
            r#"
            SELECT rp.is_granted
              FROM role_permissions rp
              JOIN permissions p ON p.id = rp.permission_id
             WHERE rp.role_id = $1
               AND p.resource = $2
               AND p.action = $3
               AND p.is_active = true
             LIMIT 1
            "#,
        )
        .bind(rid)
        .bind(resource)
        .bind(action)
        .fetch_optional(db)
        .await?
    } else {
        None
    };

    if let Some((is_granted,)) = granted {
        return Ok(is_granted);
    }

    let fallback: Option<(bool,)> = sqlx::query_as(
        r#"
        SELECT rp.is_granted
          FROM role_permissions rp
          JOIN permissions p ON p.id = rp.permission_id
         WHERE rp.role::text = $1
           AND (rp.organization_id = $2 OR rp.organization_id IS NULL)
           AND p.resource = $3
           AND p.action = $4
           AND p.is_active = true
         ORDER BY rp.organization_id NULLS LAST
         LIMIT 1
        "#,
    )
    .bind(role)
    .bind(org_id)
    .bind(resource)
    .bind(action)
    .fetch_optional(db)
    .await?;

    Ok(fallback.map(|(g,)| g).unwrap_or(false))
}
