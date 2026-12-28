use chrono::{Duration, Utc};
use sqlx::PgPool;
use uuid::Uuid;

use crate::{
    auth::{random_hex, AuthUser},
    error::AppError,
    state::AppState,
};

use super::{
    dto::{
        AcceptNewUserDto, AcceptNewUserResponse, CancelInvitationResponse, InvitationPreviewView,
        InvitationRespondResponse, InviteSentResponse, InviteUserDto, InvitedByView,
        OrgPendingInvitationView, PendingInvitationView, ResendInvitationResponse,
    },
    repo,
};

/// How long an invitation link stays usable (matches NestJS `INVITATION_TTL_DAYS = 14`).
const INVITATION_TTL_DAYS: i64 = 14;

/// Role hierarchy rank matching `common/authorization/role-rank.ts`.
pub fn role_rank(role: &str) -> Option<u8> {
    match role {
        "super_admin" => Some(5),
        "admin" => Some(4),
        "manager" => Some(3),
        "content_creator" => Some(2),
        "client" => Some(1),
        "viewer" => Some(0),
        _ => None,
    }
}

/// Ensures `actor_role` may grant `requested` and that the organization account type allows it.
pub fn assert_can_grant_role(
    requested: &str,
    actor_role: &str,
    account_type: Option<&str>,
) -> Result<(), AppError> {
    let Some(req_rank) = role_rank(requested) else {
        return Err(AppError::forbidden(format!("{requested} is not a role")));
    };

    if requested == "super_admin" {
        if let Some(acct) = account_type {
            if acct != "platform" {
                return Err(AppError::forbidden(
                    "Owner is the highest role available in an organization. Platform administration is separate.",
                ));
            }
        }
    }

    let actor_rank = role_rank(actor_role).unwrap_or(0);
    if req_rank > actor_rank {
        return Err(AppError::forbidden(format!(
            "You cannot grant more access than your own ({actor_role})."
        )));
    }

    Ok(())
}

/// Creator workspaces allow only `content_creator` and `viewer` as additional team roles.
pub fn assert_creator_role_allowed(role: &str, account_type: Option<&str>) -> Result<(), AppError> {
    if account_type == Some("creator") && role != "content_creator" && role != "viewer" {
        return Err(AppError::forbidden(
            "In a creator workspace, people you add can be a Content Creator or a Viewer.",
        ));
    }
    Ok(())
}

fn normalize_email(raw: &str) -> String {
    raw.trim().to_lowercase()
}

fn build_slug_base(first_name: &str, email: &str) -> String {
    let name_slug = slugify(first_name);
    if !name_slug.is_empty() {
        let combined = format!("{name_slug}-workspace");
        let truncated: String = combined.chars().take(40).collect();
        return truncated.trim_end_matches('-').to_string();
    }
    let local = email.split('@').next().unwrap_or("workspace");
    let from_email = slugify(local);
    if from_email.is_empty() {
        "workspace".to_string()
    } else {
        let truncated: String = from_email.chars().take(40).collect();
        truncated.trim_end_matches('-').to_string()
    }
}

fn slugify(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut prev_dash = false;
    for ch in raw.to_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    out.trim_matches('-').to_string()
}

async fn unique_slug(db: &PgPool, first_name: &str, email: &str) -> Result<String, AppError> {
    let base = build_slug_base(first_name, email);
    let mut candidate = base.clone();
    let mut suffix: u32 = 2;
    while repo::slug_exists(db, &candidate).await? {
        candidate = format!("{base}-{suffix}");
        suffix += 1;
    }
    Ok(candidate)
}

async fn hash_password(password: String) -> Result<String, AppError> {
    tokio::task::spawn_blocking(move || bcrypt::hash(password, 10))
        .await
        .map_err(|e| AppError::Internal(e.into()))?
        .map_err(|e| AppError::Internal(e.into()))
}

