//! Running Meta campaigns: launch, pause, budgets, insights and boosting a
//! published post. Everything that can start or raise spending is checked against
//! the workspace's spend limits first, and every change is logged.

use axum::{
    extract::{Path, Query, State},
    Json,
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use super::{
    budget, date_preset, fetch_ad_accounts, graph_base, graph_error, graph_get, http,
    lifetime_as_daily, load_facebook_account, minor_factor, number, own_ad_account, rows, text,
    MetaAdAccount, READ,
};
use crate::modules::ads::networks::{
    repo::{boost_target, record_boost},
    service::{guard_spend, log, Actor, LogEntry, SpendAction},
};
use crate::{
    auth::AuthUser,
    error::{AppError, AppResult},
    response::ApiResponse,
    state::AppState,
};

pub(super) const WRITE: (&str, &str) = ("campaigns", "write");

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusDto {
    pub paused: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BudgetUpdateDto {
    #[serde(default)]
    pub daily_budget: Option<f64>,
    #[serde(default)]
    pub lifetime_budget: Option<f64>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InsightsQuery {
    #[serde(default)]
    pub date_preset: Option<String>,
    #[serde(default)]
    pub level: Option<String>,
}

pub(super) async fn graph_post(
    http: &reqwest::Client,
    path: &str,
    token: &str,
    fields: &[(String, String)],
) -> AppResult<Value> {
    let mut form: Vec<(String, String)> = fields.to_vec();
    form.push(("access_token".to_string(), token.to_string()));
    let url = format!("{}/{}", graph_base(), path.trim_start_matches('/'));
    let resp = http
        .post(&url)
        .form(&form)
        .send()
        .await
        .map_err(|e| AppError::BadRequest(format!("Meta API request failed: {e}")))?;
    let ok = resp.status().is_success();
    let body: Value = resp.json().await.unwrap_or_else(|_| json!({}));
    if !ok {
        return Err(graph_error(&body, &format!("Meta refused {path}")));
    }
    Ok(body)
}

pub(super) fn created_id(body: &Value) -> AppResult<String> {
    body.get("id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .map(str::to_string)
        .ok_or_else(|| AppError::bad_request("Meta did not return an id for what it created."))
}

pub(super) fn merge(mut base: Value, extra: Value) -> Value {
    if let (Some(b), Value::Object(e)) = (base.as_object_mut(), extra) {
        b.extend(e);
    }
    base
}

/// Campaign, ad set and ad ids are numbers; anything else could walk the Graph path.
fn object_id(raw: &str) -> AppResult<&str> {
    let id = raw.trim();
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_digit()) {
        return Err(AppError::bad_request(format!(
            "\"{raw}\" is not a Meta id."
        )));
    }
    Ok(id)
}

/// Which ad account a campaign, ad set or ad belongs to, checked against the workspace.
async fn owner_of<'a>(
    http: &reqwest::Client,
    token: &str,
    accounts: &'a [MetaAdAccount],
    id: &str,
) -> AppResult<&'a MetaAdAccount> {
    let probe = graph_get(http, id, token, &[("fields", "account_id".into())]).await?;
    own_ad_account(accounts, &text(&probe, "account_id"), false)
}

/// A campaign's, ad set's budget, in currency units.
#[derive(Debug, Clone, PartialEq)]
struct ObjectBudget {
    id: String,
    status: String,
    daily: Option<f64>,
    lifetime: Option<f64>,
    end_time: Option<String>,
}

impl ObjectBudget {
    fn from(row: &Value, factor: f64) -> Self {
        Self {
            id: text(row, "id"),
            status: text(row, "status"),
            daily: budget(row, "daily_budget", factor),
            lifetime: budget(row, "lifetime_budget", factor),
            end_time: row
                .get("stop_time")
                .or_else(|| row.get("end_time"))
                .and_then(Value::as_str)
                .map(str::to_string),
        }
    }

    fn per_day(&self, now: DateTime<Utc>) -> f64 {
        self.daily.unwrap_or_else(|| {
            self.lifetime
                .map(|l| lifetime_as_daily(l, self.end_time.as_deref(), now))
                .unwrap_or(0.0)
        })
    }
}

/// A campaign with its ad sets and ads.
#[derive(Debug, Clone)]
struct CampaignTree {
    campaign: ObjectBudget,
    name: String,
    ad_sets: Vec<ObjectBudget>,
    /// (id, status)
    ads: Vec<(String, String)>,
}

/// The per-day spend a campaign represents, however its budget is set.
fn daily_of(tree: &CampaignTree, now: DateTime<Utc>) -> f64 {
    let own = tree.campaign.per_day(now);
    if own > 0.0 {
        return own;
    }
    tree.ad_sets.iter().map(|s| s.per_day(now)).sum()
}

/// Returns the tree and its ad account, checked against the workspace.
async fn campaign_tree<'a>(
    http: &reqwest::Client,
    token: &str,
    accounts: &'a [MetaAdAccount],
    raw_id: &str,
    must_be_active: bool,
) -> AppResult<(CampaignTree, &'a MetaAdAccount)> {
    let id = object_id(raw_id)?;
    let campaign = graph_get(
        http,
        id,
        token,
        &[(
            "fields",
            "id,name,status,daily_budget,lifetime_budget,stop_time,account_id".into(),
        )],
    )
    .await?;
    let account = own_ad_account(accounts, &text(&campaign, "account_id"), must_be_active)?;
    let ad_sets = graph_get(
        http,
        &format!("{id}/adsets"),
        token,
        &[
            (
                "fields",
                "id,status,daily_budget,lifetime_budget,end_time".into(),
            ),
            ("limit", "100".into()),
        ],
    )
    .await?;
    let ads = graph_get(
        http,
        &format!("{id}/ads"),
        token,
        &[("fields", "id,status".into()), ("limit", "200".into())],
    )
    .await?;
    let factor = minor_factor(&account.currency);
    Ok((
        CampaignTree {
            campaign: ObjectBudget::from(&campaign, factor),
            name: text(&campaign, "name"),
            ad_sets: rows(&ad_sets)
                .iter()
                .map(|r| ObjectBudget::from(r, factor))
                .collect(),
            ads: rows(&ads)
                .iter()
                .map(|r| (text(r, "id"), text(r, "status")))
                .collect(),
        },
        account,
    ))
}

