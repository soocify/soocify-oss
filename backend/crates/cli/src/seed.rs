use std::env;

use sqlx::PgPool;
use uuid::Uuid;

use soocify_core::modules::{auth::validate_oss_account_type, permissions::slugify};

/// Idempotent default data seeder matching `soocify-oss/backend/src/database/seeds/create-defaults.seed.ts`,
/// plus creating the single initial self-hosted workspace (company or agency) and its admin user if none exists.
pub async fn seed_defaults(
    db: &PgPool,
    workspace_type_override: Option<&str>,
) -> anyhow::Result<()> {
    tracing::info!(
        "Seeding default account types, permissions, roles, sidebar items, and initial admin…"
    );
    seed_account_types(db).await?;
    seed_permissions(db).await?;
    seed_role_templates(db).await?;
    seed_role_permissions(db).await?;
    seed_sidebar_items(db).await?;
    seed_default_admin(db, workspace_type_override).await?;
    tracing::info!("Default seed complete.");
    Ok(())
}

/// Seeds the single self-hosted workspace (company or agency) and its admin user when
/// no root organization exists yet. Safe to re-run: does nothing once initialized.
async fn seed_default_admin(
    db: &PgPool,
    workspace_type_override: Option<&str>,
) -> anyhow::Result<()> {
    let existing_root_orgs: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM organizations WHERE parent_org_id IS NULL")
            .fetch_one(db)
            .await?;

    if existing_root_orgs > 0 {
        tracing::info!("Root workspace already exists — skipping initial admin seed.");
        return Ok(());
    }

    let env_type = env::var("WORKSPACE_TYPE").ok();
    let workspace_type = validate_oss_account_type(workspace_type_override.or(env_type.as_deref()))
        .map_err(|e| anyhow::anyhow!("{e}"))?;

    let workspace_name = env::var("WORKSPACE_NAME")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Soocify".to_string());
    let slug = {
        let s = slugify(&workspace_name);
        if s.is_empty() {
            "soocify".to_string()
        } else {
            s
        }
    };

    let admin_email = env::var("ADMIN_EMAIL")
        .or_else(|_| env::var("SUPER_ADMIN_EMAIL"))
        .ok()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "admin@soocify.local".to_string());

    let admin_password = env::var("ADMIN_PASSWORD")
        .or_else(|_| env::var("SUPER_ADMIN_PASSWORD"))
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "ChangeMe123!".to_string());

    let first_name = env::var("ADMIN_FIRST_NAME")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Admin".to_string());

    let last_name = env::var("ADMIN_LAST_NAME")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "User".to_string());

    let password_hash = bcrypt::hash(&admin_password, 10)?;

    let mut tx = db.begin().await?;

    let org_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO organizations (name, slug, account_type, timezone, is_active, is_on_trial, subscription_status, approval_status)
        VALUES ($1, $2, $3, 'UTC', true, false, 'active', 'approved')
        RETURNING id
        "#,
    )
    .bind(&workspace_name)
    .bind(&slug)
    .bind(&workspace_type)
    .fetch_one(&mut *tx)
    .await?;

    // Copy template roles + grants into the new organization.
    #[derive(sqlx::FromRow)]
    struct TemplateRole {
        name: String,
        slug: String,
        description: Option<String>,
        base_role: String,
        is_default: bool,
        sort_order: i32,
        applies_to_account_types: Option<serde_json::Value>,
    }

    let templates: Vec<TemplateRole> = sqlx::query_as(
        r#"
        SELECT name, slug, description, base_role::text AS base_role, is_default, sort_order, applies_to_account_types
          FROM roles
         WHERE organization_id IS NULL
         ORDER BY sort_order ASC
        "#,
    )
    .fetch_all(&mut *tx)
    .await?;

    let mut admin_role_id: Option<Uuid> = None;
    for tpl in templates {
        let new_role_id: Uuid = sqlx::query_scalar(
            r#"
            INSERT INTO roles (organization_id, name, slug, description, base_role, is_system, is_default, sort_order, applies_to_account_types)
            VALUES ($1, $2, $3, $4, $5::users_role_enum, true, $6, $7, $8)
            RETURNING id
            "#,
        )
        .bind(org_id)
        .bind(&tpl.name)
        .bind(&tpl.slug)
        .bind(&tpl.description)
        .bind(&tpl.base_role)
        .bind(tpl.is_default)
        .bind(tpl.sort_order)
        .bind(&tpl.applies_to_account_types)
        .fetch_one(&mut *tx)
        .await?;

        if tpl.base_role == "admin" && admin_role_id.is_none() {
            admin_role_id = Some(new_role_id);
        }

        sqlx::query(
            r#"
            INSERT INTO role_permissions (role, role_id, permission_id, organization_id, is_granted)
            SELECT role, $1, permission_id, $2, is_granted
              FROM role_permissions
             WHERE organization_id IS NULL AND role::text = $3 AND is_granted = true
            "#,
        )
        .bind(new_role_id)
        .bind(org_id)
        .bind(&tpl.base_role)
        .execute(&mut *tx)
        .await?;
    }

    let user_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO users (organization_id, email, password_hash, first_name, last_name, is_active, is_verified)
        VALUES ($1, $2, $3, $4, $5, true, true)
        RETURNING id
        "#,
    )
    .bind(org_id)
    .bind(&admin_email)
    .bind(&password_hash)
    .bind(&first_name)
    .bind(&last_name)
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO organization_members (user_id, organization_id, role, role_id, is_active, status, joined_at)
        VALUES ($1, $2, 'admin'::users_role_enum, $3, true, 'accepted', NOW())
        "#,
    )
    .bind(user_id)
    .bind(org_id)
    .bind(admin_role_id)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    tracing::info!(
        workspace = %workspace_name,
        account_type = %workspace_type,
        admin_email = %admin_email,
        "Seeded initial self-hosted workspace and admin user."
    );
    Ok(())
}

