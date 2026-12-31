use axum::{
    extract::{Path, Query, State},
    response::Redirect,
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};

use super::{
    service::{self, Actor, CallbackQuery, UpdateSettingsDto},
    AdCampaignInput, DateRange,
};
use crate::{auth::AuthUser, error::AppResult, response::ApiResponse, state::AppState};

// Permissions follow the existing ads routes: reading needs analytics:read,
// anything that connects or spends needs campaigns:write.
const READ: (&str, &str) = ("analytics", "read");
const WRITE: (&str, &str) = ("campaigns", "write");

async fn require(auth: &AuthUser, state: &AppState, perm: (&str, &str)) -> AppResult<()> {
    auth.require_permission(&state.db, perm.0, perm.1).await
}

#[derive(Debug, Default, Deserialize)]
pub struct RangeQuery {
    #[serde(default)]
    pub range: Option<DateRange>,
}

#[derive(Debug, Default, Deserialize)]
pub struct SearchQuery {
    #[serde(default)]
    pub q: String,
}

#[derive(Debug, Default, Deserialize)]
pub struct LimitQuery {
    pub limit: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BudgetDto {
    pub daily_budget: f64,
}

pub async fn list_platforms(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<Value>>> {
    require(&auth, &state, READ).await?;
    Ok(ApiResponse::ok(
        service::list_platforms(&state, auth.organization_id).await?,
    ))
}

pub async fn connect(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(platform): Path<String>,
) -> AppResult<ApiResponse<Value>> {
    require(&auth, &state, WRITE).await?;
    let url = service::connect_url(&state, &auth, &platform)?;
    Ok(ApiResponse::ok(json!({ "url": url })))
}

/// Where the platform sends the person back after they sign in. Not behind auth:
/// it is a browser redirect, and the signed state says which workspace and person
/// started it.
pub async fn callback(
    State(state): State<AppState>,
    Path(platform): Path<String>,
    Query(query): Query<CallbackQuery>,
) -> Redirect {
    Redirect::to(&service::handle_callback(&state, &platform, query).await)
}

pub async fn disconnect(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(platform): Path<String>,
) -> AppResult<ApiResponse<Value>> {
    require(&auth, &state, WRITE).await?;
    Ok(ApiResponse::ok(
        service::disconnect(&state, &auth, &platform).await?,
    ))
}

pub async fn accounts(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(platform): Path<String>,
) -> AppResult<ApiResponse<Value>> {
    require(&auth, &state, READ).await?;
    let rows = service::accounts(&state, auth.organization_id, &platform).await?;
    Ok(ApiResponse::ok(json!(rows)))
}

pub async fn campaigns(
    auth: AuthUser,
    State(state): State<AppState>,
    Path((platform, account_id)): Path<(String, String)>,
    Query(q): Query<RangeQuery>,
) -> AppResult<ApiResponse<Value>> {
    require(&auth, &state, READ).await?;
    let range = q.range.unwrap_or_default();
    Ok(ApiResponse::ok(
        service::campaigns(&state, auth.organization_id, &platform, &account_id, range).await?,
    ))
}

pub async fn locations(
    auth: AuthUser,
    State(state): State<AppState>,
    Path((platform, account_id)): Path<(String, String)>,
    Query(q): Query<SearchQuery>,
) -> AppResult<ApiResponse<Value>> {
    require(&auth, &state, READ).await?;
    Ok(ApiResponse::ok(
        service::locations(&state, auth.organization_id, &platform, &account_id, &q.q).await?,
    ))
}

pub async fn create_campaign(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(platform): Path<String>,
    Json(body): Json<AdCampaignInput>,
) -> AppResult<ApiResponse<Value>> {
    require(&auth, &state, WRITE).await?;
    let actor = Actor::from_user(&auth);
    Ok(ApiResponse::created(
        service::create_campaign(&state, auth.organization_id, &actor, &platform, body).await?,
    ))
}

pub async fn launch(
    auth: AuthUser,
    State(state): State<AppState>,
    Path((platform, account_id, campaign_id)): Path<(String, String, String)>,
) -> AppResult<ApiResponse<Value>> {
    require(&auth, &state, WRITE).await?;
    let actor = Actor::from_user(&auth);
    Ok(ApiResponse::ok(
        service::launch(
            &state,
            auth.organization_id,
            &actor,
            &platform,
            &account_id,
            &campaign_id,
        )
        .await?,
    ))
}

pub async fn pause(
    auth: AuthUser,
    State(state): State<AppState>,
    Path((platform, account_id, campaign_id)): Path<(String, String, String)>,
) -> AppResult<ApiResponse<Value>> {
    require(&auth, &state, WRITE).await?;
    let actor = Actor::from_user(&auth);
    Ok(ApiResponse::ok(
        service::pause(
            &state,
            auth.organization_id,
            &actor,
            &platform,
            &account_id,
            &campaign_id,
        )
        .await?,
    ))
}

pub async fn budget(
    auth: AuthUser,
    State(state): State<AppState>,
    Path((platform, account_id, campaign_id)): Path<(String, String, String)>,
    Json(body): Json<BudgetDto>,
) -> AppResult<ApiResponse<Value>> {
    require(&auth, &state, WRITE).await?;
    let actor = Actor::from_user(&auth);
    Ok(ApiResponse::ok(
        service::update_budget(
            &state,
            auth.organization_id,
            &actor,
            &platform,
            &account_id,
            &campaign_id,
            body.daily_budget,
        )
        .await?,
    ))
}

pub async fn get_settings(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Value>> {
    require(&auth, &state, READ).await?;
    Ok(ApiResponse::ok(
        service::get_settings(&state, auth.organization_id).await?,
    ))
}

pub async fn update_settings(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<UpdateSettingsDto>,
) -> AppResult<ApiResponse<Value>> {
    // Limits guard everyone's spending, so only admins may change them.
    require(&auth, &state, ("users", "manage")).await?;
    Ok(ApiResponse::ok(
        service::update_settings(&state, auth.organization_id, body).await?,
    ))
}

pub async fn list_actions(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(q): Query<LimitQuery>,
) -> AppResult<ApiResponse<Value>> {
    require(&auth, &state, READ).await?;
    Ok(ApiResponse::ok(
        service::list_actions(&state, auth.organization_id, q.limit).await?,
    ))
}
