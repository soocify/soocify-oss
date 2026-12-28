use chrono::{DateTime, Utc};
use sqlx::PgPool;
use uuid::Uuid;

use crate::error::AppError;

use super::model::{
    InvitationTokenRow, OrgLookupRow, PendingOrgInvitationRow, PendingUserInvitationRow,
    RoleLookupRow, SavedInvitationRow, UserLookupRow,
};

pub async fn find_organization(
    db: &PgPool,
    org_id: Uuid,
) -> Result<Option<OrgLookupRow>, AppError> {
    let row = sqlx::query_as(
        r#"
        SELECT id, name, account_type
          FROM organizations
         WHERE id = $1
         LIMIT 1
        "#,
    )
    .bind(org_id)
    .fetch_optional(db)
    .await?;
    Ok(row)
}

pub async fn find_user_by_email(
    db: &PgPool,
    email: &str,
    include_deleted: bool,
) -> Result<Option<UserLookupRow>, AppError> {
    let row = if include_deleted {
        sqlx::query_as(
            r#"
            SELECT id, email, organization_id, is_deleted
              FROM users
             WHERE LOWER(email) = LOWER($1)
             LIMIT 1
            "#,
        )
        .bind(email)
        .fetch_optional(db)
        .await?
    } else {
        sqlx::query_as(
            r#"
            SELECT id, email, organization_id, is_deleted
              FROM users
             WHERE LOWER(email) = LOWER($1)
               AND is_deleted = false
             LIMIT 1
            "#,
        )
        .bind(email)
        .fetch_optional(db)
        .await?
    };
    Ok(row)
}

pub async fn find_user_by_id(
    db: &PgPool,
    user_id: Uuid,
) -> Result<Option<UserLookupRow>, AppError> {
    let row = sqlx::query_as(
        r#"
        SELECT id, email, organization_id, is_deleted
          FROM users
         WHERE id = $1
         LIMIT 1
        "#,
    )
    .bind(user_id)
    .fetch_optional(db)
    .await?;
    Ok(row)
}

pub async fn find_role_in_org(
    db: &PgPool,
    role_id: Uuid,
    org_id: Uuid,
) -> Result<Option<RoleLookupRow>, AppError> {
    let row = sqlx::query_as(
        r#"
        SELECT id, base_role::text AS base_role
          FROM roles
         WHERE id = $1 AND organization_id = $2
         LIMIT 1
        "#,
    )
    .bind(role_id)
    .bind(org_id)
    .fetch_optional(db)
    .await?;
    Ok(row)
}

pub async fn find_role_id_for_enum(
    db: &PgPool,
    org_id: Uuid,
    role: &str,
) -> Result<Option<Uuid>, AppError> {
    let id: Option<Uuid> = sqlx::query_scalar(
        r#"
        SELECT id
          FROM roles
         WHERE organization_id = $1
           AND base_role = $2::users_role_enum
         ORDER BY is_system DESC, created_at ASC
         LIMIT 1
        "#,
    )
    .bind(org_id)
    .bind(role)
    .fetch_optional(db)
    .await?;
    Ok(id)
}

pub async fn find_membership_status(
    db: &PgPool,
    user_id: Uuid,
    org_id: Uuid,
) -> Result<Option<(Uuid, String)>, AppError> {
    let row = sqlx::query_as(
        r#"
        SELECT id, status
          FROM organization_members
         WHERE user_id = $1 AND organization_id = $2
         LIMIT 1
        "#,
    )
    .bind(user_id)
    .bind(org_id)
    .fetch_optional(db)
    .await?;
    Ok(row)
}

