//! Background scheduler and periodic worker runtime for the Soocify OSS backend.
//!
//! Spawns Tokio worker loops for scheduled post publishing, content queue filling,
//! content plan reminders, social OAuth token refresh, social account metrics sync,
//! RSS/Atom feed imports, queued AI generations, lead inactivity automation, and
//! daily database cleanup sweeps.
//!
//! Every periodic tick is gated by [`crate::jobs::run_if_owned`] so each job obeys
//! `JOB_OWNER_<NAME>` / `JOB_OWNER_DEFAULT` ownership switches and holds a
//! PostgreSQL session advisory lock across instances.

use std::{
    collections::{HashMap, HashSet},
    future::Future,
    time::{Duration, Instant},
};

use chrono::{DateTime, Datelike, Duration as ChronoDuration, NaiveDate, NaiveTime, Utc, Weekday};
use serde_json::{json, Value};
use sqlx::PgPool;
use tokio::{sync::watch, task::JoinHandle};
use uuid::Uuid;

use crate::{
    modules::{
        ai::{
            model::{AiProviderConfig, AiProviderKind},
            providers as ai_providers, repo as ai_repo,
        },
        content_sources::{model::RssFeedRow, service as content_sources_service},
        inbox_leads::{dto::LeadStage, service as inbox_leads_service},
        notifications::repo as notifications_repo,
    },
    state::AppState,
};

const DEFAULT_MISSED_POST_GRACE_HOURS: i64 = 24;
const MAX_RECURRENCE_STEPS: usize = 1_000;

/// Handle returned by [`spawn_background_schedulers`] to gracefully stop all
/// background worker loops during server shutdown.
pub struct SchedulerHandle {
    shutdown_tx: watch::Sender<bool>,
    handles: Vec<JoinHandle<()>>,
}

impl SchedulerHandle {
    /// Signals every background scheduler loop to exit cleanly.
    pub fn shutdown(self) {
        let count = self.handles.len();
        if count > 0 {
            tracing::info!(
                tasks = count,
                "Signaling background scheduler tasks to shut down"
            );
        }
        let _ = self.shutdown_tx.send(true);
    }

    /// Returns the number of spawned background worker loops.
    pub fn task_count(&self) -> usize {
        self.handles.len()
    }
}

/// Returns `true` when background schedulers should be spawned for the current
/// environment configuration.
///
/// Schedulers are disabled when `node_env` is `"test"` (case-insensitive) or
/// when `DISABLE_BACKGROUND_JOBS` is `"true"` or `"1"`.
pub fn should_run_schedulers(disable_env: Option<&str>, node_env: &str) -> bool {
    if node_env.trim().eq_ignore_ascii_case("test") {
        return false;
    }
    if let Some(raw) = disable_env {
        let trimmed = raw.trim();
        if trimmed.eq_ignore_ascii_case("true") || trimmed == "1" {
            return false;
        }
    }
    true
}

/// Returns `true` when `scheduled_for` is older than `now` by more than
/// `grace_hours`.
pub fn is_missed_slot(scheduled_for: DateTime<Utc>, now: DateTime<Utc>, grace_hours: i64) -> bool {
    let grace = ChronoDuration::hours(grace_hours.max(0));
    now.signed_duration_since(scheduled_for) > grace
}

/// Computes the next UTC occurrence after `current` for a recurrence rule.
///
/// Supported rules (case-insensitive): `"daily"`, `"weekly"`, `"monthly"`,
/// `"weekdays"`. Returns `None` for `"once"` or unrecognized rules.
pub fn next_recurrence_time(current: DateTime<Utc>, rule: &str) -> Option<DateTime<Utc>> {
    match rule.trim().to_ascii_lowercase().as_str() {
        "daily" => Some(current + ChronoDuration::days(1)),
        "weekly" => Some(current + ChronoDuration::weeks(1)),
        "weekdays" => {
            let days_to_add = match current.weekday() {
                Weekday::Fri => 3,
                Weekday::Sat => 2,
                Weekday::Sun | Weekday::Mon | Weekday::Tue | Weekday::Wed | Weekday::Thu => 1,
            };
            Some(current + ChronoDuration::days(days_to_add))
        }
        "monthly" => add_one_month(current),
        _ => None,
    }
}

fn add_one_month(dt: DateTime<Utc>) -> Option<DateTime<Utc>> {
    let (next_year, next_month) = if dt.month() == 12 {
        (dt.year().checked_add(1)?, 1)
    } else {
        (dt.year(), dt.month() + 1)
    };
    let clamped_day = dt.day().min(days_in_month(next_year, next_month));
    let next_date = NaiveDate::from_ymd_opt(next_year, next_month, clamped_day)?;
    let naive_dt = next_date.and_time(dt.time());
    Some(DateTime::from_naive_utc_and_offset(naive_dt, Utc))
}

fn days_in_month(year: i32, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap_year(year) {
                29
            } else {
                28
            }
        }
        _ => 30,
    }
}

fn is_leap_year(year: i32) -> bool {
    (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0)
}

/// Spawns all periodic OSS background jobs onto the Tokio runtime unless
/// disabled via `DISABLE_BACKGROUND_JOBS=true` or `NODE_ENV=test`.
pub fn spawn_background_schedulers(state: AppState) -> SchedulerHandle {
    let (shutdown_tx, shutdown_rx) = watch::channel(false);
    let disable_env = std::env::var("DISABLE_BACKGROUND_JOBS").ok();

    if !should_run_schedulers(disable_env.as_deref(), &state.config.node_env) {
        tracing::info!(
            node_env = %state.config.node_env,
            disable_background_jobs = ?disable_env,
            "Background schedulers disabled"
        );
        return SchedulerHandle {
            shutdown_tx,
            handles: Vec::new(),
        };
    }

    let handles = vec![
        spawn_periodic_job(
            state.clone(),
            "posts_scheduler",
            Duration::from_secs(60),
            Duration::from_secs(5),
            shutdown_rx.clone(),
            run_posts_scheduler,
        ),
        spawn_periodic_job(
            state.clone(),
            "content_queue_processor",
            Duration::from_secs(10 * 60),
            Duration::from_secs(15),
            shutdown_rx.clone(),
            run_content_queue_processor,
        ),
        spawn_periodic_job(
            state.clone(),
            "content_plan_reminders",
            Duration::from_secs(30 * 60),
            Duration::from_secs(25),
            shutdown_rx.clone(),
            run_content_plan_reminders,
        ),
        spawn_periodic_job(
            state.clone(),
            "social_tokens_refresh",
            Duration::from_secs(30 * 60),
            Duration::from_secs(35),
            shutdown_rx.clone(),
            run_social_tokens_refresh,
        ),
        spawn_periodic_job(
            state.clone(),
            "social_accounts_sync",
            Duration::from_secs(6 * 60 * 60),
            Duration::from_secs(45),
            shutdown_rx.clone(),
            run_social_accounts_sync,
        ),
        spawn_periodic_job(
            state.clone(),
            "rss_feeds_import",
            Duration::from_secs(30 * 60),
            Duration::from_secs(55),
            shutdown_rx.clone(),
            run_rss_feeds_import,
        ),
        spawn_periodic_job(
            state.clone(),
            "ai_generation_worker",
            Duration::from_secs(60),
            Duration::from_secs(10),
            shutdown_rx.clone(),
            run_ai_generation_worker,
        ),
        spawn_periodic_job(
            state.clone(),
            "inbox_lead_inactivity",
            Duration::from_secs(60 * 60),
            Duration::from_secs(65),
            shutdown_rx.clone(),
            run_inbox_lead_inactivity,
        ),
        spawn_periodic_job(
            state.clone(),
            "inbox_email_imap_sync",
            Duration::from_secs(5 * 60),
            Duration::from_secs(75),
            shutdown_rx.clone(),
            run_inbox_email_imap_sync,
        ),
        spawn_periodic_job(
            state,
            "cleanup_sweeps",
            Duration::from_secs(24 * 60 * 60),
            Duration::from_secs(90),
            shutdown_rx,
            run_cleanup_sweeps,
        ),
    ];

    tracing::info!(tasks = handles.len(), "Background schedulers started");

    SchedulerHandle {
        shutdown_tx,
        handles,
    }
}