/// Turn on everything paused in a campaign: ads, then ad sets, then the campaign,
/// so nothing spends before the whole campaign is on.
async fn activate(http: &reqwest::Client, token: &str, tree: &CampaignTree) -> AppResult<()> {
    let on = [("status".to_string(), "ACTIVE".to_string())];
    for (id, status) in &tree.ads {
        if status == "PAUSED" {
            graph_post(http, id, token, &on).await?;
        }
    }
    for set in &tree.ad_sets {
        if set.status == "PAUSED" {
            graph_post(http, &set.id, token, &on).await?;
        }
    }
    if tree.campaign.status != "ACTIVE" {
        graph_post(http, &tree.campaign.id, token, &on).await?;
    }
    Ok(())
}

/// Start a paused campaign (or resume one), within the spend limits.
pub(super) async fn launch_inner(
    state: &AppState,
    organization_id: Uuid,
    actor: &Actor,
    http: &reqwest::Client,
    token: &str,
    accounts: &[MetaAdAccount],
    campaign_id: &str,
) -> AppResult<Value> {
    let (tree, account) = campaign_tree(http, token, accounts, campaign_id, true).await?;
    let daily = daily_of(&tree, Utc::now());
    if tree.campaign.status == "ACTIVE" && tree.ad_sets.iter().all(|s| s.status == "ACTIVE") {
        return Ok(json!({
            "campaignId": campaign_id, "status": "ACTIVE", "dailyBudget": daily,
            "currency": account.currency, "message": "Already running.",
        }));
    }
    guard_spend(
        state,
        organization_id,
        actor,
        SpendAction {
            platform: "meta",
            name: "launch",
            account_id: &account.id,
            currency: &account.currency,
            object_id: Some(campaign_id),
            additional_daily: daily,
            campaign_daily: daily,
        },
    )
    .await?;

    let result = activate(http, token, &tree).await;
    let message = result.as_ref().err().map(ToString::to_string);
    let detail = json!({ "name": tree.name });
    let mut entry = LogEntry::platform(
        "meta",
        "launch",
        if result.is_ok() { "ok" } else { "failed" },
    );
    entry.account = Some(&account.id);
    entry.object = Some(campaign_id);
    entry.amount = Some(daily);
    entry.currency = Some(&account.currency);
    entry.message = message.as_deref();
    entry.detail = Some(&detail);
    log(state, organization_id, actor, entry).await;
    result?;
    state.emit_org_changed(organization_id, &["ads"]);
    Ok(json!({
        "campaignId": campaign_id, "status": "ACTIVE", "dailyBudget": daily,
        "currency": account.currency,
    }))
}

