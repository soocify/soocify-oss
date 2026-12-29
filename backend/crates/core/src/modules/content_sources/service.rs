use std::{
    collections::{HashMap, HashSet},
    net::IpAddr,
    time::Duration,
};

use chrono::{DateTime, Duration as ChronoDuration, Utc};
use sqlx::PgPool;
use uuid::Uuid;

use crate::{error::AppError, state::AppState};

use super::{
    dto::{
        ConvertItemResponse, CreateFeedDto, CreateFeedResponse, CreateHashtagsDto,
        HashtagClientSummary, HashtagCollectionView, HashtagSearchItem, HashtagSearchResponse,
        ImportFeedResponse, PlatformHashtagItem, RssFeedItemView, RssFeedView, UpdateFeedDto,
        UpdateHashtagsDto, UseHashtagsResponse,
    },
    model::{HashtagCollectionRow, RssFeedItemRow, RssFeedRow},
    repo,
};

const MIN_SET_HASHTAGS: usize = 3;
const MAX_FEED_BYTES: usize = 5 * 1024 * 1024;

const PLATFORM_SUGGESTIONS: &[(&str, &[&str])] = &[
    (
        "tiktok",
        &[
            "fyp",
            "foryou",
            "tiktok",
            "viral",
            "trending",
            "tiktoktips",
            "tiktokmarketing",
            "ugc",
        ],
    ),
    (
        "instagram",
        &[
            "reels",
            "instagood",
            "explorepage",
            "igdaily",
            "instagramtips",
            "carousel",
            "reelsinstagram",
        ],
    ),
    (
        "linkedin",
        &[
            "linkedin",
            "b2b",
            "leadership",
            "networking",
            "career",
            "thoughtleadership",
            "futureofwork",
        ],
    ),
    (
        "youtube",
        &[
            "shorts",
            "youtube",
            "youtubeshorts",
            "youtuber",
            "subscribe",
            "videomarketing",
            "howto",
        ],
    ),
    (
        "twitter",
        &[
            "x",
            "tech",
            "news",
            "thread",
            "buildinpublic",
            "trendingnow",
            "opinions",
        ],
    ),
    (
        "facebook",
        &[
            "facebook",
            "smallbusiness",
            "localbusiness",
            "facebooklive",
            "deals",
            "updates",
        ],
    ),
    (
        "threads",
        &["threads", "threadsapp", "conversation", "dailythoughts"],
    ),
    (
        "pinterest",
        &[
            "pinterest",
            "pinterestinspired",
            "diy",
            "inspiration",
            "moodboard",
            "aesthetic",
        ],
    ),
    ("bluesky", &["bluesky", "bsky", "indie", "opensource"]),
];

const TOPIC_SUGGESTIONS: &[(&str, &[&str])] = &[
    (
        "marketing",
        &[
            "digitalmarketing",
            "contentmarketing",
            "socialmediamarketing",
            "marketingtips",
            "growthhacking",
            "branding",
            "marketingstrategy",
            "b2bmarketing",
        ],
    ),
    (
        "social",
        &[
            "socialmedia",
            "socialmediatips",
            "socialmediamanager",
            "contentcreator",
            "audiencegrowth",
            "engagement",
            "reels",
            "ugc",
        ],
    ),
    (
        "saas",
        &[
            "saas",
            "b2bsaas",
            "startuplife",
            "productled",
            "buildinpublic",
            "techstartup",
            "software",
            "productivity",
        ],
    ),
    (
        "fitness",
        &[
            "fitnessmotivation",
            "workout",
            "healthylifestyle",
            "fitfam",
            "training",
            "wellness",
            "gymlife",
            "strength",
        ],
    ),
    (
        "food",
        &[
            "foodie",
            "foodporn",
            "instafood",
            "homemade",
            "recipes",
            "cheflife",
            "delicious",
            "foodstagram",
        ],
    ),
    (
        "fashion",
        &[
            "fashionstyle",
            "ootd",
            "streetwear",
            "styleinspo",
            "fashionblogger",
            "lookbook",
            "trendy",
            "outfit",
        ],
    ),
    (
        "travel",
        &[
            "travelgram",
            "wanderlust",
            "explore",
            "travelphotography",
            "adventure",
            "vacation",
            "instatravel",
            "bucketlist",
        ],
    ),
    (
        "business",
        &[
            "entrepreneur",
            "smallbusiness",
            "businessowner",
            "leadership",
            "startup",
            "hustle",
            "success",
            "businessgrowth",
        ],
    ),
    (
        "design",
        &[
            "graphicdesign",
            "uidesign",
            "uxdesign",
            "webdesign",
            "branding",
            "creative",
            "designinspiration",
            "typography",
        ],
    ),
    (
        "ai",
        &[
            "artificialintelligence",
            "aitools",
            "machinelearning",
            "automation",
            "futureofwork",
            "generativeai",
            "techtrends",
            "innovation",
        ],
    ),
    (
        "agency",
        &[
            "digitalagency",
            "creativeagency",
            "marketingagency",
            "clientwork",
            "agencylife",
            "brandstrategy",
            "campaign",
        ],
    ),
    (
        "realestate",
        &[
            "realestate",
            "realtor",
            "dreamhome",
            "property",
            "househunting",
            "luxuryhomes",
            "investment",
            "architecture",
        ],
    ),
    (
        "ecommerce",
        &[
            "ecommerce",
            "onlineshopping",
            "shopify",
            "shopsmall",
            "retail",
            "dtc",
            "productlaunch",
            "deals",
        ],
    ),
];

/// Normalised entry parsed from either RSS 2.0 or Atom 1.0 XML.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedFeedItem {
    pub guid: String,
    pub title: String,
    pub link: String,
    pub description: String,
    pub author: String,
    pub published_at: Option<DateTime<Utc>>,
    pub image_urls: Vec<String>,
}

// ---------------------------------------------------------------------------
// Mapping helpers
// ---------------------------------------------------------------------------