async fn run_inbox_email_imap_sync(state: AppState) -> anyhow::Result<()> {
    let synced = crate::modules::inbox_email::imap_sync::sync_all_active_email_accounts(&state.db)
        .await
        .map_err(|e| anyhow::anyhow!("{e}"))?;
    if synced > 0 {
        tracing::info!(synced, "Synced inbox email accounts via IMAP");
    }
    Ok(())
}

fn spawn_periodic_job<F, Fut>(
    state: AppState,
    job_name: &'static str,
    interval_dur: Duration,
    initial_delay: Duration,
    mut shutdown_rx: watch::Receiver<bool>,
    job_fn: F,
) -> JoinHandle<()>
where
    F: Fn(AppState) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = anyhow::Result<()>> + Send + 'static,
{
    tokio::spawn(async move {
        if !initial_delay.is_zero() {
            tokio::select! {
                biased;
                _ = wait_for_shutdown(&mut shutdown_rx) => {
                    tracing::debug!(job = job_name, "Scheduler stopped before initial tick");
                    return;
                }
                _ = tokio::time::sleep(initial_delay) => {}
            }
        }

        let mut ticker = tokio::time::interval(interval_dur);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

        loop {
            tokio::select! {
                biased;
                _ = wait_for_shutdown(&mut shutdown_rx) => {
                    tracing::debug!(job = job_name, "Scheduler shutting down");
                    break;
                }
                _ = ticker.tick() => {
                    let state_clone = state.clone();
                    let run_res = crate::jobs::run_if_owned(
                        &state.db,
                        job_name,
                        || job_fn(state_clone),
                    )
                    .await;

                    if let Err(err) = run_res {
                        tracing::error!(
                            job = job_name,
                            error = %err,
                            "Background job tick failed"
                        );
                    }
                }
            }
        }
    })
}

async fn wait_for_shutdown(rx: &mut watch::Receiver<bool>) {
    if *rx.borrow() {
        return;
    }
    while rx.changed().await.is_ok() {
        if *rx.borrow() {
            return;
        }
    }
}

// ---------------------------------------------------------------------------
// 1. posts_scheduler (every 60s)
// ---------------------------------------------------------------------------

#[derive(Debug, sqlx::FromRow)]
struct DueScheduleRow {
    schedule_id: Uuid,
    post_id: Uuid,
    organization_id: Uuid,
    created_by: Option<Uuid>,
    title: Option<String>,
    due_at: DateTime<Utc>,
    frequency: String,
    frequency_details: Value,
    end_date: Option<NaiveDate>,
}

fn missed_post_grace_hours() -> i64 {
    std::env::var("MISSED_POST_GRACE_HOURS")
        .ok()
        .and_then(|v| v.trim().parse::<i64>().ok())
        .filter(|&h| h >= 0)
        .unwrap_or(DEFAULT_MISSED_POST_GRACE_HOURS)
}

fn resolve_recurrence_rule<'a>(frequency: &'a str, details: &'a Value) -> &'a str {
    if frequency.eq_ignore_ascii_case("custom") {
        if let Some(rule) = details
            .get("rule")
            .or_else(|| details.get("recurrence"))
            .and_then(Value::as_str)
        {
            return rule;
        }
    }
    frequency
}

fn advance_recurrence_past_now(
    due_at: DateTime<Utc>,
    now: DateTime<Utc>,
    rule: &str,
    end_date: Option<NaiveDate>,
) -> Option<DateTime<Utc>> {
    let mut candidate = next_recurrence_time(due_at, rule)?;
    let mut steps = 0_usize;
    while candidate <= now && steps < MAX_RECURRENCE_STEPS {
        candidate = next_recurrence_time(candidate, rule)?;
        steps += 1;
    }
    if candidate <= now {
        return None;
    }
    if let Some(end) = end_date {
        if candidate.date_naive() > end {
            return None;
        }
    }
    Some(candidate)
}

