use serde::Serialize;
use serde_json::Value;
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PermissionView {
    pub id: Uuid,
    pub resource: String,
    pub action: String,
    pub name: String,
    pub description: Option<String>,
    pub category: Option<String>,
    pub is_active: bool,
    pub applies_to_account_types: Value,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct SidebarItemView {
    pub id: Uuid,
    pub label: String,
    pub path: Option<String>,
    pub icon_name: Option<String>,
    pub sort_order: i32,
    pub is_divider: bool,
    pub section_label: Option<String>,
    pub required_permission: Option<String>,
    #[sqlx(skip)]
    pub permitted: bool,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct RoleView {
    pub id: Uuid,
    pub organization_id: Option<Uuid>,
    pub name: String,
    pub slug: String,
    pub description: Option<String>,
    pub base_role: String,
    pub is_system: bool,
    pub is_default: bool,
    pub sort_order: i32,
}

#[derive(Debug, sqlx::FromRow)]
pub struct RawSidebarRow {
    pub id: Uuid,
    pub label: String,
    pub path: Option<String>,
    pub icon_name: Option<String>,
    pub sort_order: i32,
    pub is_divider: bool,
    pub section_label: Option<String>,
    pub allowed_account_types: Value,
    pub allowed_roles: Value,
    pub required_permission: Option<String>,
}