fn to_hashtag_view(row: HashtagCollectionRow) -> HashtagCollectionView {
    let client = row.client_id.and_then(|cid| {
        row.client_name.map(|name| HashtagClientSummary {
            id: cid,
            name,
            logo_url: row.client_logo_url,
        })
    });

    HashtagCollectionView {
        id: row.id,
        organization_id: row.organization_id,
        client_id: row.client_id,
        name: row.name,
        hashtags: row.hashtags,
        use_count: row.use_count,
        client,
        is_over_plan_limit: false,
        created_at: row.created_at,
        updated_at: row.updated_at,
    }
}

fn parse_social_account_ids(raw: &serde_json::Value) -> Vec<Uuid> {
    raw.as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|v| v.as_str().and_then(|s| Uuid::parse_str(s).ok()))
                .collect()
        })
        .unwrap_or_default()
}

fn to_feed_view(row: RssFeedRow) -> RssFeedView {
    let social_account_ids = parse_social_account_ids(&row.social_account_ids);
    RssFeedView {
        id: row.id,
        organization_id: row.organization_id,
        client_id: row.client_id,
        name: row.name,
        url: row.url,
        template: row.template,
        category_id: row.category_id,
        social_account_ids,
        max_age_days: row.max_age_days,
        is_active: row.is_active,
        last_fetched_at: row.last_fetched_at,
        last_error: row.last_error,
        imported_count: row.imported_count,
        recent_items: row.recent_items,
        created_at: row.created_at,
        updated_at: row.updated_at,
    }
}

fn to_item_view(row: RssFeedItemRow) -> RssFeedItemView {
    RssFeedItemView {
        id: row.id,
        feed_id: row.feed_id,
        guid: row.guid,
        title: row.title,
        link: row.link,
        published_at: row.published_at,
        post_id: row.post_id,
        created_at: row.created_at,
        updated_at: row.updated_at,
    }
}

// ---------------------------------------------------------------------------
// Hashtag collections service
// ---------------------------------------------------------------------------

pub fn normalise_hashtags(raw: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for entry in raw {
        for part in entry.split(|c: char| c.is_whitespace() || c == ',') {
            let cleaned = part.trim_start_matches('#').trim().to_lowercase();
            if !cleaned.is_empty() && seen.insert(cleaned.clone()) {
                out.push(cleaned);
            }
        }
    }
    out
}

pub async fn list_hashtags(
    db: &PgPool,
    org_id: Uuid,
    client_id: Option<Uuid>,
) -> Result<Vec<HashtagCollectionView>, AppError> {
    let rows = repo::list_hashtags(db, org_id, client_id).await?;
    Ok(rows.into_iter().map(to_hashtag_view).collect())
}

