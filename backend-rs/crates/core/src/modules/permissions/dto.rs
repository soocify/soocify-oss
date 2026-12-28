use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::model::{PermissionView, RoleView};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoleDetailView {
    #[serde(flatten)]
    pub role: RoleView,
    pub permission_ids: Vec<Uuid>,
    pub permissions: Vec<PermissionView>,
}

#[derive(Debug, Deserialize)]
pub struct CheckPermissionDto {
    pub resource: String,
    pub action: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateRoleDto {
    pub name: String,
    pub description: Option<String>,
    pub base_role: Option<String>,
    pub permission_ids: Option<Vec<Uuid>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateRoleDto {
    pub name: Option<String>,
    pub description: Option<String>,
    pub base_role: Option<String>,
    pub permission_ids: Option<Vec<Uuid>>,
    pub is_default: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteRoleQuery {
    pub replacement_role_id: Option<Uuid>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetUserAccessDto {
    pub permission_ids: Vec<Uuid>,
}
