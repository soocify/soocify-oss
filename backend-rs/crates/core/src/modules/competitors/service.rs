use std::collections::{BTreeMap, HashSet};

use chrono::{DateTime, Datelike, Duration, NaiveDate, Utc};
use serde::Serialize;
use serde_json::{json, Value};
use sqlx::PgPool;
use uuid::Uuid;

use crate::{
    error::{AppError, AppResult},
    state::AppState,
};

use super::{
    dto::{
        ComparisonQuery, CompetitorAccountView, CreateCompetitorDto, ListCompetitorsQuery,
        TimeseriesQuery,
    },
    repo,
};

pub const TRACKABLE_COMPETITOR_PLATFORMS: &[&str] = &[
    "instagram",
    "facebook",
    "twitter",
    "tiktok",
    "linkedin",
    "youtube",
    "threads",
    "bluesky",
    "mastodon",
    "pinterest",
];

pub async fn get_platforms(db: &PgPool, org_id: Uuid) -> AppResult<Value> {
    let connected_rows = repo::fetch_connected_platforms(db, org_id).await?;
    let connected: HashSet<String> = connected_rows.into_iter().collect();
    let trackable_set: HashSet<&str> = TRACKABLE_COMPETITOR_PLATFORMS.iter().copied().collect();

    let mut ordered: Vec<String> = TRACKABLE_COMPETITOR_PLATFORMS
        .iter()
        .map(|s| (*s).to_string())
        .collect();
    for p in &connected {
        if !trackable_set.contains(p.as_str()) {
            ordered.push(p.clone());
        }
    }

    let platforms: Vec<Value> = ordered
        .into_iter()
        .map(|platform| {
            let is_trackable = trackable_set.contains(platform.as_str());
            json!({
                "platform": platform,
                "connected": connected.contains(&platform),
                "trackable": is_trackable,
                "source": if is_trackable { Value::String("api".into()) } else { Value::Null },
                "limitations": Value::Null,
            })
        })
        .collect();

    Ok(json!({
        "platforms": platforms,
        "scrapingEnabled": false,
    }))
}

pub async fn list_competitors(
    db: &PgPool,
    org_id: Uuid,
    query: &ListCompetitorsQuery,
) -> AppResult<Vec<CompetitorAccountView>> {
    let platform = query
        .platform
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase);

    repo::list_competitors(db, org_id, query.client_id, platform.as_deref()).await
}

pub async fn create_competitor(
    state: &AppState,
    org_id: Uuid,
    body: CreateCompetitorDto,
) -> AppResult<CompetitorAccountView> {
    let platform = body.platform.trim().to_ascii_lowercase();
    if platform == "email" {
        return Err(AppError::bad_request(
            "Email cannot be tracked as a competitor channel",
        ));
    }
    if !TRACKABLE_COMPETITOR_PLATFORMS.contains(&platform.as_str()) {
        return Err(AppError::bad_request(format!(
            "Unsupported competitor platform: {platform}"
        )));
    }

    let handle = body
        .handle
        .trim()
        .trim_start_matches('@')
        .trim()
        .to_string();
    if handle.is_empty() {
        return Err(AppError::bad_request("Competitor handle is required"));
    }

    let existing =
        repo::find_duplicate_competitor(&state.db, org_id, body.client_id, &platform, &handle)
            .await?;

    if existing.is_some() {
        return Err(AppError::conflict(format!(
            "{handle} is already tracked on {platform}"
        )));
    }

    let row = repo::insert_competitor(&state.db, org_id, &platform, &handle, body).await?;

    state.emit_org_changed(org_id, &["competitors"]);
    Ok(row)
}

pub async fn remove_competitor(state: &AppState, org_id: Uuid, id: Uuid) -> AppResult<()> {
    let rows_affected = repo::delete_competitor(&state.db, id, org_id).await?;
    if rows_affected == 0 {
        return Err(AppError::not_found("Competitor not found"));
    }

    state.emit_org_changed(org_id, &["competitors"]);
    Ok(())
}

