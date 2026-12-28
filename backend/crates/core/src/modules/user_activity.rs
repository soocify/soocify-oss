use axum::{
    body::Body,
    extract::{Query, State},
    http::{header, HeaderValue, StatusCode},
    response::Response,
    routing::get,
    Router,
};
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::PgPool;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    auth::AuthUser,
    error::{AppError, AppResult},
    response::ApiResponse,
    state::AppState,
};

const VALID_CATEGORIES: &[&str] = &[
    "security",
    "posts",
    "accounts",
    "media",
    "workspace",
    "other",
];

const ORG_EXPORT_LIMIT: i64 = 10_000;

/// Human-readable description of a recorded API action.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActivityDescription {
    pub title: String,
    pub category: &'static str,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ActivityPageMeta {
    pub total: i64,
    pub page: i64,
    pub limit: i64,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UserActivityItem {
    pub id: Uuid,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub user_id: Uuid,
    pub organization_id: Option<Uuid>,
    pub method: String,
    pub path: String,
    pub action: String,
    pub entity_type: Option<String>,
    pub entity_id: Option<String>,
    pub status_code: Option<i32>,
    pub ip_address: Option<String>,
    pub user_agent: Option<String>,
    pub details: Option<Value>,
    pub title: String,
    pub category: String,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UserActivityPage {
    pub data: Vec<UserActivityItem>,
    pub meta: ActivityPageMeta,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct OrganizationActivityActor {
    pub id: Uuid,
    pub name: String,
    pub email: Option<String>,
    pub avatar_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct OrganizationActivityEntry {
    pub id: Uuid,
    pub title: String,
    pub category: String,
    pub entity_type: Option<String>,
    pub entity_id: Option<String>,
    pub ip_address: Option<String>,
    pub user_agent: Option<String>,
    pub created_at: DateTime<Utc>,
    pub user: OrganizationActivityActor,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct OrganizationActivityPage {
    pub data: Vec<OrganizationActivityEntry>,
    pub meta: ActivityPageMeta,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct OrganizationActivityPerson {
    pub id: Uuid,
    pub name: String,
    pub email: String,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListMyActivityQuery {
    pub page: Option<String>,
    pub limit: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganizationActivityQuery {
    pub page: Option<String>,
    pub limit: Option<String>,
    pub user_id: Option<String>,
    pub category: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
}

/// Input payload for writing a new activity row.
#[derive(Debug, Clone)]
pub struct RecordActivityInput {
    pub user_id: Uuid,
    pub organization_id: Option<Uuid>,
    pub method: String,
    pub path: String,
    pub entity_type: Option<String>,
    pub entity_id: Option<String>,
    pub status_code: Option<i32>,
    pub ip_address: Option<String>,
    pub user_agent: Option<String>,
    pub details: Option<Value>,
}

#[derive(sqlx::FromRow)]
struct UserActivityRow {
    id: Uuid,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    user_id: Uuid,
    organization_id: Option<Uuid>,
    method: String,
    path: String,
    action: String,
    entity_type: Option<String>,
    entity_id: Option<String>,
    status_code: Option<i32>,
    ip_address: Option<String>,
    user_agent: Option<String>,
    details: Option<Value>,
}

#[derive(sqlx::FromRow)]
struct OrgActivityRow {
    id: Uuid,
    user_id: Uuid,
    method: String,
    path: String,
    entity_type: Option<String>,
    entity_id: Option<String>,
    ip_address: Option<String>,
    user_agent: Option<String>,
    created_at: DateTime<Utc>,
    first_name: Option<String>,
    last_name: Option<String>,
    email: Option<String>,
    avatar_url: Option<String>,
}

#[derive(sqlx::FromRow)]
struct DistinctRouteRow {
    method: String,
    path: String,
}

struct ParsedOrgFilters {
    user_id: Option<Uuid>,
    category: Option<String>,
    from: Option<DateTime<Utc>>,
    to: Option<DateTime<Utc>>,
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/activity", get(list_my_activity))
        .route("/activity/organization", get(list_organization_activity))
        .route(
            "/activity/organization/people",
            get(list_organization_people),
        )
        .route(
            "/activity/organization/export",
            get(export_organization_activity),
        )
}

fn parse_positive_i64(raw: Option<&str>, default: i64) -> i64 {
    raw.map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|s| s.parse::<i64>().ok())
        .filter(|&n| n > 0)
        .unwrap_or(default)
}

fn parse_date_param(raw: Option<&str>) -> AppResult<Option<DateTime<Utc>>> {
    let Some(trimmed) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if let Ok(dt) = DateTime::parse_from_rfc3339(trimmed) {
        return Ok(Some(dt.with_timezone(&Utc)));
    }
    if let Ok(date) = NaiveDate::parse_from_str(trimmed, "%Y-%m-%d") {
        if let Some(naive_dt) = date.and_hms_opt(0, 0, 0) {
            return Ok(Some(DateTime::from_naive_utc_and_offset(naive_dt, Utc)));
        }
    }
    Err(AppError::bad_request(format!("Not a date: {trimmed}")))
}

fn parse_org_filters(query: &OrganizationActivityQuery) -> AppResult<ParsedOrgFilters> {
    let user_id = match query
        .user_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => {
            Some(Uuid::parse_str(raw).map_err(|_| AppError::bad_request("Unknown person."))?)
        }
        None => None,
    };

    let category = match query
        .category
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => {
            if !VALID_CATEGORIES.contains(&raw) {
                return Err(AppError::bad_request("Unknown category."));
            }
            Some(raw.to_string())
        }
        None => None,
    };

    let from = parse_date_param(query.from.as_deref())?;
    let to = parse_date_param(query.to.as_deref())?;

    Ok(ParsedOrgFilters {
        user_id,
        category,
        from,
        to,
    })
}

fn humanise_resource(segment: &str) -> String {
    match segment {
        "" => "item".to_string(),
        "categories" => "category".to_string(),
        "content-categories" => "content category".to_string(),
        "social-accounts" => "social account".to_string(),
        "media" => "media item".to_string(),
        "analytics" => "analytics".to_string(),
        other => {
            let spaced = other.replace('-', " ");
            if let Some(stem) = spaced.strip_suffix("ies") {
                format!("{stem}y")
            } else if let Some(stem) = spaced.strip_suffix('s').filter(|_| !spaced.ends_with("ss"))
            {
                stem.to_string()
            } else {
                spaced
            }
        }
    }
}

/// Converts a recorded `METHOD` + route `path` into a human-friendly title and category.
pub fn describe_activity(method: &str, path: &str) -> ActivityDescription {
    let exact: Option<(&'static str, &'static str)> = match (method, path) {
        // Signing in and account security
        ("POST", "auth/login") => Some(("Signed in", "security")),
        ("POST", "auth/logout") => Some(("Signed out", "security")),
        ("POST", "auth/refresh") => Some(("Session renewed", "security")),
        ("POST", "auth/register") => Some(("Created your account", "security")),
        ("POST", "auth/register/request-otp") => {
            Some(("Requested a verification code", "security"))
        }
        ("POST", "auth/register/verify-otp") => {
            Some(("Verified your email and created your account", "security"))
        }
        ("POST", "auth/change-password") => Some(("Changed your password", "security")),
        ("POST", "auth/forgot-password") => Some(("Requested a password reset", "security")),
        ("POST", "auth/reset-password") => Some(("Reset your password", "security")),
        ("PATCH", "auth/security-settings") => Some(("Updated your security settings", "security")),
        ("POST", "auth/2fa/setup") => Some(("Started two-factor setup", "security")),
        ("POST", "auth/2fa/enable") => Some(("Turned on two-factor authentication", "security")),
        ("POST", "auth/2fa/disable") => Some(("Turned off two-factor authentication", "security")),
        ("DELETE", "auth/sessions/others") => Some(("Signed out all other devices", "security")),
        ("DELETE", "auth/sessions/:id") | ("DELETE", "auth/sessions/{id}") => {
            Some(("Signed out a device", "security"))
        }
        ("POST", "auth/switch-organization") => Some(("Switched workspace", "workspace")),

        // Posts
        ("POST", "posts") => Some(("Created a post", "posts")),
        ("POST", "posts/schedule") => Some(("Scheduled a post", "posts")),
        ("PATCH", "posts/scheduled/:postId") | ("PATCH", "posts/scheduled/{postId}") => {
            Some(("Edited a scheduled post", "posts"))
        }
        ("DELETE", "posts/scheduled/:postId") | ("DELETE", "posts/scheduled/{postId}") => {
            Some(("Deleted a scheduled post", "posts"))
        }
        ("PATCH", "posts/:postId") | ("PATCH", "posts/{postId}") => {
            Some(("Edited a post", "posts"))
        }
        ("POST", "posts/:postId/publish") | ("POST", "posts/{postId}/publish") => {
            Some(("Published a post", "posts"))
        }
        ("POST", "posts/:postId/submit-approval") | ("POST", "posts/{postId}/submit-approval") => {
            Some(("Sent a post for approval", "posts"))
        }
        ("POST", "posts/:postId/approve") | ("POST", "posts/{postId}/approve") => {
            Some(("Approved a post", "posts"))
        }
        ("POST", "posts/:postId/reject") | ("POST", "posts/{postId}/reject") => {
            Some(("Rejected a post", "posts"))
        }
        ("POST", "posts/:postId/video") | ("POST", "posts/{postId}/video") => {
            Some(("Added a video to a post", "posts"))
        }
        ("POST", "posts/:postId/cancel") | ("POST", "posts/{postId}/cancel") => {
            Some(("Cancelled a post", "posts"))
        }

        // Inbox leads
        ("POST", "inbox/leads") => Some(("Added a lead", "workspace")),
        ("POST", "inbox/threads/:id/lead") | ("POST", "inbox/threads/{id}/lead") => {
            Some(("Saved a conversation as a lead", "workspace"))
        }
        ("PATCH", "inbox/leads/:id") | ("PATCH", "inbox/leads/{id}") => {
            Some(("Updated a lead", "workspace"))
        }
        ("DELETE", "inbox/leads/:id") | ("DELETE", "inbox/leads/{id}") => {
            Some(("Deleted a lead", "workspace"))
        }
        ("GET", "inbox/leads/export") => Some(("Downloaded leads", "workspace")),
        ("PATCH", "inbox/leads/settings") => Some(("Changed lead capture settings", "workspace")),

        // Inbox email
        ("POST", "inbox/email/accounts") => Some(("Connected a mailbox", "workspace")),
        ("PATCH", "inbox/email/accounts/:id") | ("PATCH", "inbox/email/accounts/{id}") => {
            Some(("Changed a mailbox", "workspace"))
        }
        ("DELETE", "inbox/email/accounts/:id") | ("DELETE", "inbox/email/accounts/{id}") => {
            Some(("Disconnected a mailbox", "workspace"))
        }
        ("POST", "inbox/email/send") => Some(("Sent an email", "workspace")),
        ("POST", "inbox/email/accounts/:id/import")
        | ("POST", "inbox/email/accounts/{id}/import") => {
            Some(("Imported past emails", "workspace"))
        }
        ("DELETE", "inbox/email/accounts/:id/import")
        | ("DELETE", "inbox/email/accounts/{id}/import") => {
            Some(("Stopped an email import", "workspace"))
        }
        ("POST", "inbox/email/draft") => Some(("Wrote an email with AI", "workspace")),

        // Connected social accounts
        ("POST", "social-accounts") => Some(("Connected a social account", "accounts")),
        ("DELETE", "social-accounts/:id") | ("DELETE", "social-accounts/{id}") => {
            Some(("Disconnected a social account", "accounts"))
        }
        ("POST", "social-accounts/facebook/connect-page") => {
            Some(("Connected a Facebook Page", "accounts"))
        }
        ("POST", "social-accounts/instagram/via-facebook")
        | ("POST", "social-accounts/instagram/connect-account")
        | ("POST", "social-accounts/instagram/save-selected-account") => {
            Some(("Connected an Instagram account", "accounts"))
        }
        ("POST", "social-accounts/linkedin/connect-account")
        | ("POST", "social-accounts/linkedin/save-selected-account") => {
            Some(("Connected a LinkedIn account", "accounts"))
        }
        ("POST", "social-accounts/bluesky/connect") => {
            Some(("Connected a Bluesky account", "accounts"))
        }
        ("POST", "social-accounts/whatsapp/connect") => Some(("Connected WhatsApp", "accounts")),
        ("POST", "social-accounts/:platform/manual-connect")
        | ("POST", "social-accounts/{platform}/manual-connect") => {
            Some(("Connected an account manually", "accounts"))
        }
        ("POST", "social-accounts/:id/refresh") | ("POST", "social-accounts/{id}/refresh") => {
            Some(("Refreshed an account connection", "accounts"))
        }
        ("POST", "social-accounts/:id/validate") | ("POST", "social-accounts/{id}/validate") => {
            Some(("Checked an account connection", "accounts"))
        }
        ("POST", "social-accounts/:id/sync") | ("POST", "social-accounts/{id}/sync") => {
            Some(("Synced an account", "accounts"))
        }
        ("POST", "social-accounts/:id/sync-posts")
        | ("POST", "social-accounts/{id}/sync-posts") => {
            Some(("Imported posts from an account", "accounts"))
        }
        ("POST", "social-accounts/sync/all") => Some(("Synced all connected accounts", "accounts")),
        ("POST", "social-accounts/post") | ("POST", "social-accounts/posts/create") => {
            Some(("Published to a social account", "posts"))
        }
        ("POST", "social-accounts/snapshot")
        | ("POST", "social-accounts/:id/snapshot")
        | ("POST", "social-accounts/{id}/snapshot") => {
            Some(("Recorded an account snapshot", "accounts"))
        }

        // Media
        ("POST", "media/upload") => Some(("Uploaded a file", "media")),
        ("POST", "media/upload-multiple") => Some(("Uploaded files", "media")),
        ("DELETE", "media/file")
        | ("DELETE", "media/files/:subdir/:filename")
        | ("DELETE", "media/files/{subdir}/{filename}") => Some(("Deleted a file", "media")),
        ("POST", "media/templates") => Some(("Saved a template", "media")),
        ("POST", "media/templates/:id") | ("POST", "media/templates/{id}") => {
            Some(("Updated a template", "media"))
        }
        ("DELETE", "media/templates/:id") | ("DELETE", "media/templates/{id}") => {
            Some(("Deleted a template", "media"))
        }
        ("POST", "media/captions/transcribe") => Some(("Generated captions", "media")),
        ("POST", "media/captions/translate") => Some(("Translated captions", "media")),
        ("POST", "media/captions/burn") => Some(("Added captions to a video", "media")),
        ("POST", "media/video/variants") => Some(("Created video variants", "media")),
        ("POST", "media/video/trim") => Some(("Trimmed a video", "media")),
        ("POST", "media/video/cover") => Some(("Changed a video cover", "media")),
        ("POST", "media/video/filmstrip") => Some(("Generated a video preview", "media")),
        ("POST", "media/stock/import") => Some(("Imported a stock file", "media")),
        ("POST", "media/audio/import") => Some(("Imported audio", "media")),
        ("POST", "media/music") => Some(("Added a music track", "media")),
        ("DELETE", "media/music/:id") | ("DELETE", "media/music/{id}") => {
            Some(("Removed a music track", "media"))
        }

        // Workspace and people
        ("POST", "invitations") => Some(("Invited someone to the workspace", "workspace")),
        ("POST", "organizations") => Some(("Created a workspace", "workspace")),
        ("POST", "branding") => Some(("Updated branding", "workspace")),
        _ => None,
    };

    if let Some((title, category)) = exact {
        return ActivityDescription {
            title: title.to_string(),
            category,
        };
    }

    let first_segment = path.split('/').next().unwrap_or("");
    let resource = humanise_resource(first_segment);
    let verb = match method {
        "DELETE" => "Deleted",
        "POST" => "Created",
        _ => "Updated",
    };
    let article = if matches!(
        resource.chars().next().map(|c| c.to_ascii_lowercase()),
        Some('a' | 'e' | 'i' | 'o' | 'u')
    ) {
        "an"
    } else {
        "a"
    };

    let category = if path.starts_with("auth") {
        "security"
    } else if path.starts_with("posts") {
        "posts"
    } else if path.starts_with("social-accounts") {
        "accounts"
    } else if path.starts_with("media") {
        "media"
    } else if path.starts_with("organizations")
        || path.starts_with("invitations")
        || path.starts_with("branding")
    {
        "workspace"
    } else {
        "other"
    };

    ActivityDescription {
        title: format!("{verb} {article} {resource}"),
        category,
    }
}

fn to_org_entry(row: OrgActivityRow) -> OrganizationActivityEntry {
    let desc = describe_activity(&row.method, &row.path);
    let combined_name = [
        row.first_name.as_deref().unwrap_or("").trim(),
        row.last_name.as_deref().unwrap_or("").trim(),
    ]
    .into_iter()
    .filter(|s| !s.is_empty())
    .collect::<Vec<_>>()
    .join(" ");

    let name = if !combined_name.is_empty() {
        combined_name
    } else if let Some(email) = row.email.as_deref().filter(|s| !s.trim().is_empty()) {
        email.to_string()
    } else {
        "Former member".to_string()
    };

    OrganizationActivityEntry {
        id: row.id,
        title: desc.title,
        category: desc.category.to_string(),
        entity_type: row.entity_type,
        entity_id: row.entity_id,
        ip_address: row.ip_address,
        user_agent: row.user_agent,
        created_at: row.created_at,
        user: OrganizationActivityActor {
            id: row.user_id,
            name,
            email: row.email,
            avatar_url: row.avatar_url,
        },
    }
}

async fn resolve_category_actions(
    db: &PgPool,
    organization_id: Uuid,
    category: Option<&str>,
) -> AppResult<Option<Vec<String>>> {
    let Some(cat) = category else {
        return Ok(None);
    };

    let routes: Vec<DistinctRouteRow> = sqlx::query_as(
        r#"
        SELECT DISTINCT method, path
          FROM user_activities
         WHERE organization_id = $1
        "#,
    )
    .bind(organization_id)
    .fetch_all(db)
    .await?;

    let keys = routes
        .into_iter()
        .filter(|r| describe_activity(&r.method, &r.path).category == cat)
        .map(|r| format!("{} {}", r.method, r.path))
        .collect::<Vec<_>>();

    Ok(Some(keys))
}

fn csv_cell(value: &str) -> String {
    let guarded = if value.starts_with(['=', '+', '-', '@', '\t', '\r']) {
        format!("'{value}")
    } else {
        value.to_string()
    };
    format!("\"{}\"", guarded.replace('"', "\"\""))
}

/// Returns the signed-in user's own activity history, newest first.
pub async fn list_my_activity(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<ListMyActivityQuery>,
) -> AppResult<ApiResponse<UserActivityPage>> {
    let page = parse_positive_i64(query.page.as_deref(), 1);
    let limit = parse_positive_i64(query.limit.as_deref(), 25).clamp(1, 100);
    let offset = (page - 1) * limit;

    let total: i64 = sqlx::query_scalar(
        r#"
        SELECT COUNT(*)::bigint
          FROM user_activities
         WHERE user_id = $1
        "#,
    )
    .bind(auth.id)
    .fetch_one(&state.db)
    .await?;

    let rows: Vec<UserActivityRow> = sqlx::query_as(
        r#"
        SELECT id, created_at, updated_at, user_id, organization_id, method, path,
               action, entity_type, entity_id, status_code,
               ip_address::text AS ip_address, user_agent, details
          FROM user_activities
         WHERE user_id = $1
         ORDER BY created_at DESC
         LIMIT $2 OFFSET $3
        "#,
    )
    .bind(auth.id)
    .bind(limit)
    .bind(offset)
    .fetch_all(&state.db)
    .await?;

    let data = rows
        .into_iter()
        .map(|row| {
            let desc = describe_activity(&row.method, &row.path);
            UserActivityItem {
                id: row.id,
                created_at: row.created_at,
                updated_at: row.updated_at,
                user_id: row.user_id,
                organization_id: row.organization_id,
                method: row.method,
                path: row.path,
                action: row.action,
                entity_type: row.entity_type,
                entity_id: row.entity_id,
                status_code: row.status_code,
                ip_address: row.ip_address,
                user_agent: row.user_agent,
                details: row.details,
                title: desc.title,
                category: desc.category.to_string(),
            }
        })
        .collect();

    Ok(ApiResponse::ok(UserActivityPage {
        data,
        meta: ActivityPageMeta { total, page, limit },
    }))
}

/// Returns workspace-scoped activity for organization admins, excluding personal security actions.
pub async fn list_organization_activity(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<OrganizationActivityQuery>,
) -> AppResult<ApiResponse<OrganizationActivityPage>> {
    auth.require_roles(&["super_admin", "admin"])?;

    let page = parse_positive_i64(query.page.as_deref(), 1);
    let limit = parse_positive_i64(query.limit.as_deref(), 50).clamp(1, 200);
    let offset = (page - 1) * limit;
    let filters = parse_org_filters(&query)?;

    let allowed_actions =
        resolve_category_actions(&state.db, auth.organization_id, filters.category.as_deref())
            .await?;

    if matches!(allowed_actions.as_deref(), Some([])) {
        return Ok(ApiResponse::ok(OrganizationActivityPage {
            data: Vec::new(),
            meta: ActivityPageMeta {
                total: 0,
                page,
                limit,
            },
        }));
    }

    let total: i64 = sqlx::query_scalar(
        r#"
        SELECT COUNT(*)::bigint
          FROM user_activities a
         WHERE a.organization_id = $1
           AND a.path NOT LIKE 'auth/2fa%'
           AND a.path NOT LIKE 'auth/change-password%'
           AND a.path NOT LIKE 'auth/security-settings%'
           AND a.path NOT LIKE 'auth/sessions%'
           AND a.path NOT LIKE 'auth/logout%'
           AND a.path NOT LIKE 'auth/refresh%'
           AND a.path NOT LIKE 'users/me%'
           AND a.path NOT LIKE 'emails%'
           AND a.path NOT LIKE 'notifications%'
           AND ($2::uuid IS NULL OR a.user_id = $2)
           AND ($3::timestamptz IS NULL OR a.created_at >= $3)
           AND ($4::timestamptz IS NULL OR a.created_at <= $4)
           AND ($5::text[] IS NULL OR a.action = ANY($5))
        "#,
    )
    .bind(auth.organization_id)
    .bind(filters.user_id)
    .bind(filters.from)
    .bind(filters.to)
    .bind(&allowed_actions)
    .fetch_one(&state.db)
    .await?;

    let rows: Vec<OrgActivityRow> = sqlx::query_as(
        r#"
        SELECT a.id,
               a.user_id,
               a.method,
               a.path,
               a.entity_type,
               a.entity_id,
               a.ip_address::text AS ip_address,
               a.user_agent,
               a.created_at,
               u.first_name,
               u.last_name,
               u.email,
               u.avatar_url
          FROM user_activities a
          LEFT JOIN users u ON u.id = a.user_id
         WHERE a.organization_id = $1
           AND a.path NOT LIKE 'auth/2fa%'
           AND a.path NOT LIKE 'auth/change-password%'
           AND a.path NOT LIKE 'auth/security-settings%'
           AND a.path NOT LIKE 'auth/sessions%'
           AND a.path NOT LIKE 'auth/logout%'
           AND a.path NOT LIKE 'auth/refresh%'
           AND a.path NOT LIKE 'users/me%'
           AND a.path NOT LIKE 'emails%'
           AND a.path NOT LIKE 'notifications%'
           AND ($2::uuid IS NULL OR a.user_id = $2)
           AND ($3::timestamptz IS NULL OR a.created_at >= $3)
           AND ($4::timestamptz IS NULL OR a.created_at <= $4)
           AND ($5::text[] IS NULL OR a.action = ANY($5))
         ORDER BY a.created_at DESC
         LIMIT $6 OFFSET $7
        "#,
    )
    .bind(auth.organization_id)
    .bind(filters.user_id)
    .bind(filters.from)
    .bind(filters.to)
    .bind(&allowed_actions)
    .bind(limit)
    .bind(offset)
    .fetch_all(&state.db)
    .await?;

    let data = rows.into_iter().map(to_org_entry).collect();

    Ok(ApiResponse::ok(OrganizationActivityPage {
        data,
        meta: ActivityPageMeta { total, page, limit },
    }))
}

/// Lists people who have recorded activity in the caller's workspace (for filter dropdowns).
pub async fn list_organization_people(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<OrganizationActivityPerson>>> {
    auth.require_roles(&["super_admin", "admin"])?;

    let rows: Vec<OrganizationActivityPerson> = sqlx::query_as(
        r#"
        SELECT u.id,
               TRIM(CONCAT(u.first_name, ' ', u.last_name)) AS name,
               u.email
          FROM user_activities a
          JOIN users u ON u.id = a.user_id
         WHERE a.organization_id = $1
         GROUP BY u.id, u.first_name, u.last_name, u.email
         ORDER BY name ASC
        "#,
    )
    .bind(auth.organization_id)
    .fetch_all(&state.db)
    .await?;

    Ok(ApiResponse::ok(rows))
}

/// Downloads filtered workspace activity as UTF-8 CSV (with BOM), capped at 10,000 rows.
pub async fn export_organization_activity(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<OrganizationActivityQuery>,
) -> AppResult<Response> {
    auth.require_roles(&["super_admin", "admin"])?;
    let filters = parse_org_filters(&query)?;

    let allowed_actions =
        resolve_category_actions(&state.db, auth.organization_id, filters.category.as_deref())
            .await?;

    let rows: Vec<OrgActivityRow> = if matches!(allowed_actions.as_deref(), Some([])) {
        Vec::new()
    } else {
        sqlx::query_as(
            r#"
            SELECT a.id,
                   a.user_id,
                   a.method,
                   a.path,
                   a.entity_type,
                   a.entity_id,
                   a.ip_address::text AS ip_address,
                   a.user_agent,
                   a.created_at,
                   u.first_name,
                   u.last_name,
                   u.email,
                   u.avatar_url
              FROM user_activities a
              LEFT JOIN users u ON u.id = a.user_id
             WHERE a.organization_id = $1
               AND a.path NOT LIKE 'auth/2fa%'
               AND a.path NOT LIKE 'auth/change-password%'
               AND a.path NOT LIKE 'auth/security-settings%'
               AND a.path NOT LIKE 'auth/sessions%'
               AND a.path NOT LIKE 'auth/logout%'
               AND a.path NOT LIKE 'auth/refresh%'
               AND a.path NOT LIKE 'users/me%'
               AND a.path NOT LIKE 'emails%'
               AND a.path NOT LIKE 'notifications%'
               AND ($2::uuid IS NULL OR a.user_id = $2)
               AND ($3::timestamptz IS NULL OR a.created_at >= $3)
               AND ($4::timestamptz IS NULL OR a.created_at <= $4)
               AND ($5::text[] IS NULL OR a.action = ANY($5))
             ORDER BY a.created_at DESC
             LIMIT $6
            "#,
        )
        .bind(auth.organization_id)
        .bind(filters.user_id)
        .bind(filters.from)
        .bind(filters.to)
        .bind(&allowed_actions)
        .bind(ORG_EXPORT_LIMIT)
        .fetch_all(&state.db)
        .await?
    };

    let mut lines = Vec::with_capacity(rows.len() + 1);
    lines.push(
        [
            "Time (UTC)",
            "Person",
            "Email",
            "Action",
            "Category",
            "IP address",
            "Device",
        ]
        .into_iter()
        .map(csv_cell)
        .collect::<Vec<_>>()
        .join(","),
    );

    for raw in rows {
        let entry = to_org_entry(raw);
        let ts = entry.created_at.to_rfc3339();
        let email = entry.user.email.as_deref().unwrap_or("");
        let ip = entry.ip_address.as_deref().unwrap_or("");
        let ua = entry.user_agent.as_deref().unwrap_or("");
        lines.push(
            [
                ts.as_str(),
                entry.user.name.as_str(),
                email,
                entry.title.as_str(),
                entry.category.as_str(),
                ip,
                ua,
            ]
            .into_iter()
            .map(csv_cell)
            .collect::<Vec<_>>()
            .join(","),
        );
    }

    let payload = format!("\u{FEFF}{}", lines.join("\n"));
    let mut resp = Response::new(Body::from(payload));
    *resp.status_mut() = StatusCode::OK;
    let headers = resp.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/csv; charset=utf-8"),
    );
    headers.insert(
        header::CONTENT_DISPOSITION,
        HeaderValue::from_static("attachment; filename=\"team-activity.csv\""),
    );

    Ok(resp)
}

/// Inserts a user activity record, logging and swallowing any DB error so recording never
/// fails the user action.
pub async fn record_activity(db: &PgPool, input: RecordActivityInput) {
    let action: String = format!("{} {}", input.method, input.path)
        .chars()
        .take(220)
        .collect();
    let user_agent = input
        .user_agent
        .map(|ua| ua.chars().take(300).collect::<String>());

    let res = sqlx::query(
        r#"
        INSERT INTO user_activities (
            user_id, organization_id, method, path, action,
            entity_type, entity_id, status_code, ip_address, user_agent, details
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::inet, $10, $11)
        "#,
    )
    .bind(input.user_id)
    .bind(input.organization_id)
    .bind(input.method)
    .bind(input.path)
    .bind(action)
    .bind(input.entity_type)
    .bind(input.entity_id)
    .bind(input.status_code)
    .bind(input.ip_address)
    .bind(user_agent)
    .bind(input.details)
    .execute(db)
    .await;

    if let Err(err) = res {
        tracing::error!(error = %err, "Could not record user activity");
    }
}

/// Deletes activity rows older than `retention_days` days.
pub async fn prune_old_activities(db: &PgPool, retention_days: i64) -> Result<u64, sqlx::Error> {
    let res = sqlx::query(
        r#"
        DELETE FROM user_activities
         WHERE created_at < NOW() - ($1::bigint * INTERVAL '1 day')
        "#,
    )
    .bind(retention_days)
    .execute(db)
    .await?;
    Ok(res.rows_affected())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn describes_known_and_fallback_routes() {
        let login = describe_activity("POST", "auth/login");
        assert_eq!(login.title, "Signed in");
        assert_eq!(login.category, "security");

        let post = describe_activity("POST", "posts/schedule");
        assert_eq!(post.title, "Scheduled a post");
        assert_eq!(post.category, "posts");

        let fallback = describe_activity("PATCH", "content-categories/123");
        assert_eq!(fallback.title, "Updated a content category");
        assert_eq!(fallback.category, "other");
    }

    #[test]
    fn csv_cell_escapes_quotes_and_formulas() {
        assert_eq!(csv_cell("plain"), "\"plain\"");
        assert_eq!(csv_cell("a \"quoted\" b"), "\"a \"\"quoted\"\" b\"");
        assert_eq!(csv_cell("=CMD()"), "\"'=CMD()\"");
        assert_eq!(csv_cell("+123"), "\"'+123\"");
    }
}
