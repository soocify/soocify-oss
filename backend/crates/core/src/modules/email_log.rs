use axum::{
    body::Body,
    extract::{Path, Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::Response,
    routing::get,
    Router,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    auth::AuthUser,
    error::{AppError, AppResult},
    response::ApiResponse,
    state::AppState,
};

/// 1x1 transparent GIF returned by the open-tracking beacon.
pub const TRACKING_PIXEL: &[u8] = &[
    71, 73, 70, 56, 57, 97, 1, 0, 1, 0, 128, 0, 0, 0, 0, 0, 255, 255, 255, 33, 249, 4, 1, 0, 0, 0,
    0, 44, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 1, 68, 0, 59,
];

/// HTML attribute marking injected tracking pixels so previews can strip them.
pub const PIXEL_MARKER: &str = "data-soocify-pixel";

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct EmailLogListItem {
    pub id: Uuid,
    pub created_at: DateTime<Utc>,
    pub recipient: String,
    pub subject: Option<String>,
    pub template: Option<String>,
    pub category: String,
    pub status: String,
    pub error_message: Option<String>,
    pub sent_at: Option<DateTime<Utc>>,
    pub opened_at: Option<DateTime<Utc>>,
    pub last_opened_at: Option<DateTime<Utc>>,
    pub open_count: i32,
    pub organization_id: Option<Uuid>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct EmailLogDetailView {
    pub id: Uuid,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub organization_id: Option<Uuid>,
    pub user_id: Option<Uuid>,
    pub recipient: String,
    pub subject: Option<String>,
    pub template: Option<String>,
    pub category: String,
    pub status: String,
    pub error_message: Option<String>,
    pub sent_at: Option<DateTime<Utc>>,
    pub body_html: Option<String>,
    pub opened_at: Option<DateTime<Utc>>,
    pub last_opened_at: Option<DateTime<Utc>>,
    pub open_count: i32,
    pub opened_user_agent: Option<String>,
    pub related_type: Option<String>,
    pub related_id: Option<Uuid>,
    pub metadata: Option<Value>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct EmailLogPageMeta {
    pub total: i64,
    pub page: i64,
    pub limit: i64,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct EmailLogPage {
    pub data: Vec<EmailLogListItem>,
    pub meta: EmailLogPageMeta,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct EmailLogStats {
    pub total: i64,
    pub sent: i64,
    pub failed: i64,
    pub opened: i64,
    pub open_rate: i64,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListEmailLogsQuery {
    pub page: Option<String>,
    pub limit: Option<String>,
    pub search: Option<String>,
    pub template: Option<String>,
    pub status: Option<String>,
    pub category: Option<String>,
    pub opened: Option<String>,
    pub organization_id: Option<String>,
}

#[derive(sqlx::FromRow)]
struct EmailStatsRow {
    total: i64,
    sent: i64,
    failed: i64,
    opened: i64,
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/email-events/open/{id_gif}", get(open_pixel))
        .route("/email-logs", get(list))
        .route("/email-logs/stats", get(stats))
        .route("/email-logs/templates", get(templates))
        .route("/email-logs/{id}", get(detail))
}

fn parse_positive_i64(raw: Option<&str>, default: i64) -> i64 {
    raw.map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|s| s.parse::<i64>().ok())
        .filter(|&n| n > 0)
        .unwrap_or(default)
}

/// Appends the open-tracking pixel just before `</body>`, or at the end of an HTML fragment.
pub fn inject_pixel(html: &str, base_url: &str, log_id: Uuid) -> String {
    let base = base_url.trim_end_matches('/');
    let pixel = format!(
        "<img {PIXEL_MARKER}=\"1\" src=\"{base}/email-events/open/{log_id}.gif\" \
         width=\"1\" height=\"1\" alt=\"\" style=\"display:block;width:1px;height:1px;border:0;\" />"
    );

    if let Some(pos) = html.find("</body>") {
        let mut out = String::with_capacity(html.len() + pixel.len());
        out.push_str(&html[..pos]);
        out.push_str(&pixel);
        out.push_str(&html[pos..]);
        out
    } else {
        format!("{html}{pixel}")
    }
}

/// Removes any injected `<img ... data-soocify-pixel ...>` tags so admin previews
/// never trigger open tracking.
pub fn strip_pixel(html: Option<String>) -> Option<String> {
    let html = html?;
    let lower = html.to_ascii_lowercase();
    let marker = PIXEL_MARKER;

    let mut out = String::with_capacity(html.len());
    let mut cursor = 0;

    while let Some(rel_start) = lower[cursor..].find("<img") {
        let tag_start = cursor + rel_start;
        let Some(rel_end) = lower[tag_start..].find('>') else {
            break;
        };
        let tag_end = tag_start + rel_end;
        let tag_lower = &lower[tag_start..=tag_end];

        if tag_lower.contains(marker) {
            out.push_str(&html[cursor..tag_start]);
            cursor = tag_end + 1;
        } else {
            out.push_str(&html[cursor..=tag_end]);
            cursor = tag_end + 1;
        }
    }

    out.push_str(&html[cursor..]);
    Some(out)
}

/// Public 1x1 transparent GIF open-tracking beacon (`/email-events/open/{id}.gif`).
///
/// Always responds with 200 OK and the pixel, even for unknown IDs, so callers
/// cannot probe which log IDs exist.
pub async fn open_pixel(
    State(state): State<AppState>,
    Path(id_gif): Path<String>,
    headers: HeaderMap,
) -> Response {
    let raw_id = id_gif
        .strip_suffix(".gif")
        .or_else(|| id_gif.strip_suffix(".GIF"))
        .unwrap_or(&id_gif);

    if let Ok(log_id) = Uuid::parse_str(raw_id) {
        let user_agent = headers
            .get(header::USER_AGENT)
            .and_then(|v| v.to_str().ok())
            .map(|s| s.chars().take(500).collect::<String>());
        let db = state.db.clone();
        tokio::spawn(async move {
            let res = sqlx::query(
                r#"
                UPDATE email_logs
                   SET opened_at = COALESCE(opened_at, NOW()),
                       last_opened_at = NOW(),
                       open_count = open_count + 1,
                       opened_user_agent = COALESCE($2, opened_user_agent),
                       updated_at = NOW()
                 WHERE id = $1
                "#,
            )
            .bind(log_id)
            .bind(user_agent)
            .execute(&db)
            .await;

            if let Err(err) = res {
                tracing::error!(email_log_id = %log_id, error = %err, "Could not record email open");
            }
        });
    }

    let mut resp = Response::new(Body::from(TRACKING_PIXEL));
    *resp.status_mut() = StatusCode::OK;
    let resp_headers = resp.headers_mut();
    resp_headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("image/gif"));
    resp_headers.insert(
        header::CONTENT_LENGTH,
        HeaderValue::from(TRACKING_PIXEL.len()),
    );
    resp_headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("no-store, no-cache, must-revalidate, private"),
    );
    resp_headers.insert(header::PRAGMA, HeaderValue::from_static("no-cache"));
    resp
}

/// Paginated list of recorded outbound emails (HTML bodies omitted).
pub async fn list(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<ListEmailLogsQuery>,
) -> AppResult<ApiResponse<EmailLogPage>> {
    auth.require_roles(&["super_admin"])?;

    let page = parse_positive_i64(query.page.as_deref(), 1);
    let limit = parse_positive_i64(query.limit.as_deref(), 25).clamp(1, 200);
    let offset = (page - 1) * limit;

    let search_pattern = query
        .search
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| format!("%{s}%"));

    let template = query
        .template
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let status = query
        .status
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let category = query
        .category
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let organization_id = match query
        .organization_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => Some(
            Uuid::parse_str(raw)
                .map_err(|_| AppError::bad_request("Invalid organizationId parameter"))?,
        ),
        None => None,
    };

    let opened = query
        .opened
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|val| val.eq_ignore_ascii_case("true"));

    let total: i64 = sqlx::query_scalar(
        r#"
        SELECT COUNT(*)::bigint
          FROM email_logs
         WHERE ($1::text IS NULL OR recipient ILIKE $1 OR subject ILIKE $1)
           AND ($2::text IS NULL OR template = $2)
           AND ($3::text IS NULL OR status = $3)
           AND ($4::text IS NULL OR category = $4)
           AND ($5::uuid IS NULL OR organization_id = $5)
           AND (
               $6::boolean IS NULL
               OR ($6 = true AND opened_at IS NOT NULL)
               OR ($6 = false AND opened_at IS NULL)
           )
        "#,
    )
    .bind(&search_pattern)
    .bind(&template)
    .bind(&status)
    .bind(&category)
    .bind(organization_id)
    .bind(opened)
    .fetch_one(&state.db)
    .await?;

    let data: Vec<EmailLogListItem> = sqlx::query_as(
        r#"
        SELECT id, created_at, recipient, subject, template, category, status,
               error_message, sent_at, opened_at, last_opened_at, open_count,
               organization_id
          FROM email_logs
         WHERE ($1::text IS NULL OR recipient ILIKE $1 OR subject ILIKE $1)
           AND ($2::text IS NULL OR template = $2)
           AND ($3::text IS NULL OR status = $3)
           AND ($4::text IS NULL OR category = $4)
           AND ($5::uuid IS NULL OR organization_id = $5)
           AND (
               $6::boolean IS NULL
               OR ($6 = true AND opened_at IS NOT NULL)
               OR ($6 = false AND opened_at IS NULL)
           )
         ORDER BY created_at DESC
         LIMIT $7 OFFSET $8
        "#,
    )
    .bind(&search_pattern)
    .bind(&template)
    .bind(&status)
    .bind(&category)
    .bind(organization_id)
    .bind(opened)
    .bind(limit)
    .bind(offset)
    .fetch_all(&state.db)
    .await?;

    Ok(ApiResponse::ok(EmailLogPage {
        data,
        meta: EmailLogPageMeta { total, page, limit },
    }))
}

