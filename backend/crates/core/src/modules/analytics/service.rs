use std::collections::{BTreeMap, HashMap};

use chrono::{DateTime, Datelike, Duration, NaiveDate, Timelike, Utc};
use serde_json::{json, Value};
use sqlx::PgPool;
use uuid::Uuid;

use crate::error::{AppError, AppResult};

use super::{
    dto::{AnalyticsMetrics, AnalyticsRangeQuery, AnalyticsTimeseriesPoint, ContentInsightView},
    model::PlatformMetricRow,
    repo,
};

pub fn retention_window() -> Value {
    json!({
        "analyticsDays": -1,
        "unlimited": true,
        "earliestDate": null,
    })
}

pub fn metric_support() -> Value {
    all_metric_support()
}

pub async fn get_dashboard(db: &PgPool, org_id: Uuid, client_id: Option<Uuid>) -> AppResult<Value> {
    let now = Utc::now();
    let window_days = 30_i64;
    let month_ago = now - Duration::days(window_days);
    let two_months_ago = now - Duration::days(window_days * 2);

    // 1. Post counts (exclude templates)
    let (total_posts, posts_this_month, posts_prev_month) =
        repo::fetch_dashboard_post_counts(db, org_id, client_id, month_ago, now, two_months_ago)
            .await?;

    // 2. Active upcoming schedules count (`scheduled_for > NOW()`)
    let scheduled_count = repo::count_upcoming_schedules(db, org_id, client_id).await?;

    // 3. Connected social accounts & total followers
    let (connected_accounts, total_followers) =
        repo::fetch_connected_account_stats(db, org_id, client_id).await?;

    // 4. Unread inbox messages/threads (gracefully returns 0 if inbox_threads is absent or empty)
    let (unread_inbox_threads, unread_inbox_messages) =
        repo::fetch_unread_inbox_stats(db, org_id).await;

    // 5. Upcoming scheduled posts (next 5)
    let upcoming_rows = repo::fetch_upcoming_schedules(db, org_id, client_id).await?;
    let upcoming_post_ids: Vec<Uuid> = upcoming_rows.iter().map(|r| r.post_id).collect();
    let upcoming_platforms = repo::fetch_enabled_post_platforms(db, &upcoming_post_ids).await?;

    let upcoming_posts: Vec<Value> = upcoming_rows
        .into_iter()
        .map(|row| {
            let platforms: Vec<&str> = upcoming_platforms
                .iter()
                .filter(|(pid, _)| *pid == row.post_id)
                .map(|(_, p)| p.as_str())
                .collect();
            let title = derive_post_title(row.title.as_deref(), row.content.as_deref());
            let client = row
                .client_id
                .map(|cid| json!({ "id": cid, "name": row.client_name }));
            json!({
                "id": row.schedule_id,
                "postId": row.post_id,
                "title": title,
                "scheduledFor": row.scheduled_for,
                "client": client,
                "platforms": platforms,
            })
        })
        .collect();

    // 6. Published posts & aggregated reach / engagement metrics
    let published_rows = repo::fetch_published_posts(db, org_id, client_id).await?;
    let published_ids: Vec<Uuid> = published_rows.iter().map(|p| p.id).collect();
    let platform_rows = repo::fetch_post_platform_metrics(db, &published_ids).await?;

    let mut platforms_by_post: HashMap<Uuid, Vec<&PlatformMetricRow>> = HashMap::new();
    for pr in &platform_rows {
        platforms_by_post.entry(pr.post_id).or_default().push(pr);
    }

    let mut totals = AnalyticsMetrics::default();
    let mut reach_this_month = 0_i64;
    let mut reach_prev_month = 0_i64;
    let mut recent_posts = Vec::new();

    for (idx, post) in published_rows.iter().enumerate() {
        let p_rows = platforms_by_post
            .get(&post.id)
            .map(Vec::as_slice)
            .unwrap_or(&[]);

        let mut post_metrics = AnalyticsMetrics::default();
        for pr in p_rows {
            post_metrics.add_json(&pr.analytics);
        }

        totals.add(&post_metrics);
        if post.created_at >= month_ago {
            reach_this_month += post_metrics.reach;
        } else if post.created_at >= two_months_ago && post.created_at < month_ago {
            reach_prev_month += post_metrics.reach;
        }

        if idx < 5 {
            let platforms: Vec<&str> = p_rows
                .iter()
                .filter_map(|pr| pr.platform.as_deref())
                .collect();
            let breakdown: Vec<Value> = p_rows
                .iter()
                .filter_map(|pr| {
                    let plat = pr.platform.as_deref()?;
                    let mut m = AnalyticsMetrics::default();
                    m.add_json(&pr.analytics);
                    let views = if m.video_views > 0 {
                        m.video_views
                    } else {
                        m.impressions
                    };
                    Some(json!({
                        "platform": plat,
                        "accountName": pr.account_name,
                        "reach": m.reach,
                        "views": views,
                        "engagement": m.engagement,
                        "likes": m.likes,
                        "comments": m.comments,
                        "shares": m.shares,
                    }))
                })
                .collect();

            let views = if post_metrics.video_views > 0 {
                post_metrics.video_views
            } else {
                post_metrics.impressions
            };
            let client = post
                .client_id
                .map(|cid| json!({ "id": cid, "name": post.client_name }));

            recent_posts.push(json!({
                "id": post.id,
                "title": derive_post_title(post.title.as_deref(), post.content.as_deref()),
                "status": post.status,
                "createdAt": post.created_at,
                "client": client,
                "platforms": platforms,
                "reach": post_metrics.reach,
                "views": views,
                "engagement": post_metrics.engagement,
                "likes": post_metrics.likes,
                "comments": post_metrics.comments,
                "shares": post_metrics.shares,
                "platformBreakdown": breakdown,
            }));
        }
    }

    Ok(json!({
        "stats": {
            "totalPosts": total_posts,
            "totalPostsChange": pct_change(posts_this_month, posts_prev_month),
            "scheduled": scheduled_count,
            "totalReach": totals.reach,
            "totalReachChange": pct_change(reach_this_month, reach_prev_month),
            "engagementRate": totals.engagement_rate(),
            "connectedAccounts": connected_accounts,
            "totalFollowers": total_followers,
            "unreadInbox": unread_inbox_messages,
            "unreadInboxThreads": unread_inbox_threads,
        },
        "recentPosts": recent_posts,
        "upcomingPosts": upcoming_posts,
        "period": {
            "retentionDays": -1,
            "windowDays": window_days,
            "from": month_ago,
            "to": now,
            "comparedToFrom": two_months_ago,
            "comparedToTo": month_ago,
        },
    }))
}