async fn seed_account_types(db: &PgPool) -> anyhow::Result<()> {
    // Self-hosted OSS allows setting up a single top-level workspace: either Company or Agency.
    // `client` is kept non-selectable for agencies creating sub-client workspaces.
    let types = [
        (
            "company",
            "Company",
            "Single business or brand managing its own social channels",
            true,
            true,
            false,
            false,
            true,
            10,
        ),
        (
            "agency",
            "Agency",
            "Marketing agency managing multiple client workspaces",
            true,
            true,
            false,
            true,
            true,
            20,
        ),
        (
            "client",
            "Client",
            "Client workspace managed by an agency",
            true,
            false,
            false,
            false,
            true,
            30,
        ),
    ];

    for (
        key,
        label,
        desc,
        is_system,
        selectable,
        req_approval,
        allows_clients,
        manages_org,
        sort,
    ) in types
    {
        sqlx::query(
            r#"
            INSERT INTO account_types
                (key, label, description, is_active, is_system, is_selectable_on_signup, requires_approval, allows_clients, manages_organization, sort_order)
            VALUES ($1, $2, $3, true, $4, $5, $6, $7, $8, $9)
            ON CONFLICT (key) DO UPDATE
               SET is_selectable_on_signup = EXCLUDED.is_selectable_on_signup,
                   updated_at = NOW()
            "#,
        )
        .bind(key)
        .bind(label)
        .bind(desc)
        .bind(is_system)
        .bind(selectable)
        .bind(req_approval)
        .bind(allows_clients)
        .bind(manages_org)
        .bind(sort)
        .execute(db)
        .await?;
    }

    // Ensure no other account types (e.g. creator/platform from an older DB) appear on signup.
    sqlx::query(
        "UPDATE account_types SET is_selectable_on_signup = false, updated_at = NOW() WHERE key NOT IN ('company', 'agency')",
    )
    .execute(db)
    .await?;

    Ok(())
}