#[allow(clippy::too_many_arguments)]
pub async fn upsert_member_invitation(
    db: &PgPool,
    user_id: Uuid,
    org_id: Uuid,
    role: &str,
    role_id: Option<Uuid>,
    invited_by_user_id: Uuid,
    token: &str,
    expires_at: DateTime<Utc>,
) -> Result<SavedInvitationRow, AppError> {
    let row = sqlx::query_as(
        r#"
        INSERT INTO organization_members (
            user_id, organization_id, role, role_id, is_active, status,
            invited_by_user_id, invitation_token, invited_at, invitation_expires_at, responded_at
        )
        VALUES ($1, $2, $3::users_role_enum, $4, false, 'pending', $5, $6, NOW(), $7, NULL)
        ON CONFLICT (user_id, organization_id) DO UPDATE
           SET role = EXCLUDED.role,
               role_id = EXCLUDED.role_id,
               is_active = false,
               status = 'pending',
               invited_by_user_id = EXCLUDED.invited_by_user_id,
               invitation_token = EXCLUDED.invitation_token,
               invited_at = NOW(),
               invitation_expires_at = EXCLUDED.invitation_expires_at,
               responded_at = NULL,
               updated_at = NOW()
        RETURNING id, status, role::text AS role, invitation_token, invitation_expires_at
        "#,
    )
    .bind(user_id)
    .bind(org_id)
    .bind(role)
    .bind(role_id)
    .bind(invited_by_user_id)
    .bind(token)
    .bind(expires_at)
    .fetch_one(db)
    .await?;
    Ok(row)
}

#[allow(clippy::too_many_arguments)]
pub async fn upsert_email_invitation(
    db: &PgPool,
    email: &str,
    org_id: Uuid,
    role: &str,
    role_id: Option<Uuid>,
    invited_by_user_id: Uuid,
    token: &str,
    expires_at: DateTime<Utc>,
) -> Result<SavedInvitationRow, AppError> {
    let existing_id: Option<Uuid> = sqlx::query_scalar(
        r#"
        SELECT id
          FROM organization_members
         WHERE organization_id = $1
           AND user_id IS NULL
           AND LOWER(invited_email) = LOWER($2)
         LIMIT 1
        "#,
    )
    .bind(org_id)
    .bind(email)
    .fetch_optional(db)
    .await?;

    let row = if let Some(id) = existing_id {
        sqlx::query_as(
            r#"
            UPDATE organization_members
               SET invited_email = $2,
                   role = $3::users_role_enum,
                   role_id = $4,
                   status = 'pending',
                   is_active = false,
                   invited_by_user_id = $5,
                   invitation_token = $6,
                   invited_at = NOW(),
                   invitation_expires_at = $7,
                   responded_at = NULL,
                   updated_at = NOW()
             WHERE id = $1
            RETURNING id, status, role::text AS role, invitation_token, invitation_expires_at
            "#,
        )
        .bind(id)
        .bind(email)
        .bind(role)
        .bind(role_id)
        .bind(invited_by_user_id)
        .bind(token)
        .bind(expires_at)
        .fetch_one(db)
        .await?
    } else {
        sqlx::query_as(
            r#"
            INSERT INTO organization_members (
                user_id, organization_id, invited_email, role, role_id, is_active, status,
                invited_by_user_id, invitation_token, invited_at, invitation_expires_at, responded_at
            )
            VALUES (NULL, $1, $2, $3::users_role_enum, $4, false, 'pending', $5, $6, NOW(), $7, NULL)
            RETURNING id, status, role::text AS role, invitation_token, invitation_expires_at
            "#,
        )
        .bind(org_id)
        .bind(email)
        .bind(role)
        .bind(role_id)
        .bind(invited_by_user_id)
        .bind(token)
        .bind(expires_at)
        .fetch_one(db)
        .await?
    };

    Ok(row)
}

