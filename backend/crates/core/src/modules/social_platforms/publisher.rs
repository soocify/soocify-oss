use std::time::Instant;

use serde::Serialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{
    error::{AppError, AppResult},
    modules::sync_logs::{record_sync_log, RecordSyncLogInput},
    state::AppState,
};

use super::types::{platform_http_client, AccountCredentials, PublishPayload};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformPublishResult {
    pub post_platform_id: Uuid,
    pub social_account_id: Option<Uuid>,
    pub platform: String,
    pub account_name: String,
    pub success: bool,
    pub external_post_id: Option<String>,
    pub published_url: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishPostSummary {
    pub post_id: Uuid,
    pub status: String,
    pub total: usize,
    pub succeeded: usize,
    pub failed: usize,
    pub results: Vec<PlatformPublishResult>,
}

#[derive(Debug, sqlx::FromRow)]
struct PostPublishRow {
    id: Uuid,
    organization_id: Uuid,
    created_by: Option<Uuid>,
    title: Option<String>,
    content: Option<String>,
    content_type: String,
    media_urls: Option<Vec<String>>,
    hashtags: Option<Vec<String>>,
    mentions: Option<Vec<String>>,
    link_url: Option<String>,
    first_comment: Option<String>,
    metadata: Value,
}

#[derive(Debug, sqlx::FromRow)]
struct PostPlatformTargetRow {
    id: Uuid,
    social_account_id: Option<Uuid>,
    platform_specific_content: Option<String>,
    platform_post_id: Option<String>,
    publish_status: Option<String>,
}

/// Computes the aggregate `posts.status` from the enabled platform rows of a post.
pub fn compute_aggregate_status(total_enabled: usize, published_count: usize) -> &'static str {
    if total_enabled > 0 && published_count >= total_enabled {
        "published"
    } else if published_count > 0 {
        "partially_published"
    } else {
        "failed"
    }
}

/// Cross-tenant guard: refuses to publish, edit, or delete through a social account that
/// belongs to a different organization than the post.
pub fn enforce_same_organization(
    post_org_id: Uuid,
    account_org_id: Uuid,
    post_id: Uuid,
    social_account_id: Uuid,
) -> AppResult<()> {
    if account_org_id != post_org_id {
        tracing::error!(
            post_id = %post_id,
            post_org_id = %post_org_id,
            social_account_id = %social_account_id,
            account_org_id = %account_org_id,
            "Refused cross-tenant social platform operation"
        );
        return Err(AppError::forbidden(
            "Social account does not belong to this organization",
        ));
    }
    Ok(())
}

fn decrypt_account_tokens(mut account: AccountCredentials) -> AccountCredentials {
    account.access_token = account
        .access_token
        .as_deref()
        .map(crate::crypto::decrypt_token);
    account.refresh_token = account
        .refresh_token
        .as_deref()
        .map(crate::crypto::decrypt_token);
    account
}

fn resolve_post_label(post: &PostPublishRow) -> String {
    if let Some(title) = post
        .title
        .as_deref()
        .map(str::trim)
        .filter(|t| !t.is_empty() && *t != "Untitled Post")
    {
        return title.chars().take(80).collect();
    }
    if let Some(line) = post
        .content
        .as_deref()
        .unwrap_or("")
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
    {
        return line.chars().take(60).collect();
    }
    "Post".to_string()
}

fn append_missing_mentions(content: &str, mentions: &[String]) -> String {
    let base = content.trim();
    let lower_base = base.to_ascii_lowercase();
    let mut missing = Vec::new();
    for raw in mentions {
        let cleaned = raw.trim().trim_start_matches('@');
        if cleaned.is_empty() {
            continue;
        }
        let handle = format!("@{cleaned}");
        if !lower_base.contains(&handle.to_ascii_lowercase())
            && !missing
                .iter()
                .any(|m: &String| m.eq_ignore_ascii_case(&handle))
        {
            missing.push(handle);
        }
    }
    if missing.is_empty() {
        base.to_string()
    } else if base.is_empty() {
        missing.join(" ")
    } else {
        format!("{base}\n\n{}", missing.join(" "))
    }
}

