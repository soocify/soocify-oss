use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone)]
pub struct OAuthError {
    pub code: &'static str,
    pub description: String,
}

impl OAuthError {
    pub fn new(code: &'static str, description: impl Into<String>) -> Self {
        Self {
            code,
            description: description.into(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SignedClientPayload {
    pub k: String,
    pub n: String,
    pub r: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SignedCodePayload {
    pub k: String,
    /// SHA-256 base64url digest of client_id.
    pub c: String,
    /// redirect_uri
    pub ru: String,
    /// PKCE code_challenge
    pub cc: String,
    /// organization_id
    pub o: Uuid,
    /// user_id
    pub u: Uuid,
    /// one-time nonce
    pub j: String,
    /// expiration unix timestamp (seconds)
    pub exp: i64,
}

#[derive(Debug, Clone)]
pub struct RegisteredClientInfo {
    pub name: String,
    pub redirect_uris: Vec<String>,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct OAuthClientRow {
    pub id: Uuid,
    pub client_id: String,
    pub client_name: String,
    pub redirect_uris: Vec<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct OAuthCodeRow {
    pub id: Uuid,
    pub code_hash: String,
    pub nonce: String,
    pub client_id: String,
    pub organization_id: Uuid,
    pub user_id: Option<Uuid>,
    pub redirect_uri: String,
    pub code_challenge: String,
    pub code_challenge_method: String,
    pub scopes: Vec<String>,
    pub expires_at: DateTime<Utc>,
    pub used_at: Option<DateTime<Utc>>,
}
