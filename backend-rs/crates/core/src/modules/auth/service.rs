use chrono::{Duration, Utc};
use serde_json::Value;
use sqlx::{PgPool, Postgres, Transaction};
use uuid::Uuid;

use crate::{
    auth::{decode_refresh_token, mint_tokens, AuthUser},
    config::AppConfig,
    error::{AppError, AppResult},
    modules::{
        account_types,
        organizations::{self, MembershipView},
        permissions::slugify,
    },
    state::AppState,
};

use super::{
    dto::{
        ChangePasswordDto, LoginDto, RefreshTokenDto, RegisterDto, SanitizedUser, SessionView,
        SetupStatusResponse,
    },
    repo,
};

/// Self-hosted OSS allows creating a single top-level workspace of type `company` or `agency`.
pub fn validate_oss_account_type(raw: Option<&str>) -> Result<String, AppError> {
    let normalized = raw
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("company")
        .to_ascii_lowercase();
    match normalized.as_str() {
        "company" | "agency" => Ok(normalized),
        _ => Err(AppError::bad_request(
            "Self-hosted Soocify only supports 'company' or 'agency' workspaces.",
        )),
    }
}

pub async fn setup_status(db: &PgPool) -> AppResult<SetupStatusResponse> {
    let root_count = repo::count_root_organizations(db).await?;
    let initialized = root_count > 0;
    Ok(SetupStatusResponse {
        initialized,
        registration_open: !initialized,
        allowed_account_types: vec!["company", "agency"],
    })
}

pub async fn register(
    db: &PgPool,
    config: &AppConfig,
    body: RegisterDto,
    client_timezone: Option<&str>,
    user_agent: Option<String>,
) -> AppResult<Value> {
    let email = body.email.trim().to_ascii_lowercase();
    let first_name = body.first_name.trim().to_string();
    let last_name = body.last_name.unwrap_or_default().trim().to_string();

    if !email.contains('@') || email.len() < 5 {
        return Err(AppError::bad_request("Enter a valid email address"));
    }
    if body.password.len() < 8 {
        return Err(AppError::bad_request(
            "Password must be at least 8 characters long",
        ));
    }
    if first_name.is_empty() {
        return Err(AppError::bad_request("First name is required"));
    }

    let account_type = validate_oss_account_type(body.account_type.as_deref())?;

    let org_name = body
        .organization_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("{first_name}'s Workspace"));

    let base_slug = body
        .organization_slug
        .as_deref()
        .map(slugify)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| slugify(&org_name));
    let org_slug = if base_slug.is_empty() {
        format!("workspace-{}", &Uuid::new_v4().simple().to_string()[..8])
    } else {
        base_slug
    };

    let timezone = body
        .timezone
        .as_deref()
        .or(client_timezone)
        .unwrap_or("UTC")
        .trim()
        .to_string();

    let password_hash = tokio::task::spawn_blocking(move || bcrypt::hash(body.password, 10))
        .await
        .map_err(|e| AppError::Internal(e.into()))?
        .map_err(|e| AppError::Internal(e.into()))?;

    let mut tx = db.begin().await?;

    // Serialize workspace setup so only ONE root organization (company or agency) can ever exist.
    repo::acquire_single_workspace_lock_tx(&mut tx).await?;

    let existing_root_orgs = repo::count_root_organizations_tx(&mut tx).await?;
    if existing_root_orgs > 0 {
        return Err(AppError::forbidden(
            "This self-hosted Soocify instance already has a workspace set up. Ask your workspace admin for an invitation to join.",
        ));
    }

    if repo::email_exists_tx(&mut tx, &email).await? {
        return Err(AppError::conflict(
            "An account with this email already exists",
        ));
    }

    if repo::org_slug_exists_tx(&mut tx, &org_slug).await? {
        return Err(AppError::conflict("That workspace slug is already taken"));
    }

    let org_id =
        repo::insert_organization_tx(&mut tx, &org_name, &org_slug, &account_type, &timezone)
            .await?;

    // Copy system template roles into the new organization and locate its Admin role row.
    let admin_role_id = copy_template_roles(&mut tx, org_id).await?;

    let user_id = repo::insert_user_tx(
        &mut tx,
        org_id,
        &email,
        &password_hash,
        &first_name,
        &last_name,
    )
    .await?;

    repo::insert_org_member_admin_tx(&mut tx, user_id, org_id, admin_role_id).await?;

    let (access_token, refresh_token) = mint_tokens(config, user_id, &email, org_id, "admin")?;
    let expires_at = Utc::now() + Duration::seconds(config.jwt_refresh_expires_secs);

    repo::insert_session_tx(
        &mut tx,
        user_id,
        &access_token,
        &refresh_token,
        user_agent,
        expires_at,
    )
    .await?;

    tx.commit().await?;

    build_auth_response(
        db,
        user_id,
        org_id,
        "admin",
        admin_role_id,
        access_token,
        refresh_token,
    )
    .await
}

