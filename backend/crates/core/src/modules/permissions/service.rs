use std::collections::HashSet;

use serde_json::Value;
use sqlx::PgPool;
use uuid::Uuid;

use crate::{
    auth::has_permission,
    error::{AppError, AppResult},
};

use super::{
    dto::{CreateRoleDto, RoleDetailView, UpdateRoleDto},
    model::{PermissionView, RoleView, SidebarItemView},
    repo,
};

/// Effective permissions for a user in their active organization (role grants + user exceptions).
pub async fn get_effective_permissions(
    db: &PgPool,
    user_id: Uuid,
    org_id: Uuid,
    role: &str,
    role_id: Option<Uuid>,
) -> Result<Vec<PermissionView>, AppError> {
    if role == "super_admin" || role == "admin" {
        return repo::list_active_permissions(db).await;
    }

    let base_perms: Vec<PermissionView> = if let Some(rid) = role_id {
        let by_role_id = repo::list_permissions_by_role_id(db, rid).await?;
        if !by_role_id.is_empty() {
            by_role_id
        } else {
            repo::list_permissions_by_role_enum(db, role, org_id).await?
        }
    } else {
        repo::list_permissions_by_role_enum(db, role, org_id).await?
    };

    // Apply per-user exceptions (true adds, false removes)
    let overrides = repo::list_user_permission_overrides(db, user_id, org_id).await?;

    if overrides.is_empty() {
        return Ok(base_perms);
    }

    let mut allowed_ids: HashSet<Uuid> = base_perms.iter().map(|p| p.id).collect();
    for (perm_id, is_granted) in overrides {
        if is_granted {
            allowed_ids.insert(perm_id);
        } else {
            allowed_ids.remove(&perm_id);
        }
    }

    let ids: Vec<Uuid> = allowed_ids.into_iter().collect();
    if ids.is_empty() {
        return Ok(Vec::new());
    }

    repo::list_active_permissions_by_ids(db, &ids).await
}

pub async fn get_sidebar_for_user(
    db: &PgPool,
    user_id: Uuid,
    org_id: Uuid,
    role: &str,
    role_id: Option<Uuid>,
    account_type: &str,
) -> Result<Vec<SidebarItemView>, AppError> {
    let effective = get_effective_permissions(db, user_id, org_id, role, role_id).await?;
    let perm_keys: HashSet<String> = effective
        .iter()
        .map(|p| format!("{}:{}", p.resource, p.action))
        .collect();

    let rows = repo::list_visible_sidebar_items(db).await?;

    let mut out = Vec::new();
    for item in rows {
        let acct_allowed = match item.allowed_account_types.as_array() {
            Some(arr) if !arr.is_empty() => arr
                .iter()
                .any(|v| v.as_str().map(|s| s == account_type).unwrap_or(false)),
            _ => true,
        };
        if !acct_allowed {
            continue;
        }
        let role_allowed = match item.allowed_roles.as_array() {
            Some(arr) if !arr.is_empty() => arr
                .iter()
                .any(|v| v.as_str().map(|s| s == role).unwrap_or(false)),
            _ => true,
        };
        if !role_allowed && role != "super_admin" {
            continue;
        }
        let permitted = match &item.required_permission {
            None => true,
            Some(_) if role == "super_admin" || role == "admin" => true,
            Some(req) => perm_keys.contains(req),
        };
        if !permitted {
            continue;
        }

        out.push(SidebarItemView {
            id: item.id,
            label: item.label,
            path: item.path,
            icon_name: item.icon_name,
            sort_order: item.sort_order,
            is_divider: item.is_divider,
            section_label: item.section_label,
            required_permission: item.required_permission,
            permitted: true,
        });
    }

    Ok(out)
}

pub async fn get_all_permissions(db: &PgPool) -> AppResult<Vec<PermissionView>> {
    repo::list_active_permissions(db).await
}

pub async fn check_permission(
    db: &PgPool,
    user_id: Uuid,
    org_id: Uuid,
    role: &str,
    role_id: Option<Uuid>,
    resource: &str,
    action: &str,
) -> AppResult<bool> {
    has_permission(db, user_id, org_id, role, role_id, resource, action).await
}

pub fn enum_roles() -> Vec<&'static str> {
    vec![
        "super_admin",
        "admin",
        "manager",
        "content_creator",
        "viewer",
        "client",
    ]
}

pub async fn list_roles(db: &PgPool, org_id: Uuid) -> AppResult<Vec<RoleView>> {
    repo::list_roles_for_org(db, org_id).await
}

pub async fn get_role(db: &PgPool, id: Uuid, org_id: Uuid) -> AppResult<RoleDetailView> {
    let role = repo::find_role_for_org(db, id, org_id)
        .await?
        .ok_or_else(|| AppError::not_found("Role not found"))?;

    let permissions = repo::list_granted_permissions_for_role(db, role.id).await?;
    let permission_ids = permissions.iter().map(|p| p.id).collect();
    Ok(RoleDetailView {
        role,
        permission_ids,
        permissions,
    })
}