pub async fn search_hashtags(
    db: &PgPool,
    org_id: Uuid,
    raw_query: &str,
    raw_platform: Option<&str>,
) -> Result<HashtagSearchResponse, AppError> {
    let query = raw_query.trim().trim_start_matches('#').to_lowercase();
    let active_platform = raw_platform
        .map(|p| p.trim().to_lowercase())
        .filter(|p| !p.is_empty() && p != "all");

    let sets = repo::list_hashtag_sets_compact(db, org_id).await?;
    let post_rows = repo::list_recent_post_hashtags(db, org_id).await?;

    let mut saved_counts: HashMap<String, u32> = HashMap::new();
    let mut co_occurring: HashMap<String, u32> = HashMap::new();

    for set in &sets {
        let tags: Vec<String> = set.hashtags.iter().map(|t| t.to_lowercase()).collect();
        let has_match = query.is_empty() || tags.iter().any(|t| t.contains(&query));
        let weight = set.use_count.max(1) as u32;
        for tag in tags {
            if query.is_empty() || tag.contains(&query) {
                *saved_counts.entry(tag).or_insert(0) += weight;
            } else if has_match {
                *co_occurring.entry(tag).or_insert(0) += 1;
            }
        }
    }

    let mut post_tag_counts: HashMap<(String, String), u32> = HashMap::new();
    let mut by_platform_counts: HashMap<String, HashMap<String, u32>> = HashMap::new();

    for row in &post_rows {
        let Some(plat) = row.account_platform.as_deref().map(str::to_lowercase) else {
            continue;
        };
        if plat.is_empty() {
            continue;
        }
        if let Some(ref filter) = active_platform {
            if &plat != filter {
                continue;
            }
        }

        let mut tags = HashSet::new();
        if let Some(ref arr) = row.post_hashtags {
            for t in arr {
                let clean = t.trim_start_matches('#').trim().to_lowercase();
                if !clean.is_empty() {
                    tags.insert(clean);
                }
            }
        }
        if let Some(ref content) = row.post_content {
            for extracted in extract_inline_hashtags(content) {
                tags.insert(extracted);
            }
        }

        for tag in tags {
            if !query.is_empty() && !tag.contains(&query) {
                continue;
            }
            *post_tag_counts
                .entry((plat.clone(), tag.clone()))
                .or_insert(0) += 1;
            *by_platform_counts
                .entry(plat.clone())
                .or_default()
                .entry(tag)
                .or_insert(0) += 1;
        }
    }

    let clean_word: String = query
        .chars()
        .filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        .collect();

    let mut suggested_list: Vec<String> = Vec::new();
    let mut suggested_set: HashSet<String> = HashSet::new();
    let mut push_suggested = |tag: String| {
        if !tag.is_empty() && suggested_set.insert(tag.clone()) {
            suggested_list.push(tag);
        }
    };

    if !query.is_empty() {
        push_suggested(query.clone());
        if !clean_word.is_empty() {
            for suffix in [
                "tips",
                "strategy",
                "marketing",
                "daily",
                "trends",
                "life",
                "tools",
                "growth",
            ] {
                if !clean_word.ends_with(suffix) {
                    push_suggested(format!("{clean_word}{suffix}"));
                }
            }
        }
        for (topic, tags) in TOPIC_SUGGESTIONS {
            if topic.contains(&query)
                || query.contains(topic)
                || tags.iter().any(|t| t.contains(&query))
            {
                for tag in *tags {
                    push_suggested((*tag).to_string());
                }
            }
        }
        if let Some(ref plat) = active_platform {
            if let Some(tags) = platform_suggestions_for(plat) {
                for tag in tags {
                    push_suggested((*tag).to_string());
                }
            }
        }
    } else if let Some(ref plat) = active_platform {
        if let Some(tags) = platform_suggestions_for(plat) {
            for tag in tags {
                push_suggested((*tag).to_string());
            }
        }
    } else {
        for tag in TOPIC_SUGGESTIONS[0].1.iter().take(4) {
            push_suggested((*tag).to_string());
        }
        for tag in TOPIC_SUGGESTIONS[1].1.iter().take(4) {
            push_suggested((*tag).to_string());
        }
    }

    let mut results: Vec<HashtagSearchItem> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    let mut saved_sorted: Vec<(String, u32)> = saved_counts.into_iter().collect();
    saved_sorted.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    for (tag, count) in saved_sorted {
        if seen.insert(tag.clone()) {
            results.push(HashtagSearchItem {
                tag,
                source: "saved".to_string(),
                count: Some(count),
                platform: None,
            });
        }
    }

    let mut post_sorted: Vec<((String, String), u32)> = post_tag_counts.into_iter().collect();
    post_sorted.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0 .1.cmp(&b.0 .1)));
    for ((plat, tag), count) in post_sorted {
        if seen.insert(tag.clone()) {
            results.push(HashtagSearchItem {
                tag,
                source: "post".to_string(),
                count: Some(count),
                platform: Some(plat),
            });
        }
    }

    let mut co_sorted: Vec<(String, u32)> = co_occurring.into_iter().collect();
    co_sorted.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    for (tag, count) in co_sorted {
        if seen.insert(tag.clone()) {
            results.push(HashtagSearchItem {
                tag,
                source: "related".to_string(),
                count: Some(count),
                platform: None,
            });
        }
    }

    for tag in suggested_list {
        if seen.insert(tag.clone()) {
            results.push(HashtagSearchItem {
                tag,
                source: "suggested".to_string(),
                count: None,
                platform: active_platform.clone(),
            });
        }
    }

    results.truncate(24);

    let platforms_to_build: Vec<&str> = match active_platform.as_deref() {
        Some(p) => vec![p],
        None => PLATFORM_SUGGESTIONS.iter().map(|(p, _)| *p).collect(),
    };

    let mut by_platform: HashMap<String, Vec<PlatformHashtagItem>> = HashMap::new();
    for plat in platforms_to_build {
        let mut items: Vec<PlatformHashtagItem> = Vec::new();
        let mut plat_seen: HashSet<String> = HashSet::new();

        if let Some(counts) = by_platform_counts.get(plat) {
            let mut sorted: Vec<(&String, &u32)> = counts.iter().collect();
            sorted.sort_by(|a, b| b.1.cmp(a.1).then_with(|| a.0.cmp(b.0)));
            for (tag, count) in sorted {
                if plat_seen.insert(tag.clone()) {
                    items.push(PlatformHashtagItem {
                        tag: tag.clone(),
                        source: "post".to_string(),
                        count: Some(*count),
                    });
                }
            }
        }

        if !clean_word.is_empty() {
            let plat_tag = format!("{clean_word}{plat}");
            if plat_seen.insert(plat_tag.clone()) {
                items.push(PlatformHashtagItem {
                    tag: plat_tag,
                    source: "suggested".to_string(),
                    count: None,
                });
            }
        }

        if let Some(suggestions) = platform_suggestions_for(plat) {
            for tag in suggestions {
                if !query.is_empty() && !tag.contains(&query) && !plat.contains(&query) {
                    continue;
                }
                if plat_seen.insert((*tag).to_string()) {
                    items.push(PlatformHashtagItem {
                        tag: (*tag).to_string(),
                        source: "suggested".to_string(),
                        count: None,
                    });
                }
            }
        }

        if !items.is_empty() {
            items.truncate(10);
            by_platform.insert(plat.to_string(), items);
        }
    }

    Ok(HashtagSearchResponse {
        query,
        platform: active_platform.unwrap_or_else(|| "all".to_string()),
        results,
        by_platform,
    })
}

fn platform_suggestions_for(platform: &str) -> Option<&'static [&'static str]> {
    PLATFORM_SUGGESTIONS
        .iter()
        .find(|(p, _)| *p == platform)
        .map(|(_, tags)| *tags)
}

fn extract_inline_hashtags(content: &str) -> Vec<String> {
    let mut tags = Vec::new();
    let mut chars = content.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '#' {
            let mut word = String::new();
            while let Some(&next) = chars.peek() {
                if next.is_alphanumeric() || next == '_' {
                    word.push(next);
                    chars.next();
                } else {
                    break;
                }
            }
            if !word.is_empty() {
                tags.push(word.to_lowercase());
            }
        }
    }
    tags
}

pub async fn create_hashtags(
    state: &AppState,
    org_id: Uuid,
    input: CreateHashtagsDto,
) -> Result<HashtagCollectionView, AppError> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err(AppError::bad_request("Give the set a name"));
    }

    let hashtags = normalise_hashtags(&input.hashtags);
    if hashtags.len() < MIN_SET_HASHTAGS {
        return Err(AppError::bad_request(format!(
            "A set needs at least {MIN_SET_HASHTAGS} hashtags"
        )));
    }

    let row = repo::create_hashtag_set(&state.db, org_id, input.client_id, name, &hashtags).await?;
    state.emit_org_changed(org_id, &["contentSources"]);
    Ok(to_hashtag_view(row))
}

pub async fn update_hashtags(
    state: &AppState,
    org_id: Uuid,
    id: Uuid,
    input: UpdateHashtagsDto,
) -> Result<HashtagCollectionView, AppError> {
    let existing = repo::find_hashtag_set(&state.db, org_id, id)
        .await?
        .ok_or_else(|| AppError::not_found("Hashtag set not found"))?;

    let name = match input.name {
        Some(n) if !n.trim().is_empty() => n.trim().to_string(),
        _ => existing.name,
    };

    let hashtags = match input.hashtags {
        Some(raw) => {
            let norm = normalise_hashtags(&raw);
            if norm.len() < MIN_SET_HASHTAGS {
                return Err(AppError::bad_request(format!(
                    "A set needs at least {MIN_SET_HASHTAGS} hashtags"
                )));
            }
            norm
        }
        None => existing.hashtags,
    };

    let client_id = match input.client_id {
        Some(explicit) => explicit,
        None => existing.client_id,
    };

    let updated =
        repo::update_hashtag_set(&state.db, org_id, id, &name, &hashtags, client_id).await?;
    state.emit_org_changed(org_id, &["contentSources"]);
    Ok(to_hashtag_view(updated))
}