pub async fn login(
    db: &PgPool,
    config: &AppConfig,
    body: LoginDto,
    user_agent: Option<String>,
) -> AppResult<Value> {
    let email = body.email.trim().to_ascii_lowercase();

    let user = repo::find_login_user_by_email(db, &email)
        .await?
        .ok_or_else(|| AppError::unauthorized("Invalid email or password"))?;

    if !user.is_active || user.is_deleted {
        return Err(AppError::unauthorized("This account is inactive"));
    }

    let pw = body.password.clone();
    let hash = user.password_hash.clone();
    let valid = tokio::task::spawn_blocking(move || bcrypt::verify(pw, &hash))
        .await
        .map_err(|e| AppError::Internal(e.into()))?
        .unwrap_or(false);

    if !valid {
        return Err(AppError::unauthorized("Invalid email or password"));
    }

    // Resolve target organization (requested slug if member, otherwise home organization).
    let membership = if let Some(slug) = body
        .organization_slug
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        repo::find_membership_by_slug(db, user.id, slug).await?
    } else {
        None
    };

    let (org_id, role, role_id) = match membership {
        Some(m) => m,
        None => repo::find_default_membership(db, user.id, user.organization_id)
            .await?
            .ok_or_else(|| AppError::forbidden("No active organization membership found"))?,
    };

    repo::touch_user_last_login(db, user.id).await?;

    let (access_token, refresh_token) = mint_tokens(config, user.id, &user.email, org_id, &role)?;
    let expires_at = Utc::now() + Duration::seconds(config.jwt_refresh_expires_secs);

    repo::insert_session(
        db,
        user.id,
        &access_token,
        &refresh_token,
        user_agent,
        expires_at,
    )
    .await?;

    build_auth_response(
        db,
        user.id,
        org_id,
        &role,
        role_id,
        access_token,
        refresh_token,
    )
    .await
}

pub async fn logout(db: &PgPool, user_id: Uuid, token: &str) -> AppResult<()> {
    repo::delete_session_by_token(db, user_id, token).await
}

pub async fn refresh(db: &PgPool, config: &AppConfig, body: RefreshTokenDto) -> AppResult<Value> {
    let claims = decode_refresh_token(config, &body.refresh_token)?;

    let session_id = repo::find_active_session_by_refresh(db, &body.refresh_token, claims.sub)
        .await?
        .ok_or_else(|| AppError::unauthorized("Invalid refresh token"))?;

    let (role, role_id) = repo::find_active_membership(db, claims.sub, claims.organization_id)
        .await?
        .ok_or_else(|| AppError::unauthorized("Membership inactive"))?;

    let (access_token, refresh_token) = mint_tokens(
        config,
        claims.sub,
        &claims.email,
        claims.organization_id,
        &role,
    )?;
    let expires_at = Utc::now() + Duration::seconds(config.jwt_refresh_expires_secs);

    repo::update_session_tokens(db, session_id, &access_token, &refresh_token, expires_at).await?;

    build_auth_response(
        db,
        claims.sub,
        claims.organization_id,
        &role,
        role_id,
        access_token,
        refresh_token,
    )
    .await
}