pub async fn create_role(db: &PgPool, org_id: Uuid, body: CreateRoleDto) -> AppResult<RoleView> {
    let name = body.name.trim();
    if name.is_empty() {
        return Err(AppError::bad_request("Role name is required"));
    }
    let slug = slugify(name);
    let base_role = body.base_role.unwrap_or_else(|| "viewer".into());

    let mut tx = db.begin().await?;
    let role =
        repo::insert_role_tx(&mut tx, org_id, name, &slug, &body.description, &base_role).await?;

    if let Some(perm_ids) = body.permission_ids {
        for pid in perm_ids {
            repo::insert_role_permission_tx(&mut tx, &base_role, role.id, pid, org_id).await?;
        }
    }

    tx.commit().await?;
    Ok(role)
}

pub async fn update_role(
    db: &PgPool,
    id: Uuid,
    org_id: Uuid,
    body: UpdateRoleDto,
) -> AppResult<RoleView> {
    let mut tx = db.begin().await?;

    let role = repo::update_role_tx(
        &mut tx,
        id,
        org_id,
        body.name,
        body.description,
        body.base_role,
        body.is_default,
    )
    .await?
    .ok_or_else(|| AppError::not_found("Role not found"))?;

    if let Some(perm_ids) = body.permission_ids {
        repo::delete_role_permissions_tx(&mut tx, role.id).await?;
        for pid in perm_ids {
            repo::insert_role_permission_tx(&mut tx, &role.base_role, role.id, pid, org_id).await?;
        }
    }

    repo::bump_org_permissions_version_tx(&mut tx, org_id).await?;
    tx.commit().await?;
    Ok(role)
}

pub async fn delete_role(
    db: &PgPool,
    id: Uuid,
    org_id: Uuid,
    replacement_role_id: Option<Uuid>,
) -> AppResult<()> {
    let mut tx = db.begin().await?;

    if let Some(replacement) = replacement_role_id {
        repo::reassign_members_role_tx(&mut tx, org_id, id, replacement).await?;
    }

    let affected = repo::delete_non_system_role_tx(&mut tx, id, org_id).await?;
    if affected == 0 {
        return Err(AppError::bad_request(
            "Role not found or cannot delete a system role",
        ));
    }

    tx.commit().await?;
    Ok(())
}

pub async fn assign_role(db: &PgPool, role_id: Uuid, user_id: Uuid, org_id: Uuid) -> AppResult<()> {
    let base_role = repo::find_role_base_role(db, role_id, org_id)
        .await?
        .ok_or_else(|| AppError::not_found("Role not found"))?;

    let affected = repo::assign_member_role(db, &base_role, role_id, user_id, org_id).await?;
    if affected == 0 {
        return Err(AppError::not_found("Member not found in this organization"));
    }

    repo::bump_user_permissions_version(db, user_id).await?;
    Ok(())
}

pub async fn get_user_access(db: &PgPool, user_id: Uuid, org_id: Uuid) -> AppResult<Value> {
    let (role, role_id) = repo::find_member_role(db, user_id, org_id)
        .await?
        .ok_or_else(|| AppError::not_found("Member not found in this organization"))?;

    let effective = get_effective_permissions(db, user_id, org_id, &role, role_id).await?;
    Ok(serde_json::json!({
        "userId": user_id,
        "role": role,
        "roleId": role_id,
        "permissions": effective,
    }))
}

pub async fn set_user_access(
    db: &PgPool,
    user_id: Uuid,
    org_id: Uuid,
    granted_by: Uuid,
    permission_ids: &[Uuid],
) -> AppResult<Value> {
    let mut tx = db.begin().await?;

    repo::delete_user_permissions_tx(&mut tx, user_id, org_id).await?;

    for pid in permission_ids {
        repo::upsert_user_permission_grant_tx(&mut tx, user_id, org_id, *pid, granted_by).await?;
    }

    repo::bump_user_permissions_version_tx(&mut tx, user_id).await?;
    tx.commit().await?;

    Ok(serde_json::json!({
        "granted": permission_ids.len(),
        "revoked": 0,
    }))
}

pub async fn reset_user_access(db: &PgPool, user_id: Uuid, org_id: Uuid) -> AppResult<Value> {
    let removed = repo::delete_user_permissions(db, user_id, org_id).await?;
    repo::bump_user_permissions_version(db, user_id).await?;
    Ok(serde_json::json!({
        "removed": removed,
    }))
}

pub fn slugify(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut prev_dash = false;
    for ch in input.trim().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    out.trim_end_matches('-').to_string()
}