/// Summary counts (total, sent, failed, opened, openRate).
pub async fn stats(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<EmailLogStats>> {
    auth.require_roles(&["super_admin"])?;

    let row: EmailStatsRow = sqlx::query_as(
        r#"
        SELECT COUNT(*)::bigint AS total,
               COUNT(*) FILTER (WHERE status = 'sent')::bigint AS sent,
               COUNT(*) FILTER (WHERE status = 'failed')::bigint AS failed,
               COUNT(*) FILTER (WHERE opened_at IS NOT NULL)::bigint AS opened
          FROM email_logs
        "#,
    )
    .fetch_one(&state.db)
    .await?;

    let open_rate = if row.sent > 0 {
        ((row.opened as f64 / row.sent as f64) * 100.0).round() as i64
    } else {
        0
    };

    Ok(ApiResponse::ok(EmailLogStats {
        total: row.total,
        sent: row.sent,
        failed: row.failed,
        opened: row.opened,
        open_rate,
    }))
}

/// Distinct non-null template names present in `email_logs`, sorted ascending.
pub async fn templates(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<String>>> {
    auth.require_roles(&["super_admin"])?;

    let rows: Vec<String> = sqlx::query_scalar(
        r#"
        SELECT DISTINCT template
          FROM email_logs
         WHERE template IS NOT NULL
         ORDER BY template ASC
        "#,
    )
    .fetch_all(&state.db)
    .await?;

    Ok(ApiResponse::ok(rows))
}

/// Fetches one email log entry with the tracking pixel stripped from `bodyHtml`.
pub async fn detail(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<EmailLogDetailView>> {
    auth.require_roles(&["super_admin"])?;

    let mut row: EmailLogDetailView = sqlx::query_as(
        r#"
        SELECT id, created_at, updated_at, organization_id, user_id, recipient,
               subject, template, category, status, error_message, sent_at,
               body_html, opened_at, last_opened_at, open_count, opened_user_agent,
               related_type, related_id, metadata
          FROM email_logs
         WHERE id = $1
         LIMIT 1
        "#,
    )
    .bind(id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::not_found("Email not found"))?;

    row.body_html = strip_pixel(row.body_html);
    Ok(ApiResponse::ok(row))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tracking_pixel_is_valid_gif89a() {
        assert_eq!(TRACKING_PIXEL.len(), 42);
        assert_eq!(&TRACKING_PIXEL[..6], b"GIF89a");
        assert_eq!(TRACKING_PIXEL[41], 0x3B);
    }

    #[test]
    fn inject_and_strip_pixel_round_trip() {
        let id = Uuid::nil();
        let original =
            "<html><body><p>Hello</p><img src=\"https://example.com/logo.png\" /></body></html>";
        let injected = inject_pixel(original, "https://api.example.com/", id);
        assert!(injected.contains(PIXEL_MARKER));
        assert!(injected.contains("/email-events/open/00000000-0000-0000-0000-000000000000.gif"));

        let stripped = strip_pixel(Some(injected)).expect("stripped html");
        assert_eq!(stripped, original);
    }

    #[test]
    fn strip_pixel_is_case_insensitive_and_utf8_safe() {
        let html = "<p>Héllo 🚀</p><IMG DATA-SOOCIFY-PIXEL=\"1\" src=\"x\" /><p>Done</p>";
        let stripped = strip_pixel(Some(html.to_string())).expect("stripped");
        assert_eq!(stripped, "<p>Héllo 🚀</p><p>Done</p>");
    }
}
