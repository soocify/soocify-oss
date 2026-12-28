use axum::{
    extract::{Query, State},
    routing::get,
    Router,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    auth::AuthUser,
    error::{AppError, AppResult},
    response::ApiResponse,
    state::AppState,
};

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct NotificationLogView {
    pub id: Uuid,
    pub created_at: DateTime<Utc>,
    pub organization_id: Option<Uuid>,
    pub user_id: Option<Uuid>,
    pub recipient: String,
    #[serde(rename = "type")]
    #[sqlx(rename = "type")]
    pub notification_type: String,
    pub subject: Option<String>,
    pub related_type: Option<String>,
    pub related_id: Option<Uuid>,
    pub occurrence_at: Option<DateTime<Utc>>,
    pub status: String,
    pub attempts: i32,
    pub error_message: Option<String>,
    pub sent_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListNotificationLogsQuery {
    pub related_id: Option<String>,
    pub failures_only: Option<String>,
    pub limit: Option<String>,
}

pub fn router() -> Router<AppState> {
    Router::new().route("/notification-logs", get(recent))
}

fn parse_limit(raw: Option<&str>) -> i64 {
    let parsed = raw
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(100);
    if parsed <= 0 {
        100
    } else {
        parsed.min(500)
    }
}

/// Returns recent notification email attempts for the caller's organization, newest first.
pub async fn recent(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<ListNotificationLogsQuery>,
) -> AppResult<ApiResponse<Vec<NotificationLogView>>> {
    let related_id = match query
        .related_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => Some(
            Uuid::parse_str(raw)
                .map_err(|_| AppError::bad_request("Invalid relatedId parameter"))?,
        ),
        None => None,
    };

    let failures_only = query
        .failures_only
        .as_deref()
        .map(|s| s.trim().eq_ignore_ascii_case("true"))
        .unwrap_or(false);

    let limit = parse_limit(query.limit.as_deref());

    let rows: Vec<NotificationLogView> = sqlx::query_as(
        r#"
        SELECT id, created_at, organization_id, user_id, recipient, type, subject,
               related_type, related_id, occurrence_at, status, attempts,
               error_message, sent_at
          FROM notification_logs
         WHERE organization_id = $1
           AND ($2::uuid IS NULL OR related_id = $2)
           AND ($3 = false OR status = 'failed')
         ORDER BY created_at DESC
         LIMIT $4
        "#,
    )
    .bind(auth.organization_id)
    .bind(related_id)
    .bind(failures_only)
    .bind(limit)
    .fetch_all(&state.db)
    .await?;

    Ok(ApiResponse::ok(rows))
}