/// Stop a campaign spending. Always allowed: stopping can only save money.
async fn pause_inner(
    state: &AppState,
    organization_id: Uuid,
    actor: &Actor,
    http: &reqwest::Client,
    token: &str,
    accounts: &[MetaAdAccount],
    campaign_id: &str,
) -> AppResult<Value> {
    let id = object_id(campaign_id)?;
    let account = owner_of(http, token, accounts, id).await?;
    graph_post(http, id, token, &[("status".into(), "PAUSED".into())]).await?;
    let mut entry = LogEntry::platform("meta", "pause", "ok");
    entry.account = Some(&account.id);
    entry.object = Some(id);
    log(state, organization_id, actor, entry).await;
    state.emit_org_changed(organization_id, &["ads"]);
    Ok(json!({ "campaignId": id, "status": "PAUSED" }))
}

/// `POST /ads/campaigns/{id}/launch`
pub async fn launch_meta_campaign(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, WRITE.0, WRITE.1).await?;
    let fb = load_facebook_account(&state, auth.organization_id, None).await?;
    let http = http()?;
    let accounts = fetch_ad_accounts(&http, &fb.ads_token).await?;
    let actor = Actor::from_user(&auth);
    Ok(ApiResponse::ok(
        launch_inner(
            &state,
            auth.organization_id,
            &actor,
            &http,
            &fb.ads_token,
            &accounts,
            &id,
        )
        .await?,
    ))
}

/// `PATCH /ads/campaigns/{id}/status`: pause, or resume within the spend limits.
pub async fn set_meta_campaign_status(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<StatusDto>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, WRITE.0, WRITE.1).await?;
    let fb = load_facebook_account(&state, auth.organization_id, None).await?;
    let http = http()?;
    let accounts = fetch_ad_accounts(&http, &fb.ads_token).await?;
    let actor = Actor::from_user(&auth);
    let org = auth.organization_id;
    let result = if body.paused {
        pause_inner(&state, org, &actor, &http, &fb.ads_token, &accounts, &id).await?
    } else {
        launch_inner(&state, org, &actor, &http, &fb.ads_token, &accounts, &id).await?
    };
    Ok(ApiResponse::ok(result))
}