pub async fn get_analytics(
    db: &PgPool,
    org_id: Uuid,
    query: &AnalyticsRangeQuery,
) -> AppResult<Value> {
    let start_date = parse_date_param(query.start_date.as_deref(), false)?;
    let end_date = parse_date_param(query.end_date.as_deref(), true)?;
    let platform = query
        .platform
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase);

    compute_org_analytics(
        db,
        org_id,
        start_date,
        end_date,
        platform.as_deref(),
        query.client_id,
        query.social_account_id,
    )
    .await
}

pub async fn get_client_analytics(
    db: &PgPool,
    org_id: Uuid,
    client_id: Uuid,
    query: &AnalyticsRangeQuery,
) -> AppResult<Value> {
    let start_date = parse_date_param(query.start_date.as_deref(), false)?;
    let end_date = parse_date_param(query.end_date.as_deref(), true)?;
    let platform = query
        .platform
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase);

    compute_org_analytics(
        db,
        org_id,
        start_date,
        end_date,
        platform.as_deref(),
        Some(client_id),
        query.social_account_id,
    )
    .await
}

pub async fn get_post_analytics(db: &PgPool, org_id: Uuid, post_id: Uuid) -> AppResult<Value> {
    let post = repo::find_post_detail(db, post_id, org_id)
        .await?
        .ok_or_else(|| AppError::not_found("Post not found"))?;

    let platforms = repo::fetch_post_platform_details(db, post.id).await?;

    let mut agg = AnalyticsMetrics::default();
    let platform_views: Vec<Value> = platforms
        .iter()
        .map(|pl| {
            agg.add_json(&pl.analytics);
            json!({
                "id": pl.id,
                "socialAccountId": pl.social_account_id,
                "platform": pl.platform,
                "accountName": pl.account_name,
                "platformPostId": pl.platform_post_id,
                "publishedAt": pl.published_at,
                "publishStatus": pl.publish_status,
                "analytics": pl.analytics,
            })
        })
        .collect();

    let client = post.client_id.map(|cid| {
        json!({
            "id": cid,
            "name": post.client_name,
            "companyName": post.client_company_name,
        })
    });

    Ok(json!({
        "id": post.id,
        "title": post.title,
        "content": post.content,
        "contentType": post.content_type,
        "mediaUrls": post.media_urls.unwrap_or_default(),
        "createdAt": post.created_at,
        "client": client,
        "platforms": platform_views,
        "analytics": agg,
    }))
}