async fn run_posts_scheduler(state: AppState) -> anyhow::Result<()> {
    let now = Utc::now();
    let grace_hours = missed_post_grace_hours();

    let due_rows: Vec<DueScheduleRow> = sqlx::query_as(
        r#"
        SELECT s.id AS schedule_id,
               s.post_id,
               p.organization_id,
               p.created_by,
               p.title,
               COALESCE(s.next_run_at, s.scheduled_for) AS due_at,
               s.frequency::text AS frequency,
               s.frequency_details,
               s.end_date
          FROM post_schedules s
          JOIN posts p ON p.id = s.post_id
         WHERE s.is_active = true
           AND p.status = 'scheduled'::posts_status_enum
           AND COALESCE(s.next_run_at, s.scheduled_for) <= $1
           AND (p.expires_at IS NULL OR p.expires_at > $1)
         ORDER BY COALESCE(s.next_run_at, s.scheduled_for) ASC
         LIMIT 50
        "#,
    )
    .bind(now)
    .fetch_all(&state.db)
    .await?;

    if due_rows.is_empty() {
        return Ok(());
    }

    for row in due_rows {
        let rule = resolve_recurrence_rule(&row.frequency, &row.frequency_details);
        let next_run = advance_recurrence_past_now(row.due_at, now, rule, row.end_date);

        if is_missed_slot(row.due_at, now, grace_hours) {
            tracing::warn!(
                schedule_id = %row.schedule_id,
                post_id = %row.post_id,
                due_at = %row.due_at,
                grace_hours,
                "Scheduled post missed its publishing grace window"
            );

            let meta_patch = json!({
                "missedScheduleAt": row.due_at.to_rfc3339(),
                "missedDetectedAt": now.to_rfc3339(),
                "missedGraceHours": grace_hours,
            });

            if let Some(next_at) = next_run {
                sqlx::query(
                    r#"
                    UPDATE post_schedules
                       SET scheduled_for = $2,
                           next_run_at = $2,
                           last_run_at = $3,
                           updated_at = NOW()
                     WHERE id = $1
                    "#,
                )
                .bind(row.schedule_id)
                .bind(next_at)
                .bind(now)
                .execute(&state.db)
                .await?;

                sqlx::query(
                    r#"
                    UPDATE posts
                       SET metadata = metadata || $2::jsonb,
                           updated_at = NOW()
                     WHERE id = $1
                    "#,
                )
                .bind(row.post_id)
                .bind(&meta_patch)
                .execute(&state.db)
                .await?;
            } else {
                sqlx::query(
                    r#"
                    UPDATE post_schedules
                       SET is_active = false,
                           next_run_at = NULL,
                           updated_at = NOW()
                     WHERE id = $1
                    "#,
                )
                .bind(row.schedule_id)
                .execute(&state.db)
                .await?;

                sqlx::query(
                    r#"
                    UPDATE posts
                       SET status = 'failed'::posts_status_enum,
                           metadata = metadata || $2::jsonb,
                           updated_at = NOW()
                     WHERE id = $1
                    "#,
                )
                .bind(row.post_id)
                .bind(&meta_patch)
                .execute(&state.db)
                .await?;
            }

            if let Some(user_id) = row.created_by {
                let title = row
                    .title
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or("Scheduled post");
                let body = format!(
                    "\"{title}\" missed its scheduled time ({}) beyond the {grace_hours}h grace window.",
                    row.due_at.to_rfc3339()
                );
                let _ = notifications_repo::insert_in_app_notification(
                    &state.db,
                    row.organization_id,
                    user_id,
                    "post_schedule_missed",
                    "Scheduled post missed",
                    Some(&body),
                    Some(&format!("/posts/{}", row.post_id)),
                    &json!({
                        "postId": row.post_id,
                        "scheduleId": row.schedule_id,
                        "scheduledFor": row.due_at.to_rfc3339(),
                    }),
                )
                .await;
            }

            state.emit_org_changed(row.organization_id, &["posts"]);
            continue;
        }

        let publish_succeeded = match crate::modules::social_platforms::publisher::publish_post(
            &state,
            row.post_id,
            row.organization_id,
        )
        .await
        {
            Ok(_) => true,
            Err(err) => {
                tracing::warn!(
                    schedule_id = %row.schedule_id,
                    post_id = %row.post_id,
                    error = %err,
                    "Scheduled post publish failed"
                );
                false
            }
        };

        if let Some(next_at) = next_run {
            sqlx::query(
                r#"
                UPDATE post_schedules
                   SET scheduled_for = $2,
                       next_run_at = $2,
                       last_run_at = NOW(),
                       updated_at = NOW()
                 WHERE id = $1
                "#,
            )
            .bind(row.schedule_id)
            .bind(next_at)
            .execute(&state.db)
            .await?;

            if publish_succeeded {
                // Keep recurring posts scheduled and reset platform rows for the next run.
                sqlx::query(
                    r#"
                    UPDATE posts
                       SET status = 'scheduled'::posts_status_enum,
                           updated_at = NOW()
                     WHERE id = $1
                    "#,
                )
                .bind(row.post_id)
                .execute(&state.db)
                .await?;

                sqlx::query(
                    r#"
                    UPDATE post_platforms
                       SET publish_status = 'pending'::post_platforms_publish_status_enum,
                           error_message = NULL,
                           updated_at = NOW()
                     WHERE post_id = $1 AND is_enabled = true
                    "#,
                )
                .bind(row.post_id)
                .execute(&state.db)
                .await?;
            }
        } else {
            sqlx::query(
                r#"
                UPDATE post_schedules
                   SET is_active = false,
                       last_run_at = NOW(),
                       next_run_at = NULL,
                       updated_at = NOW()
                 WHERE id = $1
                "#,
            )
            .bind(row.schedule_id)
            .execute(&state.db)
            .await?;
        }

        state.emit_org_changed(row.organization_id, &["posts"]);
    }

    Ok(())
}

// ---------------------------------------------------------------------------
// 2. content_queue_processor (every 10m)
// ---------------------------------------------------------------------------

#[derive(Debug, sqlx::FromRow)]
struct ActiveCategorySlotRow {
    slot_id: Uuid,
    category_id: Uuid,
    organization_id: Uuid,
    recycle: bool,
    day_of_week: i32,
    time_of_day: String,
    last_filled_for: Option<DateTime<Utc>>,
    org_timezone: String,
}

fn parse_time_of_day(raw: &str) -> Option<NaiveTime> {
    let trimmed = raw.trim();
    let (h_str, m_str) = trimmed.split_once(':')?;
    let hour: u32 = h_str.parse().ok()?;
    let minute: u32 = m_str.parse().ok()?;
    NaiveTime::from_hms_opt(hour, minute, 0)
}

fn next_slot_occurrence(
    now: DateTime<Utc>,
    day_of_week: i32,
    time_of_day: &str,
) -> Option<DateTime<Utc>> {
    if !(0..=6).contains(&day_of_week) {
        return None;
    }
    let time = parse_time_of_day(time_of_day)?;
    let target_dow = u32::try_from(day_of_week).ok()?;
    let current_dow = now.weekday().num_days_from_sunday();
    let days_ahead = i64::from((target_dow + 7 - current_dow) % 7);

    let candidate_date = now.date_naive() + ChronoDuration::days(days_ahead);
    let mut candidate = DateTime::from_naive_utc_and_offset(candidate_date.and_time(time), Utc);
    if candidate <= now {
        candidate += ChronoDuration::weeks(1);
    }
    Some(candidate)
}