pub async fn remove_hashtags(state: &AppState, org_id: Uuid, id: Uuid) -> Result<(), AppError> {
    let deleted = repo::delete_hashtag_set(&state.db, org_id, id).await?;
    if deleted == 0 {
        return Err(AppError::not_found("Hashtag set not found"));
    }
    state.emit_org_changed(org_id, &["contentSources"]);
    Ok(())
}

pub async fn record_hashtag_use(
    db: &PgPool,
    org_id: Uuid,
    id: Uuid,
) -> Result<UseHashtagsResponse, AppError> {
    let collection = repo::find_hashtag_set(db, org_id, id)
        .await?
        .ok_or_else(|| AppError::not_found("Hashtag set not found"))?;

    repo::increment_hashtag_use(db, collection.id).await?;
    Ok(UseHashtagsResponse {
        hashtags: collection.hashtags,
    })
}

// ---------------------------------------------------------------------------
// RSS / Atom feeds service
// ---------------------------------------------------------------------------

pub async fn list_feeds(db: &PgPool, org_id: Uuid) -> Result<Vec<RssFeedView>, AppError> {
    let rows = repo::list_feeds(db, org_id).await?;
    Ok(rows.into_iter().map(to_feed_view).collect())
}

pub async fn create_feed(
    state: &AppState,
    org_id: Uuid,
    input: CreateFeedDto,
) -> Result<CreateFeedResponse, AppError> {
    let url = input.url.trim().to_string();
    validate_public_feed_url(&url)?;

    let items = fetch_feed_items(&url)
        .await
        .map_err(|err| AppError::bad_request(format!("That feed could not be read: {err}")))?;

    if items.is_empty() {
        return Err(AppError::bad_request(
            "That URL parsed, but contained no feed items.",
        ));
    }

    let name = {
        let trimmed = input.name.trim();
        if trimmed.is_empty() {
            url.clone()
        } else {
            trimmed.to_string()
        }
    };
    let template = input
        .template
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("{title} {link}")
        .to_string();
    let max_age_days = input.max_age_days.unwrap_or(7).clamp(1, 365);
    let social_account_ids_json =
        serde_json::to_value(input.social_account_ids.unwrap_or_default())
            .map_err(|e| AppError::Internal(e.into()))?;

    let saved = repo::create_feed(
        &state.db,
        org_id,
        input.client_id,
        &name,
        &url,
        &template,
        input.category_id,
        &social_account_ids_json,
        max_age_days,
    )
    .await?;

    // Kick off initial import in the background so the user sees items straight away.
    let bg_db = state.db.clone();
    let bg_feed = saved.clone();
    tokio::spawn(async move {
        let _ = import_feed(&bg_db, &bg_feed).await;
    });

    state.emit_org_changed(org_id, &["contentSources"]);

    Ok(CreateFeedResponse {
        feed: to_feed_view(saved),
        items_found: items.len(),
    })
}

pub async fn update_feed(
    state: &AppState,
    org_id: Uuid,
    id: Uuid,
    input: UpdateFeedDto,
) -> Result<RssFeedView, AppError> {
    let existing = repo::find_feed(&state.db, org_id, id)
        .await?
        .ok_or_else(|| AppError::not_found("Feed not found"))?;

    let name = input
        .name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&existing.name)
        .to_string();
    let template = input
        .template
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&existing.template)
        .to_string();
    let category_id = match input.category_id {
        Some(explicit) => explicit,
        None => existing.category_id,
    };
    let social_account_ids = match input.social_account_ids {
        Some(ids) => serde_json::to_value(ids).map_err(|e| AppError::Internal(e.into()))?,
        None => existing.social_account_ids,
    };
    let max_age_days = input
        .max_age_days
        .unwrap_or(existing.max_age_days)
        .clamp(1, 365);
    let is_active = input.is_active.unwrap_or(existing.is_active);

    let updated = repo::update_feed(
        &state.db,
        org_id,
        id,
        &name,
        &template,
        category_id,
        &social_account_ids,
        max_age_days,
        is_active,
    )
    .await?;

    state.emit_org_changed(org_id, &["contentSources"]);
    Ok(to_feed_view(updated))
}

pub async fn remove_feed(state: &AppState, org_id: Uuid, id: Uuid) -> Result<(), AppError> {
    let deleted = repo::delete_feed(&state.db, org_id, id).await?;
    if deleted == 0 {
        return Err(AppError::not_found("Feed not found"));
    }
    state.emit_org_changed(org_id, &["contentSources"]);
    Ok(())
}

pub async fn import_now(
    state: &AppState,
    org_id: Uuid,
    id: Uuid,
) -> Result<ImportFeedResponse, AppError> {
    let feed = repo::find_feed(&state.db, org_id, id)
        .await?
        .ok_or_else(|| AppError::not_found("Feed not found"))?;

    let imported = import_feed(&state.db, &feed).await;
    if imported > 0 {
        state.emit_org_changed(org_id, &["contentSources", "posts"]);
    }

    let message = if imported == 0 {
        "Nothing new since the last check".to_string()
    } else if imported == 1 {
        "1 new item imported".to_string()
    } else {
        format!("{imported} new items imported")
    };

    Ok(ImportFeedResponse { imported, message })
}

pub async fn feed_items(
    db: &PgPool,
    org_id: Uuid,
    feed_id: Uuid,
) -> Result<Vec<RssFeedItemView>, AppError> {
    let _feed = repo::find_feed(db, org_id, feed_id)
        .await?
        .ok_or_else(|| AppError::not_found("Feed not found"))?;

    let rows = repo::list_feed_items(db, feed_id).await?;
    Ok(rows.into_iter().map(to_item_view).collect())
}