async fn load_post(
    state: &AppState,
    post_id: Uuid,
    organization_id: Uuid,
) -> AppResult<PostPublishRow> {
    sqlx::query_as(
        r#"
        SELECT id, organization_id, created_by, title, content,
               content_type::text AS content_type, media_urls, hashtags, mentions,
               link_url, first_comment, metadata
          FROM posts
         WHERE id = $1 AND organization_id = $2
         LIMIT 1
        "#,
    )
    .bind(post_id)
    .bind(organization_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::not_found("Post not found"))
}

async fn load_account_by_id(
    state: &AppState,
    social_account_id: Uuid,
) -> AppResult<Option<AccountCredentials>> {
    let row: Option<AccountCredentials> = sqlx::query_as(
        r#"
        SELECT id, organization_id, platform::text AS platform, account_id, account_name,
               access_token, refresh_token, token_expires_at, metadata, is_active, needs_reconnect
          FROM social_accounts
         WHERE id = $1
         LIMIT 1
        "#,
    )
    .bind(social_account_id)
    .fetch_optional(&state.db)
    .await?;

    Ok(row)
}

async fn mark_platform_failed(
    state: &AppState,
    post_platform_id: Uuid,
    error_message: &str,
) -> AppResult<()> {
    sqlx::query(
        r#"
        UPDATE post_platforms
           SET publish_status = 'failed'::post_platforms_publish_status_enum,
               error_message = $2,
               last_attempt_at = NOW(),
               retry_count = retry_count + 1,
               updated_at = NOW()
         WHERE id = $1
        "#,
    )
    .bind(post_platform_id)
    .bind(error_message)
    .execute(&state.db)
    .await?;
    Ok(())
}

async fn mark_platform_published(
    state: &AppState,
    post_platform_id: Uuid,
    external_post_id: &str,
    published_url: Option<&str>,
) -> AppResult<()> {
    sqlx::query(
        r#"
        UPDATE post_platforms
           SET publish_status = 'published'::post_platforms_publish_status_enum,
               platform_post_id = $2,
               published_url = $3,
               published_at = NOW(),
               error_message = NULL,
               last_attempt_at = NOW(),
               updated_at = NOW()
         WHERE id = $1
        "#,
    )
    .bind(post_platform_id)
    .bind(external_post_id)
    .bind(published_url)
    .execute(&state.db)
    .await?;
    Ok(())
}