pub async fn find_pending_by_token(
    db: &PgPool,
    token: &str,
) -> Result<Option<InvitationTokenRow>, AppError> {
    let row = sqlx::query_as(
        r#"
        SELECT
            m.id,
            m.organization_id,
            o.name AS organization_name,
            m.user_id,
            u.email AS user_email,
            u.is_deleted AS user_is_deleted,
            m.invited_email,
            m.role::text AS role,
            m.role_id,
            m.status,
            m.invited_by_user_id,
            inv.first_name AS inviter_first_name,
            inv.last_name AS inviter_last_name,
            inv.email AS inviter_email,
            m.invited_at,
            m.invitation_expires_at
          FROM organization_members m
          LEFT JOIN organizations o ON o.id = m.organization_id
          LEFT JOIN users u ON u.id = m.user_id
          LEFT JOIN users inv ON inv.id = m.invited_by_user_id
         WHERE m.invitation_token = $1
           AND m.status = 'pending'
           AND (m.invitation_expires_at IS NULL OR m.invitation_expires_at > NOW())
         LIMIT 1
        "#,
    )
    .bind(token)
    .fetch_optional(db)
    .await?;
    Ok(row)
}

pub async fn find_pending_by_id_and_org(
    db: &PgPool,
    membership_id: Uuid,
    org_id: Uuid,
) -> Result<Option<InvitationTokenRow>, AppError> {
    let row = sqlx::query_as(
        r#"
        SELECT
            m.id,
            m.organization_id,
            o.name AS organization_name,
            m.user_id,
            u.email AS user_email,
            u.is_deleted AS user_is_deleted,
            m.invited_email,
            m.role::text AS role,
            m.role_id,
            m.status,
            m.invited_by_user_id,
            inv.first_name AS inviter_first_name,
            inv.last_name AS inviter_last_name,
            inv.email AS inviter_email,
            m.invited_at,
            m.invitation_expires_at
          FROM organization_members m
          LEFT JOIN organizations o ON o.id = m.organization_id
          LEFT JOIN users u ON u.id = m.user_id
          LEFT JOIN users inv ON inv.id = m.invited_by_user_id
         WHERE m.id = $1
           AND m.organization_id = $2
           AND m.status = 'pending'
         LIMIT 1
        "#,
    )
    .bind(membership_id)
    .bind(org_id)
    .fetch_optional(db)
    .await?;
    Ok(row)
}

pub async fn find_pending_by_id_and_user(
    db: &PgPool,
    membership_id: Uuid,
    user_id: Uuid,
) -> Result<Option<InvitationTokenRow>, AppError> {
    let row = sqlx::query_as(
        r#"
        SELECT
            m.id,
            m.organization_id,
            o.name AS organization_name,
            m.user_id,
            u.email AS user_email,
            u.is_deleted AS user_is_deleted,
            m.invited_email,
            m.role::text AS role,
            m.role_id,
            m.status,
            m.invited_by_user_id,
            inv.first_name AS inviter_first_name,
            inv.last_name AS inviter_last_name,
            inv.email AS inviter_email,
            m.invited_at,
            m.invitation_expires_at
          FROM organization_members m
          LEFT JOIN organizations o ON o.id = m.organization_id
          LEFT JOIN users u ON u.id = m.user_id
          LEFT JOIN users inv ON inv.id = m.invited_by_user_id
         WHERE m.id = $1
           AND m.user_id = $2
           AND m.status = 'pending'
         LIMIT 1
        "#,
    )
    .bind(membership_id)
    .bind(user_id)
    .fetch_optional(db)
    .await?;
    Ok(row)
}