async fn seed_permissions(db: &PgPool) -> anyhow::Result<()> {
    let perms: &[(&str, &str, &str, &str, &str)] = &[
        (
            "dashboard",
            "view",
            "View Dashboard",
            "General",
            "View the dashboard",
        ),
        (
            "categories",
            "read",
            "Read Categories",
            "Content",
            "View content categories and their queues",
        ),
        (
            "categories",
            "write",
            "Create Categories",
            "Content",
            "Create content categories",
        ),
        (
            "categories",
            "update",
            "Update Categories",
            "Content",
            "Edit categories, posting times and queue order",
        ),
        (
            "categories",
            "delete",
            "Delete Categories",
            "Content",
            "Delete content categories",
        ),
        (
            "categories",
            "schedule",
            "Fill Queues",
            "Content",
            "Fill upcoming category slots on demand",
        ),
        (
            "inbox",
            "read",
            "Read Inbox",
            "Content",
            "View comments, messages and reviews",
        ),
        (
            "inbox",
            "reply",
            "Reply in Inbox",
            "Content",
            "Reply to conversations from Soocify",
        ),
        (
            "inbox",
            "manage",
            "Manage Inbox",
            "Content",
            "Assign, close and sync conversations",
        ),
        ("posts", "read", "Read Posts", "Content", "View/read posts"),
        (
            "posts",
            "write",
            "Write Posts",
            "Content",
            "Create and edit posts",
        ),
        (
            "posts",
            "update",
            "Update Posts",
            "Content",
            "Update existing posts",
        ),
        ("posts", "delete", "Delete Posts", "Content", "Delete posts"),
        (
            "posts",
            "publish",
            "Publish Posts",
            "Content",
            "Publish posts",
        ),
        (
            "posts",
            "approve",
            "Approve Posts",
            "Content",
            "Approve posts for publishing",
        ),
        (
            "posts",
            "schedule",
            "Schedule Posts",
            "Content",
            "Schedule posts",
        ),
        (
            "social_accounts",
            "read",
            "Read Social Accounts",
            "Social",
            "View social accounts",
        ),
        (
            "social_accounts",
            "write",
            "Write Social Accounts",
            "Social",
            "Add social accounts",
        ),
        (
            "social_accounts",
            "update",
            "Update Social Accounts",
            "Social",
            "Update social accounts",
        ),
        (
            "social_accounts",
            "delete",
            "Delete Social Accounts",
            "Social",
            "Remove social accounts",
        ),
        ("clients", "read", "Read Clients", "Agency", "View clients"),
        (
            "clients",
            "write",
            "Write Clients",
            "Agency",
            "Add new clients",
        ),
        (
            "clients",
            "update",
            "Update Clients",
            "Agency",
            "Update client information",
        ),
        (
            "clients",
            "delete",
            "Delete Clients",
            "Agency",
            "Remove clients",
        ),
        (
            "clients",
            "manage",
            "Manage Clients",
            "Agency",
            "Full client management",
        ),
        (
            "analytics",
            "read",
            "Read Analytics",
            "Reports",
            "View analytics data",
        ),
        (
            "analytics",
            "write",
            "Write Analytics",
            "Reports",
            "Create custom analytics",
        ),
        (
            "analytics",
            "update",
            "Update Analytics",
            "Reports",
            "Update analytics settings",
        ),
        (
            "analytics",
            "delete",
            "Delete Analytics",
            "Reports",
            "Delete analytics data",
        ),
        (
            "analytics",
            "export",
            "Export Analytics",
            "Reports",
            "Export analytics reports",
        ),
        (
            "competitors",
            "read",
            "Read Competitors",
            "Reports",
            "View competitor benchmarks",
        ),
        (
            "competitors",
            "write",
            "Write Competitors",
            "Reports",
            "Track competitors",
        ),
        (
            "competitors",
            "update",
            "Update Competitors",
            "Reports",
            "Update tracked competitors",
        ),
        (
            "competitors",
            "delete",
            "Delete Competitors",
            "Reports",
            "Remove tracked competitors",
        ),
        (
            "team",
            "read",
            "Read Team",
            "Administration",
            "View team members",
        ),
        (
            "team",
            "write",
            "Write Team",
            "Administration",
            "Add team members",
        ),
        (
            "team",
            "update",
            "Update Team",
            "Administration",
            "Update team member info",
        ),
        (
            "team",
            "delete",
            "Delete Team",
            "Administration",
            "Remove team members",
        ),
        (
            "team",
            "manage_roles",
            "Manage Roles",
            "Administration",
            "Manage team member roles",
        ),
        (
            "billing",
            "read",
            "Read Billing",
            "Administration",
            "View billing information",
        ),
        (
            "billing",
            "write",
            "Write Billing",
            "Administration",
            "Add billing methods",
        ),
        (
            "billing",
            "update",
            "Update Billing",
            "Administration",
            "Update billing information",
        ),
        (
            "billing",
            "delete",
            "Delete Billing",
            "Administration",
            "Remove billing methods",
        ),
        (
            "billing",
            "manage",
            "Manage Billing",
            "Administration",
            "Full billing management",
        ),
        (
            "settings",
            "read",
            "Read Settings",
            "Administration",
            "View settings",
        ),
        (
            "settings",
            "write",
            "Write Settings",
            "Administration",
            "Create new settings",
        ),
        (
            "settings",
            "update",
            "Update Settings",
            "Administration",
            "Update settings",
        ),
        (
            "settings",
            "delete",
            "Delete Settings",
            "Administration",
            "Delete settings",
        ),
        (
            "approvals",
            "read",
            "Read Approvals",
            "Content",
            "View approval queue",
        ),
        (
            "approvals",
            "write",
            "Write Approvals",
            "Content",
            "Submit for approval",
        ),
        (
            "approvals",
            "update",
            "Update Approvals",
            "Content",
            "Update approval status",
        ),
        (
            "approvals",
            "delete",
            "Delete Approvals",
            "Content",
            "Delete approval requests",
        ),
        (
            "approvals",
            "approve",
            "Approve",
            "Content",
            "Approve items",
        ),
        ("approvals", "reject", "Reject", "Content", "Reject items"),
        (
            "calendar",
            "read",
            "Read Calendar",
            "Planning",
            "View calendar",
        ),
        (
            "calendar",
            "write",
            "Write Calendar",
            "Planning",
            "Add calendar events",
        ),
        (
            "calendar",
            "update",
            "Update Calendar",
            "Planning",
            "Update calendar events",
        ),
        (
            "calendar",
            "delete",
            "Delete Calendar",
            "Planning",
            "Delete calendar events",
        ),
        (
            "campaigns",
            "read",
            "Read Campaigns",
            "Marketing",
            "View campaigns",
        ),
        (
            "campaigns",
            "write",
            "Write Campaigns",
            "Marketing",
            "Create campaigns",
        ),
        (
            "campaigns",
            "update",
            "Update Campaigns",
            "Marketing",
            "Update campaigns",
        ),
        (
            "campaigns",
            "delete",
            "Delete Campaigns",
            "Marketing",
            "Delete campaigns",
        ),
        (
            "feeds",
            "read",
            "Read RSS Feeds",
            "Content",
            "View RSS feeds and imported items",
        ),
        (
            "feeds",
            "write",
            "Create RSS Feeds",
            "Content",
            "Add RSS feeds",
        ),
        (
            "feeds",
            "update",
            "Update RSS Feeds",
            "Content",
            "Edit RSS feeds",
        ),
        (
            "feeds",
            "delete",
            "Delete RSS Feeds",
            "Content",
            "Remove RSS feeds",
        ),
        (
            "hashtags",
            "read",
            "Read Hashtag Sets",
            "Content",
            "View saved hashtag sets",
        ),
        (
            "hashtags",
            "write",
            "Create Hashtag Sets",
            "Content",
            "Create saved hashtag sets",
        ),
        (
            "hashtags",
            "update",
            "Update Hashtag Sets",
            "Content",
            "Edit saved hashtag sets",
        ),
        (
            "hashtags",
            "delete",
            "Delete Hashtag Sets",
            "Content",
            "Delete saved hashtag sets",
        ),
        (
            "links",
            "read",
            "Read Short Links",
            "Content",
            "View short links and click stats",
        ),
        (
            "links",
            "write",
            "Create Short Links",
            "Content",
            "Create short links",
        ),
        (
            "links",
            "delete",
            "Delete Short Links",
            "Content",
            "Delete short links",
        ),
        (
            "developer",
            "read",
            "Read Developer Settings",
            "Developer",
            "View API keys and webhooks",
        ),
        (
            "developer",
            "manage",
            "Manage Developer Settings",
            "Developer",
            "Create and revoke API keys and webhooks",
        ),
        (
            "admin",
            "read",
            "Read Admin Panel",
            "Platform",
            "View admin panel",
        ),
        (
            "admin",
            "write",
            "Write Admin Panel",
            "Platform",
            "Create admin resources",
        ),
        (
            "admin",
            "update",
            "Update Admin Panel",
            "Platform",
            "Update admin resources",
        ),
        (
            "admin",
            "delete",
            "Delete Admin Panel",
            "Platform",
            "Delete admin resources",
        ),
        (
            "admin",
            "manage",
            "Manage Admin",
            "Platform",
            "Full admin management",
        ),
        (
            "users",
            "read",
            "Read Users",
            "Administration",
            "View users",
        ),
        (
            "users",
            "write",
            "Write Users",
            "Administration",
            "Create users",
        ),
        (
            "users",
            "update",
            "Update Users",
            "Administration",
            "Update users",
        ),
        (
            "users",
            "delete",
            "Delete Users",
            "Administration",
            "Delete users",
        ),
        (
            "users",
            "manage",
            "Manage Users",
            "Administration",
            "Full user management",
        ),
        (
            "roles",
            "read",
            "Read Roles",
            "Administration",
            "View roles",
        ),
        (
            "roles",
            "write",
            "Write Roles",
            "Administration",
            "Create roles",
        ),
        (
            "roles",
            "update",
            "Update Roles",
            "Administration",
            "Update roles",
        ),
        (
            "roles",
            "delete",
            "Delete Roles",
            "Administration",
            "Delete roles",
        ),
        (
            "roles",
            "assign",
            "Assign Roles",
            "Administration",
            "Assign roles to users",
        ),
        (
            "permissions",
            "read",
            "Read Permissions",
            "Administration",
            "View permissions",
        ),
        (
            "permissions",
            "write",
            "Write Permissions",
            "Administration",
            "Create permissions",
        ),
        (
            "permissions",
            "update",
            "Update Permissions",
            "Administration",
            "Update permissions",
        ),
        (
            "permissions",
            "delete",
            "Delete Permissions",
            "Administration",
            "Delete permissions",
        ),
        (
            "permissions",
            "assign",
            "Assign Permissions",
            "Administration",
            "Assign permissions",
        ),
    ];

    for (resource, action, name, category, description) in perms {
        sqlx::query(
            r#"
            INSERT INTO permissions (resource, action, name, category, description, is_active)
            VALUES ($1, $2, $3, $4, $5, true)
            ON CONFLICT (resource, action) DO NOTHING
            "#,
        )
        .bind(resource)
        .bind(action)
        .bind(name)
        .bind(category)
        .bind(description)
        .execute(db)
        .await?;
    }
    Ok(())
}