async fn run_content_queue_processor(state: AppState) -> anyhow::Result<()> {
    let now = Utc::now();
    let lookahead_end = now + ChronoDuration::hours(24);

    let slots: Vec<ActiveCategorySlotRow> = sqlx::query_as(
        r#"
        SELECT s.id AS slot_id,
               s.category_id,
               c.organization_id,
               c.recycle,
               s.day_of_week,
               s.time_of_day,
               s.last_filled_for,
               COALESCE(o.timezone, 'UTC') AS org_timezone
          FROM category_time_slots s
          JOIN content_categories c ON c.id = s.category_id
          JOIN organizations o ON o.id = c.organization_id
         WHERE s.is_active = true
           AND c.is_active = true
         ORDER BY c.organization_id, s.day_of_week, s.time_of_day
        "#,
    )
    .fetch_all(&state.db)
    .await?;

    let mut touched_orgs: HashSet<Uuid> = HashSet::new();

    for slot in slots {
        let Some(slot_at) = next_slot_occurrence(now, slot.day_of_week, &slot.time_of_day) else {
            continue;
        };
        if slot_at > lookahead_end {
            continue;
        }
        if let Some(last_filled) = slot.last_filled_for {
            if last_filled >= slot_at - ChronoDuration::minutes(1) {
                continue;
            }
        }

        // First pick the oldest queued draft post in this category.
        let mut candidate_post_id: Option<Uuid> = sqlx::query_scalar(
            r#"
            SELECT id
              FROM posts
             WHERE organization_id = $1
               AND category_id = $2
               AND status = 'draft'::posts_status_enum
               AND queued_at IS NOT NULL
               AND (expires_at IS NULL OR expires_at > $3)
             ORDER BY queued_at ASC, created_at ASC
             LIMIT 1
            "#,
        )
        .bind(slot.organization_id)
        .bind(slot.category_id)
        .bind(slot_at)
        .fetch_optional(&state.db)
        .await?;

        let mut recycled = false;
        if candidate_post_id.is_none() && slot.recycle {
            candidate_post_id = sqlx::query_scalar(
                r#"
                SELECT id
                  FROM posts
                 WHERE organization_id = $1
                   AND category_id = $2
                   AND status = 'published'::posts_status_enum
                   AND (expires_at IS NULL OR expires_at > $3)
                 ORDER BY last_published_at ASC NULLS FIRST, created_at ASC
                 LIMIT 1
                "#,
            )
            .bind(slot.organization_id)
            .bind(slot.category_id)
            .bind(slot_at)
            .fetch_optional(&state.db)
            .await?;
            recycled = candidate_post_id.is_some();
        }

        let Some(post_id) = candidate_post_id else {
            continue;
        };

        let mut tx = state.db.begin().await?;

        sqlx::query(
            r#"
            UPDATE posts
               SET status = 'scheduled'::posts_status_enum,
                   queued_at = NULL,
                   updated_at = NOW()
             WHERE id = $1
            "#,
        )
        .bind(post_id)
        .execute(&mut *tx)
        .await?;

        let updated_sched = sqlx::query(
            r#"
            UPDATE post_schedules
               SET scheduled_for = $2,
                   next_run_at = $2,
                   timezone = $3,
                   frequency = 'once'::post_schedules_frequency_enum,
                   is_active = true,
                   updated_at = NOW()
             WHERE post_id = $1
            "#,
        )
        .bind(post_id)
        .bind(slot_at)
        .bind(&slot.org_timezone)
        .execute(&mut *tx)
        .await?;

        if updated_sched.rows_affected() == 0 {
            sqlx::query(
                r#"
                INSERT INTO post_schedules (
                    post_id, scheduled_for, timezone, frequency, is_active, next_run_at
                )
                VALUES (
                    $1, $2, $3, 'once'::post_schedules_frequency_enum, true, $2
                )
                "#,
            )
            .bind(post_id)
            .bind(slot_at)
            .bind(&slot.org_timezone)
            .execute(&mut *tx)
            .await?;
        }

        if recycled {
            sqlx::query(
                r#"
                UPDATE post_platforms
                   SET publish_status = 'pending'::post_platforms_publish_status_enum,
                       error_message = NULL,
                       updated_at = NOW()
                 WHERE post_id = $1 AND is_enabled = true
                "#,
            )
            .bind(post_id)
            .execute(&mut *tx)
            .await?;
        }

        sqlx::query(
            r#"
            UPDATE category_time_slots
               SET last_filled_for = $2,
                   updated_at = NOW()
             WHERE id = $1
            "#,
        )
        .bind(slot.slot_id)
        .bind(slot_at)
        .execute(&mut *tx)
        .await?;

        tx.commit().await?;
        touched_orgs.insert(slot.organization_id);

        tracing::debug!(
            category_id = %slot.category_id,
            slot_id = %slot.slot_id,
            post_id = %post_id,
            scheduled_for = %slot_at,
            recycled,
            "Scheduled queued post into category time slot"
        );
    }

    for org_id in touched_orgs {
        state.emit_org_changed(org_id, &["posts", "categories"]);
    }

    Ok(())
}

// ---------------------------------------------------------------------------
// 3. content_plan_reminders (every 30m)
// ---------------------------------------------------------------------------

#[derive(Debug, sqlx::FromRow)]
struct UpcomingContentPlanRow {
    id: Uuid,
    organization_id: Uuid,
    created_by_id: Uuid,
    planned_date: DateTime<Utc>,
    title: Option<String>,
    description: Option<String>,
}

async fn run_content_plan_reminders(state: AppState) -> anyhow::Result<()> {
    let plans: Vec<UpcomingContentPlanRow> = sqlx::query_as(
        r#"
        SELECT id, organization_id, created_by_id, planned_date, title, description
          FROM content_plans
         WHERE is_active = true
           AND is_fulfilled = false
           AND day_before_reminder_sent = false
           AND planned_date > NOW()
           AND planned_date <= NOW() + INTERVAL '24 hours'
         ORDER BY planned_date ASC
         LIMIT 100
        "#,
    )
    .fetch_all(&state.db)
    .await?;

    if plans.is_empty() {
        return Ok(());
    }

    let mut touched_orgs: HashSet<Uuid> = HashSet::new();

    for plan in plans {
        let plan_id_str = plan.id.to_string();
        let already_exists: bool = sqlx::query_scalar(
            r#"
            SELECT EXISTS(
                SELECT 1
                  FROM in_app_notifications
                 WHERE organization_id = $1
                   AND user_id = $2
                   AND type = 'content_plan_reminder'
                   AND metadata->>'contentPlanId' = $3
            )
            "#,
        )
        .bind(plan.organization_id)
        .bind(plan.created_by_id)
        .bind(&plan_id_str)
        .fetch_one(&state.db)
        .await?;

        if !already_exists {
            let plan_title = plan
                .title
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("Upcoming content plan");
            let body = match plan
                .description
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some(desc) => format!(
                    "Reminder: \"{plan_title}\" is planned for {}. {desc}",
                    plan.planned_date.format("%Y-%m-%d %H:%M UTC")
                ),
                None => format!(
                    "Reminder: \"{plan_title}\" is planned for {} and still needs a post.",
                    plan.planned_date.format("%Y-%m-%d %H:%M UTC")
                ),
            };

            let metadata = json!({
                "contentPlanId": plan.id,
                "plannedDate": plan.planned_date.to_rfc3339(),
            });

            notifications_repo::insert_in_app_notification(
                &state.db,
                plan.organization_id,
                plan.created_by_id,
                "content_plan_reminder",
                &format!("Upcoming content plan: {plan_title}"),
                Some(&body),
                Some("/calendar"),
                &metadata,
            )
            .await?;

            touched_orgs.insert(plan.organization_id);
        }

        sqlx::query(
            r#"
            UPDATE content_plans
               SET day_before_reminder_sent = true,
                   day_before_reminder_sent_at = NOW(),
                   last_reminder_sent_at = NOW(),
                   updated_at = NOW()
             WHERE id = $1
            "#,
        )
        .bind(plan.id)
        .execute(&state.db)
        .await?;
    }

    for org_id in touched_orgs {
        state.emit_org_changed(org_id, &["notifications"]);
    }

    Ok(())
}