pub async fn get_social_account_analytics(
    db: &PgPool,
    org_id: Uuid,
    social_account_id: Uuid,
    query: &AnalyticsRangeQuery,
) -> AppResult<Value> {
    let account = repo::find_social_account_info(db, social_account_id, org_id)
        .await?
        .ok_or_else(|| AppError::not_found("Social account not found"))?;

    let start_date = parse_date_param(query.start_date.as_deref(), false)?;
    let end_date = parse_date_param(query.end_date.as_deref(), true)?;

    let rows =
        repo::fetch_social_account_posts(db, social_account_id, org_id, start_date, end_date)
            .await?;

    let mut summary = AnalyticsMetrics::default();
    let mut series: BTreeMap<String, AnalyticsTimeseriesPoint> = BTreeMap::new();

    let posts: Vec<Value> = rows
        .into_iter()
        .map(|row| {
            let mut m = AnalyticsMetrics::default();
            m.add_json(&row.analytics);
            summary.add(&m);

            let date_key = row
                .published_at
                .unwrap_or(row.created_at)
                .date_naive()
                .format("%Y-%m-%d")
                .to_string();
            let pt = series
                .entry(date_key.clone())
                .or_insert_with(|| AnalyticsTimeseriesPoint {
                    date: date_key,
                    ..Default::default()
                });
            pt.posts_count += 1;
            pt.impressions += m.impressions;
            pt.reach += m.reach;
            pt.engagement += m.engagement;
            pt.likes += m.likes;
            pt.comments += m.comments;
            pt.shares += m.shares;
            pt.views += if m.video_views > 0 {
                m.video_views
            } else {
                m.impressions
            };

            let client = row.client_id.map(|cid| {
                json!({
                    "id": cid,
                    "name": row.client_name,
                    "companyName": row.client_company_name,
                })
            });

            json!({
                "id": row.post_id,
                "title": row.title,
                "content": row.content,
                "contentType": row.content_type,
                "mediaUrls": row.media_urls.unwrap_or_default(),
                "publishedAt": row.published_at,
                "platformPostId": row.platform_post_id,
                "publishStatus": row.publish_status,
                "client": client,
                "analytics": row.analytics,
            })
        })
        .collect();

    // Merge daily account snapshots
    let start_naive = start_date.map(|d| d.date_naive());
    let end_naive = end_date.map(|d| d.date_naive());

    let snapshots =
        repo::fetch_account_snapshots(db, org_id, social_account_id, start_naive, end_naive)
            .await?;

    for snap in snapshots {
        let key = snap.snapshot_date.format("%Y-%m-%d").to_string();
        let pt = series
            .entry(key.clone())
            .or_insert_with(|| AnalyticsTimeseriesPoint {
                date: key,
                ..Default::default()
            });
        pt.followers = snap.followers as i64;
        pt.following = snap.following as i64;
        if pt.posts_count == 0 {
            pt.posts_count = snap.posts_count as i64;
        }
        if pt.impressions == 0 {
            pt.impressions = snap.impressions;
        }
        if pt.reach == 0 {
            pt.reach = snap.reach;
        }
        if pt.engagement == 0 {
            pt.engagement = snap.engagements;
        }
    }

    let total_posts = posts.len();
    let timeseries: Vec<AnalyticsTimeseriesPoint> = series.into_values().collect();

    Ok(json!({
        "socialAccount": {
            "id": account.id,
            "platform": account.platform,
            "accountName": account.account_name,
            "followerCount": account.follower_count,
            "profileImageUrl": account.profile_image_url,
        },
        "summary": summary,
        "timeseries": timeseries,
        "posts": posts,
        "totalPosts": total_posts,
    }))
}

