use axum::{
    extract::{Path, Query, State},
    Json,
};
use serde_json::Value;
use uuid::Uuid;

use crate::{auth::AuthUser, error::AppResult, response::ApiResponse, state::AppState};

use super::{
    dto::{
        CheckPermissionDto, CreateRoleDto, DeleteRoleQuery, RoleDetailView, SetUserAccessDto,
        UpdateRoleDto,
    },
    model::{PermissionView, RoleView, SidebarItemView},
    service,
};

pub async fn get_my_permissions(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<PermissionView>>> {
    let perms = service::get_effective_permissions(
        &state.db,
        auth.id,
        auth.organization_id,
        &auth.role,
        auth.role_id,
    )
    .await?;
    Ok(ApiResponse::ok(perms))
}

pub async fn get_sidebar(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Value>> {
    let version = state
        .permissions_version(auth.id, auth.organization_id)
        .await;
    let items = service::get_sidebar_for_user(
        &state.db,
        auth.id,
        auth.organization_id,
        &auth.role,
        auth.role_id,
        &auth.organization_account_type,
    )
    .await?;
    Ok(ApiResponse::ok(serde_json::json!({
        "sidebarItems": items,
        "permissionsVersion": version,
    })))
}

pub async fn get_all_sidebar_items(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<SidebarItemView>>> {
    let items = service::get_sidebar_for_user(
        &state.db,
        auth.id,
        auth.organization_id,
        "super_admin",
        None,
        &auth.organization_account_type,
    )
    .await?;
    Ok(ApiResponse::ok(items))
}

pub async fn get_all_permissions(
    _auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<PermissionView>>> {
    let rows = service::get_all_permissions(&state.db).await?;
    Ok(ApiResponse::ok(rows))
}

pub async fn check_permission(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<CheckPermissionDto>,
) -> AppResult<ApiResponse<Value>> {
    let ok = service::check_permission(
        &state.db,
        auth.id,
        auth.organization_id,
        &auth.role,
        auth.role_id,
        &body.resource,
        &body.action,
    )
    .await?;
    Ok(ApiResponse::ok(serde_json::json!({ "hasPermission": ok })))
}

pub async fn get_enum_roles(auth: AuthUser) -> AppResult<ApiResponse<Vec<&'static str>>> {
    auth.require_roles(&["super_admin", "admin"])?;
    Ok(ApiResponse::ok(service::enum_roles()))
}

pub async fn list_roles(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<RoleView>>> {
    auth.require_roles(&["super_admin", "admin", "manager"])?;
    let rows = service::list_roles(&state.db, auth.organization_id).await?;
    Ok(ApiResponse::ok(rows))
}

pub async fn role_catalogue(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<PermissionView>>> {
    auth.require_roles(&["super_admin", "admin"])?;
    let rows = service::get_all_permissions(&state.db).await?;
    Ok(ApiResponse::ok(rows))
}

pub async fn get_role(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<RoleDetailView>> {
    auth.require_roles(&["super_admin", "admin"])?;
    let detail = service::get_role(&state.db, id, auth.organization_id).await?;
    Ok(ApiResponse::ok(detail))
}

pub async fn create_role(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<CreateRoleDto>,
) -> AppResult<ApiResponse<RoleView>> {
    auth.require_roles(&["super_admin", "admin"])?;
    let role = service::create_role(&state.db, auth.organization_id, body).await?;
    state.emit_org_changed(auth.organization_id, &["roles", "permissions"]);
    Ok(ApiResponse::created(role))
}

pub async fn update_role(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdateRoleDto>,
) -> AppResult<ApiResponse<RoleView>> {
    auth.require_roles(&["super_admin", "admin"])?;
    let role = service::update_role(&state.db, id, auth.organization_id, body).await?;
    state.emit_org_changed(auth.organization_id, &["roles", "permissions"]);
    Ok(ApiResponse::ok(role))
}

pub async fn delete_role(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Query(query): Query<DeleteRoleQuery>,
) -> AppResult<ApiResponse<Option<()>>> {
    auth.require_roles(&["super_admin", "admin"])?;
    service::delete_role(
        &state.db,
        id,
        auth.organization_id,
        query.replacement_role_id,
    )
    .await?;
    state.emit_org_changed(auth.organization_id, &["roles", "permissions"]);
    Ok(ApiResponse::message("Role deleted"))
}

pub async fn assign_role(
    auth: AuthUser,
    State(state): State<AppState>,
    Path((role_id, user_id)): Path<(Uuid, Uuid)>,
) -> AppResult<ApiResponse<Option<()>>> {
    auth.require_roles(&["super_admin", "admin"])?;
    service::assign_role(&state.db, role_id, user_id, auth.organization_id).await?;
    state.emit_org_changed(auth.organization_id, &["users", "permissions"]);
    Ok(ApiResponse::message("Role assigned"))
}

pub async fn get_user_access(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(user_id): Path<Uuid>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "users", "manage")
        .await?;
    let payload = service::get_user_access(&state.db, user_id, auth.organization_id).await?;
    Ok(ApiResponse::ok(payload))
}

pub async fn set_user_access(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(user_id): Path<Uuid>,
    Json(body): Json<SetUserAccessDto>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "users", "manage")
        .await?;
    let payload = service::set_user_access(
        &state.db,
        user_id,
        auth.organization_id,
        auth.id,
        &body.permission_ids,
    )
    .await?;
    state.emit_org_changed(auth.organization_id, &["permissions", "users"]);
    Ok(ApiResponse::ok(payload).with_message("Member permissions updated"))
}

pub async fn reset_user_access(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(user_id): Path<Uuid>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "users", "manage")
        .await?;
    let payload = service::reset_user_access(&state.db, user_id, auth.organization_id).await?;
    state.emit_org_changed(auth.organization_id, &["permissions", "users"]);
    Ok(ApiResponse::ok(payload).with_message("Member reset to role defaults"))
}