async fn seed_role_templates(db: &PgPool) -> anyhow::Result<()> {
    type RoleTemplateSeed<'a> = (
        &'a str,
        &'a str,
        &'a str,
        &'a str,
        bool,
        i32,
        Option<&'a str>,
    );
    let templates: &[RoleTemplateSeed<'_>] = &[
        (
            "Admin",
            "admin",
            "Full access to this workspace",
            "admin",
            false,
            10,
            None,
        ),
        (
            "Manager",
            "manager",
            "Manage content, approvals and team",
            "manager",
            false,
            20,
            Some(r#"["company","agency","platform"]"#),
        ),
        (
            "Content Creator",
            "content_creator",
            "Create and schedule posts and answer inbox messages",
            "content_creator",
            true,
            30,
            None,
        ),
        (
            "Viewer",
            "viewer",
            "Read-only access",
            "viewer",
            false,
            40,
            None,
        ),
        (
            "Client",
            "client",
            "Review and approve client content",
            "client",
            false,
            50,
            Some(r#"["agency"]"#),
        ),
    ];

    for (name, slug, desc, base_role, is_default, sort_order, applies) in templates {
        let exists: Option<(Uuid,)> = sqlx::query_as(
            "SELECT id FROM roles WHERE organization_id IS NULL AND slug = $1 LIMIT 1",
        )
        .bind(slug)
        .fetch_optional(db)
        .await?;

        if exists.is_none() {
            let applies_json: Option<serde_json::Value> =
                applies.and_then(|s| serde_json::from_str(s).ok());
            sqlx::query(
                r#"
                INSERT INTO roles (organization_id, name, slug, description, base_role, is_system, is_default, sort_order, applies_to_account_types)
                VALUES (NULL, $1, $2, $3, $4::users_role_enum, true, $5, $6, $7)
                "#,
            )
            .bind(name)
            .bind(slug)
            .bind(desc)
            .bind(base_role)
            .bind(is_default)
            .bind(sort_order)
            .bind(applies_json)
            .execute(db)
            .await?;
        }
    }
    Ok(())
}

async fn seed_role_permissions(db: &PgPool) -> anyhow::Result<()> {
    let all_perms: Vec<(Uuid, String, String)> =
        sqlx::query_as("SELECT id, resource, action FROM permissions WHERE is_active = true")
            .fetch_all(db)
            .await?;

    let grants: &[(&str, &[&str])] = &[
        ("super_admin", &["*:*"]),
        (
            "admin",
            &[
                "dashboard:view",
                "posts:*",
                "categories:*",
                "inbox:*",
                "social_accounts:*",
                "clients:*",
                "analytics:*",
                "competitors:*",
                "team:*",
                "billing:*",
                "settings:*",
                "approvals:*",
                "calendar:*",
                "campaigns:*",
                "users:*",
                "roles:*",
                "permissions:*",
            ],
        ),
        (
            "manager",
            &[
                "dashboard:view",
                "posts:*",
                "categories:*",
                "inbox:*",
                "social_accounts:read",
                "social_accounts:update",
                "clients:read",
                "clients:update",
                "analytics:read",
                "analytics:export",
                "competitors:read",
                "team:read",
                "team:write",
                "team:update",
                "approvals:*",
                "calendar:*",
                "campaigns:read",
                "campaigns:write",
                "campaigns:update",
            ],
        ),
        (
            "content_creator",
            &[
                "dashboard:view",
                "posts:read",
                "posts:write",
                "posts:update",
                "posts:delete",
                "posts:schedule",
                "categories:read",
                "categories:write",
                "categories:update",
                "inbox:read",
                "inbox:reply",
                "social_accounts:read",
                "analytics:read",
                "competitors:read",
                "calendar:read",
                "calendar:write",
                "calendar:update",
                "calendar:delete",
                "approvals:write",
            ],
        ),
        (
            "viewer",
            &[
                "dashboard:view",
                "posts:read",
                "categories:read",
                "inbox:read",
                "analytics:read",
                "competitors:read",
                "calendar:read",
            ],
        ),
        (
            "client",
            &[
                "dashboard:view",
                "posts:read",
                "analytics:read",
                "competitors:read",
                "approvals:read",
                "approvals:approve",
                "approvals:reject",
                "calendar:read",
            ],
        ),
    ];

    for (role, patterns) in grants {
        for pattern in *patterns {
            let (res_pat, act_pat) = pattern.split_once(':').unwrap_or(("*", "*"));
            for (perm_id, resource, action) in &all_perms {
                let matches = (res_pat == "*" || res_pat == resource)
                    && (act_pat == "*" || act_pat == action);
                if !matches {
                    continue;
                }
                let exists: Option<(Uuid,)> = sqlx::query_as(
                    "SELECT id FROM role_permissions WHERE role::text = $1 AND permission_id = $2 AND organization_id IS NULL LIMIT 1",
                )
                .bind(role)
                .bind(perm_id)
                .fetch_optional(db)
                .await?;

                if exists.is_none() {
                    sqlx::query(
                        r#"
                        INSERT INTO role_permissions (role, permission_id, organization_id, is_granted)
                        VALUES ($1::users_role_enum, $2, NULL, true)
                        "#,
                    )
                    .bind(role)
                    .bind(perm_id)
                    .execute(db)
                    .await?;
                }
            }
        }
    }
    Ok(())
}

async fn seed_sidebar_items(db: &PgPool) -> anyhow::Result<()> {
    type SidebarItemSeed<'a> = (
        &'a str,
        &'a str,
        &'a str,
        i32,
        &'a [&'a str],
        Option<&'a str>,
    );
    let items: &[SidebarItemSeed<'_>] = &[
        (
            "Dashboard",
            "/dashboard",
            "Dashboard",
            10,
            &["company", "agency"],
            Some("dashboard:view"),
        ),
        (
            "Posts",
            "/posts",
            "PostAdd",
            20,
            &["company", "agency"],
            Some("posts:read"),
        ),
        (
            "AI Studio",
            "/ai-studio",
            "AutoAwesome",
            22,
            &["company", "agency"],
            Some("posts:write"),
        ),
        (
            "Media",
            "/media",
            "PermMedia",
            24,
            &["company", "agency"],
            Some("posts:read"),
        ),
        (
            "Inbox",
            "/inbox",
            "Inbox",
            25,
            &["company", "agency"],
            Some("inbox:read"),
        ),
        (
            "Calendar",
            "/calendar",
            "CalendarToday",
            30,
            &["company", "agency"],
            Some("calendar:read"),
        ),
        (
            "Categories",
            "/categories",
            "Category",
            32,
            &["company", "agency"],
            Some("posts:read"),
        ),
        (
            "Sources",
            "/sources",
            "RssFeed",
            34,
            &["company", "agency"],
            Some("posts:read"),
        ),
        (
            "Links",
            "/links",
            "Link",
            36,
            &["company", "agency"],
            Some("posts:read"),
        ),
        (
            "Analytics",
            "/analytics",
            "Analytics",
            40,
            &["company", "agency"],
            Some("analytics:read"),
        ),
        (
            "Ads",
            "/ads",
            "Campaign",
            42,
            &["company", "agency"],
            Some("analytics:read"),
        ),
        (
            "Competitors",
            "/competitors",
            "Leaderboard",
            45,
            &["company"],
            Some("competitors:read"),
        ),
        (
            "Social Accounts",
            "/social-accounts",
            "ManageAccounts",
            48,
            &["company", "agency"],
            Some("social_accounts:read"),
        ),
        (
            "Users",
            "/users",
            "ManageAccounts",
            50,
            &["company", "agency"],
            Some("users:read"),
        ),
        (
            "Roles",
            "/roles",
            "Badge",
            55,
            &["company", "agency"],
            Some("roles:read"),
        ),
        (
            "Developer",
            "/developer",
            "Code",
            60,
            &["company", "agency"],
            Some("developer:read"),
        ),
        (
            "Integrations",
            "/apps",
            "Extension",
            62,
            &["company", "agency"],
            Some("developer:read"),
        ),
        ("Settings", "/settings", "Settings", 70, &["company"], None),
        (
            "Clients",
            "/clients",
            "Business",
            80,
            &["agency"],
            Some("clients:read"),
        ),
        (
            "Approvals",
            "/posts/approvals",
            "Approval",
            100,
            &["agency"],
            Some("approvals:read"),
        ),
        ("Settings", "/settings", "Settings", 120, &["agency"], None),
    ];

    for (label, path, icon, sort, acct_types, req_perm) in items {
        let acct_json = serde_json::json!(acct_types);
        let exists: Option<(i32,)> = sqlx::query_as(
            "SELECT 1 FROM sidebar_items WHERE path = $1 AND allowed_account_types = $2 LIMIT 1",
        )
        .bind(path)
        .bind(&acct_json)
        .fetch_optional(db)
        .await?;

        if exists.is_none() {
            sqlx::query(
                r#"
                INSERT INTO sidebar_items
                    (label, path, icon_name, sort_order, is_visible, is_divider, allowed_account_types, allowed_roles, required_permission)
                VALUES ($1, $2, $3, $4, true, false, $5, '[]'::jsonb, $6)
                "#,
            )
            .bind(label)
            .bind(path)
            .bind(icon)
            .bind(sort)
            .bind(&acct_json)
            .bind(req_perm)
            .execute(db)
            .await?;
        }
    }
    Ok(())
}