pub async fn get_insights(
    db: &PgPool,
    org_id: Uuid,
    days_param: Option<i64>,
) -> AppResult<Vec<ContentInsightView>> {
    let days = days_param.unwrap_or(90).clamp(1, 365);
    let since = Utc::now() - Duration::days(days);

    let rows = repo::fetch_insight_posts(db, org_id, since).await?;

    if rows.is_empty() {
        return Ok(Vec::new());
    }

    let total = rows.len();
    let mut insights = Vec::new();

    // 1. Best posting times (day of week + UTC hour)
    let mut time_buckets: HashMap<(String, u32), (usize, i64)> = HashMap::new();
    for r in &rows {
        let day = weekday_name(r.published_at.weekday()).to_string();
        let hour = r.published_at.hour();
        let mut m = AnalyticsMetrics::default();
        m.add_json(&r.analytics);
        let entry = time_buckets.entry((day, hour)).or_insert((0, 0));
        entry.0 += 1;
        entry.1 += m.engagement;
    }

    let mut all_times: Vec<Value> = time_buckets
        .into_iter()
        .map(|((day, hour), (count, total_eng))| {
            let avg = total_eng as f64 / count as f64;
            json!({
                "day": day,
                "hour": hour,
                "avgEngagement": (avg * 10.0).round() / 10.0,
                "postCount": count,
            })
        })
        .collect();
    all_times.sort_by(|a, b| {
        let av = a["avgEngagement"].as_f64().unwrap_or(0.0);
        let bv = b["avgEngagement"].as_f64().unwrap_or(0.0);
        bv.partial_cmp(&av).unwrap_or(std::cmp::Ordering::Equal)
    });
    let top_times: Vec<Value> = all_times.iter().take(5).cloned().collect();
    let time_recs: Vec<String> = top_times
        .iter()
        .map(|t| {
            let day = t["day"].as_str().unwrap_or("weekday");
            let hour = t["hour"].as_u64().unwrap_or(9) as u32;
            let avg = t["avgEngagement"].as_f64().unwrap_or(0.0).round() as i64;
            format!(
                "Post on {day}s at {} for {avg} avg engagement",
                format_hour(hour)
            )
        })
        .collect();

    insights.push(ContentInsightView {
        insight_type: "best_time".to_string(),
        title: "Best Posting Times".to_string(),
        description: format!("Based on {total} posts over the last {days} days"),
        data: json!({
            "topTimes": top_times,
            "allTimes": all_times,
        }),
        recommendations: time_recs,
        confidence: calc_confidence(total, 50),
    });

    // 2. Content type performance
    let mut by_type_map: HashMap<String, (usize, i64, i64)> = HashMap::new();
    for r in &rows {
        let mut m = AnalyticsMetrics::default();
        m.add_json(&r.analytics);
        let entry = by_type_map
            .entry(r.content_type.clone())
            .or_insert((0, 0, 0));
        entry.0 += 1;
        entry.1 += m.engagement;
        entry.2 += m.reach;
    }

    let mut by_type: Vec<Value> = by_type_map
        .into_iter()
        .map(|(ctype, (count, eng, reach))| {
            let avg_eng = eng as f64 / count as f64;
            let avg_reach = reach as f64 / count as f64;
            let rate = if reach > 0 {
                (eng as f64 / reach as f64) * 100.0
            } else {
                0.0
            };
            json!({
                "type": ctype,
                "postCount": count,
                "avgEngagement": (avg_eng * 10.0).round() / 10.0,
                "avgReach": (avg_reach * 10.0).round() / 10.0,
                "engagementRate": (rate * 10.0).round() / 10.0,
            })
        })
        .collect();
    by_type.sort_by(|a, b| {
        let av = a["engagementRate"].as_f64().unwrap_or(0.0);
        let bv = b["engagementRate"].as_f64().unwrap_or(0.0);
        bv.partial_cmp(&av).unwrap_or(std::cmp::Ordering::Equal)
    });
    let type_recs: Vec<String> = by_type
        .iter()
        .take(2)
        .map(|item| {
            let kind = item["type"].as_str().unwrap_or("post");
            let rate = item["engagementRate"].as_f64().unwrap_or(0.0);
            format!("{kind} posts average a {rate:.1}% engagement rate")
        })
        .collect();

    insights.push(ContentInsightView {
        insight_type: "content_type".to_string(),
        title: "Content Type Performance".to_string(),
        description: format!("Analysis of {total} posts by content type"),
        data: json!({ "byType": by_type }),
        recommendations: type_recs,
        confidence: calc_confidence(total, 30),
    });

    // 3. Hashtag effectiveness (only when hashtags are present)
    let mut tag_stats: HashMap<String, (usize, i64)> = HashMap::new();
    for r in &rows {
        let Some(tags) = &r.hashtags else {
            continue;
        };
        let mut m = AnalyticsMetrics::default();
        m.add_json(&r.analytics);
        for raw in tags {
            let tag = raw.trim().trim_start_matches('#').to_ascii_lowercase();
            if tag.is_empty() {
                continue;
            }
            let entry = tag_stats.entry(tag).or_insert((0, 0));
            entry.0 += 1;
            entry.1 += m.engagement;
        }
    }

    if !tag_stats.is_empty() {
        let mut top_tags: Vec<Value> = tag_stats
            .into_iter()
            .map(|(tag, (count, eng))| {
                let avg = eng as f64 / count as f64;
                json!({
                    "hashtag": format!("#{tag}"),
                    "postCount": count,
                    "avgEngagement": (avg * 10.0).round() / 10.0,
                })
            })
            .collect();
        top_tags.sort_by(|a, b| {
            let av = a["avgEngagement"].as_f64().unwrap_or(0.0);
            let bv = b["avgEngagement"].as_f64().unwrap_or(0.0);
            bv.partial_cmp(&av).unwrap_or(std::cmp::Ordering::Equal)
        });
        top_tags.truncate(10);
        let tag_recs: Vec<String> = top_tags
            .iter()
            .take(3)
            .map(|t| {
                let h = t["hashtag"].as_str().unwrap_or("#");
                let avg = t["avgEngagement"].as_f64().unwrap_or(0.0).round() as i64;
                format!("{h} averaged {avg} engagements across recent posts")
            })
            .collect();

        insights.push(ContentInsightView {
            insight_type: "hashtags".to_string(),
            title: "Top Performing Hashtags".to_string(),
            description: format!("Hashtag engagement across {total} posts"),
            data: json!({ "topHashtags": top_tags }),
            recommendations: tag_recs,
            confidence: calc_confidence(total, 20),
        });
    }

    Ok(insights)
}

