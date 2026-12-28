use axum::{
    extract::{Query, State},
    routing::get,
    Router,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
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
pub struct ChannelSyncLogView {
    pub id: Uuid,
    pub created_at: DateTime<Utc>,
    pub organization_id: Uuid,
    pub social_account_id: Option<Uuid>,
    pub platform: String,
    pub operation: String,
    pub channel: Option<String>,
    pub status: String,
    pub items: i32,
    pub error_message: Option<String>,
    pub error_code: Option<String>,
    pub error_subcode: Option<String>,
    pub trigger: String,
    pub triggered_by_user_id: Option<Uuid>,
    pub duration_ms: Option<i32>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListSyncLogsQuery {
    pub account_id: Option<String>,
    pub failures_only: Option<String>,
    pub limit: Option<String>,
}

/// Input payload for recording a channel sync outcome from background workers or manual triggers.
#[derive(Debug, Clone)]
pub struct RecordSyncLogInput {
    pub organization_id: Uuid,
    pub social_account_id: Option<Uuid>,
    pub platform: String,
    pub operation: String,
    pub channel: Option<String>,
    pub status: String,
    pub items: i32,
    pub error_message: Option<String>,
    pub error_code: Option<String>,
    pub error_subcode: Option<String>,
    pub trigger: String,
    pub triggered_by_user_id: Option<Uuid>,
    pub duration_ms: Option<i32>,
}

pub fn router() -> Router<AppState> {
    Router::new().route("/sync-logs", get(recent))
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

/// Returns recent sync runs for the caller's organization, newest first.
pub async fn recent(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<ListSyncLogsQuery>,
) -> AppResult<ApiResponse<Vec<ChannelSyncLogView>>> {
    let account_id = match query
        .account_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => Some(
            Uuid::parse_str(raw)
                .map_err(|_| AppError::bad_request("Invalid accountId parameter"))?,
        ),
        None => None,
    };

    let failures_only = query
        .failures_only
        .as_deref()
        .map(|s| s.trim().eq_ignore_ascii_case("true"))
        .unwrap_or(false);

    let limit = parse_limit(query.limit.as_deref());

    let rows: Vec<ChannelSyncLogView> = sqlx::query_as(
        r#"
        SELECT id, created_at, organization_id, social_account_id, platform, operation,
               channel, status, items, error_message, error_code, error_subcode,
               trigger, triggered_by_user_id, duration_ms
          FROM channel_sync_logs
         WHERE organization_id = $1
           AND ($2::uuid IS NULL OR social_account_id = $2)
           AND ($3 = false OR status = 'failed')
         ORDER BY created_at DESC
         LIMIT $4
        "#,
    )
    .bind(auth.organization_id)
    .bind(account_id)
    .bind(failures_only)
    .bind(limit)
    .fetch_all(&state.db)
    .await?;

    Ok(ApiResponse::ok(rows))
}

/// Writes one sync log entry, swallowing database errors so logging never breaks a sync run.
pub async fn record_sync_log(db: &PgPool, input: RecordSyncLogInput) {
    let res = sqlx::query(
        r#"
        INSERT INTO channel_sync_logs (
            organization_id, social_account_id, platform, operation, channel,
            status, items, error_message, error_code, error_subcode,
            trigger, triggered_by_user_id, duration_ms
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
        "#,
    )
    .bind(input.organization_id)
    .bind(input.social_account_id)
    .bind(input.platform)
    .bind(input.operation)
    .bind(input.channel)
    .bind(input.status)
    .bind(input.items)
    .bind(input.error_message)
    .bind(input.error_code)
    .bind(input.error_subcode)
    .bind(input.trigger)
    .bind(input.triggered_by_user_id)
    .bind(input.duration_ms)
    .execute(db)
    .await;

    if let Err(err) = res {
        tracing::warn!(error = %err, "Could not write channel sync log");
    }
}