// ---------------------------------------------------------------------------
// 4. social_tokens_refresh (every 30m)
// ---------------------------------------------------------------------------

async fn run_social_tokens_refresh(state: AppState) -> anyhow::Result<()> {
    if let Err(err) = crate::modules::social_platforms::refresh_expiring_tokens(&state.db).await {
        return Err(anyhow::anyhow!("refresh_expiring_tokens failed: {err}"));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 5. social_accounts_sync (every 6h)
// ---------------------------------------------------------------------------

async fn run_social_accounts_sync(state: AppState) -> anyhow::Result<()> {
    if let Err(err) = crate::modules::social_platforms::sync_all_active_metrics(&state.db).await {
        return Err(anyhow::anyhow!("sync_all_active_metrics failed: {err}"));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 6. rss_feeds_import (every 30m)
// ---------------------------------------------------------------------------

async fn run_rss_feeds_import(state: AppState) -> anyhow::Result<()> {
    let feeds: Vec<RssFeedRow> = sqlx::query_as(
        r#"
        SELECT f.id, f.organization_id, f.client_id, f.name, f.url, f.template,
               f.category_id, f.social_account_ids, f.max_age_days, f.is_active,
               f.last_fetched_at, f.last_error, f.imported_count,
               f.created_at, f.updated_at,
               0::bigint AS recent_items
          FROM rss_feeds f
         WHERE f.is_active = true
           AND (f.last_fetched_at IS NULL OR f.last_fetched_at <= NOW() - INTERVAL '25 minutes')
         ORDER BY f.last_fetched_at ASC NULLS FIRST
         LIMIT 50
        "#,
    )
    .fetch_all(&state.db)
    .await?;

    if feeds.is_empty() {
        return Ok(());
    }

    let mut touched_orgs: HashSet<Uuid> = HashSet::new();

    for feed in feeds {
        let imported = content_sources_service::import_feed(&state.db, &feed).await;
        if imported > 0 {
            tracing::info!(
                feed_id = %feed.id,
                feed_name = %feed.name,
                imported,
                "Imported new RSS feed items"
            );
            touched_orgs.insert(feed.organization_id);
        }
    }

    for org_id in touched_orgs {
        state.emit_org_changed(org_id, &["contentSources", "posts"]);
    }

    Ok(())
}

// ---------------------------------------------------------------------------
// 7. ai_generation_worker (every 60s)
// ---------------------------------------------------------------------------

#[derive(Debug, sqlx::FromRow)]
struct ClaimedAiGenerationRow {
    id: Uuid,
    organization_id: Uuid,
    modality: String,
    prompt: String,
    platform: Option<String>,
    model: Option<String>,
    params: Value,
}

async fn run_ai_generation_worker(state: AppState) -> anyhow::Result<()> {
    let claimed: Vec<ClaimedAiGenerationRow> = sqlx::query_as(
        r#"
        WITH next_jobs AS (
            SELECT id
              FROM ai_generations
             WHERE status = 'pending'
             ORDER BY created_at ASC
             FOR UPDATE SKIP LOCKED
             LIMIT 5
        )
        UPDATE ai_generations g
           SET status = 'running',
               updated_at = NOW()
          FROM next_jobs
         WHERE g.id = next_jobs.id
        RETURNING g.id, g.organization_id, g.modality, g.prompt, g.platform, g.model, g.params
        "#,
    )
    .fetch_all(&state.db)
    .await?;

    if claimed.is_empty() {
        return Ok(());
    }

    for job in claimed {
        let started = Instant::now();

        let Some(mut provider) =
            ai_providers::resolve_ai_studio_provider(&state.db, job.organization_id).await
        else {
            let _ = ai_repo::mark_generation_failed(
                &state.db,
                job.id,
                "AI provider is not configured. Add an API key in Settings → AI Providers or set OPENAI_API_KEY, GEMINI_API_KEY, or AI_API_KEY in .env.",
                0,
            )
            .await;
            state.emit_org_changed(job.organization_id, &["ai"]);
            continue;
        };

        if let Some(model_override) = job
            .model
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            provider.model = model_override.to_string();
        }

        if !matches!(job.modality.as_str(), "text" | "enhance") {
            let msg = format!(
                "Modality '{}' is not supported by the background text worker",
                job.modality
            );
            let _ = ai_repo::mark_generation_failed(&state.db, job.id, &msg, 0).await;
            state.emit_org_changed(job.organization_id, &["ai"]);
            continue;
        }

        let system_prompt = build_worker_ai_system_prompt(&state.db, &job).await;
        let call_result = call_ai_text_provider(&provider, &system_prompt, &job.prompt).await;
        let duration_ms = i32::try_from(started.elapsed().as_millis()).unwrap_or(i32::MAX);

        match call_result {
            Ok(text) => {
                let outputs = json!([
                    {
                        "type": job.modality,
                        "text": text,
                        "platform": job.platform,
                    }
                ]);
                if let Err(err) =
                    ai_repo::mark_generation_succeeded(&state.db, job.id, &outputs, duration_ms)
                        .await
                {
                    tracing::warn!(
                        generation_id = %job.id,
                        error = %err,
                        "Failed persisting succeeded AI generation"
                    );
                }
            }
            Err(err_msg) => {
                if let Err(err) =
                    ai_repo::mark_generation_failed(&state.db, job.id, &err_msg, duration_ms).await
                {
                    tracing::warn!(
                        generation_id = %job.id,
                        error = %err,
                        "Failed persisting failed AI generation"
                    );
                }
            }
        }

        state.emit_org_changed(job.organization_id, &["ai"]);
    }

    Ok(())
}

async fn build_worker_ai_system_prompt(db: &PgPool, job: &ClaimedAiGenerationRow) -> String {
    let mut parts = vec![
        "You are a concise, creative social media copywriter working inside Soocify.".to_string(),
    ];

    if let Some(platform) = job
        .platform
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        parts.push(format!("Target platform: {platform}."));
    }

    if let Some(lang) = job
        .params
        .get("language")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        parts.push(format!("Write in language: {lang}."));
    }

    let client_id = job
        .params
        .get("clientId")
        .and_then(Value::as_str)
        .and_then(|s| Uuid::parse_str(s).ok());
    let social_account_id = job
        .params
        .get("socialAccountId")
        .and_then(Value::as_str)
        .and_then(|s| Uuid::parse_str(s).ok());

    if let Ok(Some(profile)) =
        ai_repo::find_profile(db, job.organization_id, client_id, social_account_id).await
    {
        if let Some(v) = profile
            .brand_voice
            .as_deref()
            .filter(|s| !s.trim().is_empty())
        {
            parts.push(format!("Brand voice: {v}"));
        }
        if let Some(a) = profile.audience.as_deref().filter(|s| !s.trim().is_empty()) {
            parts.push(format!("Target audience: {a}"));
        }
        if let Some(cta) = profile
            .default_cta
            .as_deref()
            .filter(|s| !s.trim().is_empty())
        {
            parts.push(format!("Preferred CTA: {cta}"));
        }
        if !profile.banned_words.is_empty() {
            parts.push(format!(
                "Never use these words: {}",
                profile.banned_words.join(", ")
            ));
        }
    }

    parts.join("\n")
}

async fn call_ai_text_provider(
    provider: &AiProviderConfig,
    system_prompt: &str,
    user_prompt: &str,
) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(45))
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {e}"))?;

    match provider.kind {
        AiProviderKind::OpenAi => {
            let base = provider
                .base_url
                .as_deref()
                .unwrap_or("https://api.openai.com/v1")
                .trim_end_matches('/');
            let url = format!("{base}/chat/completions");

            let resp = client
                .post(&url)
                .bearer_auth(&provider.api_key)
                .json(&json!({
                    "model": provider.model,
                    "messages": [
                        { "role": "system", "content": system_prompt },
                        { "role": "user", "content": user_prompt }
                    ],
                    "temperature": 0.7
                }))
                .send()
                .await
                .map_err(|e| format!("OpenAI request error: {e}"))?;

            let status = resp.status();
            let body: Value = resp
                .json()
                .await
                .map_err(|e| format!("Failed to parse OpenAI response: {e}"))?;

            if !status.is_success() {
                let err_detail = body
                    .pointer("/error/message")
                    .and_then(Value::as_str)
                    .unwrap_or("Upstream OpenAI error");
                return Err(format!("HTTP {}: {err_detail}", status.as_u16()));
            }

            body.pointer("/choices/0/message/content")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .ok_or_else(|| "OpenAI returned an empty completion".to_string())
        }
        AiProviderKind::Gemini => {
            if provider.model.is_empty()
                || provider.model.len() > 128
                || !provider
                    .model
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
            {
                return Err("Invalid Gemini model name".to_string());
            }
            let url = format!(
                "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
                provider.model
            );

            let resp = client
                .post(&url)
                .header("x-goog-api-key", &provider.api_key)
                .json(&json!({
                    "systemInstruction": {
                        "parts": [{ "text": system_prompt }]
                    },
                    "contents": [
                        {
                            "role": "user",
                            "parts": [{ "text": user_prompt }]
                        }
                    ]
                }))
                .send()
                .await
                .map_err(|e| format!("Gemini request error: {e}"))?;

            let status = resp.status();
            let body: Value = resp
                .json()
                .await
                .map_err(|e| format!("Failed to parse Gemini response: {e}"))?;

            if !status.is_success() {
                let err_detail = body
                    .pointer("/error/message")
                    .and_then(Value::as_str)
                    .unwrap_or("Upstream Gemini error");
                return Err(format!("HTTP {}: {err_detail}", status.as_u16()));
            }

            body.pointer("/candidates/0/content/parts/0/text")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .ok_or_else(|| "Gemini returned an empty completion".to_string())
        }
    }
}

