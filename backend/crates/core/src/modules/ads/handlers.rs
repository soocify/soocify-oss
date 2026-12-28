use axum::{
    extract::{Path, Query, State},
    Json,
};
use serde_json::Value;
use uuid::Uuid;

use crate::{auth::AuthUser, error::AppResult, response::ApiResponse, state::AppState};

use super::{
    dto::{
        AdAccountView, AdCampaignView, CreateAdAccountDto, CreateAdCampaignDto,
        ListAdAccountsQuery, ListAdCampaignsQuery, UpdateAdCampaignDto,
    },
    service,
};

pub async fn list_platforms(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<Value>>> {
    auth.require_permission(&state.db, "analytics", "read")
        .await?;
    let items = service::list_platforms(&state.db, auth.organization_id).await?;
    Ok(ApiResponse::ok(items))
}

pub async fn overview(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "analytics", "read")
        .await?;
    let data = service::overview(&state.db, auth.organization_id).await?;
    Ok(ApiResponse::ok(data))
}

pub async fn list_accounts(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<ListAdAccountsQuery>,
) -> AppResult<ApiResponse<Vec<AdAccountView>>> {
    auth.require_permission(&state.db, "analytics", "read")
        .await?;
    let rows = service::list_accounts(&state.db, auth.organization_id, query).await?;
    Ok(ApiResponse::ok(rows))
}

pub async fn create_account(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<CreateAdAccountDto>,
) -> AppResult<ApiResponse<AdAccountView>> {
    auth.require_permission(&state.db, "campaigns", "write")
        .await?;
    let row = service::create_account(&state.db, auth.organization_id, body).await?;
    state.emit_org_changed(auth.organization_id, &["ads"]);
    Ok(ApiResponse::created(row))
}

pub async fn delete_account(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Option<()>>> {
    auth.require_permission(&state.db, "campaigns", "delete")
        .await?;
    service::delete_account(&state.db, auth.organization_id, id).await?;
    state.emit_org_changed(auth.organization_id, &["ads"]);
    Ok(ApiResponse::message("Ad account disconnected"))
}

pub async fn list_campaigns(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<ListAdCampaignsQuery>,
) -> AppResult<ApiResponse<Vec<AdCampaignView>>> {
    auth.require_permission(&state.db, "analytics", "read")
        .await?;
    let rows = service::list_campaigns(&state.db, auth.organization_id, query).await?;
    Ok(ApiResponse::ok(rows))
}

pub async fn create_campaign(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<CreateAdCampaignDto>,
) -> AppResult<ApiResponse<AdCampaignView>> {
    auth.require_permission(&state.db, "campaigns", "write")
        .await?;
    let row = service::create_campaign(&state.db, auth.organization_id, body).await?;
    state.emit_org_changed(auth.organization_id, &["ads"]);
    Ok(ApiResponse::created(row))
}

pub async fn update_campaign(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdateAdCampaignDto>,
) -> AppResult<ApiResponse<AdCampaignView>> {
    auth.require_permission(&state.db, "campaigns", "update")
        .await?;
    let row = service::update_campaign(&state.db, auth.organization_id, id, body).await?;
    state.emit_org_changed(auth.organization_id, &["ads"]);
    Ok(ApiResponse::ok(row))
}

pub async fn delete_campaign(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Option<()>>> {
    auth.require_permission(&state.db, "campaigns", "delete")
        .await?;
    service::delete_campaign(&state.db, auth.organization_id, id).await?;
    state.emit_org_changed(auth.organization_id, &["ads"]);
    Ok(ApiResponse::message("Ad campaign deleted"))
}