async fn insert_publish_notification(
    state: &AppState,
    post: &PostPublishRow,
    status: &str,
    succeeded: usize,
    failed: usize,
) {
    let Some(user_id) = post.created_by else {
        return;
    };

    let label = resolve_post_label(post);
    let (notif_type, title, body) = match status {
        "published" => (
            "post_published",
            "Post published",
            format!("\"{label}\" was published to {succeeded} channel(s)."),
        ),
        "partially_published" => (
            "post_partially_published",
            "Post partially published",
            format!(
                "\"{label}\" published to {succeeded} channel(s), but failed on {failed} channel(s)."
            ),
        ),
        _ => (
            "post_publish_failed",
            "Post publishing failed",
            format!("\"{label}\" failed to publish on {failed} channel(s)."),
        ),
    };

    let link = format!("/posts/{}", post.id);
    let metadata = json!({
        "postId": post.id,
        "status": status,
        "succeeded": succeeded,
        "failed": failed,
    });

    let res = sqlx::query(
        r#"
        INSERT INTO in_app_notifications (
            organization_id, user_id, type, title, body, link, metadata
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        "#,
    )
    .bind(post.organization_id)
    .bind(user_id)
    .bind(notif_type)
    .bind(title)
    .bind(body)
    .bind(link)
    .bind(metadata)
    .execute(&state.db)
    .await;

    if let Err(err) = res {
        tracing::warn!(
            post_id = %post.id,
            error = %err,
            "Failed to insert in-app notification for post publish"
        );
    }
}

/// Publishes a post to all enabled unpublished `post_platforms` targets, enforcing tenant
/// isolation, updating per-channel and aggregate post statuses, writing `channel_sync_logs`,
/// inserting an in-app notification, and broadcasting an `org:changed` realtime event.
pub async fn publish_post(
    state: &AppState,
    post_id: Uuid,
    organization_id: Uuid,
) -> AppResult<PublishPostSummary> {
    let post = load_post(state, post_id, organization_id).await?;

    let all_targets: Vec<PostPlatformTargetRow> = sqlx::query_as(
        r#"
        SELECT id, social_account_id, platform_specific_content,
               platform_post_id, publish_status::text AS publish_status
          FROM post_platforms
         WHERE post_id = $1 AND is_enabled = true
         ORDER BY created_at ASC
        "#,
    )
    .bind(post_id)
    .fetch_all(&state.db)
    .await?;

    let pending_targets: Vec<PostPlatformTargetRow> = all_targets
        .into_iter()
        .filter(|t| t.publish_status.as_deref() != Some("published"))
        .collect();

    if pending_targets.is_empty() {
        return Err(AppError::bad_request(
            "No pending social accounts configured for this post",
        ));
    }

    let client = platform_http_client()?;
    let mut results = Vec::with_capacity(pending_targets.len());
    let mut succeeded = 0_usize;
    let mut failed = 0_usize;

    for target in pending_targets {
        let started = Instant::now();

        let Some(social_account_id) = target.social_account_id else {
            let err_msg = "Social account was disconnected".to_string();
            let _ = mark_platform_failed(state, target.id, &err_msg).await;
            failed += 1;
            results.push(PlatformPublishResult {
                post_platform_id: target.id,
                social_account_id: None,
                platform: "unknown".to_string(),
                account_name: String::new(),
                success: false,
                external_post_id: None,
                published_url: None,
                error: Some(err_msg),
            });
            continue;
        };

        let Some(raw_account) = load_account_by_id(state, social_account_id).await? else {
            let err_msg = "Social account not found".to_string();
            let _ = mark_platform_failed(state, target.id, &err_msg).await;
            failed += 1;
            results.push(PlatformPublishResult {
                post_platform_id: target.id,
                social_account_id: Some(social_account_id),
                platform: "unknown".to_string(),
                account_name: String::new(),
                success: false,
                external_post_id: None,
                published_url: None,
                error: Some(err_msg),
            });
            continue;
        };

        let platform = raw_account.platform.clone();
        let account_name = raw_account.account_name.clone();

        if let Err(err) = enforce_same_organization(
            post.organization_id,
            raw_account.organization_id,
            post.id,
            raw_account.id,
        ) {
            let err_msg = err.to_string();
            let _ = mark_platform_failed(state, target.id, &err_msg).await;
            record_sync_log(
                &state.db,
                RecordSyncLogInput {
                    organization_id,
                    social_account_id: Some(raw_account.id),
                    platform: platform.clone(),
                    operation: "publish".to_string(),
                    channel: None,
                    status: "failed".to_string(),
                    items: 0,
                    error_message: Some(err_msg.clone()),
                    error_code: Some("cross_tenant".to_string()),
                    error_subcode: None,
                    trigger: "manual".to_string(),
                    triggered_by_user_id: post.created_by,
                    duration_ms: Some(started.elapsed().as_millis().min(i32::MAX as u128) as i32),
                },
            )
            .await;
            failed += 1;
            results.push(PlatformPublishResult {
                post_platform_id: target.id,
                social_account_id: Some(raw_account.id),
                platform,
                account_name,
                success: false,
                external_post_id: None,
                published_url: None,
                error: Some(err_msg),
            });
            continue;
        }

        if !raw_account.is_active || raw_account.needs_reconnect {
            let err_msg = if raw_account.needs_reconnect {
                format!(
                    "{platform} account \"{account_name}\" needs to be reconnected before publishing"
                )
            } else {
                format!("{platform} account \"{account_name}\" is inactive")
            };
            let _ = mark_platform_failed(state, target.id, &err_msg).await;
            record_sync_log(
                &state.db,
                RecordSyncLogInput {
                    organization_id,
                    social_account_id: Some(raw_account.id),
                    platform: platform.clone(),
                    operation: "publish".to_string(),
                    channel: None,
                    status: "failed".to_string(),
                    items: 0,
                    error_message: Some(err_msg.clone()),
                    error_code: Some("account_unavailable".to_string()),
                    error_subcode: None,
                    trigger: "manual".to_string(),
                    triggered_by_user_id: post.created_by,
                    duration_ms: Some(started.elapsed().as_millis().min(i32::MAX as u128) as i32),
                },
            )
            .await;
            failed += 1;
            results.push(PlatformPublishResult {
                post_platform_id: target.id,
                social_account_id: Some(raw_account.id),
                platform,
                account_name,
                success: false,
                external_post_id: None,
                published_url: None,
                error: Some(err_msg),
            });
            continue;
        }

        let _ = sqlx::query(
            r#"
            UPDATE post_platforms
               SET publish_status = 'publishing'::post_platforms_publish_status_enum,
                   last_attempt_at = NOW(),
                   updated_at = NOW()
             WHERE id = $1
            "#,
        )
        .bind(target.id)
        .execute(&state.db)
        .await;

        let account = decrypt_account_tokens(raw_account);

        let raw_content = target
            .platform_specific_content
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .or(post.content.as_deref())
            .unwrap_or("");
        let mentions = post.mentions.clone().unwrap_or_default();
        let content_with_mentions = append_missing_mentions(raw_content, &mentions);

        let payload = PublishPayload {
            post_id: post.id,
            content: content_with_mentions,
            title: post.title.clone(),
            content_type: post.content_type.clone(),
            media_urls: post.media_urls.clone().unwrap_or_default(),
            hashtags: post.hashtags.clone().unwrap_or_default(),
            mentions,
            link_url: post.link_url.clone(),
            first_comment: post.first_comment.clone(),
            metadata: Some(post.metadata.clone()),
        };

        let dispatch_res = super::dispatch_publish(&client, &account, &payload).await;
        let duration_ms = started.elapsed().as_millis().min(i32::MAX as u128) as i32;

        match dispatch_res {
            Ok(outcome) => {
                mark_platform_published(
                    state,
                    target.id,
                    &outcome.external_post_id,
                    outcome.published_url.as_deref(),
                )
                .await?;
                record_sync_log(
                    &state.db,
                    RecordSyncLogInput {
                        organization_id,
                        social_account_id: Some(account.id),
                        platform: platform.clone(),
                        operation: "publish".to_string(),
                        channel: None,
                        status: "ok".to_string(),
                        items: 1,
                        error_message: None,
                        error_code: None,
                        error_subcode: None,
                        trigger: "manual".to_string(),
                        triggered_by_user_id: post.created_by,
                        duration_ms: Some(duration_ms),
                    },
                )
                .await;
                succeeded += 1;
                results.push(PlatformPublishResult {
                    post_platform_id: target.id,
                    social_account_id: Some(account.id),
                    platform,
                    account_name,
                    success: true,
                    external_post_id: Some(outcome.external_post_id),
                    published_url: outcome.published_url,
                    error: None,
                });
            }
            Err(err) => {
                let err_msg = err.to_string();
                let _ = mark_platform_failed(state, target.id, &err_msg).await;
                record_sync_log(
                    &state.db,
                    RecordSyncLogInput {
                        organization_id,
                        social_account_id: Some(account.id),
                        platform: platform.clone(),
                        operation: "publish".to_string(),
                        channel: None,
                        status: "failed".to_string(),
                        items: 0,
                        error_message: Some(err_msg.clone()),
                        error_code: None,
                        error_subcode: None,
                        trigger: "manual".to_string(),
                        triggered_by_user_id: post.created_by,
                        duration_ms: Some(duration_ms),
                    },
                )
                .await;
                failed += 1;
                results.push(PlatformPublishResult {
                    post_platform_id: target.id,
                    social_account_id: Some(account.id),
                    platform,
                    account_name,
                    success: false,
                    external_post_id: None,
                    published_url: None,
                    error: Some(err_msg),
                });
            }
        }
    }

    let (total_enabled, published_total): (i64, i64) = sqlx::query_as(
        r#"
        SELECT
            COUNT(*)::bigint AS total_enabled,
            COUNT(*) FILTER (WHERE publish_status = 'published'::post_platforms_publish_status_enum)::bigint AS published_total
          FROM post_platforms
         WHERE post_id = $1 AND is_enabled = true
        "#,
    )
    .bind(post_id)
    .fetch_one(&state.db)
    .await?;

    let final_status = compute_aggregate_status(
        usize::try_from(total_enabled).unwrap_or(0),
        usize::try_from(published_total).unwrap_or(0),
    );

    sqlx::query(
        r#"
        UPDATE posts
           SET status = $3::posts_status_enum,
               publish_count = publish_count + CASE WHEN $4 THEN 1 ELSE 0 END,
               last_published_at = CASE WHEN $4 THEN NOW() ELSE last_published_at END,
               updated_at = NOW()
         WHERE id = $1 AND organization_id = $2
        "#,
    )
    .bind(post_id)
    .bind(organization_id)
    .bind(final_status)
    .bind(succeeded > 0)
    .execute(&state.db)
    .await?;

    insert_publish_notification(state, &post, final_status, succeeded, failed).await;
    state.emit_org_changed(organization_id, &["posts"]);

    Ok(PublishPostSummary {
        post_id,
        status: final_status.to_string(),
        total: results.len(),
        succeeded,
        failed,
        results,
    })
}

/// Edits a published post across all connected platforms that support remote editing.
pub async fn edit_published_post(
    state: &AppState,
    post_id: Uuid,
    organization_id: Uuid,
    content: &str,
    title: Option<&str>,
) -> AppResult<Value> {
    let post = load_post(state, post_id, organization_id).await?;

    let published_targets: Vec<PostPlatformTargetRow> = sqlx::query_as(
        r#"
        SELECT id, social_account_id, platform_specific_content,
               platform_post_id, publish_status::text AS publish_status
          FROM post_platforms
         WHERE post_id = $1
           AND is_enabled = true
           AND publish_status = 'published'::post_platforms_publish_status_enum
           AND platform_post_id IS NOT NULL
         ORDER BY created_at ASC
        "#,
    )
    .bind(post_id)
    .fetch_all(&state.db)
    .await?;

    let client = platform_http_client()?;
    let mut updated_count = 0_usize;
    let mut failed_count = 0_usize;
    let mut results: Vec<Value> = Vec::with_capacity(published_targets.len());

    for target in published_targets {
        let started = Instant::now();
        let Some(external_post_id) = target
            .platform_post_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };

        let Some(social_account_id) = target.social_account_id else {
            failed_count += 1;
            results.push(json!({
                "postPlatformId": target.id,
                "success": false,
                "error": "Social account was disconnected",
            }));
            continue;
        };

        let Some(raw_account) = load_account_by_id(state, social_account_id).await? else {
            failed_count += 1;
            results.push(json!({
                "postPlatformId": target.id,
                "socialAccountId": social_account_id,
                "success": false,
                "error": "Social account not found",
            }));
            continue;
        };

        if let Err(err) = enforce_same_organization(
            post.organization_id,
            raw_account.organization_id,
            post.id,
            raw_account.id,
        ) {
            failed_count += 1;
            results.push(json!({
                "postPlatformId": target.id,
                "socialAccountId": raw_account.id,
                "platform": raw_account.platform,
                "success": false,
                "error": err.to_string(),
            }));
            continue;
        }

        let account = decrypt_account_tokens(raw_account);
        let res = super::dispatch_edit(&client, &account, external_post_id, content, title).await;
        let duration_ms = started.elapsed().as_millis().min(i32::MAX as u128) as i32;

        match res {
            Ok(response) => {
                let _ = sqlx::query(
                    "UPDATE post_platforms SET platform_specific_content = $2, updated_at = NOW() WHERE id = $1",
                )
                .bind(target.id)
                .bind(content)
                .execute(&state.db)
                .await;

                record_sync_log(
                    &state.db,
                    RecordSyncLogInput {
                        organization_id,
                        social_account_id: Some(account.id),
                        platform: account.platform.clone(),
                        operation: "edit".to_string(),
                        channel: None,
                        status: "ok".to_string(),
                        items: 1,
                        error_message: None,
                        error_code: None,
                        error_subcode: None,
                        trigger: "manual".to_string(),
                        triggered_by_user_id: post.created_by,
                        duration_ms: Some(duration_ms),
                    },
                )
                .await;

                updated_count += 1;
                results.push(json!({
                    "postPlatformId": target.id,
                    "socialAccountId": account.id,
                    "platform": account.platform,
                    "externalPostId": external_post_id,
                    "success": true,
                    "response": response,
                }));
            }
            Err(err) => {
                let err_msg = err.to_string();
                record_sync_log(
                    &state.db,
                    RecordSyncLogInput {
                        organization_id,
                        social_account_id: Some(account.id),
                        platform: account.platform.clone(),
                        operation: "edit".to_string(),
                        channel: None,
                        status: "failed".to_string(),
                        items: 0,
                        error_message: Some(err_msg.clone()),
                        error_code: None,
                        error_subcode: None,
                        trigger: "manual".to_string(),
                        triggered_by_user_id: post.created_by,
                        duration_ms: Some(duration_ms),
                    },
                )
                .await;

                failed_count += 1;
                results.push(json!({
                    "postPlatformId": target.id,
                    "socialAccountId": account.id,
                    "platform": account.platform,
                    "externalPostId": external_post_id,
                    "success": false,
                    "error": err_msg,
                }));
            }
        }
    }

    if updated_count > 0 || results.is_empty() {
        sqlx::query(
            r#"
            UPDATE posts
               SET content = $3,
                   title = COALESCE($4, title),
                   updated_at = NOW()
             WHERE id = $1 AND organization_id = $2
            "#,
        )
        .bind(post_id)
        .bind(organization_id)
        .bind(content)
        .bind(title)
        .execute(&state.db)
        .await?;
    }

    state.emit_org_changed(organization_id, &["posts"]);

    Ok(json!({
        "postId": post_id,
        "updated": updated_count,
        "failed": failed_count,
        "results": results,
    }))
}