/// `PATCH /ads/campaigns/{id}/budget`: lowering always may; raising one that is
/// running, or setting one that is paused, is checked against the limits.
pub async fn update_meta_budget(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<BudgetUpdateDto>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, WRITE.0, WRITE.1).await?;
    if body.daily_budget.is_none() && body.lifetime_budget.is_none() {
        return Err(AppError::bad_request("Give dailyBudget or lifetimeBudget."));
    }
    for value in [body.daily_budget, body.lifetime_budget]
        .into_iter()
        .flatten()
    {
        if !(value.is_finite() && value > 0.0) {
            return Err(AppError::bad_request("Budgets must be more than 0."));
        }
    }
    let fb = load_facebook_account(&state, auth.organization_id, None).await?;
    let http = http()?;
    let accounts = fetch_ad_accounts(&http, &fb.ads_token).await?;
    let actor = Actor::from_user(&auth);
    let (tree, account) = campaign_tree(&http, &fb.ads_token, &accounts, &id, true).await?;

    // Where the money lives: the campaign if it has its own budget, else its one ad set.
    let on_campaign = tree.campaign.daily.is_some() || tree.campaign.lifetime.is_some();
    let target_id = if on_campaign {
        tree.campaign.id.clone()
    } else if let [only] = tree.ad_sets.as_slice() {
        only.id.clone()
    } else {
        return Err(AppError::bad_request(
            "This campaign has several ad sets with their own budgets; change them in Meta Ads Manager.",
        ));
    };

    let now = Utc::now();
    let before = daily_of(&tree, now);
    let mut after_tree = tree.clone();
    for object in std::iter::once(&mut after_tree.campaign).chain(after_tree.ad_sets.iter_mut()) {
        if object.id == target_id {
            object.daily = body.daily_budget;
            object.lifetime = body.lifetime_budget;
        }
    }
    let after = daily_of(&after_tree, now);
    let running = tree.campaign.status == "ACTIVE";

    if after > before || !running {
        guard_spend(
            &state,
            auth.organization_id,
            &actor,
            SpendAction {
                platform: "meta",
                name: "update_budget",
                account_id: &account.id,
                currency: &account.currency,
                object_id: Some(&tree.campaign.id),
                additional_daily: if running { after - before } else { 0.0 },
                campaign_daily: after,
            },
        )
        .await?;
    }

    let factor = minor_factor(&account.currency);
    let mut fields = Vec::new();
    if let Some(daily) = body.daily_budget {
        fields.push((
            "daily_budget".to_string(),
            ((daily * factor).round() as i64).to_string(),
        ));
    }
    if let Some(lifetime) = body.lifetime_budget {
        fields.push((
            "lifetime_budget".to_string(),
            ((lifetime * factor).round() as i64).to_string(),
        ));
    }
    graph_post(&http, &target_id, &fb.ads_token, &fields).await?;

    let detail = json!({
        "before": before, "after": after,
        "dailyBudget": body.daily_budget, "lifetimeBudget": body.lifetime_budget,
    });
    let mut entry = LogEntry::platform("meta", "update_budget", "ok");
    entry.account = Some(&account.id);
    entry.object = Some(&tree.campaign.id);
    entry.amount = Some(after);
    entry.currency = Some(&account.currency);
    entry.detail = Some(&detail);
    log(&state, auth.organization_id, &actor, entry).await;
    state.emit_org_changed(auth.organization_id, &["ads"]);
    Ok(ApiResponse::ok(json!({
        "campaignId": tree.campaign.id, "dailyBefore": before, "dailyAfter": after,
        "currency": account.currency,
    })))
}