pub async fn invite_user(
    state: &AppState,
    auth: &AuthUser,
    input: InviteUserDto,
) -> Result<InviteSentResponse, AppError> {
    auth.require_roles(&["super_admin", "admin", "manager"])?;

    let target_org_id = input.organization_id.unwrap_or(auth.organization_id);
    if auth.role != "super_admin" && target_org_id != auth.organization_id {
        return Err(AppError::forbidden(
            "You can only invite users to your own organization",
        ));
    }

    let email = normalize_email(&input.email);
    if email.is_empty() || !email.contains('@') {
        return Err(AppError::bad_request("An email address is required"));
    }

    let chosen_role = if let Some(rid) = input.role_id {
        let row = repo::find_role_in_org(&state.db, rid, target_org_id)
            .await?
            .ok_or_else(|| {
                AppError::bad_request("That role does not belong to your organization")
            })?;
        Some(row)
    } else {
        None
    };

    let effective_role = chosen_role
        .as_ref()
        .map(|r| r.base_role.clone())
        .unwrap_or_else(|| input.role.trim().to_lowercase());

    let org = repo::find_organization(&state.db, target_org_id).await?;
    let account_type = org.as_ref().map(|o| o.account_type.as_str());

    assert_can_grant_role(&effective_role, &auth.role, account_type)?;
    assert_creator_role_allowed(&effective_role, account_type)?;

    let role_id = match chosen_role {
        Some(r) => Some(r.id),
        None => repo::find_role_id_for_enum(&state.db, target_org_id, &effective_role).await?,
    };

    let existing_user = repo::find_user_by_email(&state.db, &email, false).await?;

    if let Some(ref existing) = existing_user {
        if let Some((_, status)) =
            repo::find_membership_status(&state.db, existing.id, target_org_id).await?
        {
            if status == "accepted" {
                return Err(AppError::conflict(
                    "This person is already a member of your organization",
                ));
            }
        }
    }

    let token = random_hex(24);
    let expires_at = Utc::now() + Duration::days(INVITATION_TTL_DAYS);

    let saved = if let Some(ref existing) = existing_user {
        repo::upsert_member_invitation(
            &state.db,
            existing.id,
            target_org_id,
            &effective_role,
            role_id,
            auth.id,
            &token,
            expires_at,
        )
        .await?
    } else {
        repo::upsert_email_invitation(
            &state.db,
            &email,
            target_org_id,
            &effective_role,
            role_id,
            auth.id,
            &token,
            expires_at,
        )
        .await?
    };

    let org_name = org
        .as_ref()
        .map(|o| o.name.as_str())
        .unwrap_or("an organization");
    let base = state.config.frontend_url.trim_end_matches('/');
    tracing::info!(
        to = %email,
        organization = %org_name,
        role = %effective_role,
        accept_url = %format!("{base}/invitations/{token}"),
        "Created team invitation"
    );

    state.emit_org_changed(target_org_id, &["users"]);

    let has_account = existing_user.is_some();
    let message = if has_account {
        format!("Invitation sent to {email}. They can accept with their existing login.")
    } else {
        format!(
            "Invitation sent to {email}. They will choose their name and password when they accept."
        )
    };

    Ok(InviteSentResponse {
        id: saved.id,
        email,
        status: saved.status,
        has_account,
        invitation_expires_at: saved.invitation_expires_at,
        message,
    })
}

pub async fn list_org_invitations(
    db: &PgPool,
    auth: &AuthUser,
) -> Result<Vec<OrgPendingInvitationView>, AppError> {
    auth.require_roles(&["super_admin", "admin", "manager"])?;
    let rows = repo::find_pending_for_org(db, auth.organization_id).await?;
    Ok(rows
        .into_iter()
        .map(|row| OrgPendingInvitationView {
            id: row.id,
            has_account: row.user_id.is_some(),
            user_id: row.user_id,
            email: row.email,
            role: row.role,
            role_id: row.role_id,
            status: row.status,
            invited_at: row.invited_at,
            invitation_expires_at: row.invitation_expires_at,
        })
        .collect())
}

