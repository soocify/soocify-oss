use axum::{
    extract::{Path, Query, State},
    Json,
};
use serde_json::Value;
use uuid::Uuid;

use crate::{auth::AuthUser, error::AppResult, response::ApiResponse, state::AppState};

use super::{
    dto::{
        AiContentProfileView, AiGenerateResponse, AiGenerationView, AiTemplateView,
        CreateAiTemplateDto, GenerateContentDto, ListGenerationsQuery, ProfileQuery,
        UpdateAiProfileDto, UpdateAiTemplateDto, UsageQuery,
    },
    providers::{self, AiProvidersView, UpdateAiProvidersDto},
    service,
};

async fn require_provider_access(auth: &AuthUser, db: &sqlx::PgPool, write: bool) -> AppResult<()> {
    let dev_action = if write { "manage" } else { "read" };
    if auth
        .require_permission(db, "developer", dev_action)
        .await
        .is_ok()
    {
        return Ok(());
    }
    let settings_action = if write { "update" } else { "read" };
    auth.require_permission(db, "settings", settings_action)
        .await
}

pub async fn status(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Value>> {
    Ok(ApiResponse::ok(
        service::status(&state.db, auth.organization_id).await,
    ))
}

pub async fn get_providers(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<AiProvidersView>> {
    require_provider_access(&auth, &state.db, false).await?;
    let view = providers::get_providers(&state.db, auth.organization_id).await?;
    Ok(ApiResponse::ok(view))
}

pub async fn update_providers(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<UpdateAiProvidersDto>,
) -> AppResult<ApiResponse<AiProvidersView>> {
    require_provider_access(&auth, &state.db, true).await?;
    let view = providers::update_providers(&state.db, auth.organization_id, body).await?;
    state.emit_org_changed(auth.organization_id, &["ai", "settings"]);
    Ok(ApiResponse::ok(view))
}

pub async fn get_profile(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<ProfileQuery>,
) -> AppResult<ApiResponse<AiContentProfileView>> {
    let profile = service::get_profile(&state.db, auth.organization_id, query).await?;
    Ok(ApiResponse::ok(profile))
}

pub async fn update_profile(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<ProfileQuery>,
    Json(body): Json<UpdateAiProfileDto>,
) -> AppResult<ApiResponse<AiContentProfileView>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    let row = service::update_profile(&state.db, auth.organization_id, query, body).await?;
    state.emit_org_changed(auth.organization_id, &["ai"]);
    Ok(ApiResponse::ok(row))
}

pub async fn list_templates(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<AiTemplateView>>> {
    let rows = service::list_templates(&state.db, auth.organization_id).await?;
    Ok(ApiResponse::ok(rows))
}

pub async fn create_template(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<CreateAiTemplateDto>,
) -> AppResult<ApiResponse<AiTemplateView>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    let row = service::create_template(&state.db, auth.organization_id, auth.id, body).await?;
    state.emit_org_changed(auth.organization_id, &["ai"]);
    Ok(ApiResponse::created(row))
}

pub async fn update_template(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdateAiTemplateDto>,
) -> AppResult<ApiResponse<AiTemplateView>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    let row = service::update_template(&state.db, auth.organization_id, id, body).await?;
    state.emit_org_changed(auth.organization_id, &["ai"]);
    Ok(ApiResponse::ok(row))
}

pub async fn delete_template(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Option<()>>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    service::delete_template(&state.db, auth.organization_id, id).await?;
    state.emit_org_changed(auth.organization_id, &["ai"]);
    Ok(ApiResponse::message("AI template deleted"))
}

pub async fn generate(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<GenerateContentDto>,
) -> AppResult<ApiResponse<AiGenerateResponse>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    let res = service::generate(&state.db, auth.organization_id, auth.id, body).await?;
    state.emit_org_changed(auth.organization_id, &["ai"]);
    Ok(ApiResponse::created(res))
}

pub async fn list_generations(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<ListGenerationsQuery>,
) -> AppResult<ApiResponse<Vec<AiGenerationView>>> {
    let rows = service::list_generations(&state.db, auth.organization_id, query).await?;
    Ok(ApiResponse::ok(rows))
}

pub async fn get_generation(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<AiGenerationView>> {
    let row = service::get_generation(&state.db, auth.organization_id, id).await?;
    Ok(ApiResponse::ok(row))
}

pub async fn usage(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<UsageQuery>,
) -> AppResult<ApiResponse<Value>> {
    let data = service::usage(&state.db, auth.organization_id, query).await?;
    Ok(ApiResponse::ok(data))
}

pub async fn credits(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Value>> {
    let data = service::credits(&state.db, auth.organization_id).await?;
    Ok(ApiResponse::ok(data))
}