/// Deletes a published post remotely across all published platform targets that support
/// deletion, logging every outcome and notifying realtime subscribers.
pub async fn delete_published_post(
    state: &AppState,
    post_id: Uuid,
    organization_id: Uuid,
) -> AppResult<Value> {
    let post = load_post(state, post_id, organization_id).await?;

    let published_targets: Vec<PostPlatformTargetRow> = sqlx::query_as(
        r#"
        SELECT id, social_account_id, platform_specific_content,
               platform_post_id, publish_status::text AS publish_status
          FROM post_platforms
         WHERE post_id = $1
           AND publish_status = 'published'::post_platforms_publish_status_enum
           AND platform_post_id IS NOT NULL
         ORDER BY created_at ASC
        "#,
    )
    .bind(post_id)
    .fetch_all(&state.db)
    .await?;

    let client = platform_http_client()?;
    let mut deleted_count = 0_usize;
    let mut failed_count = 0_usize;
    let mut results: Vec<Value> = Vec::with_capacity(published_targets.len());

    for target in published_targets {
        let started = Instant::now();
        let Some(external_post_id) = target
            .platform_post_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };

        let Some(social_account_id) = target.social_account_id else {
            failed_count += 1;
            results.push(json!({
                "postPlatformId": target.id,
                "success": false,
                "error": "Social account was disconnected",
            }));
            continue;
        };

        let Some(raw_account) = load_account_by_id(state, social_account_id).await? else {
            failed_count += 1;
            results.push(json!({
                "postPlatformId": target.id,
                "socialAccountId": social_account_id,
                "success": false,
                "error": "Social account not found",
            }));
            continue;
        };

        if let Err(err) = enforce_same_organization(
            post.organization_id,
            raw_account.organization_id,
            post.id,
            raw_account.id,
        ) {
            failed_count += 1;
            results.push(json!({
                "postPlatformId": target.id,
                "socialAccountId": raw_account.id,
                "platform": raw_account.platform,
                "success": false,
                "error": err.to_string(),
            }));
            continue;
        }

        let account = decrypt_account_tokens(raw_account);
        let res = super::dispatch_delete(&client, &account, external_post_id).await;
        let duration_ms = started.elapsed().as_millis().min(i32::MAX as u128) as i32;

        match res {
            Ok(()) => {
                let _ = sqlx::query(
                    r#"
                    UPDATE post_platforms
                       SET platform_post_id = NULL,
                           published_url = NULL,
                           updated_at = NOW()
                     WHERE id = $1
                    "#,
                )
                .bind(target.id)
                .execute(&state.db)
                .await;

                record_sync_log(
                    &state.db,
                    RecordSyncLogInput {
                        organization_id,
                        social_account_id: Some(account.id),
                        platform: account.platform.clone(),
                        operation: "delete".to_string(),
                        channel: None,
                        status: "ok".to_string(),
                        items: 1,
                        error_message: None,
                        error_code: None,
                        error_subcode: None,
                        trigger: "manual".to_string(),
                        triggered_by_user_id: post.created_by,
                        duration_ms: Some(duration_ms),
                    },
                )
                .await;

                deleted_count += 1;
                results.push(json!({
                    "postPlatformId": target.id,
                    "socialAccountId": account.id,
                    "platform": account.platform,
                    "externalPostId": external_post_id,
                    "success": true,
                }));
            }
            Err(err) => {
                let err_msg = err.to_string();
                record_sync_log(
                    &state.db,
                    RecordSyncLogInput {
                        organization_id,
                        social_account_id: Some(account.id),
                        platform: account.platform.clone(),
                        operation: "delete".to_string(),
                        channel: None,
                        status: "failed".to_string(),
                        items: 0,
                        error_message: Some(err_msg.clone()),
                        error_code: None,
                        error_subcode: None,
                        trigger: "manual".to_string(),
                        triggered_by_user_id: post.created_by,
                        duration_ms: Some(duration_ms),
                    },
                )
                .await;

                failed_count += 1;
                results.push(json!({
                    "postPlatformId": target.id,
                    "socialAccountId": account.id,
                    "platform": account.platform,
                    "externalPostId": external_post_id,
                    "success": false,
                    "error": err_msg,
                }));
            }
        }
    }

    if deleted_count > 0 && failed_count == 0 {
        let _ = sqlx::query(
            "UPDATE posts SET status = 'archived'::posts_status_enum, updated_at = NOW() WHERE id = $1 AND organization_id = $2",
        )
        .bind(post_id)
        .bind(organization_id)
        .execute(&state.db)
        .await;
    }

    state.emit_org_changed(organization_id, &["posts"]);

    Ok(json!({
        "postId": post_id,
        "deleted": deleted_count,
        "failed": failed_count,
        "results": results,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_aggregate_post_status_correctly() {
        assert_eq!(compute_aggregate_status(3, 3), "published");
        assert_eq!(compute_aggregate_status(1, 1), "published");
        assert_eq!(compute_aggregate_status(3, 2), "partially_published");
        assert_eq!(compute_aggregate_status(3, 1), "partially_published");
        assert_eq!(compute_aggregate_status(3, 0), "failed");
        assert_eq!(compute_aggregate_status(0, 0), "failed");
    }

    #[test]
    fn enforces_cross_tenant_organization_guard() {
        let org_a = Uuid::new_v4();
        let org_b = Uuid::new_v4();
        let post_id = Uuid::new_v4();
        let account_id = Uuid::new_v4();

        assert!(enforce_same_organization(org_a, org_a, post_id, account_id).is_ok());

        let err = enforce_same_organization(org_a, org_b, post_id, account_id)
            .expect_err("cross-tenant account must be rejected");
        assert!(matches!(err, AppError::Forbidden(_)));
    }

    #[test]
    fn appends_only_missing_mentions_case_insensitively() {
        let out = append_missing_mentions(
            "Thanks @Alice for the help!",
            &["alice".to_string(), "@bob".to_string(), "Bob".to_string()],
        );
        assert_eq!(out, "Thanks @Alice for the help!\n\n@bob");
    }
}
