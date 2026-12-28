use chrono::{DateTime, Utc};
use uuid::Uuid;

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct MediaAssetRow {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub storage_key: String,
    pub url: String,
    pub size_bytes: i64,
    pub mime_type: Option<String>,
    pub source: String,
    pub name: Option<String>,
    pub collection: Option<String>,
    pub tags: Vec<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct CollectionCountRow {
    pub collection: String,
    pub count: i64,
}

#[derive(Debug, Clone)]
pub struct MediaOwner {
    pub organization_id: Uuid,
    pub user_id: Option<Uuid>,
    pub source: String,
    pub collection: Option<String>,
}

impl MediaOwner {
    pub fn upload(organization_id: Uuid, user_id: Uuid, collection: Option<String>) -> Self {
        Self {
            organization_id,
            user_id: Some(user_id),
            source: "upload".to_string(),
            collection,
        }
    }
}