pub async fn compute_org_analytics(
    db: &PgPool,
    org_id: Uuid,
    start_date: Option<DateTime<Utc>>,
    end_date: Option<DateTime<Utc>>,
    platform: Option<&str>,
    client_id: Option<Uuid>,
    social_account_id: Option<Uuid>,
) -> AppResult<Value> {
    let rows = repo::fetch_org_posts_with_platforms(
        db,
        org_id,
        client_id,
        social_account_id,
        platform,
        start_date,
        end_date,
    )
    .await?;

    // Preserve post ordering while grouping platforms per post
    struct GroupedPost {
        id: Uuid,
        title: Option<String>,
        content: Option<String>,
        content_type: String,
        media_urls: Vec<String>,
        created_at: DateTime<Utc>,
        client: Option<Value>,
        platforms: Vec<Value>,
        metrics: AnalyticsMetrics,
    }

    let mut post_order: Vec<Uuid> = Vec::new();
    let mut post_map: HashMap<Uuid, GroupedPost> = HashMap::new();
    let mut summary = AnalyticsMetrics::default();
    let mut series: BTreeMap<String, AnalyticsTimeseriesPoint> = BTreeMap::new();

    for row in rows {
        let mut pm = AnalyticsMetrics::default();
        pm.add_json(&row.analytics);
        summary.add(&pm);

        let date_key = row
            .published_at
            .unwrap_or(row.post_created_at)
            .date_naive()
            .format("%Y-%m-%d")
            .to_string();
        let pt = series
            .entry(date_key.clone())
            .or_insert_with(|| AnalyticsTimeseriesPoint {
                date: date_key,
                ..Default::default()
            });
        pt.posts_count += 1;
        pt.impressions += pm.impressions;
        pt.reach += pm.reach;
        pt.engagement += pm.engagement;
        pt.likes += pm.likes;
        pt.comments += pm.comments;
        pt.shares += pm.shares;
        pt.views += if pm.video_views > 0 {
            pm.video_views
        } else {
            pm.impressions
        };

        let entry = post_map.entry(row.post_id).or_insert_with(|| {
            post_order.push(row.post_id);
            let client = row.client_id.map(|cid| {
                json!({
                    "id": cid,
                    "name": row.client_name,
                    "companyName": row.client_company_name,
                })
            });
            GroupedPost {
                id: row.post_id,
                title: row.title,
                content: row.content,
                content_type: row.content_type,
                media_urls: row.media_urls.unwrap_or_default(),
                created_at: row.post_created_at,
                client,
                platforms: Vec::new(),
                metrics: AnalyticsMetrics::default(),
            }
        });

        entry.metrics.add(&pm);
        entry.platforms.push(json!({
            "id": row.pp_id,
            "socialAccountId": row.social_account_id,
            "platform": row.platform,
            "accountName": row.account_name,
            "platformPostId": row.platform_post_id,
            "publishedAt": row.published_at,
            "analytics": row.analytics,
        }));
    }

    // Aggregate daily account_snapshots within the same filters
    let start_naive = start_date.map(|d| d.date_naive());
    let end_naive = end_date.map(|d| d.date_naive());

    let snapshots = repo::fetch_org_snapshot_aggregates(
        db,
        org_id,
        client_id,
        social_account_id,
        platform,
        start_naive,
        end_naive,
    )
    .await?;

    for snap in &snapshots {
        let key = snap.snapshot_date.format("%Y-%m-%d").to_string();
        let pt = series
            .entry(key.clone())
            .or_insert_with(|| AnalyticsTimeseriesPoint {
                date: key,
                ..Default::default()
            });
        pt.followers = snap.followers;
        pt.following = snap.following;
        if pt.posts_count == 0 {
            pt.posts_count = snap.posts_count;
        }
        if pt.impressions == 0 {
            pt.impressions = snap.impressions;
        }
        if pt.reach == 0 {
            pt.reach = snap.reach;
        }
        if pt.engagement == 0 {
            pt.engagement = snap.engagements;
        }
    }

    let posts: Vec<Value> = post_order
        .into_iter()
        .filter_map(|id| post_map.remove(&id))
        .map(|p| {
            json!({
                "id": p.id,
                "title": p.title,
                "content": p.content,
                "contentType": p.content_type,
                "mediaUrls": p.media_urls,
                "createdAt": p.created_at,
                "client": p.client,
                "platforms": p.platforms,
                "analytics": p.metrics,
            })
        })
        .collect();

    let total_posts = posts.len();
    let timeseries: Vec<AnalyticsTimeseriesPoint> = series.into_values().collect();

    Ok(json!({
        "summary": {
            "impressions": summary.impressions,
            "reach": summary.reach,
            "engagement": summary.engagement,
            "likes": summary.likes,
            "comments": summary.comments,
            "shares": summary.shares,
            "saves": summary.saves,
            "clicks": summary.clicks,
            "videoViews": summary.video_views,
            "engagementRate": summary.engagement_rate(),
        },
        "timeseries": timeseries,
        "posts": posts,
        "totalPosts": total_posts,
    }))
}