pub async fn change_password(db: &PgPool, user_id: Uuid, body: ChangePasswordDto) -> AppResult<()> {
    if body.new_password.len() < 8 {
        return Err(AppError::bad_request(
            "New password must be at least 8 characters long",
        ));
    }

    let current_hash = repo::find_password_hash(db, user_id).await?;

    let cur = body.current_password.clone();
    let ok = tokio::task::spawn_blocking(move || bcrypt::verify(cur, &current_hash))
        .await
        .map_err(|e| AppError::Internal(e.into()))?
        .unwrap_or(false);

    if !ok {
        return Err(AppError::unauthorized("Current password is incorrect"));
    }

    let next = body.new_password.clone();
    let new_hash = tokio::task::spawn_blocking(move || bcrypt::hash(next, 10))
        .await
        .map_err(|e| AppError::Internal(e.into()))?
        .map_err(|e| AppError::Internal(e.into()))?;

    repo::update_password_hash(db, user_id, &new_hash).await
}

pub async fn get_me(state: &AppState, auth: &AuthUser) -> AppResult<Value> {
    let permissions_version = state
        .permissions_version(auth.id, auth.organization_id)
        .await;
    let mut changes = state.change_stamps_for(auth.organization_id);

    let notif_at =
        repo::find_latest_notification_timestamp_ms(&state.db, auth.id, auth.organization_id).await;

    if let Some(at) = notif_at {
        changes
            .resources
            .insert("notifications".to_string(), at.ceil() as i64);
    }

    let org = organizations::fetch_org(&state.db, auth.organization_id)
        .await
        .ok();

    Ok(serde_json::json!({
        "id": auth.id,
        "email": auth.email,
        "firstName": auth.first_name,
        "lastName": auth.last_name,
        "avatarUrl": auth.avatar_url,
        "organizationId": auth.organization_id,
        "organization": org,
        "role": auth.role,
        "roleId": auth.role_id,
        "isActive": auth.is_active,
        "isVerified": auth.is_verified,
        "twoFactorEnabled": auth.two_factor_enabled,
        "mustChangePassword": auth.must_change_password,
        "lastLoginAt": auth.last_login_at,
        "createdAt": auth.created_at,
        "updatedAt": auth.updated_at,
        "permissionsVersion": permissions_version,
        "changes": changes,
    }))
}

pub async fn list_organizations(
    db: &PgPool,
    user_id: Uuid,
    current_org_id: Uuid,
) -> AppResult<Vec<MembershipView>> {
    organizations::list_memberships_for_user(db, user_id, current_org_id).await
}

pub async fn switch_organization(
    db: &PgPool,
    config: &AppConfig,
    user_id: Uuid,
    email: &str,
    target_org_id: Uuid,
    user_agent: Option<String>,
) -> AppResult<Value> {
    let (role, role_id) = repo::find_accepted_membership(db, user_id, target_org_id)
        .await?
        .ok_or_else(|| AppError::forbidden("Not a member of that organization"))?;

    let (access_token, refresh_token) = mint_tokens(config, user_id, email, target_org_id, &role)?;
    let expires_at = Utc::now() + Duration::seconds(config.jwt_refresh_expires_secs);

    repo::insert_session(
        db,
        user_id,
        &access_token,
        &refresh_token,
        user_agent,
        expires_at,
    )
    .await?;

    build_auth_response(
        db,
        user_id,
        target_org_id,
        &role,
        role_id,
        access_token,
        refresh_token,
    )
    .await
}

pub async fn check_slug(db: &PgPool, raw_slug: Option<&str>) -> AppResult<Value> {
    let slug = slugify(raw_slug.unwrap_or(""));
    if slug.is_empty() {
        return Ok(serde_json::json!({ "available": false }));
    }
    let taken = repo::org_slug_exists(db, &slug).await?;
    Ok(serde_json::json!({ "available": !taken }))
}

pub fn google_config(config: &AppConfig) -> Value {
    serde_json::json!({
        "enabled": config.google_client_id.is_some(),
        "clientId": config.google_client_id,
    })
}

pub fn get_security_settings(two_factor_enabled: bool, session_timeout_minutes: i32) -> Value {
    serde_json::json!({
        "twoFactorEnabled": two_factor_enabled,
        "sessionTimeoutMinutes": session_timeout_minutes,
    })
}