pub async fn get_comparison(
    db: &PgPool,
    org_id: Uuid,
    query: &ComparisonQuery,
) -> AppResult<Value> {
    let (since, until) = resolve_window(query.from.as_deref(), query.to.as_deref(), query.days)?;
    let period_days = ((until - since).num_seconds() as f64 / 86_400.0)
        .round()
        .max(1.0) as i64;

    let competitors = repo::list_competitors(db, org_id, query.client_id, None).await?;

    let mut platforms_seen: Vec<String> = Vec::new();
    for c in &competitors {
        if !platforms_seen.contains(&c.platform) {
            platforms_seen.push(c.platform.clone());
        }
    }

    let mut platform_results = Vec::new();

    for platform in platforms_seen {
        let own = compute_own_performance(
            db,
            org_id,
            &platform,
            query.client_id,
            since,
            until,
            period_days,
        )
        .await?;

        let mut rivals = Vec::new();
        for comp in competitors.iter().filter(|c| c.platform == platform) {
            let posts =
                repo::fetch_competitor_post_engagements(db, comp.id, org_id, since, until).await?;

            let summary = summarise_engagement(&posts, comp.follower_count as i64, period_days);
            let effective_er = if posts.is_empty() && comp.engagement_rate > 0.0 {
                Some(comp.engagement_rate)
            } else {
                summary.engagement_rate
            };

            rivals.push(json!({
                "id": comp.id,
                "handle": comp.handle,
                "displayName": comp.display_name,
                "profileUrl": comp.profile_url,
                "avatarUrl": comp.avatar_url,
                "profileImageUrl": comp.avatar_url,
                "followers": comp.follower_count,
                "followingCount": comp.following_count,
                "postsCount": comp.posts_count,
                "lastSyncedAt": comp.last_synced_at,
                "lastSyncError": comp.last_sync_error,
                "postCount": summary.post_count,
                "totalEngagement": summary.total_engagement,
                "averageEngagement": summary.average_engagement,
                "engagementRate": effective_er,
                "postsPerWeek": summary.posts_per_week,
            }));
        }

        platform_results.push(json!({
            "platform": platform,
            "own": own,
            "competitors": rivals,
        }));
    }

    Ok(json!({
        "periodDays": period_days,
        "from": since.to_rfc3339(),
        "to": until.to_rfc3339(),
        "platforms": platform_results,
    }))
}

pub async fn get_timeseries(
    db: &PgPool,
    org_id: Uuid,
    query: &TimeseriesQuery,
) -> AppResult<Value> {
    let days = query.days.unwrap_or(30).clamp(1, 365);
    let interval = match query.interval.as_deref() {
        Some("week") => "week",
        _ => "day",
    };
    let platform_filter = query
        .platform
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase);
    let since = Utc::now() - Duration::days(days);

    // Own accounts on the selected platform(s)
    let own_accounts =
        repo::fetch_own_account_followers(db, org_id, platform_filter.as_deref(), query.client_id)
            .await?;

    let own = if own_accounts.is_empty() {
        Value::Null
    } else {
        let acc_ids: Vec<Uuid> = own_accounts.iter().map(|a| a.id).collect();
        let own_followers: i64 = own_accounts.iter().map(|a| a.follower_count as i64).sum();

        let pp_rows = repo::fetch_own_post_analytics_since(db, &acc_ids, since).await?;

        let post_points: Vec<BucketInput> = pp_rows
            .into_iter()
            .map(|(ts, analytics)| BucketInput {
                published_at: ts,
                likes: json_i64(&analytics, "likes"),
                comments: json_i64(&analytics, "comments"),
                shares: json_i64(&analytics, "shares"),
                views: json_i64(&analytics, "videoViews").max(json_i64(&analytics, "views")),
            })
            .collect();

        json!({
            "id": "own",
            "label": "You",
            "followers": own_followers,
            "buckets": build_buckets(&post_points, interval),
        })
    };

    // Tracked competitors
    let competitors =
        repo::list_competitors(db, org_id, query.client_id, platform_filter.as_deref()).await?;

    let since_date = since.date_naive();
    let mut series = Vec::new();

    for comp in competitors {
        let posts = repo::fetch_competitor_post_timeseries(db, comp.id, org_id, since).await?;

        let points: Vec<BucketInput> = posts
            .into_iter()
            .map(|(ts, likes, comments, shares, views)| BucketInput {
                published_at: ts,
                likes: likes as i64,
                comments: comments as i64,
                shares: shares as i64,
                views,
            })
            .collect();

        let snapshots = repo::fetch_competitor_snapshots_since(db, comp.id, since_date).await?;

        series.push(json!({
            "id": comp.id,
            "label": comp.display_name.unwrap_or_else(|| comp.handle.clone()),
            "handle": comp.handle,
            "platform": comp.platform,
            "followers": comp.follower_count,
            "buckets": build_buckets(&points, interval),
            "snapshots": snapshots,
        }));
    }

    Ok(json!({
        "platform": platform_filter,
        "interval": interval,
        "periodDays": days,
        "own": own,
        "competitors": series,
    }))
}