pub async fn dismiss_item(
    state: &AppState,
    org_id: Uuid,
    feed_id: Uuid,
    item_id: Uuid,
) -> Result<(), AppError> {
    let _feed = repo::find_feed(&state.db, org_id, feed_id)
        .await?
        .ok_or_else(|| AppError::not_found("Feed not found"))?;

    let deleted = repo::delete_feed_item(&state.db, feed_id, item_id).await?;
    if deleted == 0 {
        return Err(AppError::not_found("Feed item not found"));
    }

    state.emit_org_changed(org_id, &["contentSources"]);
    Ok(())
}

pub async fn convert_item(
    state: &AppState,
    org_id: Uuid,
    feed_id: Uuid,
    item_id: Uuid,
) -> Result<ConvertItemResponse, AppError> {
    let feed = repo::find_feed(&state.db, org_id, feed_id)
        .await?
        .ok_or_else(|| AppError::not_found("Feed not found"))?;

    let item = repo::find_feed_item(&state.db, feed_id, item_id)
        .await?
        .ok_or_else(|| AppError::not_found("Feed item not found"))?;

    if let Some(existing_post_id) = item.post_id {
        return Ok(ConvertItemResponse {
            item_id: item.id,
            post_id: existing_post_id,
            created: false,
        });
    }

    let parsed = ParsedFeedItem {
        guid: item.guid.clone(),
        title: item.title.clone().unwrap_or_default(),
        link: item.link.clone().unwrap_or_default(),
        description: String::new(),
        author: String::new(),
        published_at: item.published_at,
        image_urls: Vec::new(),
    };
    let content = render_template(&feed.template, &parsed);
    let hashtags = match feed.category_id {
        Some(cat_id) => repo::category_default_hashtags(&state.db, cat_id).await?,
        None => Vec::new(),
    };
    let social_account_ids = parse_social_account_ids(&feed.social_account_ids);
    let title_trimmed = item
        .title
        .as_deref()
        .map(|t| truncate_chars(t, 500))
        .filter(|t| !t.is_empty());

    let post_id = repo::create_post_for_feed_item(
        &state.db,
        feed.organization_id,
        feed.client_id,
        feed.id,
        &feed.name,
        feed.category_id,
        &social_account_ids,
        title_trimmed.as_deref(),
        &content,
        &[],
        item.link.as_deref(),
        &hashtags,
    )
    .await?;

    repo::link_feed_item_post(&state.db, item.id, post_id).await?;
    state.emit_org_changed(org_id, &["contentSources", "posts"]);

    Ok(ConvertItemResponse {
        item_id: item.id,
        post_id,
        created: true,
    })
}

/// Fetches and imports unseen recent items for one feed, recording errors on the feed row.
pub async fn import_feed(db: &PgPool, feed: &RssFeedRow) -> usize {
    let items = match fetch_feed_items(&feed.url).await {
        Ok(items) => items,
        Err(err) => {
            tracing::warn!(feed = %feed.name, error = %err, "RSS feed fetch failed");
            let msg = truncate_chars(&err, 500);
            let _ = repo::record_feed_fetch_error(db, feed.id, &msg).await;
            return 0;
        }
    };

    let cutoff = Utc::now() - ChronoDuration::days(i64::from(feed.max_age_days.max(1)));
    let social_account_ids = parse_social_account_ids(&feed.social_account_ids);
    let hashtags = match feed.category_id {
        Some(cat_id) => repo::category_default_hashtags(db, cat_id)
            .await
            .unwrap_or_default(),
        None => Vec::new(),
    };

    let mut imported: usize = 0;

    for item in items {
        if let Some(published_at) = item.published_at {
            if published_at < cutoff {
                continue;
            }
        }
        if item.guid.is_empty() {
            continue;
        }

        match repo::feed_item_exists(db, feed.id, &item.guid).await {
            Ok(true) => continue,
            Ok(false) => {}
            Err(err) => {
                tracing::warn!(feed = %feed.name, error = %err, "Failed checking RSS item existence");
                continue;
            }
        }

        let content = render_template(&feed.template, &item);
        let title_trimmed = truncate_chars(&item.title, 500);
        let title_opt = (!title_trimmed.is_empty()).then_some(title_trimmed.as_str());
        let link_opt = (!item.link.is_empty()).then_some(item.link.as_str());

        let post_id = match repo::create_post_for_feed_item(
            db,
            feed.organization_id,
            feed.client_id,
            feed.id,
            &feed.name,
            feed.category_id,
            &social_account_ids,
            title_opt,
            &content,
            &item.image_urls,
            link_opt,
            &hashtags,
        )
        .await
        {
            Ok(pid) => Some(pid),
            Err(err) => {
                tracing::warn!(feed = %feed.name, error = %err, "Failed creating draft post from RSS item");
                continue;
            }
        };

        if let Err(err) = repo::insert_feed_item(
            db,
            feed.id,
            &item.guid,
            title_opt,
            link_opt,
            item.published_at,
            post_id,
        )
        .await
        {
            tracing::warn!(feed = %feed.name, error = %err, "Failed recording RSS feed item");
            continue;
        }

        imported += 1;
    }

    let _ = repo::record_feed_fetch_success(db, feed.id, imported as i32).await;
    imported
}

// ---------------------------------------------------------------------------
// Safe HTTP feed fetching + zero-dependency RSS/Atom XML parser
// ---------------------------------------------------------------------------

pub fn validate_public_feed_url(raw: &str) -> Result<(), AppError> {
    validate_public_url(raw).map(|_| ())
}

/// Validate a user-supplied outbound HTTP(S) URL against SSRF (blocks non-HTTP(S)
/// schemes, localhost/`.local`/`.internal`, and private/loopback/link-local/CGNAT IPs).
pub fn validate_public_url(raw: &str) -> Result<reqwest::Url, AppError> {
    let trimmed = raw.trim();
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|_| AppError::bad_request("URL must be a valid http:// or https:// URL"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(AppError::bad_request(
            "URL must start with http:// or https://",
        ));
    }

    let host = parsed
        .host_str()
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();

    if host.is_empty() {
        return Err(AppError::bad_request("URL must include a host name"));
    }

    if host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".internal")
    {
        return Err(AppError::bad_request(
            "URL cannot target a local or private host",
        ));
    }

    let bare_host = host
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(&host);
    if let Ok(ip) = bare_host.parse::<IpAddr>() {
        if is_private_ip(ip) {
            return Err(AppError::bad_request(
                "URL cannot target a local or private IP address",
            ));
        }
    }

    Ok(parsed)
}