// ---------------------------------------------------------------------------
// 8. inbox_lead_inactivity (every 60m)
// ---------------------------------------------------------------------------

#[derive(Debug, sqlx::FromRow)]
struct LeadSettingsFlowRow {
    organization_id: Uuid,
    stages: Value,
    flows: Value,
}

#[derive(Debug, sqlx::FromRow)]
struct StaleLeadRow {
    id: Uuid,
    name: String,
    status: String,
    assigned_to_user_id: Option<Uuid>,
    created_by_user_id: Option<Uuid>,
}

struct ParsedInactivityFlow {
    from_stage: Option<String>,
    to_stage: Option<String>,
    add_tag: Option<String>,
    notify: bool,
    inactivity_hours: i64,
}

fn parse_inactivity_flow(raw: &Value) -> Option<ParsedInactivityFlow> {
    let obj = raw.as_object()?;

    if obj
        .get("enabled")
        .or_else(|| obj.get("isActive"))
        .and_then(Value::as_bool)
        == Some(false)
    {
        return None;
    }

    let trigger = obj
        .get("trigger")
        .or_else(|| obj.get("triggerType"))
        .or_else(|| obj.get("type"))
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();

    let is_inactivity = trigger.contains("inactiv")
        || trigger.contains("stale")
        || trigger == "no_reply"
        || trigger == "no_activity";
    if !is_inactivity {
        return None;
    }

    let inactivity_hours = if let Some(hours) = obj
        .get("inactivityHours")
        .or_else(|| obj.get("hours"))
        .and_then(Value::as_i64)
        .filter(|&h| h > 0)
    {
        hours
    } else {
        let days = obj
            .get("inactivityDays")
            .or_else(|| obj.get("afterDays"))
            .or_else(|| obj.get("days"))
            .and_then(Value::as_i64)
            .filter(|&d| d > 0)?;
        days.saturating_mul(24)
    };

    let from_stage = obj
        .get("fromStage")
        .or_else(|| obj.get("stage"))
        .or_else(|| obj.get("fromStatus"))
        .and_then(Value::as_str)
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty());

    let to_stage = obj
        .get("toStage")
        .or_else(|| obj.get("targetStage"))
        .or_else(|| obj.get("toStatus"))
        .and_then(Value::as_str)
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty());

    let add_tag = obj
        .get("addTag")
        .or_else(|| obj.get("tag"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 40)
        .map(str::to_string);

    let action_name = obj
        .get("action")
        .or_else(|| obj.get("actionType"))
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    let notify = obj.get("notify").and_then(Value::as_bool).unwrap_or(false)
        || action_name.contains("notify");

    if to_stage.is_none() && add_tag.is_none() && !notify {
        return None;
    }

    Some(ParsedInactivityFlow {
        from_stage,
        to_stage,
        add_tag,
        notify,
        inactivity_hours,
    })
}