pub async fn get_posts(
    db: &PgPool,
    org_id: Uuid,
    id: Uuid,
    days_param: Option<i64>,
) -> AppResult<Value> {
    let competitor = repo::find_competitor_by_id(db, id, org_id)
        .await?
        .ok_or_else(|| AppError::not_found("Competitor not found"))?;

    let days = days_param.unwrap_or(30).clamp(1, 365);
    let since = Utc::now() - Duration::days(days);

    let rows = repo::fetch_competitor_posts_since(db, competitor.id, org_id, since).await?;

    let followers = competitor.follower_count as i64;
    let posts: Vec<Value> = rows
        .into_iter()
        .map(|p| {
            let engagement = (p.likes as i64) + (p.comments as i64) + (p.shares as i64);
            let engagement_rate = if followers > 0 {
                Some(((engagement as f64 / followers as f64) * 100.0 * 10_000.0).round() / 10_000.0)
            } else {
                None
            };
            let media_urls: Vec<String> = p.media_url.clone().into_iter().collect();
            json!({
                "id": p.id,
                "externalId": p.external_id,
                "caption": p.caption,
                "content": p.caption,
                "permalink": p.permalink,
                "url": p.permalink,
                "mediaUrl": p.media_url,
                "mediaUrls": media_urls,
                "likes": p.likes,
                "comments": p.comments,
                "shares": p.shares,
                "views": p.views,
                "engagement": engagement,
                "engagementRate": engagement_rate,
                "publishedAt": p.published_at,
            })
        })
        .collect();

    Ok(json!({
        "competitor": {
            "id": competitor.id,
            "handle": competitor.handle,
            "displayName": competitor.display_name,
            "platform": competitor.platform,
            "followers": competitor.follower_count,
        },
        "posts": posts,
    }))
}

struct EngagementSummary {
    post_count: usize,
    total_engagement: i64,
    average_engagement: f64,
    engagement_rate: Option<f64>,
    posts_per_week: f64,
}

fn summarise_engagement(
    posts: &[(i32, i32, i32)],
    followers: i64,
    period_days: i64,
) -> EngagementSummary {
    let post_count = posts.len();
    let total_engagement: i64 = posts
        .iter()
        .map(|(l, c, s)| (*l as i64) + (*c as i64) + (*s as i64))
        .sum();
    let avg = if post_count > 0 {
        total_engagement as f64 / post_count as f64
    } else {
        0.0
    };
    let engagement_rate = if followers > 0 {
        Some(((avg / followers as f64) * 100.0 * 10_000.0).round() / 10_000.0)
    } else {
        None
    };
    let posts_per_week = if period_days > 0 {
        (((post_count as f64 / period_days as f64) * 7.0) * 10.0).round() / 10.0
    } else {
        0.0
    };

    EngagementSummary {
        post_count,
        total_engagement,
        average_engagement: (avg * 10.0).round() / 10.0,
        engagement_rate,
        posts_per_week,
    }
}