fn pct_change(current: i64, previous: i64) -> i64 {
    if previous == 0 {
        if current > 0 {
            100
        } else {
            0
        }
    } else {
        (((current - previous) as f64 / previous as f64) * 100.0).round() as i64
    }
}

fn derive_post_title(title: Option<&str>, content: Option<&str>) -> String {
    if let Some(t) = title.map(str::trim).filter(|s| !s.is_empty()) {
        return t.to_string();
    }
    if let Some(c) = content.map(str::trim).filter(|s| !s.is_empty()) {
        return c.chars().take(60).collect();
    }
    "Untitled post".to_string()
}

fn parse_date_param(raw: Option<&str>, end_of_day: bool) -> AppResult<Option<DateTime<Utc>>> {
    let Some(s) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if let Ok(dt) = DateTime::parse_from_rfc3339(s) {
        return Ok(Some(dt.with_timezone(&Utc)));
    }
    if let Ok(date) = NaiveDate::parse_from_str(s, "%Y-%m-%d") {
        let naive = if end_of_day {
            date.and_hms_opt(23, 59, 59)
        } else {
            date.and_hms_opt(0, 0, 0)
        }
        .ok_or_else(|| AppError::bad_request(format!("Invalid date: {s}")))?;
        return Ok(Some(naive.and_utc()));
    }
    Err(AppError::bad_request(format!(
        "Invalid date parameter '{s}'. Use ISO-8601 or YYYY-MM-DD."
    )))
}