async fn run_inbox_lead_inactivity(state: AppState) -> anyhow::Result<()> {
    let settings_rows: Vec<LeadSettingsFlowRow> = sqlx::query_as(
        r#"
        SELECT organization_id, stages, flows
          FROM inbox_lead_settings
         WHERE jsonb_typeof(flows) = 'array'
           AND jsonb_array_length(flows) > 0
        "#,
    )
    .fetch_all(&state.db)
    .await?;

    if settings_rows.is_empty() {
        return Ok(());
    }

    let now = Utc::now();

    for row in settings_rows {
        let parsed_stages: Vec<LeadStage> = serde_json::from_value(row.stages).unwrap_or_default();
        let stages = if parsed_stages.is_empty() {
            inbox_leads_service::default_stages()
        } else {
            parsed_stages
        };

        let valid_stage_keys: HashSet<String> = stages.iter().map(|s| s.key.clone()).collect();
        let open_stage_keys: Vec<String> = stages
            .iter()
            .filter(|s| s.kind == "open")
            .map(|s| s.key.clone())
            .collect();
        let stage_labels: HashMap<String, String> = stages
            .iter()
            .map(|s| (s.key.clone(), s.label.clone()))
            .collect();

        let Some(flow_items) = row.flows.as_array() else {
            continue;
        };

        let mut org_changed = false;

        for raw_flow in flow_items {
            let Some(flow) = parse_inactivity_flow(raw_flow) else {
                continue;
            };

            let validated_to_stage = flow
                .to_stage
                .as_deref()
                .filter(|key| valid_stage_keys.contains(*key));

            let source_stages: Vec<String> = match flow.from_stage {
                Some(ref key) if valid_stage_keys.contains(key) => vec![key.clone()],
                Some(_) => continue,
                None => open_stage_keys.clone(),
            };
            if source_stages.is_empty() {
                continue;
            }

            let cutoff = now - ChronoDuration::hours(flow.inactivity_hours);

            let stale_leads: Vec<StaleLeadRow> = sqlx::query_as(
                r#"
                SELECT id, name, status, assigned_to_user_id, created_by_user_id
                  FROM inbox_leads
                 WHERE organization_id = $1
                   AND status = ANY($2)
                   AND COALESCE(last_contact_at, created_at) <= $3
                   AND ($4::text IS NULL OR status <> $4)
                 ORDER BY COALESCE(last_contact_at, created_at) ASC
                 LIMIT 100
                "#,
            )
            .bind(row.organization_id)
            .bind(&source_stages)
            .bind(cutoff)
            .bind(validated_to_stage)
            .fetch_all(&state.db)
            .await?;

            for lead in stale_leads {
                if let Some(target_stage) = validated_to_stage {
                    sqlx::query(
                        r#"
                        UPDATE inbox_leads
                           SET status = $2,
                               updated_at = NOW()
                         WHERE id = $1
                        "#,
                    )
                    .bind(lead.id)
                    .bind(target_stage)
                    .execute(&state.db)
                    .await?;
                    org_changed = true;
                }

                if let Some(ref tag) = flow.add_tag {
                    let res = sqlx::query(
                        r#"
                        UPDATE inbox_leads
                           SET tags = array_append(tags, $2),
                               updated_at = NOW()
                         WHERE id = $1
                           AND NOT ($2 = ANY(tags))
                        "#,
                    )
                    .bind(lead.id)
                    .bind(tag)
                    .execute(&state.db)
                    .await?;
                    if res.rows_affected() > 0 {
                        org_changed = true;
                    }
                }

                if flow.notify {
                    if let Some(recipient_id) = lead.assigned_to_user_id.or(lead.created_by_user_id)
                    {
                        let lead_id_str = lead.id.to_string();
                        let recently_notified: bool = sqlx::query_scalar(
                            r#"
                            SELECT EXISTS(
                                SELECT 1
                                  FROM in_app_notifications
                                 WHERE organization_id = $1
                                   AND user_id = $2
                                   AND type = 'lead_inactivity'
                                   AND metadata->>'leadId' = $3
                                   AND created_at >= $4
                            )
                            "#,
                        )
                        .bind(row.organization_id)
                        .bind(recipient_id)
                        .bind(&lead_id_str)
                        .bind(cutoff)
                        .fetch_one(&state.db)
                        .await?;

                        if !recently_notified {
                            let stage_name = stage_labels
                                .get(&lead.status)
                                .map(String::as_str)
                                .unwrap_or(lead.status.as_str());
                            let body = format!(
                                "Lead \"{}\" in stage \"{}\" has had no activity for {}h.",
                                lead.name, stage_name, flow.inactivity_hours
                            );
                            let _ = notifications_repo::insert_in_app_notification(
                                &state.db,
                                row.organization_id,
                                recipient_id,
                                "lead_inactivity",
                                &format!("Stale lead: {}", lead.name),
                                Some(&body),
                                Some("/inbox/leads"),
                                &json!({
                                    "leadId": lead.id,
                                    "status": lead.status,
                                    "inactivityHours": flow.inactivity_hours,
                                }),
                            )
                            .await;
                        }
                    }
                }
            }
        }

        if org_changed {
            state.emit_org_changed(row.organization_id, &["leads"]);
        }
    }

    Ok(())
}

// ---------------------------------------------------------------------------
// 9. cleanup_sweeps (every 24h)
// ---------------------------------------------------------------------------