/// `GET /ads/insights/{id}`: results for an ad account (act_…), campaign, ad set or ad.
pub async fn get_meta_insights(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(q): Query<InsightsQuery>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, READ.0, READ.1).await?;
    let preset = date_preset(q.date_preset, "last_7d")?;
    if let Some(level) = q.level.as_deref() {
        if !["account", "campaign", "adset", "ad"].contains(&level) {
            return Err(AppError::bad_request(
                "level must be campaign, adset or ad.",
            ));
        }
    }
    let fb = load_facebook_account(&state, auth.organization_id, None).await?;
    let http = http()?;
    let accounts = fetch_ad_accounts(&http, &fb.ads_token).await?;
    let object = if id.trim().starts_with("act_") {
        own_ad_account(&accounts, &id, false)?.id.clone()
    } else {
        let object = object_id(&id)?;
        owner_of(&http, &fb.ads_token, &accounts, object).await?;
        object.to_string()
    };
    let mut params = vec![
        (
            "fields",
            "campaign_name,adset_name,ad_name,spend,impressions,reach,clicks,ctr,cpc,cpm,frequency,actions"
                .to_string(),
        ),
        ("date_preset", preset),
        ("limit", "100".into()),
    ];
    if let Some(level) = q.level {
        params.push(("level", level));
    }
    let body = graph_get(&http, &format!("{object}/insights"), &fb.ads_token, &params).await?;
    let optional = |r: &Value, key: &str| r.get(key).map(|_| number(r, key));
    let out: Vec<Value> = rows(&body)
        .iter()
        .map(|r| {
            let actions: serde_json::Map<String, Value> = r
                .get("actions")
                .and_then(Value::as_array)
                .map(|list| {
                    list.iter()
                        .map(|a| (text(a, "action_type"), json!(number(a, "value"))))
                        .collect()
                })
                .unwrap_or_default();
            json!({
                "campaign": r.get("campaign_name"),
                "adSet": r.get("adset_name"),
                "ad": r.get("ad_name"),
                "spend": number(r, "spend"),
                "impressions": number(r, "impressions") as i64,
                "reach": number(r, "reach") as i64,
                "clicks": number(r, "clicks") as i64,
                "ctr": optional(r, "ctr"),
                "cpc": optional(r, "cpc"),
                "cpm": optional(r, "cpm"),
                "frequency": optional(r, "frequency"),
                "actions": actions,
            })
        })
        .collect();
    Ok(ApiResponse::ok(Value::Array(out)))
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoostTargeting {
    #[serde(default)]
    pub countries: Option<Vec<String>>,
    #[serde(default)]
    pub age_min: Option<u32>,
    #[serde(default)]
    pub age_max: Option<u32>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoostDto {
    pub post_id: Uuid,
    pub ad_account_id: String,
    pub daily_budget: f64,
    pub days: u32,
    #[serde(default)]
    pub targeting: BoostTargeting,
}

/// `POST /ads/boost`: put budget behind a post already published to Facebook.
///
/// Meta has no single "boost" call; the button in the Facebook app builds a
/// campaign, ad set and ad. They are built paused and switched on last, so a
/// half-built promotion never spends, and deleted if any step fails.
pub async fn boost_post(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(input): Json<BoostDto>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, WRITE.0, WRITE.1).await?;
    if !(input.daily_budget.is_finite() && input.daily_budget >= 1.0) {
        return Err(AppError::bad_request(
            "A daily budget of at least 1 is required.",
        ));
    }
    if !(1..=365).contains(&input.days) {
        return Err(AppError::bad_request("days must be between 1 and 365."));
    }
    let countries: Vec<String> = input
        .targeting
        .countries
        .clone()
        .filter(|c| !c.is_empty())
        .unwrap_or_else(|| vec!["US".into()])
        .iter()
        .map(|c| c.trim().to_ascii_uppercase())
        .collect();
    if countries
        .iter()
        .any(|c| c.len() != 2 || !c.chars().all(|x| x.is_ascii_alphabetic()))
    {
        return Err(AppError::bad_request(
            "Countries are 2-letter codes, e.g. US, NP.",
        ));
    }

    let org = auth.organization_id;
    let actor = Actor::from_user(&auth);
    let target = boost_target(&state.db, org, input.post_id)
        .await?
        .ok_or_else(|| AppError::not_found("Post not found"))?;
    let story_id = target.platform_post_id.ok_or_else(|| {
        AppError::bad_request("That post has not been published to Facebook yet.")
    })?;

    let fb = load_facebook_account(&state, org, None).await?;
    let http = http()?;
    let accounts = fetch_ad_accounts(&http, &fb.ads_token).await?;
    let account = own_ad_account(&accounts, &input.ad_account_id, true)?;

    // A boost starts spending at once, so it is checked before anything is built.
    guard_spend(
        &state,
        org,
        &actor,
        SpendAction {
            platform: "meta",
            name: "boost",
            account_id: &account.id,
            currency: &account.currency,
            object_id: None,
            additional_daily: input.daily_budget,
            campaign_daily: input.daily_budget,
        },
    )
    .await?;

    let token = fb.ads_token.as_str();
    let label: String = target.title.unwrap_or_else(|| input.post_id.to_string());
    let budget_minor = (input.daily_budget * minor_factor(&account.currency)).round() as i64;
    let end_time = (Utc::now() + chrono::Duration::days(i64::from(input.days))).timestamp();
    let mut created: Vec<String> = Vec::new();

    let built: AppResult<(String, String, String)> = async {
        let campaign = created_id(
            &graph_post(
                &http,
                &format!("{}/campaigns", account.id),
                token,
                &[
                    (
                        "name".into(),
                        format!("Boost — {label}").chars().take(100).collect(),
                    ),
                    ("objective".into(), "OUTCOME_ENGAGEMENT".into()),
                    ("status".into(), "PAUSED".into()),
                    ("special_ad_categories".into(), "[]".into()),
                    ("is_adset_budget_sharing_enabled".into(), "false".into()),
                ],
            )
            .await?,
        )?;
        created.push(campaign.clone());
        let targeting = json!({
            "geo_locations": { "countries": countries },
            "age_min": input.targeting.age_min.unwrap_or(18),
            "age_max": input.targeting.age_max.unwrap_or(65),
        });
        let ad_set = created_id(
            &graph_post(
                &http,
                &format!("{}/adsets", account.id),
                token,
                &[
                    (
                        "name".into(),
                        format!("Boost set — {label}").chars().take(100).collect(),
                    ),
                    ("campaign_id".into(), campaign.clone()),
                    ("daily_budget".into(), budget_minor.to_string()),
                    ("billing_event".into(), "IMPRESSIONS".into()),
                    ("optimization_goal".into(), "POST_ENGAGEMENT".into()),
                    ("bid_strategy".into(), "LOWEST_COST_WITHOUT_CAP".into()),
                    ("end_time".into(), end_time.to_string()),
                    ("targeting".into(), targeting.to_string()),
                    ("status".into(), "PAUSED".into()),
                ],
            )
            .await?,
        )?;
        created.push(ad_set.clone());
        let ad = created_id(
            &graph_post(
                &http,
                &format!("{}/ads", account.id),
                token,
                &[
                    (
                        "name".into(),
                        format!("Boost ad — {label}").chars().take(100).collect(),
                    ),
                    ("adset_id".into(), ad_set.clone()),
                    (
                        "creative".into(),
                        json!({ "object_story_id": story_id }).to_string(),
                    ),
                    ("status".into(), "PAUSED".into()),
                ],
            )
            .await?,
        )?;
        created.push(ad.clone());
        // Everything built: start it, smallest part first. Until here nothing can spend.
        let on = [("status".to_string(), "ACTIVE".to_string())];
        for id in [&ad, &ad_set, &campaign] {
            graph_post(&http, id, token, &on).await?;
        }
        Ok((campaign, ad_set, ad))
    }
    .await;

    let (campaign_id, ad_set_id, ad_id) = match built {
        Ok(ids) => ids,
        Err(err) => {
            for id in created.into_iter().rev() {
                let _ = graph_post(&http, &id, token, &[("status".into(), "DELETED".into())]).await;
            }
            let message = err.to_string();
            let mut entry = LogEntry::platform("meta", "boost", "failed");
            entry.account = Some(&account.id);
            entry.amount = Some(input.daily_budget);
            entry.currency = Some(&account.currency);
            entry.message = Some(&message);
            log(&state, org, &actor, entry).await;
            return Err(err);
        }
    };

    // Recorded on the post, so the UI can show it is promoted without asking Meta.
    let boost = json!({
        "campaignId": campaign_id, "adSetId": ad_set_id, "adId": ad_id,
        "dailyBudget": input.daily_budget, "days": input.days,
        "startedAt": Utc::now().to_rfc3339(),
    });
    record_boost(&state.db, org, input.post_id, &boost).await?;

    let detail = json!({ "postId": input.post_id, "days": input.days });
    let mut entry = LogEntry::platform("meta", "boost", "ok");
    entry.account = Some(&account.id);
    entry.object = Some(&campaign_id);
    entry.amount = Some(input.daily_budget);
    entry.currency = Some(&account.currency);
    entry.detail = Some(&detail);
    log(&state, org, &actor, entry).await;
    state.emit_org_changed(org, &["ads", "posts"]);
    Ok(ApiResponse::created(json!({
        "campaignId": campaign_id, "adSetId": ad_set_id, "adId": ad_id,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn now() -> DateTime<Utc> {
        super::super::parse_meta_time("2027-01-10T00:00:00+0000").unwrap()
    }

    #[test]
    fn daily_of_uses_the_campaign_budget_else_its_ad_sets() {
        let b = |id: &str, daily: Option<f64>| ObjectBudget {
            id: id.into(),
            status: "PAUSED".into(),
            daily,
            lifetime: None,
            end_time: None,
        };
        let mut tree = CampaignTree {
            campaign: b("c", None),
            name: "x".into(),
            ad_sets: vec![b("s1", Some(10.0)), b("s2", Some(5.0))],
            ads: vec![],
        };
        assert_eq!(daily_of(&tree, now()), 15.0);
        tree.campaign.daily = Some(40.0);
        assert_eq!(daily_of(&tree, now()), 40.0);
    }

    #[test]
    fn rejects_ids_that_could_change_the_graph_request() {
        assert!(object_id("120210").is_ok());
        assert!(object_id("act_1/campaigns").is_err());
        assert!(object_id("1?fields=x").is_err());
    }
}
