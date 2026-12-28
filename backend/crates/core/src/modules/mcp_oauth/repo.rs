use chrono::{DateTime, Utc};
use sqlx::PgPool;
use uuid::Uuid;

use super::model::{OAuthClientRow, OAuthCodeRow};

pub async fn insert_client(
    db: &PgPool,
    client_id: &str,
    client_name: &str,
    redirect_uris: &[String],
) -> Result<(), sqlx::Error> {
    sqlx::query(
        r#"
        INSERT INTO mcp_oauth_clients (client_id, client_name, redirect_uris)
        VALUES ($1, $2, $3)
        ON CONFLICT (client_id) DO NOTHING
        "#,
    )
    .bind(client_id)
    .bind(client_name)
    .bind(redirect_uris)
    .execute(db)
    .await?;
    Ok(())
}

pub async fn find_client(
    db: &PgPool,
    client_id: &str,
) -> Result<Option<OAuthClientRow>, sqlx::Error> {
    sqlx::query_as(
        r#"
        SELECT id, client_id, client_name, redirect_uris, created_at
          FROM mcp_oauth_clients
         WHERE client_id = $1
         LIMIT 1
        "#,
    )
    .bind(client_id)
    .fetch_optional(db)
    .await
}

pub async fn find_organization_name(
    db: &PgPool,
    organization_id: Uuid,
) -> Result<Option<String>, sqlx::Error> {
    sqlx::query_scalar("SELECT name FROM organizations WHERE id = $1 LIMIT 1")
        .bind(organization_id)
        .fetch_optional(db)
        .await
}

#[allow(clippy::too_many_arguments)]
pub async fn insert_auth_code(
    db: &PgPool,
    code_hash: &str,
    nonce: &str,
    client_id: &str,
    organization_id: Uuid,
    user_id: Uuid,
    redirect_uri: &str,
    code_challenge: &str,
    scopes: &[String],
    expires_at: DateTime<Utc>,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        r#"
        INSERT INTO mcp_oauth_codes (
            code_hash, nonce, client_id, organization_id, user_id,
            redirect_uri, code_challenge, code_challenge_method, scopes, expires_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, 'S256', $8, $9)
        "#,
    )
    .bind(code_hash)
    .bind(nonce)
    .bind(client_id)
    .bind(organization_id)
    .bind(user_id)
    .bind(redirect_uri)
    .bind(code_challenge)
    .bind(scopes)
    .bind(expires_at)
    .execute(db)
    .await?;
    Ok(())
}

/// Atomically claims an unused, unexpired authorization code by nonce.
pub async fn consume_auth_code_by_nonce(
    db: &PgPool,
    nonce: &str,
) -> Result<Option<OAuthCodeRow>, sqlx::Error> {
    sqlx::query_as(
        r#"
        UPDATE mcp_oauth_codes
           SET used_at = NOW()
         WHERE nonce = $1
           AND used_at IS NULL
           AND expires_at > NOW()
        RETURNING id, code_hash, nonce, client_id, organization_id, user_id,
                  redirect_uri, code_challenge, code_challenge_method, scopes, expires_at, used_at
        "#,
    )
    .bind(nonce)
    .fetch_optional(db)
    .await
}

pub async fn has_code_nonce(db: &PgPool, nonce: &str) -> Result<bool, sqlx::Error> {
    let found: Option<(i32,)> =
        sqlx::query_as("SELECT 1 FROM mcp_oauth_codes WHERE nonce = $1 LIMIT 1")
            .bind(nonce)
            .fetch_optional(db)
            .await?;
    Ok(found.is_some())
}

#[allow(clippy::too_many_arguments)]
pub async fn mint_oauth_api_key(
    db: &PgPool,
    organization_id: Uuid,
    user_id: Uuid,
    client_id: &str,
    client_name: &str,
    key_name: &str,
    key_prefix: &str,
    key_hash: &str,
    scopes: &[String],
) -> Result<Uuid, sqlx::Error> {
    let mut tx = db.begin().await?;

    let api_key_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO api_keys (
            organization_id, created_by_id, name, key_prefix, key_hash, scopes, is_active
        )
        VALUES ($1, $2, $3, $4, $5, $6, true)
        RETURNING id
        "#,
    )
    .bind(organization_id)
    .bind(user_id)
    .bind(key_name)
    .bind(key_prefix)
    .bind(key_hash)
    .bind(scopes)
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO mcp_oauth_tokens (
            organization_id, user_id, client_id, client_name, api_key_id, token_hash, scopes
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        "#,
    )
    .bind(organization_id)
    .bind(user_id)
    .bind(client_id)
    .bind(client_name)
    .bind(api_key_id)
    .bind(key_hash)
    .bind(scopes)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(api_key_id)
}