async fn compute_own_performance(
    db: &PgPool,
    org_id: Uuid,
    platform: &str,
    client_id: Option<Uuid>,
    since: DateTime<Utc>,
    until: DateTime<Utc>,
    period_days: i64,
) -> AppResult<Value> {
    let accounts = repo::fetch_own_accounts_for_platform(db, org_id, platform, client_id).await?;

    if accounts.is_empty() {
        return Ok(Value::Null);
    }

    let ids: Vec<Uuid> = accounts.iter().map(|a| a.id).collect();
    let names: Vec<String> = accounts.iter().map(|a| a.account_name.clone()).collect();
    let followers: i64 = accounts.iter().map(|a| a.follower_count as i64).sum();

    let analytics_rows = repo::fetch_own_post_analytics_window(db, &ids, since, until).await?;

    let post_tuples: Vec<(i32, i32, i32)> = analytics_rows
        .into_iter()
        .map(|(v,)| {
            (
                json_i64(&v, "likes") as i32,
                json_i64(&v, "comments") as i32,
                json_i64(&v, "shares") as i32,
            )
        })
        .collect();

    let summary = summarise_engagement(&post_tuples, followers, period_days);

    Ok(json!({
        "accountNames": names,
        "followers": followers,
        "postCount": summary.post_count,
        "totalEngagement": summary.total_engagement,
        "averageEngagement": summary.average_engagement,
        "engagementRate": summary.engagement_rate,
        "postsPerWeek": summary.posts_per_week,
    }))
}

struct BucketInput {
    published_at: DateTime<Utc>,
    likes: i64,
    comments: i64,
    shares: i64,
    views: i64,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct TimeBucket {
    date: String,
    posts: i64,
    likes: i64,
    comments: i64,
    shares: i64,
    views: i64,
    engagement: i64,
}

fn build_buckets(inputs: &[BucketInput], interval: &str) -> Vec<TimeBucket> {
    let mut map: BTreeMap<String, TimeBucket> = BTreeMap::new();
    for item in inputs {
        let mut date = item.published_at.date_naive();
        if interval == "week" {
            let offset = date.weekday().num_days_from_monday() as i64;
            date -= Duration::days(offset);
        }
        let key = date.format("%Y-%m-%d").to_string();
        let entry = map.entry(key.clone()).or_insert_with(|| TimeBucket {
            date: key,
            ..Default::default()
        });
        entry.posts += 1;
        entry.likes += item.likes;
        entry.comments += item.comments;
        entry.shares += item.shares;
        entry.views += item.views;
        entry.engagement += item.likes + item.comments + item.shares;
    }
    map.into_values().collect()
}

fn resolve_window(
    from: Option<&str>,
    to: Option<&str>,
    days: Option<i64>,
) -> AppResult<(DateTime<Utc>, DateTime<Utc>)> {
    if let (Some(f), Some(t)) = (
        from.map(str::trim).filter(|s| !s.is_empty()),
        to.map(str::trim).filter(|s| !s.is_empty()),
    ) {
        let since = parse_dt(f, false)?;
        let until = parse_dt(t, true)?;
        if until < since {
            return Err(AppError::bad_request(
                "'to' date must be on or after 'from' date",
            ));
        }
        return Ok((since, until));
    }

    let d = days.unwrap_or(30).clamp(1, 365);
    let until = Utc::now();
    let since = until - Duration::days(d);
    Ok((since, until))
}

fn parse_dt(s: &str, end_of_day: bool) -> AppResult<DateTime<Utc>> {
    if let Ok(dt) = DateTime::parse_from_rfc3339(s) {
        return Ok(dt.with_timezone(&Utc));
    }
    if let Ok(date) = NaiveDate::parse_from_str(s, "%Y-%m-%d") {
        let naive = if end_of_day {
            date.and_hms_opt(23, 59, 59)
        } else {
            date.and_hms_opt(0, 0, 0)
        }
        .ok_or_else(|| AppError::bad_request(format!("Invalid date: {s}")))?;
        return Ok(naive.and_utc());
    }
    Err(AppError::bad_request(format!(
        "Invalid date '{s}'. Use ISO-8601 or YYYY-MM-DD."
    )))
}

fn json_i64(v: &Value, key: &str) -> i64 {
    match v.get(key) {
        Some(Value::Number(n)) => n
            .as_i64()
            .or_else(|| n.as_f64().map(|f| f.round() as i64))
            .unwrap_or(0),
        Some(Value::String(s)) => s.parse::<i64>().unwrap_or(0),
        _ => 0,
    }
}