pub async fn update_security_settings(
    db: &PgPool,
    user_id: Uuid,
    two_factor_enabled: bool,
    current_timeout: i32,
    requested_timeout: Option<i32>,
) -> AppResult<Value> {
    let timeout = requested_timeout
        .unwrap_or(current_timeout)
        .clamp(5, 43_200);
    repo::update_session_timeout(db, user_id, timeout).await?;
    Ok(serde_json::json!({
        "twoFactorEnabled": two_factor_enabled,
        "sessionTimeoutMinutes": timeout,
    }))
}

pub async fn list_sessions(
    db: &PgPool,
    user_id: Uuid,
    current_session_id: Uuid,
) -> AppResult<Vec<SessionView>> {
    let rows = repo::list_active_sessions(db, user_id).await?;
    let sessions = rows
        .into_iter()
        .map(|s| SessionView {
            is_current: s.id == current_session_id,
            id: s.id,
            ip_address: s.ip_address,
            user_agent: s.user_agent,
            created_at: s.created_at,
            last_active_at: s.last_active_at,
            expires_at: s.expires_at,
        })
        .collect();
    Ok(sessions)
}

pub async fn revoke_other_sessions(
    db: &PgPool,
    user_id: Uuid,
    current_session_id: Uuid,
) -> AppResult<()> {
    repo::delete_other_sessions(db, user_id, current_session_id).await
}

pub async fn revoke_session(db: &PgPool, user_id: Uuid, session_id: Uuid) -> AppResult<()> {
    let affected = repo::delete_session_by_id(db, session_id, user_id).await?;
    if affected == 0 {
        return Err(AppError::not_found("Session not found"));
    }
    Ok(())
}

async fn copy_template_roles(
    tx: &mut Transaction<'_, Postgres>,
    org_id: Uuid,
) -> Result<Option<Uuid>, AppError> {
    let templates = repo::fetch_template_roles_tx(tx).await?;

    let mut admin_role_id = None;
    for tpl in templates {
        let new_role_id = repo::insert_org_role_from_template_tx(tx, org_id, &tpl).await?;

        if tpl.base_role == "admin" && admin_role_id.is_none() {
            admin_role_id = Some(new_role_id);
        }

        // Copy template grants for this base_role into the org's role row
        repo::copy_template_role_permissions_tx(tx, new_role_id, org_id, &tpl.base_role).await?;
    }

    Ok(admin_role_id)
}

async fn build_auth_response(
    db: &PgPool,
    user_id: Uuid,
    org_id: Uuid,
    role: &str,
    role_id: Option<Uuid>,
    access_token: String,
    refresh_token: String,
) -> Result<Value, AppError> {
    let u = repo::find_raw_user_by_id(db, user_id).await?;
    let org = organizations::fetch_org(db, org_id).await?;
    let account_type_def = account_types::describe(db, &org.account_type).await;
    let memberships = organizations::list_memberships_for_user(db, user_id, org_id).await?;

    let user = SanitizedUser {
        id: u.id,
        email: u.email,
        first_name: u.first_name,
        last_name: u.last_name,
        avatar_url: u.avatar_url,
        organization_id: org_id,
        role: role.to_string(),
        role_id,
        is_active: u.is_active,
        is_verified: u.is_verified,
        two_factor_enabled: u.two_factor_enabled,
        must_change_password: u.must_change_password,
        last_login_at: u.last_login_at,
        created_at: u.created_at,
        updated_at: u.updated_at,
    };

    Ok(serde_json::json!({
        "user": user,
        "organization": {
            "id": org.id,
            "name": org.name,
            "slug": org.slug,
            "accountType": org.account_type,
            "accountTypeDefinition": account_type_def,
            "approvalStatus": org.approval_status,
            "rejectionReason": org.rejection_reason,
            "isOnTrial": org.is_on_trial,
            "subscriptionStatus": org.subscription_status,
            "createdAt": org.created_at,
            "updatedAt": org.updated_at,
        },
        "plan": Value::Null,
        "subscription": Value::Null,
        "organizations": memberships,
        "accessToken": access_token,
        "refreshToken": refresh_token,
    }))
}