async fn run_cleanup_sweeps(state: AppState) -> anyhow::Result<()> {
    let sessions_deleted = sqlx::query("DELETE FROM user_sessions WHERE expires_at < NOW()")
        .execute(&state.db)
        .await?
        .rows_affected();

    let oauth_codes_deleted = sqlx::query("DELETE FROM mcp_oauth_codes WHERE expires_at < NOW()")
        .execute(&state.db)
        .await?
        .rows_affected();

    let activities_deleted =
        sqlx::query("DELETE FROM user_activities WHERE created_at < NOW() - INTERVAL '90 days'")
            .execute(&state.db)
            .await?
            .rows_affected();

    let notifications_deleted = sqlx::query(
        "DELETE FROM in_app_notifications WHERE created_at < NOW() - INTERVAL '90 days'",
    )
    .execute(&state.db)
    .await?
    .rows_affected();

    let devices_deleted = sqlx::query(
        r#"
        DELETE FROM notification_devices
         WHERE (is_active = false AND updated_at < NOW() - INTERVAL '90 days')
            OR last_seen_at < NOW() - INTERVAL '90 days'
        "#,
    )
    .execute(&state.db)
    .await?
    .rows_affected();

    tracing::info!(
        sessions_deleted,
        oauth_codes_deleted,
        activities_deleted,
        notifications_deleted,
        devices_deleted,
        "Daily cleanup sweep completed"
    );

    Ok(())
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use chrono::TimeZone;

    use super::*;

    fn utc(year: i32, month: u32, day: u32, hour: u32, min: u32, sec: u32) -> DateTime<Utc> {
        Utc.with_ymd_and_hms(year, month, day, hour, min, sec)
            .single()
            .expect("valid UTC timestamp")
    }

    #[test]
    fn next_recurrence_time_handles_daily_weekly_monthly_and_weekdays() {
        // Daily
        let base = utc(2026, 3, 10, 14, 30, 0);
        assert_eq!(
            next_recurrence_time(base, "daily"),
            Some(utc(2026, 3, 11, 14, 30, 0))
        );
        assert_eq!(
            next_recurrence_time(base, " DAILY "),
            Some(utc(2026, 3, 11, 14, 30, 0))
        );

        // Weekly
        assert_eq!(
            next_recurrence_time(base, "weekly"),
            Some(utc(2026, 3, 17, 14, 30, 0))
        );

        // Monthly with end-of-month clamping (non-leap & leap years + year rollover)
        let jan_31_non_leap = utc(2026, 1, 31, 9, 0, 0);
        assert_eq!(
            next_recurrence_time(jan_31_non_leap, "monthly"),
            Some(utc(2026, 2, 28, 9, 0, 0))
        );
        let jan_31_leap = utc(2028, 1, 31, 9, 0, 0);
        assert_eq!(
            next_recurrence_time(jan_31_leap, "monthly"),
            Some(utc(2028, 2, 29, 9, 0, 0))
        );
        let dec_15 = utc(2026, 12, 15, 18, 45, 0);
        assert_eq!(
            next_recurrence_time(dec_15, "monthly"),
            Some(utc(2027, 1, 15, 18, 45, 0))
        );

        // Weekdays: Fri -> Mon, Sat -> Mon, Sun -> Mon, Thu -> Fri
        let fri = utc(2026, 5, 1, 10, 0, 0); // 2026-05-01 is Friday
        assert_eq!(
            next_recurrence_time(fri, "weekdays"),
            Some(utc(2026, 5, 4, 10, 0, 0))
        );
        let sat = utc(2026, 5, 2, 10, 0, 0);
        assert_eq!(
            next_recurrence_time(sat, "weekdays"),
            Some(utc(2026, 5, 4, 10, 0, 0))
        );
        let sun = utc(2026, 5, 3, 10, 0, 0);
        assert_eq!(
            next_recurrence_time(sun, "weekdays"),
            Some(utc(2026, 5, 4, 10, 0, 0))
        );
        let thu = utc(2026, 4, 30, 10, 0, 0);
        assert_eq!(
            next_recurrence_time(thu, "weekdays"),
            Some(utc(2026, 5, 1, 10, 0, 0))
        );

        // Non-recurring / unknown
        assert_eq!(next_recurrence_time(base, "once"), None);
        assert_eq!(next_recurrence_time(base, ""), None);
        assert_eq!(next_recurrence_time(base, "yearly"), None);
    }

    #[test]
    fn is_missed_slot_respects_grace_window() {
        let now = utc(2026, 5, 10, 12, 0, 0);

        // Future slot is never missed
        assert!(!is_missed_slot(utc(2026, 5, 10, 13, 0, 0), now, 24));
        // Exactly at now is not missed
        assert!(!is_missed_slot(now, now, 24));
        // Within grace window (23h59m ago) is not missed
        assert!(!is_missed_slot(utc(2026, 5, 9, 12, 1, 0), now, 24));
        // Exactly on the 24h boundary is not missed
        assert!(!is_missed_slot(utc(2026, 5, 9, 12, 0, 0), now, 24));
        // Past 24h grace window is missed
        assert!(is_missed_slot(utc(2026, 5, 9, 11, 59, 59), now, 24));
        // Shorter custom grace window
        assert!(is_missed_slot(utc(2026, 5, 10, 9, 0, 0), now, 2));
        assert!(!is_missed_slot(utc(2026, 5, 10, 10, 30, 0), now, 2));
    }

    #[test]
    fn should_run_schedulers_honors_env_and_node_env() {
        assert!(should_run_schedulers(None, "development"));
        assert!(should_run_schedulers(None, "production"));
        assert!(should_run_schedulers(Some("false"), "production"));
        assert!(should_run_schedulers(Some("0"), "production"));
        assert!(should_run_schedulers(Some(""), "production"));

        assert!(!should_run_schedulers(None, "test"));
        assert!(!should_run_schedulers(None, " TEST "));
        assert!(!should_run_schedulers(Some("true"), "production"));
        assert!(!should_run_schedulers(Some(" TRUE "), "development"));
        assert!(!should_run_schedulers(Some("1"), "production"));
    }

    #[test]
    fn next_slot_occurrence_computes_same_day_and_next_week() {
        // 2026-05-04 is Monday (day_of_week = 1)
        let morning = utc(2026, 5, 4, 8, 0, 0);
        assert_eq!(
            next_slot_occurrence(morning, 1, "09:30"),
            Some(utc(2026, 5, 4, 9, 30, 0))
        );

        let afternoon = utc(2026, 5, 4, 10, 0, 0);
        assert_eq!(
            next_slot_occurrence(afternoon, 1, "09:30"),
            Some(utc(2026, 5, 11, 9, 30, 0))
        );

        // Invalid day or time returns None
        assert_eq!(next_slot_occurrence(morning, 7, "09:30"), None);
        assert_eq!(next_slot_occurrence(morning, 1, "25:00"), None);
    }

    #[test]
    fn parse_inactivity_flow_extracts_valid_rules() {
        let valid = json!({
            "enabled": true,
            "trigger": "inactivity",
            "fromStage": "contacted",
            "toStage": "lost",
            "days": 14,
            "addTag": "stale",
            "notify": true
        });
        let parsed = parse_inactivity_flow(&valid).expect("should parse valid flow");
        assert_eq!(parsed.from_stage.as_deref(), Some("contacted"));
        assert_eq!(parsed.to_stage.as_deref(), Some("lost"));
        assert_eq!(parsed.add_tag.as_deref(), Some("stale"));
        assert!(parsed.notify);
        assert_eq!(parsed.inactivity_hours, 14 * 24);

        let disabled = json!({
            "enabled": false,
            "trigger": "inactivity",
            "days": 7,
            "toStage": "lost"
        });
        assert!(parse_inactivity_flow(&disabled).is_none());

        let non_inactivity = json!({
            "enabled": true,
            "trigger": "stage_changed",
            "days": 7,
            "toStage": "lost"
        });
        assert!(parse_inactivity_flow(&non_inactivity).is_none());
    }
}