/// Async SSRF validator: validates syntax/host and resolves DNS to ensure every
/// resolved IP address is public (rejects DNS rebinding to private/loopback IPs).
pub async fn validate_public_url_async(raw: &str) -> Result<reqwest::Url, AppError> {
    let parsed = validate_public_url(raw)?;
    let host = parsed
        .host_str()
        .ok_or_else(|| AppError::bad_request("URL must include a host name"))?;
    let port = parsed.port_or_known_default().unwrap_or(443);

    let addrs = tokio::net::lookup_host((host, port))
        .await
        .map_err(|_| AppError::bad_request("Could not resolve host for URL"))?;
    let mut saw_any = false;
    for addr in addrs {
        saw_any = true;
        if is_private_ip(addr.ip()) {
            return Err(AppError::bad_request(
                "URL resolves to a local or private IP address",
            ));
        }
    }
    if !saw_any {
        return Err(AppError::bad_request("Could not resolve host for URL"));
    }
    Ok(parsed)
}

fn is_private_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_unspecified()
                || (v4.octets()[0] == 100 && (v4.octets()[1] & 0b1100_0000) == 64)
        }
        IpAddr::V6(v6) => {
            v6.is_loopback()
                || v6.is_unspecified()
                || (v6.segments()[0] & 0xfe00) == 0xfc00
                || (v6.segments()[0] & 0xffc0) == 0xfe80
        }
    }
}

async fn fetch_feed_items(url: &str) -> Result<Vec<ParsedFeedItem>, String> {
    let safe_url = validate_public_url_async(url)
        .await
        .map_err(|e| e.to_string())?;

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("Soocify/1.0 (+https://soocify.com)")
        .build()
        .map_err(|e| e.to_string())?;

    let resp = client
        .get(safe_url)
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status().as_u16()));
    }

    if let Some(len) = resp.content_length() {
        if len as usize > MAX_FEED_BYTES {
            return Err("Feed response exceeds the 5 MB limit".to_string());
        }
    }

    let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
    if bytes.len() > MAX_FEED_BYTES {
        return Err("Feed response exceeds the 5 MB limit".to_string());
    }

    let body = String::from_utf8_lossy(&bytes);
    Ok(parse_feed_xml(&body))
}

/// Parses RSS 2.0 (`<item>`) or Atom 1.0 (`<entry>`) XML into normalised items.
pub fn parse_feed_xml(xml: &str) -> Vec<ParsedFeedItem> {
    let rss_blocks = extract_element_blocks(xml, "item");
    let blocks = if !rss_blocks.is_empty() {
        rss_blocks
    } else {
        extract_element_blocks(xml, "entry")
    };

    blocks.into_iter().map(parse_entry_block).collect()
}

fn parse_entry_block(block: &str) -> ParsedFeedItem {
    let title = first_tag_text(block, &["title"]).unwrap_or_default();
    let link = extract_entry_link(block);

    let guid_raw = first_tag_text(block, &["guid", "id"])
        .filter(|s| !s.is_empty())
        .or_else(|| (!link.is_empty()).then(|| link.clone()))
        .or_else(|| (!title.is_empty()).then(|| title.clone()))
        .unwrap_or_default();
    let guid = truncate_chars(&guid_raw, 500);

    let desc_raw = first_tag_text(
        block,
        &["description", "summary", "content:encoded", "content"],
    )
    .unwrap_or_default();
    let description = strip_html(&desc_raw);

    let author = extract_author(block);

    let published_raw = first_tag_text(block, &["pubdate", "published", "updated", "dc:date"]);
    let published_at = published_raw.as_deref().and_then(parse_feed_date);

    let image_urls = extract_image_urls(block);

    ParsedFeedItem {
        guid,
        title,
        link,
        description,
        author,
        published_at,
        image_urls,
    }
}

pub fn render_template(template: &str, item: &ParsedFeedItem) -> String {
    let tpl = if template.trim().is_empty() {
        "{title} {link}"
    } else {
        template
    };
    let rendered = tpl
        .replace("{title}", &item.title)
        .replace("{link}", &item.link)
        .replace("{description}", &item.description)
        .replace("{author}", &item.author);

    let mut out = String::with_capacity(rendered.len());
    let mut prev_space = false;
    for ch in rendered.chars() {
        if ch == ' ' || ch == '\t' {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.push(ch);
            prev_space = false;
        }
    }
    out.trim().to_string()
}

fn truncate_chars(value: &str, max_chars: usize) -> String {
    value.chars().take(max_chars).collect()
}

fn extract_element_blocks<'a>(xml: &'a str, tag: &str) -> Vec<&'a str> {
    let mut blocks = Vec::new();
    let lower = xml.to_ascii_lowercase();
    let open_prefix = format!("<{tag}");
    let close_tag = format!("</{tag}>");
    let mut cursor = 0usize;

    while let Some(rel_start) = lower[cursor..].find(&open_prefix) {
        let start = cursor + rel_start;
        let after_name = start + open_prefix.len();
        let next_byte = lower.as_bytes().get(after_name).copied();
        if !matches!(next_byte, Some(b'>' | b' ' | b'\t' | b'\r' | b'\n')) {
            cursor = after_name;
            continue;
        }
        let Some(open_end_rel) = lower[after_name..].find('>') else {
            break;
        };
        let content_start = after_name + open_end_rel + 1;
        let Some(close_rel) = lower[content_start..].find(&close_tag) else {
            break;
        };
        let content_end = content_start + close_rel;
        blocks.push(&xml[content_start..content_end]);
        cursor = content_end + close_tag.len();
    }

    blocks
}

fn first_tag_text(block: &str, tags: &[&str]) -> Option<String> {
    for tag in tags {
        if let Some(raw) = extract_first_tag_inner(block, tag) {
            let cleaned = decode_xml_text(raw).trim().to_string();
            if !cleaned.is_empty() {
                return Some(cleaned);
            }
        }
    }
    None
}

