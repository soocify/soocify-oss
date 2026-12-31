//! The Meta campaign builder: campaign, ad set and ad, built `PAUSED` and rolled
//! back if a later step fails, then launched within the spend limits if asked.
//!
//! - Objectives: `awareness`, `traffic`, `engagement`, `leads`, `sales` (Pixel)
//! - Targeting: countries, cities (with radius), age, gender, interests, behaviors,
//!   Custom & Lookalike audiences (include/exclude)
//! - Placements: `automatic` or explicit `facebook` / `instagram`
//! - Creatives: existing Page post boost, image/link ads, and video ads (`advideos`)

use axum::{
    extract::{Path, Query, State},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use super::{
    fetch_ad_accounts, graph_get, http, load_facebook_account, minor_factor, own_ad_account,
    run::{created_id, graph_post, launch_inner, WRITE},
    READ,
};
use crate::modules::ads::networks::service::{load_settings, log, Actor, LogEntry};
use crate::{
    auth::AuthUser,
    error::{AppError, AppResult},
    response::ApiResponse,
    state::AppState,
};

struct ObjectiveSpec {
    objective: &'static str,
    optimization_goal: &'static str,
    billing_event: &'static str,
    destination_type: Option<&'static str>,
}

fn objective_spec(objective: &str) -> Option<ObjectiveSpec> {
    match objective {
        "awareness" => Some(ObjectiveSpec {
            objective: "OUTCOME_AWARENESS",
            optimization_goal: "REACH",
            billing_event: "IMPRESSIONS",
            destination_type: None,
        }),
        "traffic" => Some(ObjectiveSpec {
            objective: "OUTCOME_TRAFFIC",
            optimization_goal: "LINK_CLICKS",
            billing_event: "IMPRESSIONS",
            destination_type: Some("WEBSITE"),
        }),
        "engagement" => Some(ObjectiveSpec {
            objective: "OUTCOME_ENGAGEMENT",
            optimization_goal: "POST_ENGAGEMENT",
            billing_event: "IMPRESSIONS",
            destination_type: Some("ON_POST"),
        }),
        "leads" => Some(ObjectiveSpec {
            objective: "OUTCOME_LEADS",
            optimization_goal: "LEAD_GENERATION",
            billing_event: "IMPRESSIONS",
            destination_type: Some("WEBSITE"),
        }),
        "sales" => Some(ObjectiveSpec {
            objective: "OUTCOME_SALES",
            optimization_goal: "OFFSITE_CONVERSIONS",
            billing_event: "IMPRESSIONS",
            destination_type: Some("WEBSITE"),
        }),
        _ => None,
    }
}

fn merge(mut base: Value, extra: Value) -> Value {
    if let (Some(b), Value::Object(e)) = (base.as_object_mut(), extra) {
        b.extend(e);
    }
    base
}

#[derive(Debug, Default, Deserialize)]
pub struct TargetingSearchQuery {
    #[serde(rename = "type", default = "default_target_type")]
    pub target_type: String,
    #[serde(default)]
    pub q: String,
}

fn default_target_type() -> String {
    "interest".to_string()
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NamedId {
    pub id: String,
    #[serde(default)]
    pub name: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CityTarget {
    pub key: String,
    #[serde(default)]
    pub radius_km: Option<u32>,
}

#[derive(Debug, Default, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetaTargeting {
    #[serde(default)]
    pub countries: Option<Vec<String>>,
    #[serde(default)]
    pub cities: Option<Vec<CityTarget>>,
    #[serde(default)]
    pub age_min: Option<u32>,
    #[serde(default)]
    pub age_max: Option<u32>,
    #[serde(default)]
    pub gender: Option<String>,
    #[serde(default)]
    pub interests: Option<Vec<NamedId>>,
    #[serde(default)]
    pub behaviors: Option<Vec<NamedId>>,
    #[serde(default)]
    pub custom_audiences: Option<Vec<NamedId>>,
    #[serde(default)]
    pub excluded_custom_audiences: Option<Vec<NamedId>>,
}

#[derive(Debug, Default, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetaCreative {
    #[serde(default)]
    pub existing_post_id: Option<String>,
    #[serde(default)]
    pub message: Option<String>,
    #[serde(default)]
    pub headline: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub link: Option<String>,
    #[serde(default)]
    pub image_url: Option<String>,
    #[serde(default)]
    pub video_url: Option<String>,
    #[serde(default)]
    pub thumbnail_url: Option<String>,
    #[serde(default)]
    pub call_to_action: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum MetaPlacements {
    Mode(String),
    Platforms(Vec<String>),
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateMetaCampaignDto {
    pub ad_account_id: String,
    #[serde(default)]
    pub page_account_id: Option<Uuid>,
    pub name: String,
    pub objective: String,
    #[serde(default)]
    pub daily_budget: Option<f64>,
    #[serde(default)]
    pub lifetime_budget: Option<f64>,
    #[serde(default)]
    pub start_time: Option<String>,
    #[serde(default)]
    pub end_time: Option<String>,
    #[serde(default)]
    pub targeting: MetaTargeting,
    #[serde(default)]
    pub placements: Option<MetaPlacements>,
    #[serde(default)]
    pub creative: MetaCreative,
    #[serde(default)]
    pub pixel_id: Option<String>,
    #[serde(default)]
    pub conversion_event: Option<String>,
    #[serde(default)]
    pub special_ad_categories: Option<Vec<String>>,
    #[serde(default)]
    pub launch: Option<bool>,
}

pub fn build_targeting_spec(
    t: &MetaTargeting,
    placements: Option<&MetaPlacements>,
) -> AppResult<Value> {
    let mut geo = serde_json::Map::new();
    if let Some(countries) = &t.countries {
        let codes: Vec<Value> = countries
            .iter()
            .map(|c| c.trim().to_ascii_uppercase())
            .filter(|c| !c.is_empty())
            .map(Value::String)
            .collect();
        if !codes.is_empty() {
            geo.insert("countries".into(), Value::Array(codes));
        }
    }
    if let Some(cities) = &t.cities {
        let items: Vec<Value> = cities
            .iter()
            .map(|c| {
                json!({
                    "key": c.key,
                    "radius": c.radius_km.unwrap_or(25),
                    "distance_unit": "kilometer",
                })
            })
            .collect();
        if !items.is_empty() {
            geo.insert("cities".into(), Value::Array(items));
        }
    }
    if geo.is_empty() {
        return Err(AppError::BadRequest(
            "Target at least one country or city.".into(),
        ));
    }

    let mut targeting = serde_json::Map::new();
    targeting.insert("geo_locations".into(), Value::Object(geo));
    targeting.insert("age_min".into(), json!(t.age_min.unwrap_or(18).max(18)));
    targeting.insert("age_max".into(), json!(t.age_max.unwrap_or(65).min(65)));

    match t.gender.as_deref() {
        Some("male") => {
            targeting.insert("genders".into(), json!([1]));
        }
        Some("female") => {
            targeting.insert("genders".into(), json!([2]));
        }
        _ => {}
    }

    let mut flex = serde_json::Map::new();
    if let Some(interests) = &t.interests {
        if !interests.is_empty() {
            flex.insert("interests".into(), json!(interests));
        }
    }
    if let Some(behaviors) = &t.behaviors {
        if !behaviors.is_empty() {
            flex.insert("behaviors".into(), json!(behaviors));
        }
    }
    if !flex.is_empty() {
        targeting.insert(
            "flexible_spec".into(),
            Value::Array(vec![Value::Object(flex)]),
        );
    }

    if let Some(auds) = &t.custom_audiences {
        if !auds.is_empty() {
            targeting.insert("custom_audiences".into(), json!(auds));
        }
    }
    if let Some(excl) = &t.excluded_custom_audiences {
        if !excl.is_empty() {
            targeting.insert("excluded_custom_audiences".into(), json!(excl));
        }
    }

    if let Some(MetaPlacements::Platforms(list)) = placements {
        if !list.is_empty() {
            targeting.insert("publisher_platforms".into(), json!(list));
            if list.iter().any(|p| p == "facebook") {
                targeting.insert(
                    "facebook_positions".into(),
                    json!(["feed", "story", "facebook_reels"]),
                );
            }
            if list.iter().any(|p| p == "instagram") {
                targeting.insert(
                    "instagram_positions".into(),
                    json!(["stream", "story", "reels", "explore"]),
                );
            }
        }
    }

    Ok(Value::Object(targeting))
}

pub async fn search_targeting(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(q): Query<TargetingSearchQuery>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, READ.0, READ.1).await?;
    let query_text = q.q.trim();
    if query_text.is_empty() {
        return Err(AppError::BadRequest("Search query is required.".into()));
    }
    let fb = load_facebook_account(&state, auth.organization_id, None).await?;
    let http = http()?;

    if q.target_type == "behavior" {
        let body = graph_get(
            &http,
            "search",
            &fb.ads_token,
            &[
                ("type", "adTargetingCategory".into()),
                ("class", "behaviors".into()),
                ("limit", "200".into()),
            ],
        )
        .await?;
        let needle = query_text.to_ascii_lowercase();
        let rows: Vec<Value> = body
            .get("data")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter(|r| {
                r.get("name")
                    .and_then(Value::as_str)
                    .map(|n| n.to_ascii_lowercase().contains(&needle))
                    .unwrap_or(false)
            })
            .take(15)
            .map(|r| {
                json!({
                    "id": r.get("id").and_then(Value::as_str).unwrap_or_default(),
                    "name": r.get("name").and_then(Value::as_str).unwrap_or_default(),
                    "type": "behavior",
                    "audienceSize": r.get("audience_size_upper_bound").or_else(|| r.get("audience_size")),
                })
            })
            .collect();
        return Ok(ApiResponse::ok(Value::Array(rows)));
    }

    let params = if q.target_type == "interest" {
        vec![
            ("type", "adinterest".to_string()),
            ("q", query_text.to_string()),
            ("limit", "15".to_string()),
        ]
    } else {
        vec![
            ("type", "adgeolocation".to_string()),
            ("q", query_text.to_string()),
            ("location_types", json!([q.target_type]).to_string()),
            ("limit", "15".to_string()),
        ]
    };

    let body = graph_get(&http, "search", &fb.ads_token, &params).await?;
    let rows: Vec<Value> = body
        .get("data")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .map(|r| {
            let id = r
                .get("key")
                .or_else(|| r.get("id"))
                .and_then(|v| v.as_str().map(str::to_string).or_else(|| Some(v.to_string())))
                .unwrap_or_default();
            json!({
                "id": id,
                "name": r.get("name").and_then(Value::as_str).unwrap_or_default(),
                "type": q.target_type,
                "country": r.get("country_code").or_else(|| r.get("country_name")),
                "region": r.get("region"),
                "audienceSize": r.get("audience_size_upper_bound").or_else(|| r.get("audience_size")),
            })
        })
        .collect();
    Ok(ApiResponse::ok(Value::Array(rows)))
}

pub async fn list_audiences(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(account_id): Path<String>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, READ.0, READ.1).await?;
    let fb = load_facebook_account(&state, auth.organization_id, None).await?;
    let http = http()?;
    let accounts = fetch_ad_accounts(&http, &fb.ads_token).await?;
    let act_id = own_ad_account(&accounts, &account_id, false)?.id.clone();
    let body = graph_get(
        &http,
        &format!("{act_id}/customaudiences"),
        &fb.ads_token,
        &[
            (
                "fields",
                "id,name,subtype,approximate_count_lower_bound,approximate_count_upper_bound"
                    .into(),
            ),
            ("limit", "100".into()),
        ],
    )
    .await?;
    let rows: Vec<Value> = body
        .get("data")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .map(|r| {
            let subtype = r
                .get("subtype")
                .and_then(Value::as_str)
                .unwrap_or("CUSTOM")
                .to_string();
            json!({
                "id": r.get("id").and_then(Value::as_str).unwrap_or_default(),
                "name": r.get("name").and_then(Value::as_str).unwrap_or_default(),
                "subtype": subtype,
                "isLookalike": subtype.eq_ignore_ascii_case("LOOKALIKE"),
                "approximateCount": r.get("approximate_count_upper_bound").or_else(|| r.get("approximate_count_lower_bound")),
            })
        })
        .collect();
    Ok(ApiResponse::ok(Value::Array(rows)))
}

pub async fn list_pixels(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(account_id): Path<String>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, READ.0, READ.1).await?;
    let fb = load_facebook_account(&state, auth.organization_id, None).await?;
    let http = http()?;
    let accounts = fetch_ad_accounts(&http, &fb.ads_token).await?;
    let act_id = own_ad_account(&accounts, &account_id, false)?.id.clone();
    let body = graph_get(
        &http,
        &format!("{act_id}/adspixels"),
        &fb.ads_token,
        &[
            ("fields", "id,name,last_fired_time".into()),
            ("limit", "50".into()),
        ],
    )
    .await?;
    let rows: Vec<Value> = body
        .get("data")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .map(|r| {
            json!({
                "id": r.get("id").and_then(Value::as_str).unwrap_or_default(),
                "name": r.get("name").and_then(Value::as_str).unwrap_or_default(),
                "lastFiredTime": r.get("last_fired_time"),
            })
        })
        .collect();
    Ok(ApiResponse::ok(Value::Array(rows)))
}