pub async fn find_pending_for_user(
    db: &PgPool,
    user_id: Uuid,
) -> Result<Vec<PendingUserInvitationRow>, AppError> {
    let rows = sqlx::query_as(
        r#"
        SELECT
            m.id,
            o.name AS organization_name,
            m.role::text AS role,
            m.invited_at
          FROM organization_members m
          LEFT JOIN organizations o ON o.id = m.organization_id
         WHERE m.user_id = $1
           AND m.status = 'pending'
         ORDER BY m.invited_at DESC NULLS LAST, m.created_at DESC
        "#,
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn find_pending_for_org(
    db: &PgPool,
    org_id: Uuid,
) -> Result<Vec<PendingOrgInvitationRow>, AppError> {
    let rows = sqlx::query_as(
        r#"
        SELECT
            m.id,
            m.user_id,
            COALESCE(m.invited_email, u.email) AS email,
            m.role::text AS role,
            m.role_id,
            m.status,
            m.invited_at,
            m.invitation_expires_at
          FROM organization_members m
          LEFT JOIN users u ON u.id = m.user_id
         WHERE m.organization_id = $1
           AND m.status = 'pending'
         ORDER BY m.invited_at DESC NULLS LAST, m.created_at DESC
        "#,
    )
    .bind(org_id)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn refresh_invitation(
    db: &PgPool,
    membership_id: Uuid,
    token: &str,
    expires_at: DateTime<Utc>,
) -> Result<SavedInvitationRow, AppError> {
    let row = sqlx::query_as(
        r#"
        UPDATE organization_members
           SET invitation_token = $2,
               invitation_expires_at = $3,
               invited_at = NOW(),
               updated_at = NOW()
         WHERE id = $1
        RETURNING id, status, role::text AS role, invitation_token, invitation_expires_at
        "#,
    )
    .bind(membership_id)
    .bind(token)
    .bind(expires_at)
    .fetch_one(db)
    .await?;
    Ok(row)
}

pub async fn delete_membership(db: &PgPool, membership_id: Uuid) -> Result<(), AppError> {
    sqlx::query("DELETE FROM organization_members WHERE id = $1")
        .bind(membership_id)
        .execute(db)
        .await?;
    Ok(())
}

pub async fn claim_invitation(
    db: &PgPool,
    membership_id: Uuid,
    user_id: Uuid,
) -> Result<(), AppError> {
    sqlx::query(
        r#"
        UPDATE organization_members
           SET user_id = $2,
               invited_email = NULL,
               updated_at = NOW()
         WHERE id = $1
        "#,
    )
    .bind(membership_id)
    .bind(user_id)
    .execute(db)
    .await?;
    Ok(())
}

pub async fn respond_to_invitation(
    db: &PgPool,
    membership_id: Uuid,
    user_id: Option<Uuid>,
    accepted: bool,
) -> Result<String, AppError> {
    let next_status = if accepted { "accepted" } else { "rejected" };
    let mut tx = db.begin().await?;

    sqlx::query(
        r#"
        UPDATE organization_members
           SET status = $2,
               is_active = $3,
               joined_at = CASE WHEN $3 THEN COALESCE(joined_at, NOW()) ELSE NULL END,
               responded_at = NOW(),
               invitation_token = NULL,
               updated_at = NOW()
         WHERE id = $1
        "#,
    )
    .bind(membership_id)
    .bind(next_status)
    .bind(accepted)
    .execute(&mut *tx)
    .await?;

    if let Some(uid) = user_id {
        if accepted {
            sqlx::query(
                "UPDATE users SET permissions_version = permissions_version + 1, updated_at = NOW() WHERE id = $1",
            )
            .bind(uid)
            .execute(&mut *tx)
            .await?;
        }
    }

    tx.commit().await?;
    Ok(next_status.to_string())
}

#[allow(clippy::too_many_arguments)]
pub async fn revive_deleted_account(
    db: &PgPool,
    user_id: Uuid,
    home_org_id: Uuid,
    invitation_id: Uuid,
    invitation_org_id: Uuid,
    first_name: &str,
    last_name: &str,
    password_hash: &str,
) -> Result<(), AppError> {
    let mut tx = db.begin().await?;

    sqlx::query(
        r#"
        UPDATE users
           SET first_name = $2,
               last_name = $3,
               password_hash = $4,
               is_deleted = false,
               is_active = true,
               must_change_password = false,
               is_verified = true,
               updated_at = NOW()
         WHERE id = $1
        "#,
    )
    .bind(user_id)
    .bind(first_name)
    .bind(last_name)
    .bind(password_hash)
    .execute(&mut *tx)
    .await?;

    // Remove any old membership in the inviting workspace so claiming this invitation
    // does not violate uq_organization_members_user_org.
    sqlx::query(
        r#"
        DELETE FROM organization_members
         WHERE user_id = $1
           AND organization_id = $2
           AND id <> $3
        "#,
    )
    .bind(user_id)
    .bind(invitation_org_id)
    .bind(invitation_id)
    .execute(&mut *tx)
    .await?;

    // Deactivate memberships in other workspaces except their own home workspace.
    sqlx::query(
        r#"
        UPDATE organization_members
           SET is_active = false,
               updated_at = NOW()
         WHERE user_id = $1
           AND id <> $2
           AND organization_id <> $3
        "#,
    )
    .bind(user_id)
    .bind(invitation_id)
    .bind(home_org_id)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(())
}

pub async fn slug_exists(db: &PgPool, slug: &str) -> Result<bool, AppError> {
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM organizations WHERE LOWER(slug) = LOWER($1))",
    )
    .bind(slug)
    .fetch_one(db)
    .await?;
    Ok(exists)
}

pub async fn create_invited_account(
    db: &PgPool,
    email: &str,
    first_name: &str,
    last_name: &str,
    password_hash: &str,
    workspace_name: &str,
    slug: &str,
) -> Result<Uuid, AppError> {
    let mut tx = db.begin().await?;

    let org_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO organizations (name, slug, account_type, contact_email, is_active, subscription_status)
        VALUES ($1, $2, 'company', $3, true, 'active')
        RETURNING id
        "#,
    )
    .bind(workspace_name)
    .bind(slug)
    .bind(email)
    .fetch_one(&mut *tx)
    .await?;

    // Seed system roles for the new personal workspace.
    sqlx::query(
        r#"
        INSERT INTO roles (
            organization_id, name, slug, description, base_role,
            is_system, is_default, sort_order, applies_to_account_types
        )
        SELECT
            $1, t.name, t.slug, t.description, t.base_role,
            true, t.is_default, t.sort_order, t.applies_to_account_types
          FROM roles t
         WHERE t.organization_id IS NULL
           AND (
               t.applies_to_account_types IS NULL
               OR t.applies_to_account_types @> to_jsonb('company'::text)
           )
        "#,
    )
    .bind(org_id)
    .execute(&mut *tx)
    .await?;

    // Seed role permissions from templates for company workspaces.
    sqlx::query(
        r#"
        INSERT INTO role_permissions (role, permission_id, organization_id, is_granted, role_id)
        SELECT rp.role, rp.permission_id, $1, rp.is_granted, r.id
          FROM role_permissions rp
          JOIN roles r ON r.slug = rp.role::text AND r.organization_id = $1
          JOIN permissions p ON p.id = rp.permission_id
         WHERE rp.role_id IS NULL
           AND rp.organization_id IS NULL
           AND (
               jsonb_array_length(p.applies_to_account_types) = 0
               OR p.applies_to_account_types @> to_jsonb('company'::text)
           )
        ON CONFLICT DO NOTHING
        "#,
    )
    .bind(org_id)
    .execute(&mut *tx)
    .await?;

    let admin_role_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM roles WHERE organization_id = $1 AND slug = 'admin' LIMIT 1",
    )
    .bind(org_id)
    .fetch_optional(&mut *tx)
    .await?;

    let user_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO users (
            organization_id, email, password_hash, first_name, last_name,
            is_active, is_verified, must_change_password
        )
        VALUES ($1, $2, $3, $4, $5, true, true, false)
        RETURNING id
        "#,
    )
    .bind(org_id)
    .bind(email)
    .bind(password_hash)
    .bind(first_name)
    .bind(last_name)
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO organization_members (
            user_id, organization_id, role, role_id, is_active, status, joined_at
        )
        VALUES ($1, $2, 'admin'::users_role_enum, $3, true, 'accepted', NOW())
        "#,
    )
    .bind(user_id)
    .bind(org_id)
    .bind(admin_role_id)
    .execute(&mut *tx)
    .await?;

    // Mirror primary email into user_emails when table exists.
    sqlx::query(
        r#"
        INSERT INTO user_emails (user_id, email, is_primary, is_verified, verified_at)
        VALUES ($1, $2, true, true, NOW())
        ON CONFLICT DO NOTHING
        "#,
    )
    .bind(user_id)
    .bind(email)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(user_id)
}