fn extract_first_tag_inner<'a>(xml: &'a str, tag: &str) -> Option<&'a str> {
    let lower = xml.to_ascii_lowercase();
    let open_prefix = format!("<{tag}");
    let close_tag = format!("</{tag}>");
    let mut cursor = 0usize;

    while let Some(rel_start) = lower[cursor..].find(&open_prefix) {
        let start = cursor + rel_start;
        let after_name = start + open_prefix.len();
        let next_byte = lower.as_bytes().get(after_name).copied();
        if !matches!(next_byte, Some(b'>' | b' ' | b'\t' | b'\r' | b'\n' | b'/')) {
            cursor = after_name;
            continue;
        }
        let open_end_rel = lower[after_name..].find('>')?;
        let open_end = after_name + open_end_rel;
        if xml[..open_end].ends_with('/') {
            cursor = open_end + 1;
            continue;
        }
        let content_start = open_end + 1;
        let close_rel = lower[content_start..].find(&close_tag)?;
        return Some(&xml[content_start..content_start + close_rel]);
    }

    None
}

fn extract_entry_link(block: &str) -> String {
    // 1. Look for Atom <link ... href="..." /> elements, preferring rel="alternate" or no rel.
    let mut first_href: Option<String> = None;
    for tag in find_opening_tags(block, "link") {
        if let Some(href) = read_attr(tag, "href") {
            let rel = read_attr(tag, "rel").unwrap_or_default().to_lowercase();
            let decoded = decode_xml_text(&href).trim().to_string();
            if decoded.is_empty() {
                continue;
            }
            if rel.is_empty() || rel == "alternate" {
                return decoded;
            }
            if first_href.is_none() && rel != "enclosure" {
                first_href = Some(decoded);
            }
        }
    }

    // 2. RSS <link>https://...</link>
    if let Some(text) = first_tag_text(block, &["link", "url"]) {
        return text;
    }

    first_href.unwrap_or_default()
}

fn extract_author(block: &str) -> String {
    if let Some(author_inner) = extract_first_tag_inner(block, "author") {
        if let Some(name) = first_tag_text(author_inner, &["name"]) {
            return name;
        }
        let plain = decode_xml_text(author_inner).trim().to_string();
        if !plain.is_empty() {
            return plain;
        }
    }
    first_tag_text(block, &["dc:creator"]).unwrap_or_default()
}

fn extract_image_urls(block: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut urls = Vec::new();

    let mut push_candidate = |raw: String| {
        let decoded = decode_xml_text(&raw).trim().to_string();
        if (decoded.starts_with("http://") || decoded.starts_with("https://"))
            && seen.insert(decoded.clone())
        {
            urls.push(decoded);
        }
    };

    for tag_name in [
        "enclosure",
        "media:content",
        "media:thumbnail",
        "itunes:image",
    ] {
        for tag in find_opening_tags(block, tag_name) {
            if let Some(url) = read_attr(tag, "url").or_else(|| read_attr(tag, "href")) {
                push_candidate(url);
            }
        }
    }

    // Atom <link rel="enclosure" type="image/..." href="..." />
    for tag in find_opening_tags(block, "link") {
        let rel = read_attr(tag, "rel").unwrap_or_default();
        if rel.eq_ignore_ascii_case("enclosure") {
            let mime = read_attr(tag, "type").unwrap_or_default().to_lowercase();
            if mime.is_empty() || mime.starts_with("image/") {
                if let Some(href) = read_attr(tag, "href") {
                    push_candidate(href);
                }
            }
        }
    }

    urls
}

fn find_opening_tags<'a>(xml: &'a str, tag: &str) -> Vec<&'a str> {
    let mut out = Vec::new();
    let lower = xml.to_ascii_lowercase();
    let open_prefix = format!("<{tag}");
    let mut cursor = 0usize;

    while let Some(rel_start) = lower[cursor..].find(&open_prefix) {
        let start = cursor + rel_start;
        let after_name = start + open_prefix.len();
        let next_byte = lower.as_bytes().get(after_name).copied();
        if !matches!(next_byte, Some(b'>' | b' ' | b'\t' | b'\r' | b'\n' | b'/')) {
            cursor = after_name;
            continue;
        }
        let Some(end_rel) = lower[after_name..].find('>') else {
            break;
        };
        let end = after_name + end_rel + 1;
        out.push(&xml[start..end]);
        cursor = end;
    }

    out
}

fn read_attr(tag_slice: &str, attr_name: &str) -> Option<String> {
    let lower = tag_slice.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    let needle = attr_name.to_ascii_lowercase();
    let mut pos = 0usize;

    while let Some(rel) = lower[pos..].find(&needle) {
        let idx = pos + rel;
        let before_ok = idx > 0 && matches!(bytes[idx - 1], b' ' | b'\t' | b'\r' | b'\n');
        let after_idx = idx + needle.len();
        pos = after_idx;
        if !before_ok {
            continue;
        }
        let rest = &tag_slice[after_idx..];
        let trimmed = rest.trim_start();
        let Some(after_eq) = trimmed.strip_prefix('=') else {
            continue;
        };
        let after_eq = after_eq.trim_start();
        let mut chars = after_eq.chars();
        let quote = chars.next()?;
        if quote != '"' && quote != '\'' {
            continue;
        }
        let value_rest = &after_eq[quote.len_utf8()..];
        let end = value_rest.find(quote)?;
        return Some(value_rest[..end].to_string());
    }

    None
}

fn decode_xml_text(raw: &str) -> String {
    let trimmed = raw.trim();
    let unwrapped = if let Some(inner) = trimmed.strip_prefix("<![CDATA[") {
        inner.strip_suffix("]]>").unwrap_or(inner)
    } else {
        trimmed
    };
    decode_entities(unwrapped)
}

fn decode_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp + 1..];
        if let Some(semi) = after.find(';') {
            let entity = &after[..semi];
            if let Some(decoded) = decode_single_entity(entity) {
                out.push_str(&decoded);
                rest = &after[semi + 1..];
                continue;
            }
        }
        out.push('&');
        rest = after;
    }
    out.push_str(rest);
    out
}