pub async fn resend_invitation(
    state: &AppState,
    auth: &AuthUser,
    membership_id: Uuid,
) -> Result<ResendInvitationResponse, AppError> {
    auth.require_roles(&["super_admin", "admin", "manager"])?;

    let invitation =
        repo::find_pending_by_id_and_org(&state.db, membership_id, auth.organization_id)
            .await?
            .ok_or_else(|| AppError::not_found("No pending invitation with that id"))?;

    let email = invitation
        .invited_email
        .clone()
        .or_else(|| invitation.user_email.clone())
        .ok_or_else(|| AppError::bad_request("This invitation has no address to send to"))?;

    let token = random_hex(24);
    let expires_at = Utc::now() + Duration::days(INVITATION_TTL_DAYS);
    let refreshed = repo::refresh_invitation(&state.db, invitation.id, &token, expires_at).await?;

    let base = state.config.frontend_url.trim_end_matches('/');
    tracing::info!(
        to = %email,
        role = %refreshed.role,
        accept_url = %format!("{base}/invitations/{token}"),
        "Re-sent team invitation with refreshed token"
    );

    Ok(ResendInvitationResponse {
        email: email.clone(),
        invitation_expires_at: refreshed.invitation_expires_at,
        message: format!("Invitation re-sent to {email}"),
    })
}

pub async fn cancel_invitation(
    state: &AppState,
    auth: &AuthUser,
    membership_id: Uuid,
) -> Result<CancelInvitationResponse, AppError> {
    auth.require_roles(&["super_admin", "admin", "manager"])?;

    let invitation =
        repo::find_pending_by_id_and_org(&state.db, membership_id, auth.organization_id)
            .await?
            .ok_or_else(|| AppError::not_found("No pending invitation with that id"))?;

    let invitee = invitation
        .invited_email
        .or(invitation.user_email)
        .unwrap_or_else(|| "that address".to_string());

    repo::delete_membership(&state.db, invitation.id).await?;
    state.emit_org_changed(auth.organization_id, &["users"]);

    Ok(CancelInvitationResponse {
        message: format!("Invitation to {invitee} cancelled"),
    })
}

pub async fn preview_invitation(
    db: &PgPool,
    token: &str,
) -> Result<InvitationPreviewView, AppError> {
    let invitation = repo::find_pending_by_token(db, token)
        .await?
        .ok_or_else(|| {
            AppError::not_found(
                "This invitation is no longer valid. It may have already been answered.",
            )
        })?;

    let invited_by = if invitation.invited_by_user_id.is_some()
        && (invitation.inviter_first_name.is_some()
            || invitation.inviter_last_name.is_some()
            || invitation.inviter_email.is_some())
    {
        let full_name = [
            invitation.inviter_first_name.as_deref().unwrap_or(""),
            invitation.inviter_last_name.as_deref().unwrap_or(""),
        ]
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ");

        Some(InvitedByView {
            name: if full_name.is_empty() {
                None
            } else {
                Some(full_name)
            },
            email: invitation.inviter_email,
        })
    } else {
        None
    };

    let needs_account = invitation.user_id.is_none() || invitation.user_is_deleted.unwrap_or(false);
    let email = invitation.user_email.or(invitation.invited_email);

    Ok(InvitationPreviewView {
        organization_name: invitation
            .organization_name
            .unwrap_or_else(|| "an organization".to_string()),
        role: invitation.role,
        invited_at: invitation.invited_at,
        invited_by,
        email,
        needs_account,
    })
}

