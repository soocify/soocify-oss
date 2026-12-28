use sqlx::{PgPool, Postgres, Transaction};
use uuid::Uuid;

use crate::error::AppError;

use super::model::{PermissionView, RawSidebarRow, RoleView};

pub async fn list_active_permissions(db: &PgPool) -> Result<Vec<PermissionView>, AppError> {
    let rows: Vec<PermissionView> = sqlx::query_as(
        r#"
        SELECT id, resource, action, name, description, category, is_active, applies_to_account_types
          FROM permissions
         WHERE is_active = true
         ORDER BY category ASC NULLS LAST, resource ASC, action ASC
        "#,
    )
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn list_permissions_by_role_id(
    db: &PgPool,
    role_id: Uuid,
) -> Result<Vec<PermissionView>, AppError> {
    let rows: Vec<PermissionView> = sqlx::query_as(
        r#"
        SELECT DISTINCT p.id, p.resource, p.action, p.name, p.description, p.category, p.is_active, p.applies_to_account_types
          FROM role_permissions rp
          JOIN permissions p ON p.id = rp.permission_id
         WHERE rp.role_id = $1
           AND rp.is_granted = true
           AND p.is_active = true
        "#,
    )
    .bind(role_id)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn list_permissions_by_role_enum(
    db: &PgPool,
    role: &str,
    org_id: Uuid,
) -> Result<Vec<PermissionView>, AppError> {
    let rows: Vec<PermissionView> = sqlx::query_as(
        r#"
        SELECT DISTINCT p.id, p.resource, p.action, p.name, p.description, p.category, p.is_active, p.applies_to_account_types
          FROM role_permissions rp
          JOIN permissions p ON p.id = rp.permission_id
         WHERE rp.role::text = $1
           AND (rp.organization_id = $2 OR rp.organization_id IS NULL)
           AND rp.is_granted = true
           AND p.is_active = true
         ORDER BY p.category ASC NULLS LAST, p.resource ASC, p.action ASC
        "#,
    )
    .bind(role)
    .bind(org_id)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn list_user_permission_overrides(
    db: &PgPool,
    user_id: Uuid,
    org_id: Uuid,
) -> Result<Vec<(Uuid, bool)>, AppError> {
    let overrides: Vec<(Uuid, bool)> = sqlx::query_as(
        "SELECT permission_id, is_granted FROM user_permissions WHERE user_id = $1 AND organization_id = $2",
    )
    .bind(user_id)
    .bind(org_id)
    .fetch_all(db)
    .await?;
    Ok(overrides)
}

pub async fn list_active_permissions_by_ids(
    db: &PgPool,
    ids: &[Uuid],
) -> Result<Vec<PermissionView>, AppError> {
    let resolved: Vec<PermissionView> = sqlx::query_as(
        r#"
        SELECT id, resource, action, name, description, category, is_active, applies_to_account_types
          FROM permissions
         WHERE id = ANY($1) AND is_active = true
         ORDER BY category ASC NULLS LAST, resource ASC, action ASC
        "#,
    )
    .bind(ids)
    .fetch_all(db)
    .await?;
    Ok(resolved)
}

pub async fn list_visible_sidebar_items(db: &PgPool) -> Result<Vec<RawSidebarRow>, AppError> {
    let rows: Vec<RawSidebarRow> = sqlx::query_as(
        r#"
        SELECT id, label, path, icon_name, sort_order, is_divider, section_label,
               allowed_account_types, allowed_roles, required_permission
          FROM sidebar_items
         WHERE is_visible = true
         ORDER BY sort_order ASC, label ASC
        "#,
    )
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn list_roles_for_org(db: &PgPool, org_id: Uuid) -> Result<Vec<RoleView>, AppError> {
    let rows: Vec<RoleView> = sqlx::query_as(
        r#"
        SELECT id, organization_id, name, slug, description, base_role::text AS base_role,
               is_system, is_default, sort_order
          FROM roles
         WHERE organization_id = $1 OR organization_id IS NULL
         ORDER BY organization_id NULLS LAST, sort_order ASC, name ASC
        "#,
    )
    .bind(org_id)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn find_role_for_org(
    db: &PgPool,
    id: Uuid,
    org_id: Uuid,
) -> Result<Option<RoleView>, AppError> {
    let role: Option<RoleView> = sqlx::query_as(
        r#"
        SELECT id, organization_id, name, slug, description, base_role::text AS base_role,
               is_system, is_default, sort_order
          FROM roles
         WHERE id = $1 AND (organization_id = $2 OR organization_id IS NULL)
         LIMIT 1
        "#,
    )
    .bind(id)
    .bind(org_id)
    .fetch_optional(db)
    .await?;
    Ok(role)
}

pub async fn list_granted_permissions_for_role(
    db: &PgPool,
    role_id: Uuid,
) -> Result<Vec<PermissionView>, AppError> {
    let permissions: Vec<PermissionView> = sqlx::query_as(
        r#"
        SELECT p.id, p.resource, p.action, p.name, p.description, p.category, p.is_active, p.applies_to_account_types
          FROM role_permissions rp
          JOIN permissions p ON p.id = rp.permission_id
         WHERE rp.role_id = $1 AND rp.is_granted = true AND p.is_active = true
        "#,
    )
    .bind(role_id)
    .fetch_all(db)
    .await?;
    Ok(permissions)
}

pub async fn insert_role_tx(
    tx: &mut Transaction<'_, Postgres>,
    org_id: Uuid,
    name: &str,
    slug: &str,
    description: &Option<String>,
    base_role: &str,
) -> Result<RoleView, AppError> {
    let role: RoleView = sqlx::query_as(
        r#"
        INSERT INTO roles (organization_id, name, slug, description, base_role, is_system, is_default)
        VALUES ($1, $2, $3, $4, $5::users_role_enum, false, false)
        RETURNING id, organization_id, name, slug, description, base_role::text AS base_role,
                  is_system, is_default, sort_order
        "#,
    )
    .bind(org_id)
    .bind(name)
    .bind(slug)
    .bind(description)
    .bind(base_role)
    .fetch_one(&mut **tx)
    .await?;
    Ok(role)
}

pub async fn insert_role_permission_tx(
    tx: &mut Transaction<'_, Postgres>,
    base_role: &str,
    role_id: Uuid,
    permission_id: Uuid,
    org_id: Uuid,
) -> Result<(), AppError> {
    sqlx::query(
        r#"
        INSERT INTO role_permissions (role, role_id, permission_id, organization_id, is_granted)
        VALUES ($1::users_role_enum, $2, $3, $4, true)
        "#,
    )
    .bind(base_role)
    .bind(role_id)
    .bind(permission_id)
    .bind(org_id)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn update_role_tx(
    tx: &mut Transaction<'_, Postgres>,
    id: Uuid,
    org_id: Uuid,
    name: Option<String>,
    description: Option<String>,
    base_role: Option<String>,
    is_default: Option<bool>,
) -> Result<Option<RoleView>, AppError> {
    let role: Option<RoleView> = sqlx::query_as(
        r#"
        UPDATE roles
           SET name = COALESCE($3, name),
               description = COALESCE($4, description),
               base_role = COALESCE($5::users_role_enum, base_role),
               is_default = COALESCE($6, is_default),
               updated_at = NOW()
         WHERE id = $1 AND organization_id = $2
        RETURNING id, organization_id, name, slug, description, base_role::text AS base_role,
                  is_system, is_default, sort_order
        "#,
    )
    .bind(id)
    .bind(org_id)
    .bind(name)
    .bind(description)
    .bind(base_role)
    .bind(is_default)
    .fetch_optional(&mut **tx)
    .await?;
    Ok(role)
}

pub async fn delete_role_permissions_tx(
    tx: &mut Transaction<'_, Postgres>,
    role_id: Uuid,
) -> Result<(), AppError> {
    sqlx::query("DELETE FROM role_permissions WHERE role_id = $1")
        .bind(role_id)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

pub async fn bump_org_permissions_version_tx(
    tx: &mut Transaction<'_, Postgres>,
    org_id: Uuid,
) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE organizations SET permissions_version = permissions_version + 1 WHERE id = $1",
    )
    .bind(org_id)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn reassign_members_role_tx(
    tx: &mut Transaction<'_, Postgres>,
    org_id: Uuid,
    old_role_id: Uuid,
    replacement_role_id: Uuid,
) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE organization_members SET role_id = $1 WHERE organization_id = $2 AND role_id = $3",
    )
    .bind(replacement_role_id)
    .bind(org_id)
    .bind(old_role_id)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn delete_non_system_role_tx(
    tx: &mut Transaction<'_, Postgres>,
    id: Uuid,
    org_id: Uuid,
) -> Result<u64, AppError> {
    let res = sqlx::query(
        "DELETE FROM roles WHERE id = $1 AND organization_id = $2 AND is_system = false",
    )
    .bind(id)
    .bind(org_id)
    .execute(&mut **tx)
    .await?;
    Ok(res.rows_affected())
}

pub async fn find_role_base_role(
    db: &PgPool,
    role_id: Uuid,
    org_id: Uuid,
) -> Result<Option<String>, AppError> {
    let role: Option<(String,)> = sqlx::query_as(
        "SELECT base_role::text FROM roles WHERE id = $1 AND (organization_id = $2 OR organization_id IS NULL) LIMIT 1",
    )
    .bind(role_id)
    .bind(org_id)
    .fetch_optional(db)
    .await?;
    Ok(role.map(|(r,)| r))
}

pub async fn assign_member_role(
    db: &PgPool,
    base_role: &str,
    role_id: Uuid,
    user_id: Uuid,
    org_id: Uuid,
) -> Result<u64, AppError> {
    let res = sqlx::query(
        r#"
        UPDATE organization_members
           SET role = $1::users_role_enum, role_id = $2, updated_at = NOW()
         WHERE user_id = $3 AND organization_id = $4
        "#,
    )
    .bind(base_role)
    .bind(role_id)
    .bind(user_id)
    .bind(org_id)
    .execute(db)
    .await?;
    Ok(res.rows_affected())
}

pub async fn bump_user_permissions_version(db: &PgPool, user_id: Uuid) -> Result<(), AppError> {
    sqlx::query("UPDATE users SET permissions_version = permissions_version + 1 WHERE id = $1")
        .bind(user_id)
        .execute(db)
        .await?;
    Ok(())
}

pub async fn bump_user_permissions_version_tx(
    tx: &mut Transaction<'_, Postgres>,
    user_id: Uuid,
) -> Result<(), AppError> {
    sqlx::query("UPDATE users SET permissions_version = permissions_version + 1 WHERE id = $1")
        .bind(user_id)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

pub async fn find_member_role(
    db: &PgPool,
    user_id: Uuid,
    org_id: Uuid,
) -> Result<Option<(String, Option<Uuid>)>, AppError> {
    let member: Option<(String, Option<Uuid>)> = sqlx::query_as(
        "SELECT role::text, role_id FROM organization_members WHERE user_id = $1 AND organization_id = $2 LIMIT 1",
    )
    .bind(user_id)
    .bind(org_id)
    .fetch_optional(db)
    .await?;
    Ok(member)
}

pub async fn delete_user_permissions_tx(
    tx: &mut Transaction<'_, Postgres>,
    user_id: Uuid,
    org_id: Uuid,
) -> Result<(), AppError> {
    sqlx::query("DELETE FROM user_permissions WHERE user_id = $1 AND organization_id = $2")
        .bind(user_id)
        .bind(org_id)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

pub async fn upsert_user_permission_grant_tx(
    tx: &mut Transaction<'_, Postgres>,
    user_id: Uuid,
    org_id: Uuid,
    permission_id: Uuid,
    granted_by: Uuid,
) -> Result<(), AppError> {
    sqlx::query(
        r#"
        INSERT INTO user_permissions (user_id, organization_id, permission_id, is_granted, granted_by_user_id)
        VALUES ($1, $2, $3, true, $4)
        ON CONFLICT (user_id, organization_id, permission_id) DO UPDATE SET is_granted = true
        "#,
    )
    .bind(user_id)
    .bind(org_id)
    .bind(permission_id)
    .bind(granted_by)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn delete_user_permissions(
    db: &PgPool,
    user_id: Uuid,
    org_id: Uuid,
) -> Result<u64, AppError> {
    let res =
        sqlx::query("DELETE FROM user_permissions WHERE user_id = $1 AND organization_id = $2")
            .bind(user_id)
            .bind(org_id)
            .execute(db)
            .await?;
    Ok(res.rows_affected())
}