pub async fn create_meta_campaign(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(input): Json<CreateMetaCampaignDto>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, WRITE.0, WRITE.1).await?;
    let actor = Actor::from_user(&auth);
    if input.name.trim().is_empty() {
        return Err(AppError::bad_request("Give the campaign a name."));
    }
    for value in [input.daily_budget, input.lifetime_budget]
        .into_iter()
        .flatten()
    {
        if !(value.is_finite() && value > 0.0) {
            return Err(AppError::bad_request("Budgets must be more than 0."));
        }
    }
    let spec = objective_spec(&input.objective).ok_or_else(|| {
        AppError::BadRequest(
            "Objective must be one of: awareness, traffic, engagement, leads, sales.".into(),
        )
    })?;
    if input.daily_budget.is_some() == input.lifetime_budget.is_some() {
        return Err(AppError::BadRequest(
            "Give exactly one of dailyBudget or lifetimeBudget.".into(),
        ));
    }
    if input.lifetime_budget.is_some() && input.end_time.is_none() {
        return Err(AppError::BadRequest(
            "A lifetime budget needs an endTime.".into(),
        ));
    }
    if input.objective == "sales"
        && (input.pixel_id.as_deref().unwrap_or("").is_empty()
            || input.conversion_event.as_deref().unwrap_or("").is_empty())
    {
        return Err(AppError::BadRequest(
            "A sales campaign needs pixelId and conversionEvent (e.g. PURCHASE).".into(),
        ));
    }
    if input.creative.existing_post_id.is_none()
        && input.creative.link.as_deref().unwrap_or("").is_empty()
    {
        return Err(AppError::BadRequest(
            "A new ad needs a link, or use existingPostId to promote a post.".into(),
        ));
    }
    if input.creative.video_url.is_some() && input.creative.thumbnail_url.is_none() {
        return Err(AppError::BadRequest(
            "A video ad needs thumbnailUrl.".into(),
        ));
    }

    let fb = load_facebook_account(&state, auth.organization_id, input.page_account_id).await?;
    let http = http()?;
    let accounts = fetch_ad_accounts(&http, &fb.ads_token).await?;
    let account = own_ad_account(&accounts, &input.ad_account_id, true)?.clone();
    let act_id = account.id.clone();
    let currency = account.currency.as_str();
    let factor = minor_factor(currency);

    // A campaign that could never be launched is not worth building.
    let settings = load_settings(&state, auth.organization_id).await?;
    if let (Some(max), Some(daily)) = (settings.max_campaign_daily_budget, input.daily_budget) {
        if daily > max {
            return Err(AppError::bad_request(format!(
                "The most any one campaign may spend is {max} {} a day.",
                settings.currency.as_deref().unwrap_or("")
            )));
        }
    }

    let targeting = build_targeting_spec(&input.targeting, input.placements.as_ref())?;
    let mut created_ids: Vec<String> = Vec::new();

    let build_result: AppResult<(String, String, String)> = async {
        // 1. Campaign (PAUSED)
        let campaign = graph_post(
            &http,
            &format!("{act_id}/campaigns"),
            &fb.ads_token,
            &[
                ("name".into(), input.name.chars().take(200).collect()),
                ("objective".into(), spec.objective.into()),
                ("status".into(), "PAUSED".into()),
                (
                    "special_ad_categories".into(),
                    json!(input.special_ad_categories.clone().unwrap_or_default()).to_string(),
                ),
                ("is_adset_budget_sharing_enabled".into(), "false".into()),
            ],
        )
        .await?;
        let campaign_id = created_id(&campaign)?;
        created_ids.push(campaign_id.clone());

        // 2. Ad Set (PAUSED)
        let promoted_object = if input.objective == "sales" {
            json!({
                "pixel_id": input.pixel_id,
                "custom_event_type": input.conversion_event,
            })
        } else {
            json!({ "page_id": fb.page_id })
        };

        let mut adset_fields: Vec<(String, String)> = vec![
            (
                "name".into(),
                format!("{} — audience", input.name)
                    .chars()
                    .take(200)
                    .collect(),
            ),
            ("campaign_id".into(), campaign_id.clone()),
            ("status".into(), "PAUSED".into()),
            ("optimization_goal".into(), spec.optimization_goal.into()),
            ("billing_event".into(), spec.billing_event.into()),
            ("bid_strategy".into(), "LOWEST_COST_WITHOUT_CAP".into()),
            ("targeting".into(), targeting.to_string()),
            ("promoted_object".into(), promoted_object.to_string()),
        ];
        if let Some(dest) = spec.destination_type {
            adset_fields.push(("destination_type".into(), dest.into()));
        }
        if let Some(daily) = input.daily_budget {
            adset_fields.push((
                "daily_budget".into(),
                ((daily * factor).round() as i64).to_string(),
            ));
        }
        if let Some(lifetime) = input.lifetime_budget {
            adset_fields.push((
                "lifetime_budget".into(),
                ((lifetime * factor).round() as i64).to_string(),
            ));
        }
        if let Some(start) = &input.start_time {
            adset_fields.push(("start_time".into(), start.clone()));
        }
        if let Some(end) = &input.end_time {
            adset_fields.push(("end_time".into(), end.clone()));
        }

        let adset = graph_post(
            &http,
            &format!("{act_id}/adsets"),
            &fb.ads_token,
            &adset_fields,
        )
        .await?;
        let adset_id = created_id(&adset)?;
        created_ids.push(adset_id.clone());

        // 3. Ad Creative (supports boost, image, or video; attaches linked IG account)
        let creative_json = if let Some(post_id) = &input.creative.existing_post_id {
            let story_id = if post_id.contains('_') {
                post_id.clone()
            } else {
                format!("{}_{}", fb.page_id, post_id)
            };
            json!({ "object_story_id": story_id })
        } else {
            let ig_id = graph_get(
                &http,
                &fb.page_id,
                &fb.ads_token,
                &[("fields", "instagram_business_account".into())],
            )
            .await
            .ok()
            .and_then(|v| {
                v.pointer("/instagram_business_account/id")
                    .and_then(Value::as_str)
                    .map(str::to_string)
            });

            let cta = input.creative.link.as_ref().map(|link| {
                json!({
                    "type": input.creative.call_to_action.as_deref().unwrap_or("LEARN_MORE"),
                    "value": { "link": link },
                })
            });

            let mut story_spec = serde_json::Map::new();
            story_spec.insert("page_id".into(), Value::String(fb.page_id.clone()));
            if let Some(ig) = ig_id {
                story_spec.insert("instagram_user_id".into(), Value::String(ig));
            }

            if let Some(video_url) = &input.creative.video_url {
                let vid = graph_post(
                    &http,
                    &format!("{act_id}/advideos"),
                    &fb.ads_token,
                    &[
                        ("file_url".into(), video_url.clone()),
                        (
                            "name".into(),
                            format!("{} video", input.name).chars().take(100).collect(),
                        ),
                    ],
                )
                .await?;
                let video_id = created_id(&vid)?;
                story_spec.insert(
                    "video_data".into(),
                    json!({
                        "video_id": video_id,
                        "image_url": input.creative.thumbnail_url,
                        "message": input.creative.message,
                        "title": input.creative.headline,
                        "link_description": input.creative.description,
                        "call_to_action": cta,
                    }),
                );
            } else {
                story_spec.insert(
                    "link_data".into(),
                    json!({
                        "link": input.creative.link,
                        "message": input.creative.message,
                        "name": input.creative.headline,
                        "description": input.creative.description,
                        "picture": input.creative.image_url,
                        "call_to_action": cta,
                    }),
                );
            }

            json!({
                "name": format!("{} creative", input.name).chars().take(100).collect::<String>(),
                "object_story_spec": Value::Object(story_spec),
            })
        };

        let ad = graph_post(
            &http,
            &format!("{act_id}/ads"),
            &fb.ads_token,
            &[
                (
                    "name".into(),
                    format!("{} — ad", input.name).chars().take(200).collect(),
                ),
                ("adset_id".into(), adset_id.clone()),
                ("status".into(), "PAUSED".into()),
                ("creative".into(), creative_json.to_string()),
            ],
        )
        .await?;
        let ad_id = created_id(&ad)?;
        created_ids.push(ad_id.clone());

        Ok((campaign_id, adset_id, ad_id))
    }
    .await;

    let (campaign_id, adset_id, ad_id) = match build_result {
        Ok(ids) => ids,
        Err(err) => {
            // Nothing half-built may be left behind to be launched by mistake.
            for id in created_ids.into_iter().rev() {
                let _ = graph_post(
                    &http,
                    &id,
                    &fb.ads_token,
                    &[("status".into(), "DELETED".into())],
                )
                .await;
            }
            let message = err.to_string();
            let detail = json!({ "name": input.name, "objective": input.objective });
            let mut entry = LogEntry::platform("meta", "create_campaign", "failed");
            entry.account = Some(&act_id);
            entry.amount = input.daily_budget.or(input.lifetime_budget);
            entry.currency = Some(currency);
            entry.message = Some(&message);
            entry.detail = Some(&detail);
            log(&state, auth.organization_id, &actor, entry).await;
            return Err(err);
        }
    };

    let detail = json!({
        "name": input.name, "objective": input.objective, "campaignId": campaign_id,
        "adSetId": adset_id, "adId": ad_id, "targeting": input.targeting,
    });
    let mut entry = LogEntry::platform("meta", "create_campaign", "ok");
    entry.account = Some(&act_id);
    entry.object = Some(&campaign_id);
    entry.amount = input.daily_budget.or(input.lifetime_budget);
    entry.currency = Some(currency);
    entry.detail = Some(&detail);
    log(&state, auth.organization_id, &actor, entry).await;
    state.emit_org_changed(auth.organization_id, &["ads"]);

    let base = json!({
        "campaignId": campaign_id, "adSetId": adset_id, "adId": ad_id, "currency": currency,
    });
    if !input.launch.unwrap_or(false) {
        return Ok(ApiResponse::created(merge(
            base,
            json!({ "status": "PAUSED", "next": "Built paused. Call launch to start it." }),
        )));
    }
    let result = match launch_inner(
        &state,
        auth.organization_id,
        &actor,
        &http,
        &fb.ads_token,
        &accounts,
        &campaign_id,
    )
    .await
    {
        Ok(launched) => merge(base, launched),
        Err(err) => merge(
            base,
            json!({ "status": "PAUSED", "launchRefused": err.to_string() }),
        ),
    };
    Ok(ApiResponse::created(result))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_full_meta_targeting_with_audiences_behaviors_and_instagram_placements() {
        let targeting = MetaTargeting {
            countries: Some(vec!["us".into()]),
            cities: None,
            age_min: Some(22),
            age_max: Some(45),
            gender: Some("female".into()),
            interests: Some(vec![NamedId {
                id: "600".into(),
                name: Some("Fitness".into()),
            }]),
            behaviors: Some(vec![NamedId {
                id: "b1".into(),
                name: Some("Engaged Shoppers".into()),
            }]),
            custom_audiences: Some(vec![NamedId {
                id: "ca_1".into(),
                name: Some("Past Buyers".into()),
            }]),
            excluded_custom_audiences: Some(vec![NamedId {
                id: "ca_2".into(),
                name: Some("Refunded".into()),
            }]),
        };
        let placements = MetaPlacements::Platforms(vec!["instagram".into()]);
        let built = build_targeting_spec(&targeting, Some(&placements)).unwrap();

        assert_eq!(built["geo_locations"]["countries"][0], "US");
        assert_eq!(built["age_min"], 22);
        assert_eq!(built["age_max"], 45);
        assert_eq!(built["genders"][0], 2);
        assert_eq!(built["flexible_spec"][0]["interests"][0]["id"], "600");
        assert_eq!(built["flexible_spec"][0]["behaviors"][0]["id"], "b1");
        assert_eq!(built["custom_audiences"][0]["id"], "ca_1");
        assert_eq!(built["excluded_custom_audiences"][0]["id"], "ca_2");
        assert_eq!(built["publisher_platforms"][0], "instagram");
        assert_eq!(built["instagram_positions"][0], "stream");
    }

    #[test]
    fn rejects_empty_geo_locations() {
        let targeting = MetaTargeting::default();
        assert!(build_targeting_spec(&targeting, None).is_err());
    }

    #[test]
    fn maps_all_five_meta_objectives() {
        for obj in ["awareness", "traffic", "engagement", "leads", "sales"] {
            assert!(objective_spec(obj).is_some());
        }
        assert!(objective_spec("unknown").is_none());
    }
}