pub async fn respond_by_token(
    state: &AppState,
    token: &str,
    accepted: bool,
) -> Result<InvitationRespondResponse, AppError> {
    let invitation = repo::find_pending_by_token(&state.db, token)
        .await?
        .ok_or_else(|| {
            AppError::not_found(
                "This invitation is no longer valid. It may have already been answered.",
            )
        })?;

    if accepted && invitation.user_is_deleted.unwrap_or(false) {
        return Err(AppError::bad_request(
            "Create your account to accept this invitation.",
        ));
    }

    if accepted && invitation.user_id.is_none() {
        return Err(AppError::bad_request(
            "Create your account to accept this invitation.",
        ));
    }

    let status =
        repo::respond_to_invitation(&state.db, invitation.id, invitation.user_id, accepted).await?;

    state.emit_org_changed(invitation.organization_id, &["users", "permissions"]);

    let org_name = invitation.organization_name.clone();
    let message = if accepted {
        format!(
            "You have joined {}.",
            org_name.as_deref().unwrap_or("the organization")
        )
    } else {
        "Invitation declined.".to_string()
    };

    Ok(InvitationRespondResponse {
        status,
        organization_name: org_name,
        message: Some(message),
    })
}

pub async fn accept_as_new_user(
    state: &AppState,
    token: &str,
    details: AcceptNewUserDto,
) -> Result<AcceptNewUserResponse, AppError> {
    let invitation = repo::find_pending_by_token(&state.db, token)
        .await?
        .ok_or_else(|| {
            AppError::not_found(
                "This invitation is no longer valid. It may have already been answered.",
            )
        })?;

    let first_name = details.first_name.trim().to_string();
    let last_name = details.last_name.trim().to_string();

    // Case 1: invitation is already attached to a user row (e.g. deleted account or retry).
    if let Some(existing_user_id) = invitation.user_id {
        let owner = repo::find_user_by_id(&state.db, existing_user_id).await?;
        if let Some(owner) = owner {
            if owner.is_deleted {
                if first_name.is_empty() || last_name.is_empty() {
                    return Err(AppError::bad_request(
                        "Please give your first and last name",
                    ));
                }
                if details.password.len() < 8 {
                    return Err(AppError::bad_request(
                        "Choose a password of at least 8 characters",
                    ));
                }
                let password_hash = hash_password(details.password).await?;
                repo::revive_deleted_account(
                    &state.db,
                    owner.id,
                    owner.organization_id,
                    invitation.id,
                    invitation.organization_id,
                    &first_name,
                    &last_name,
                    &password_hash,
                )
                .await?;
                let status =
                    repo::respond_to_invitation(&state.db, invitation.id, Some(owner.id), true)
                        .await?;
                state.emit_org_changed(invitation.organization_id, &["users", "permissions"]);
                return Ok(AcceptNewUserResponse {
                    status,
                    account_created: true,
                    email: owner.email,
                });
            }

            let matches_email = invitation
                .invited_email
                .as_deref()
                .map(|inv_email| owner.email.eq_ignore_ascii_case(inv_email))
                .unwrap_or(true);
            if matches_email {
                let status =
                    repo::respond_to_invitation(&state.db, invitation.id, Some(owner.id), true)
                        .await?;
                state.emit_org_changed(invitation.organization_id, &["users", "permissions"]);
                return Ok(AcceptNewUserResponse {
                    status,
                    account_created: false,
                    email: owner.email,
                });
            }
        }

        return Err(AppError::bad_request(
            "This invitation already belongs to an account. Sign in to accept it.",
        ));
    }

    // Case 2: email-only invitation (no user_id yet).
    let email = invitation
        .invited_email
        .as_deref()
        .map(normalize_email)
        .filter(|e| !e.is_empty())
        .ok_or_else(|| AppError::bad_request("Invitation has no email address"))?;

    if first_name.is_empty() || last_name.is_empty() {
        return Err(AppError::bad_request(
            "Please give your first and last name",
        ));
    }
    if details.password.len() < 8 {
        return Err(AppError::bad_request(
            "Choose a password of at least 8 characters",
        ));
    }

    // Somebody may have registered between invite creation and acceptance.
    if let Some(registered) = repo::find_user_by_email(&state.db, &email, true).await? {
        if registered.is_deleted {
            let password_hash = hash_password(details.password).await?;
            repo::revive_deleted_account(
                &state.db,
                registered.id,
                registered.organization_id,
                invitation.id,
                invitation.organization_id,
                &first_name,
                &last_name,
                &password_hash,
            )
            .await?;
            repo::claim_invitation(&state.db, invitation.id, registered.id).await?;
            let status =
                repo::respond_to_invitation(&state.db, invitation.id, Some(registered.id), true)
                    .await?;
            state.emit_org_changed(invitation.organization_id, &["users", "permissions"]);
            return Ok(AcceptNewUserResponse {
                status,
                account_created: true,
                email,
            });
        }

        repo::claim_invitation(&state.db, invitation.id, registered.id).await?;
        let status =
            repo::respond_to_invitation(&state.db, invitation.id, Some(registered.id), true)
                .await?;
        state.emit_org_changed(invitation.organization_id, &["users", "permissions"]);
        return Ok(AcceptNewUserResponse {
            status,
            account_created: false,
            email,
        });
    }

    let password_hash = hash_password(details.password).await?;
    let workspace_name = format!("{first_name}'s workspace");
    let slug = unique_slug(&state.db, &first_name, &email).await?;

    let new_user_id = repo::create_invited_account(
        &state.db,
        &email,
        &first_name,
        &last_name,
        &password_hash,
        &workspace_name,
        &slug,
    )
    .await?;

    repo::claim_invitation(&state.db, invitation.id, new_user_id).await?;
    let status =
        repo::respond_to_invitation(&state.db, invitation.id, Some(new_user_id), true).await?;

    state.emit_org_changed(invitation.organization_id, &["users", "permissions"]);

    Ok(AcceptNewUserResponse {
        status,
        account_created: true,
        email,
    })
}