fn weekday_name(w: chrono::Weekday) -> &'static str {
    match w {
        chrono::Weekday::Mon => "monday",
        chrono::Weekday::Tue => "tuesday",
        chrono::Weekday::Wed => "wednesday",
        chrono::Weekday::Thu => "thursday",
        chrono::Weekday::Fri => "friday",
        chrono::Weekday::Sat => "saturday",
        chrono::Weekday::Sun => "sunday",
    }
}

fn format_hour(hour: u32) -> String {
    match hour {
        0 => "12:00 AM".to_string(),
        1..=11 => format!("{hour}:00 AM"),
        12 => "12:00 PM".to_string(),
        _ => format!("{}:00 PM", hour - 12),
    }
}

fn calc_confidence(sample_size: usize, target: usize) -> f64 {
    let ratio = (sample_size as f64 / target as f64).min(1.0);
    (ratio * 100.0).round() / 100.0
}

fn all_metric_support() -> Value {
    json!({
        "facebook": {
            "impressions": "Meta retired impressions for organic Page posts.",
            "reach": "Meta retired reach for organic Page posts.",
            "saves": "Facebook does not expose saves for Page posts.",
            "engagementRate": "No reach or impressions to divide by."
        },
        "instagram": {
            "clicks": "Instagram does not report clicks on organic posts."
        },
        "tiktok": {
            "impressions": "TikTok reports video views, not impressions.",
            "reach": "The TikTok Display API has no reach field.",
            "clicks": "TikTok does not report clicks.",
            "engagementRate": "No reach or impressions to divide by."
        },
        "twitter": {
            "reach": "X reports impressions, not unique reach.",
            "saves": "X does not report bookmarks on other people’s behalf.",
            "clicks": "Link clicks need the paid analytics tier."
        },
        "linkedin": {
            "reach": "LinkedIn reports impressions, not unique reach.",
            "saves": "LinkedIn has no save metric."
        },
        "youtube": {
            "reach": "YouTube reports views, not reach.",
            "shares": "YouTube does not publish share counts.",
            "saves": "YouTube has no save metric for videos.",
            "clicks": "YouTube does not report clicks on organic videos."
        },
        "threads": {
            "reach": "Threads reports views, not reach.",
            "saves": "Threads has no save metric.",
            "clicks": "Threads does not report clicks."
        },
        "pinterest": {
            "reach": "Pinterest reports impressions, not reach.",
            "comments": "Pinterest does not report comment counts here.",
            "shares": "Pinterest counts saves rather than shares.",
            "videoViews": "Video views are not in the Pin analytics summary."
        },
        "bluesky": {
            "impressions": "Bluesky publishes no view or impression counts.",
            "reach": "Bluesky publishes no reach.",
            "saves": "Bluesky has no save metric.",
            "clicks": "Bluesky does not report clicks.",
            "videoViews": "Bluesky does not report video views.",
            "engagementRate": "No reach or impressions to divide by."
        },
        "mastodon": {
            "impressions": "Mastodon publishes no view counts.",
            "reach": "Mastodon publishes no reach.",
            "saves": "Mastodon has no save metric.",
            "clicks": "Mastodon does not report clicks.",
            "videoViews": "Mastodon does not report video views.",
            "engagementRate": "No reach or impressions to divide by."
        },
        "google_business": {
            "likes": "Business Profile posts have no likes.",
            "comments": "Business Profile posts have no comments.",
            "shares": "Business Profile posts have no shares.",
            "saves": "Business Profile posts have no saves.",
            "videoViews": "Business Profile does not report video views."
        }
    })
}
