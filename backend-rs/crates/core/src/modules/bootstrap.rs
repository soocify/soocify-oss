use axum::{extract::State, routing::get, Router};
use chrono::Utc;
use serde_json::Value;

use crate::{
    auth::AuthUser,
    error::AppResult,
    modules::{organizations, permissions},
    response::ApiResponse,
    state::AppState,
};

pub fn router() -> Router<AppState> {
    Router::new().route("/me/bootstrap", get(bootstrap))
}

#[utoipa::path(
    get,
    path = "/api/v1/me/bootstrap",
    tag = "bootstrap",
    responses((status = 200, description = "User, organization, memberships, permissions and sidebar"))
)]
pub async fn bootstrap(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Value>> {
    let (org_res, perms_res, sidebar_res, memberships_res) = tokio::join!(
        organizations::fetch_org(&state.db, auth.organization_id),
        permissions::get_effective_permissions(
            &state.db,
            auth.id,
            auth.organization_id,
            &auth.role,
            auth.role_id,
        ),
        permissions::get_sidebar_for_user(
            &state.db,
            auth.id,
            auth.organization_id,
            &auth.role,
            auth.role_id,
            &auth.organization_account_type,
        ),
        organizations::list_memberships_for_user(&state.db, auth.id, auth.organization_id),
    );

    let organization = org_res.ok().map(|o| {
        serde_json::json!({
            "id": o.id,
            "name": o.name,
            "slug": o.slug,
            "accountType": o.account_type,
            "logoUrl": o.logo_url,
        })
    });

    let permissions: Vec<String> = perms_res
        .unwrap_or_default()
        .into_iter()
        .map(|p| format!("{}:{}", p.resource, p.action))
        .collect();

    let sidebar = sidebar_res.unwrap_or_default();
    let memberships = memberships_res.unwrap_or_default();

    Ok(ApiResponse::ok(serde_json::json!({
        "user": {
            "id": auth.id,
            "email": auth.email,
            "firstName": auth.first_name,
            "lastName": auth.last_name,
            "role": auth.role,
            "avatarUrl": auth.avatar_url,
            "isVerified": auth.is_verified,
            "isActive": auth.is_active,
            "twoFactorEnabled": auth.two_factor_enabled,
            "mustChangePassword": auth.must_change_password,
        },
        "organization": organization,
        "memberships": memberships,
        "permissions": permissions,
        "sidebar": sidebar,
        "serverTime": Utc::now().to_rfc3339(),
    })))
}