pub async fn list_mine(db: &PgPool, user_id: Uuid) -> Result<Vec<PendingInvitationView>, AppError> {
    let rows = repo::find_pending_for_user(db, user_id).await?;
    Ok(rows
        .into_iter()
        .map(|row| PendingInvitationView {
            id: row.id,
            organization_name: row.organization_name,
            role: row.role,
            invited_at: row.invited_at,
        })
        .collect())
}

pub async fn respond_as_user(
    state: &AppState,
    user_id: Uuid,
    membership_id: Uuid,
    accepted: bool,
) -> Result<InvitationRespondResponse, AppError> {
    let invitation = repo::find_pending_by_id_and_user(&state.db, membership_id, user_id)
        .await?
        .ok_or_else(|| AppError::bad_request("No pending invitation to answer"))?;

    let status =
        repo::respond_to_invitation(&state.db, invitation.id, Some(user_id), accepted).await?;
    state.emit_org_changed(invitation.organization_id, &["users", "permissions"]);

    Ok(InvitationRespondResponse {
        status,
        organization_name: invitation.organization_name,
        message: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_role_rank_and_platform_guard() {
        assert!(assert_can_grant_role("manager", "admin", Some("company")).is_ok());
        assert!(assert_can_grant_role("admin", "admin", Some("company")).is_ok());
        assert!(assert_can_grant_role("admin", "manager", Some("company")).is_err());
        assert!(assert_can_grant_role("super_admin", "admin", Some("company")).is_err());
        assert!(assert_can_grant_role("super_admin", "super_admin", Some("company")).is_err());
        assert!(assert_can_grant_role("super_admin", "super_admin", Some("platform")).is_ok());
        assert!(assert_can_grant_role("unknown_role", "super_admin", Some("platform")).is_err());
    }

    #[test]
    fn restricts_creator_workspace_roles() {
        assert!(assert_creator_role_allowed("content_creator", Some("creator")).is_ok());
        assert!(assert_creator_role_allowed("viewer", Some("creator")).is_ok());
        assert!(assert_creator_role_allowed("admin", Some("creator")).is_err());
        assert!(assert_creator_role_allowed("manager", Some("creator")).is_err());
        assert!(assert_creator_role_allowed("admin", Some("company")).is_ok());
    }

    #[test]
    fn builds_clean_workspace_slugs() {
        assert_eq!(
            build_slug_base("Alice", "alice@example.com"),
            "alice-workspace"
        );
        assert_eq!(build_slug_base("   ", "bob.smith@example.com"), "bob-smith");
    }
}