fn decode_single_entity(entity: &str) -> Option<String> {
    match entity {
        "amp" => Some("&".to_string()),
        "lt" => Some("<".to_string()),
        "gt" => Some(">".to_string()),
        "quot" => Some("\"".to_string()),
        "apos" => Some("'".to_string()),
        "nbsp" => Some(" ".to_string()),
        _ => {
            if let Some(hex_str) = entity
                .strip_prefix("#x")
                .or_else(|| entity.strip_prefix("#X"))
            {
                u32::from_str_radix(hex_str, 16)
                    .ok()
                    .and_then(char::from_u32)
                    .map(String::from)
            } else if let Some(dec_str) = entity.strip_prefix('#') {
                dec_str
                    .parse::<u32>()
                    .ok()
                    .and_then(char::from_u32)
                    .map(String::from)
            } else {
                None
            }
        }
    }
}

fn strip_html(input: &str) -> String {
    let mut plain = String::with_capacity(input.len());
    let mut in_tag = false;
    for ch in input.chars() {
        match ch {
            '<' => {
                in_tag = true;
                plain.push(' ');
            }
            '>' => {
                in_tag = false;
            }
            _ if !in_tag => plain.push(ch),
            _ => {}
        }
    }
    let decoded = decode_entities(&plain);
    decoded.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn parse_feed_date(raw: &str) -> Option<DateTime<Utc>> {
    let trimmed = raw.trim();
    if let Ok(dt) = DateTime::parse_from_rfc2822(trimmed) {
        return Some(dt.with_timezone(&Utc));
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(trimmed) {
        return Some(dt.with_timezone(&Utc));
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_rss2_feed_with_cdata_and_media() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:media="http://search.yahoo.com/mrss/">
          <channel>
            <title>Tech Blog</title>
            <item>
              <title><![CDATA[Launching Rust &amp; SQLx Backend]]></title>
              <link>https://example.com/posts/rust-backend</link>
              <guid isPermaLink="false">post-101</guid>
              <pubDate>Mon, 15 Dec 2025 10:30:00 +0000</pubDate>
              <dc:creator>Jane Doe</dc:creator>
              <description><![CDATA[<p>Hello <b>world</b> &amp; friends!</p>]]></description>
              <enclosure url="https://cdn.example.com/cover.jpg" type="image/jpeg" />
              <media:content url="https://cdn.example.com/cover.jpg" medium="image" />
              <media:thumbnail url="https://cdn.example.com/thumb.png" />
              <media:content url="javascript:alert(1)" />
            </item>
          </channel>
        </rss>"#;

        let items = parse_feed_xml(xml);
        assert_eq!(items.len(), 1);
        let item = &items[0];
        assert_eq!(item.guid, "post-101");
        assert_eq!(item.title, "Launching Rust & SQLx Backend");
        assert_eq!(item.link, "https://example.com/posts/rust-backend");
        assert_eq!(item.author, "Jane Doe");
        assert_eq!(item.description, "Hello world & friends!");
        assert!(item.published_at.is_some());
        assert_eq!(
            item.image_urls,
            vec![
                "https://cdn.example.com/cover.jpg".to_string(),
                "https://cdn.example.com/thumb.png".to_string(),
            ]
        );
    }

    #[test]
    fn parses_atom_feed_with_multiple_links_and_rfc3339_dates() {
        let xml = r#"<?xml version="1.0" encoding="utf-8"?>
        <feed xmlns="http://www.w3.org/2005/Atom">
          <title>Atom Feed</title>
          <entry>
            <id>urn:uuid:1225c695-cfb8-4ebb-aaaa-80da344efa6a</id>
            <title>Atom Entry &#x2014; Part 1</title>
            <link rel="self" href="https://example.com/atom/1" />
            <link rel="alternate" href="https://example.com/articles/1" />
            <link rel="enclosure" type="image/webp" href="https://cdn.example.com/img1.webp" />
            <published>2025-12-20T14:00:00Z</published>
            <author><name>Alex Rivera</name></author>
            <summary type="html">&lt;div&gt;Short &amp; sweet summary.&lt;/div&gt;</summary>
          </entry>
        </feed>"#;

        let items = parse_feed_xml(xml);
        assert_eq!(items.len(), 1);
        let item = &items[0];
        assert_eq!(item.guid, "urn:uuid:1225c695-cfb8-4ebb-aaaa-80da344efa6a");
        assert_eq!(item.title, "Atom Entry \u{2014} Part 1");
        assert_eq!(item.link, "https://example.com/articles/1");
        assert_eq!(item.author, "Alex Rivera");
        assert_eq!(item.description, "Short & sweet summary.");
        assert!(item.published_at.is_some());
        assert_eq!(
            item.image_urls,
            vec!["https://cdn.example.com/img1.webp".to_string()]
        );
    }

    #[test]
    fn renders_templates_and_normalises_hashtags() {
        let item = ParsedFeedItem {
            guid: "g1".into(),
            title: "Hello World".into(),
            link: "https://example.com/hello".into(),
            description: "Summary here".into(),
            author: "Sam".into(),
            published_at: None,
            image_urls: vec![],
        };
        assert_eq!(
            render_template("{title} by {author} — {link}", &item),
            "Hello World by Sam — https://example.com/hello"
        );

        let tags = normalise_hashtags(&[
            "#Rust, #Tokio".into(),
            "rust".into(),
            "  ##SocialMedia  ".into(),
        ]);
        assert_eq!(tags, vec!["rust", "tokio", "socialmedia"]);
    }

    #[test]
    fn validates_public_feed_urls_against_ssrf() {
        assert!(validate_public_feed_url("https://blog.example.com/feed.xml").is_ok());
        assert!(validate_public_feed_url("http://example.org/rss").is_ok());
        assert!(validate_public_feed_url("file:///etc/passwd").is_err());
        assert!(validate_public_feed_url("http://localhost:8080/feed").is_err());
        assert!(validate_public_feed_url("http://127.0.0.1/feed").is_err());
        assert!(validate_public_feed_url("http://169.254.169.254/latest/meta-data/").is_err());
        assert!(validate_public_feed_url("http://10.0.0.5/rss").is_err());
        assert!(validate_public_feed_url("http://[::1]/rss").is_err());
    }
}
