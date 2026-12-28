use std::env;

use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine as _,
};
use chrono::{Duration, Utc};
use hmac::{Hmac, Mac};
use serde_json::Value;
use sha2::Sha256;
use sqlx::PgPool;
use uuid::Uuid;

use crate::{
    config::AppConfig,
    error::{AppError, AppResult},
};

use super::{
    dto::{
        CreateEmailAccountDto, EmailAccountView, OAuthCallbackQuery, OAuthUrlQuery, SendEmailDto,
        UpdateEmailAccountDto,
    },
    model::{
        CreateEmailAccountParams, EmailAccountRow, EmailOAuthProvider, EmailOAuthState,
        OAuthCallbackOutcome, OAuthTokenResponse, ResolvedOAuthMailbox, SendEmailRecordParams,
        UpdateEmailAccountParams, ZohoRegionConfig, ZOHO_REGIONS,
    },
    repo,
};

type HmacSha256 = Hmac<Sha256>;

const PASSWORD_MASK: &str = "••••••••";
const OAUTH_STATE_TTL_MS: i64 = 15 * 60_000;

const MS_IMAP_HOST: &str = "outlook.office365.com";
const MS_SMTP_HOST: &str = "smtp.office365.com";
const GOOGLE_IMAP_HOST: &str = "imap.gmail.com";
const GOOGLE_SMTP_HOST: &str = "smtp.gmail.com";
const YAHOO_IMAP_HOST: &str = "imap.mail.yahoo.com";
const YAHOO_SMTP_HOST: &str = "smtp.mail.yahoo.com";

const MS_OAUTH_SCOPES: &str = "openid profile email offline_access https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send";
const GOOGLE_OAUTH_SCOPES: &str = "openid profile email https://mail.google.com/";
const ZOHO_OAUTH_SCOPES: &str =
    "ZohoMail.accounts.READ,ZohoMail.messages.CREATE,ZOHOMAIL.PROTOCOL.IMAP";
const YAHOO_OAUTH_SCOPES: &str = "openid profile email mail-w";

pub async fn list_accounts(db: &PgPool, organization_id: Uuid) -> AppResult<Value> {
    let rows = repo::list_accounts(db, organization_id).await?;
    let accounts: Vec<EmailAccountView> = rows.into_iter().map(EmailAccountView::from).collect();

    Ok(serde_json::json!({
        "accounts": accounts,
        "allowed": true,
        "limit": -1,
        "costPerEmail": 0,
    }))
}

pub async fn create_account(
    db: &PgPool,
    organization_id: Uuid,
    user_id: Uuid,
    body: CreateEmailAccountDto,
) -> AppResult<EmailAccountView> {
    let email_address = body.email_address.trim().to_ascii_lowercase();
    if !is_valid_email(&email_address) {
        return Err(AppError::bad_request(
            "Enter a valid email address for the mailbox",
        ));
    }

    let imap_host = body
        .imap_host
        .as_deref()
        .map(str::trim)
        .unwrap_or("")
        .to_ascii_lowercase();
    let smtp_host = body
        .smtp_host
        .as_deref()
        .map(str::trim)
        .unwrap_or("")
        .to_ascii_lowercase();
    let imap_port = body.imap_port.unwrap_or(993);
    let imap_secure = body.imap_secure.unwrap_or(true);
    let imap_user = body
        .imap_user
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&email_address)
        .to_string();
    let smtp_port = body.smtp_port.unwrap_or(465);
    let smtp_secure = body.smtp_secure.unwrap_or(true);
    let smtp_user = body
        .smtp_user
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&imap_user)
        .to_string();

    let imap_password = body
        .imap_password
        .filter(|s| !s.is_empty() && s != PASSWORD_MASK);
    let smtp_password = body
        .smtp_password
        .filter(|s| !s.is_empty() && s != PASSWORD_MASK)
        .or_else(|| imap_password.clone());

    let display_name = body
        .display_name
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let signature = body
        .signature
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let signature_links = body
        .signature_links
        .filter(Value::is_array)
        .unwrap_or_else(|| Value::Array(Vec::new()));
    let import_mode = normalize_import_mode(body.import_mode.as_deref());

    let params = CreateEmailAccountParams {
        organization_id,
        email_address,
        display_name,
        imap_host,
        imap_port,
        imap_secure,
        imap_user,
        imap_password,
        smtp_host,
        smtp_port,
        smtp_secure,
        smtp_user,
        smtp_password,
        signature,
        signature_links,
        import_mode,
        created_by_user_id: user_id,
    };

    let row = repo::insert_account(db, &params).await?;
    Ok(EmailAccountView::from(row))
}

pub async fn update_account(
    db: &PgPool,
    organization_id: Uuid,
    id: Uuid,
    body: UpdateEmailAccountDto,
) -> AppResult<EmailAccountView> {
    let existing = fetch_account(db, organization_id, id).await?;

    let next_imap_host = body
        .imap_host
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase)
        .unwrap_or_else(|| existing.imap_host.clone());
    let next_imap_port = body.imap_port.unwrap_or(existing.imap_port);
    let next_imap_secure = body.imap_secure.unwrap_or(existing.imap_secure);
    let next_imap_user = body
        .imap_user
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| existing.imap_user.clone());
    let next_imap_password = match body.imap_password {
        Some(ref p) if !p.is_empty() && p != PASSWORD_MASK => Some(p.clone()),
        _ => existing.imap_password.clone(),
    };

    let next_smtp_host = body
        .smtp_host
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase)
        .unwrap_or_else(|| existing.smtp_host.clone());
    let next_smtp_port = body.smtp_port.unwrap_or(existing.smtp_port);
    let next_smtp_secure = body.smtp_secure.unwrap_or(existing.smtp_secure);
    let next_smtp_user = body
        .smtp_user
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| existing.smtp_user.clone());
    let next_smtp_password = match body.smtp_password {
        Some(ref p) if !p.is_empty() && p != PASSWORD_MASK => Some(p.clone()),
        _ => existing.smtp_password.clone(),
    };

    let next_display_name = match body.display_name {
        Some(s) => {
            let t = s.trim().to_string();
            if t.is_empty() {
                None
            } else {
                Some(t)
            }
        }
        None => existing.display_name.clone(),
    };
    let next_signature = match body.signature {
        Some(s) => {
            let t = s.trim().to_string();
            if t.is_empty() {
                None
            } else {
                Some(t)
            }
        }
        None => existing.signature.clone(),
    };
    let next_signature_links = body
        .signature_links
        .filter(Value::is_array)
        .unwrap_or_else(|| existing.signature_links.clone());
    let next_import_mode = match body.import_mode.as_deref() {
        Some(m) => normalize_import_mode(Some(m)).to_string(),
        None => existing.import_mode.clone(),
    };
    let next_is_active = body.is_active.unwrap_or(existing.is_active);

    let imap_changed = next_imap_host != existing.imap_host || next_imap_user != existing.imap_user;

    let params = UpdateEmailAccountParams {
        id,
        organization_id,
        display_name: next_display_name,
        imap_host: next_imap_host,
        imap_port: next_imap_port,
        imap_secure: next_imap_secure,
        imap_user: next_imap_user,
        imap_password: next_imap_password,
        smtp_host: next_smtp_host,
        smtp_port: next_smtp_port,
        smtp_secure: next_smtp_secure,
        smtp_user: next_smtp_user,
        smtp_password: next_smtp_password,
        signature: next_signature,
        signature_links: next_signature_links,
        import_mode: next_import_mode,
        is_active: next_is_active,
        imap_changed,
    };

    let row = repo::update_account(db, &params).await?;
    Ok(EmailAccountView::from(row))
}

pub async fn delete_account(db: &PgPool, organization_id: Uuid, id: Uuid) -> AppResult<Value> {
    let affected = repo::delete_account(db, organization_id, id).await?;
    if affected == 0 {
        return Err(AppError::not_found("Mailbox not found"));
    }

    Ok(serde_json::json!({
        "deleted": true,
        "id": id,
    }))
}

pub async fn sync_account(db: &PgPool, organization_id: Uuid, id: Uuid) -> AppResult<Value> {
    let now = Utc::now();
    let affected = repo::touch_account_synced(db, organization_id, id, now).await?;
    if affected == 0 {
        return Err(AppError::not_found("Mailbox not found"));
    }

    Ok(serde_json::json!({
        "stored": 0,
        "lastSyncedAt": now,
        "lastError": Value::Null,
    }))
}

pub async fn oauth_url(
    db: &PgPool,
    config: &AppConfig,
    organization_id: Uuid,
    user_id: Uuid,
    raw_provider: &str,
    query: OAuthUrlQuery,
) -> AppResult<Value> {
    let provider = EmailOAuthProvider::parse(raw_provider)?;
    let (client_id, client_secret) = oauth_credentials(provider);
    if client_id.is_empty() || client_secret.is_empty() {
        return Err(AppError::bad_request(missing_oauth_config_message(
            provider,
        )));
    }

    let existing = if let Some(account_id) = query.account_id {
        Some(fetch_account(db, organization_id, account_id).await?)
    } else {
        None
    };

    let return_to = safe_return_path(query.return_to.as_deref());
    let redirect_uri = oauth_redirect_uri(config, provider);
    let exp = Utc::now().timestamp_millis() + OAUTH_STATE_TTL_MS;

    let url = match provider {
        EmailOAuthProvider::Microsoft => {
            let tenant = if existing.as_ref().and_then(|a| a.oauth_tenant.as_deref())
                == Some("consumers")
                || query.account_type.as_deref() == Some("personal")
            {
                "consumers"
            } else if existing.as_ref().and_then(|a| a.oauth_tenant.as_deref())
                == Some("organizations")
                || query.account_type.as_deref() == Some("m365")
            {
                "organizations"
            } else {
                "common"
            };

            let signed = sign_oauth_state(
                &EmailOAuthState {
                    provider,
                    org_id: organization_id,
                    user_id,
                    account_id: existing.as_ref().map(|a| a.id),
                    return_to,
                    tenant: Some(tenant.to_string()),
                    region: None,
                    exp,
                },
                &config.jwt_secret,
            );

            let mut params = vec![
                ("client_id", client_id.as_str()),
                ("response_type", "code"),
                ("redirect_uri", redirect_uri.as_str()),
                ("response_mode", "query"),
                ("scope", MS_OAUTH_SCOPES),
                ("prompt", "select_account"),
                ("state", signed.as_str()),
            ];
            let login_hint = existing.as_ref().map(|a| a.email_address.as_str());
            if let Some(hint) = login_hint {
                params.push(("login_hint", hint));
            }
            format!(
                "https://login.microsoftonline.com/{tenant}/oauth2/v2.0/authorize?{}",
                encode_form_pairs(&params)
            )
        }
        EmailOAuthProvider::Google => {
            let signed = sign_oauth_state(
                &EmailOAuthState {
                    provider,
                    org_id: organization_id,
                    user_id,
                    account_id: existing.as_ref().map(|a| a.id),
                    return_to,
                    tenant: None,
                    region: None,
                    exp,
                },
                &config.jwt_secret,
            );

            let mut params = vec![
                ("client_id", client_id.as_str()),
                ("redirect_uri", redirect_uri.as_str()),
                ("response_type", "code"),
                ("scope", GOOGLE_OAUTH_SCOPES),
                ("access_type", "offline"),
                ("prompt", "consent select_account"),
                ("include_granted_scopes", "true"),
                ("state", signed.as_str()),
            ];
            let login_hint = existing.as_ref().map(|a| a.email_address.as_str());
            if let Some(hint) = login_hint {
                params.push(("login_hint", hint));
            }
            format!(
                "https://accounts.google.com/o/oauth2/v2/auth?{}",
                encode_form_pairs(&params)
            )
        }
        EmailOAuthProvider::Zoho => {
            let existing_region = existing
                .as_ref()
                .and_then(|a| a.oauth_tenant.as_deref())
                .and_then(|t| t.split(':').next())
                .and_then(normalize_zoho_region);
            let region = query
                .region
                .as_deref()
                .and_then(normalize_zoho_region)
                .or(existing_region)
                .unwrap_or("com");
            let cfg = zoho_region_config(region);

            let signed = sign_oauth_state(
                &EmailOAuthState {
                    provider,
                    org_id: organization_id,
                    user_id,
                    account_id: existing.as_ref().map(|a| a.id),
                    return_to,
                    tenant: None,
                    region: Some(cfg.code.to_string()),
                    exp,
                },
                &config.jwt_secret,
            );

            let params = [
                ("client_id", client_id.as_str()),
                ("redirect_uri", redirect_uri.as_str()),
                ("response_type", "code"),
                ("scope", ZOHO_OAUTH_SCOPES),
                ("access_type", "offline"),
                ("prompt", "consent"),
                ("state", signed.as_str()),
            ];
            format!(
                "{}/oauth/v2/auth?{}",
                cfg.accounts_origin,
                encode_form_pairs(&params)
            )
        }
        EmailOAuthProvider::Yahoo => {
            let signed = sign_oauth_state(
                &EmailOAuthState {
                    provider,
                    org_id: organization_id,
                    user_id,
                    account_id: existing.as_ref().map(|a| a.id),
                    return_to,
                    tenant: None,
                    region: None,
                    exp,
                },
                &config.jwt_secret,
            );

            let mut params = vec![
                ("client_id", client_id.as_str()),
                ("redirect_uri", redirect_uri.as_str()),
                ("response_type", "code"),
                ("scope", YAHOO_OAUTH_SCOPES),
                ("state", signed.as_str()),
            ];
            let login_hint = existing.as_ref().map(|a| a.email_address.as_str());
            if let Some(hint) = login_hint {
                params.push(("login_hint", hint));
            }
            format!(
                "https://api.login.yahoo.com/oauth2/request_auth?{}",
                encode_form_pairs(&params)
            )
        }
    };

    Ok(serde_json::json!({ "url": url }))
}

pub async fn handle_oauth_callback(
    db: &PgPool,
    config: &AppConfig,
    raw_provider: &str,
    query: OAuthCallbackQuery,
) -> OAuthCallbackOutcome {
    let provider = match EmailOAuthProvider::parse(raw_provider) {
        Ok(p) => p,
        Err(_) => {
            return OAuthCallbackOutcome {
                redirect_url: frontend_redirect(
                    &config.frontend_url,
                    "/inbox",
                    &[("emailError", "Unsupported email OAuth provider.")],
                ),
                connected_org_id: None,
            };
        }
    };
    let label = provider.label();

    let parsed_state = query
        .state
        .as_deref()
        .and_then(|s| verify_oauth_state(s, provider, &config.jwt_secret));
    let return_path: String = parsed_state
        .as_ref()
        .map(|s| s.return_to.clone())
        .unwrap_or_else(|| "/inbox".to_string());

    if let Some(err) = query.error.as_deref() {
        let msg = query.error_description.as_deref().unwrap_or(err);
        let truncated: String = msg.chars().take(240).collect();
        return OAuthCallbackOutcome {
            redirect_url: frontend_redirect(
                &config.frontend_url,
                &return_path,
                &[("emailError", &truncated)],
            ),
            connected_org_id: None,
        };
    }

    let (Some(oauth_state), Some(code)) = (parsed_state, query.code.as_deref()) else {
        let msg = format!("{label} sign-in session expired. Please try again.");
        return OAuthCallbackOutcome {
            redirect_url: frontend_redirect(
                &config.frontend_url,
                &return_path,
                &[("emailError", &msg)],
            ),
            connected_org_id: None,
        };
    };

    match complete_oauth_callback(db, config, provider, &oauth_state, code, &query).await {
        Ok(email_address) => OAuthCallbackOutcome {
            redirect_url: frontend_redirect(
                &config.frontend_url,
                &oauth_state.return_to,
                &[("emailConnected", "1"), ("email", &email_address)],
            ),
            connected_org_id: Some(oauth_state.org_id),
        },
        Err(err) => {
            let msg: String = err.to_string().chars().take(240).collect();
            tracing::warn!(provider = provider.as_str(), error = %msg, "Email OAuth callback failed");
            OAuthCallbackOutcome {
                redirect_url: frontend_redirect(
                    &config.frontend_url,
                    &oauth_state.return_to,
                    &[("emailError", &msg)],
                ),
                connected_org_id: None,
            }
        }
    }
}

pub async fn send_email(
    db: &PgPool,
    organization_id: Uuid,
    user_id: Uuid,
    body: SendEmailDto,
) -> AppResult<Value> {
    let account = fetch_account(db, organization_id, body.account_id).await?;
    if !account.is_active {
        return Err(AppError::bad_request(
            "That mailbox is paused. Turn it back on to send.",
        ));
    }

    let to = body.to.trim().to_ascii_lowercase();
    if !is_valid_email(&to) {
        return Err(AppError::bad_request(
            "Enter a valid email address to send to.",
        ));
    }
    if to == account.email_address.to_ascii_lowercase() {
        return Err(AppError::bad_request("That is the mailbox itself."));
    }

    let subject = body.subject.trim();
    if subject.is_empty() || subject.len() > 300 {
        return Err(AppError::bad_request("Give the email a subject"));
    }

    let text = body.text.trim();
    if text.is_empty() || text.len() > 20_000 {
        return Err(AppError::bad_request("Write the email before sending"));
    }

    let lead_info: Option<(Uuid, String, Option<String>)> = if let Some(lead_id) = body.lead_id {
        let found = repo::find_lead_brief(db, organization_id, lead_id)
            .await?
            .ok_or_else(|| AppError::not_found("Lead not found"))?;
        Some(found)
    } else {
        None
    };

    let domain = account
        .email_address
        .split_once('@')
        .map(|(_, d)| d)
        .unwrap_or("localhost");
    let message_external_id = format!("<{}@{domain}>", Uuid::new_v4());
    let now = Utc::now();
    let preview: String = text.chars().take(200).collect();

    let participant_name = lead_info
        .as_ref()
        .map(|(_, name, _)| name.clone())
        .unwrap_or_else(|| to.clone());
    let participant_avatar = lead_info.as_ref().and_then(|(_, _, av)| av.clone());
    let thread_meta = match &lead_info {
        Some((lid, _, _)) => serde_json::json!({ "leadId": lid }),
        None => serde_json::json!({}),
    };
    let author_name = account
        .display_name
        .as_deref()
        .filter(|s| !s.is_empty())
        .unwrap_or(&account.email_address)
        .to_string();
    let message_meta = serde_json::json!({
        "subject": subject,
        "to": to,
    });

    let params = SendEmailRecordParams {
        organization_id,
        account_id: account.id,
        message_external_id,
        to,
        participant_name,
        participant_avatar,
        subject: subject.to_string(),
        now,
        preview,
        thread_meta,
        author_name,
        author_email: account.email_address,
        text: text.to_string(),
        sent_by_user_id: user_id,
        message_meta,
        lead_id: lead_info.map(|(lid, _, _)| lid),
    };

    let (thread_id, message_id) = repo::record_sent_email(db, &params).await?;

    Ok(serde_json::json!({
        "threadId": thread_id,
        "messageId": message_id,
        "cost": 0,
    }))
}

async fn complete_oauth_callback(
    db: &PgPool,
    config: &AppConfig,
    provider: EmailOAuthProvider,
    oauth_state: &EmailOAuthState,
    code: &str,
    query: &OAuthCallbackQuery,
) -> AppResult<String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| AppError::Internal(e.into()))?;

    let resolved = exchange_oauth_code(&client, config, provider, oauth_state, code, query).await?;

    let existing_id: Option<Uuid> = if let Some(aid) = oauth_state.account_id {
        repo::find_account_id_by_id(db, oauth_state.org_id, aid).await?
    } else {
        None
    };

    let target_id = match existing_id {
        Some(id) => Some(id),
        None => {
            repo::find_account_id_by_email(db, oauth_state.org_id, &resolved.email_address).await?
        }
    };

    if let Some(account_id) = target_id {
        repo::update_oauth_account(
            db,
            account_id,
            oauth_state.org_id,
            provider.auth_type(),
            &resolved,
        )
        .await?;
    } else {
        repo::insert_oauth_account(
            db,
            oauth_state.org_id,
            oauth_state.user_id,
            provider.auth_type(),
            &resolved,
        )
        .await?;
    }

    Ok(resolved.email_address)
}

async fn exchange_oauth_code(
    client: &reqwest::Client,
    config: &AppConfig,
    provider: EmailOAuthProvider,
    oauth_state: &EmailOAuthState,
    code: &str,
    query: &OAuthCallbackQuery,
) -> AppResult<ResolvedOAuthMailbox> {
    let (client_id, client_secret) = oauth_credentials(provider);
    if client_id.is_empty() || client_secret.is_empty() {
        return Err(AppError::bad_request(missing_oauth_config_message(
            provider,
        )));
    }
    let redirect_uri = oauth_redirect_uri(config, provider);

    match provider {
        EmailOAuthProvider::Microsoft => {
            let tenant = oauth_state.tenant.as_deref().unwrap_or("common");
            let form_body = encode_form_pairs(&[
                ("client_id", client_id.as_str()),
                ("client_secret", client_secret.as_str()),
                ("scope", MS_OAUTH_SCOPES),
                ("grant_type", "authorization_code"),
                ("code", code),
                ("redirect_uri", redirect_uri.as_str()),
            ]);
            let resp: OAuthTokenResponse = client
                .post(format!(
                    "https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token"
                ))
                .header("Content-Type", "application/x-www-form-urlencoded")
                .body(form_body)
                .send()
                .await
                .map_err(|e| AppError::bad_request(format!("Microsoft token request failed: {e}")))?
                .json()
                .await
                .map_err(|e| {
                    AppError::bad_request(format!("Invalid Microsoft token response: {e}"))
                })?;

            let access_token = extract_access_token(&resp, "Microsoft")?;
            let claims = resp.id_token.as_deref().and_then(decode_jwt_payload);
            let email = claims
                .as_ref()
                .and_then(|c| {
                    c.get("preferred_username")
                        .or_else(|| c.get("email"))
                        .or_else(|| c.get("upn"))
                        .and_then(Value::as_str)
                })
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| is_valid_email(s))
                .ok_or_else(|| {
                    AppError::bad_request(
                        "Microsoft did not return a valid email address for that account.",
                    )
                })?;
            let display_name = claims
                .as_ref()
                .and_then(|c| c.get("name"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.chars().take(200).collect());
            let expires_at =
                Utc::now() + Duration::seconds(resp.expires_in.unwrap_or(3600).max(60));

            Ok(ResolvedOAuthMailbox {
                email_address: email,
                display_name,
                imap_host: MS_IMAP_HOST.into(),
                imap_port: 993,
                imap_secure: true,
                smtp_host: MS_SMTP_HOST.into(),
                smtp_port: 587,
                smtp_secure: false,
                access_token,
                refresh_token: resp.refresh_token,
                expires_at,
                oauth_tenant: Some(tenant.to_string()),
            })
        }
        EmailOAuthProvider::Google => {
            let form_body = encode_form_pairs(&[
                ("client_id", client_id.as_str()),
                ("client_secret", client_secret.as_str()),
                ("grant_type", "authorization_code"),
                ("code", code),
                ("redirect_uri", redirect_uri.as_str()),
            ]);
            let resp: OAuthTokenResponse = client
                .post("https://oauth2.googleapis.com/token")
                .header("Content-Type", "application/x-www-form-urlencoded")
                .body(form_body)
                .send()
                .await
                .map_err(|e| AppError::bad_request(format!("Google token request failed: {e}")))?
                .json()
                .await
                .map_err(|e| {
                    AppError::bad_request(format!("Invalid Google token response: {e}"))
                })?;

            let access_token = extract_access_token(&resp, "Google")?;
            let claims = resp.id_token.as_deref().and_then(decode_jwt_payload);
            let mut email = claims
                .as_ref()
                .and_then(|c| c.get("email"))
                .and_then(Value::as_str)
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| is_valid_email(s));
            let mut display_name: Option<String> = claims
                .as_ref()
                .and_then(|c| c.get("name"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.chars().take(200).collect());

            if email.is_none() {
                if let Ok(info) = client
                    .get("https://www.googleapis.com/oauth2/v3/userinfo")
                    .bearer_auth(&access_token)
                    .send()
                    .await
                {
                    if let Ok(json) = info.json::<Value>().await {
                        email = json
                            .get("email")
                            .and_then(Value::as_str)
                            .map(|s| s.trim().to_ascii_lowercase())
                            .filter(|s| is_valid_email(s));
                        if display_name.is_none() {
                            display_name = json
                                .get("name")
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .map(|s| s.chars().take(200).collect());
                        }
                    }
                }
            }

            let email = email.ok_or_else(|| {
                AppError::bad_request(
                    "Google did not return a valid email address for that account.",
                )
            })?;
            let expires_at =
                Utc::now() + Duration::seconds(resp.expires_in.unwrap_or(3600).max(60));

            Ok(ResolvedOAuthMailbox {
                email_address: email,
                display_name,
                imap_host: GOOGLE_IMAP_HOST.into(),
                imap_port: 993,
                imap_secure: true,
                smtp_host: GOOGLE_SMTP_HOST.into(),
                smtp_port: 465,
                smtp_secure: true,
                access_token,
                refresh_token: resp.refresh_token,
                expires_at,
                oauth_tenant: None,
            })
        }
        EmailOAuthProvider::Zoho => {
            let region = query
                .accounts_server
                .as_deref()
                .and_then(region_from_zoho_accounts_server)
                .or_else(|| query.location.as_deref().and_then(normalize_zoho_region))
                .or_else(|| {
                    oauth_state
                        .region
                        .as_deref()
                        .and_then(normalize_zoho_region)
                })
                .unwrap_or("com");
            let cfg = zoho_region_config(region);

            let form_body = encode_form_pairs(&[
                ("client_id", client_id.as_str()),
                ("client_secret", client_secret.as_str()),
                ("grant_type", "authorization_code"),
                ("code", code),
                ("redirect_uri", redirect_uri.as_str()),
            ]);
            let resp: OAuthTokenResponse = client
                .post(format!("{}/oauth/v2/token", cfg.accounts_origin))
                .header("Content-Type", "application/x-www-form-urlencoded")
                .body(form_body)
                .send()
                .await
                .map_err(|e| AppError::bad_request(format!("Zoho token request failed: {e}")))?
                .json()
                .await
                .map_err(|e| AppError::bad_request(format!("Invalid Zoho token response: {e}")))?;

            let access_token = extract_access_token(&resp, "Zoho")?;
            let acct_json: Value = client
                .get(format!("{}/api/accounts", cfg.mail_origin))
                .header("Authorization", format!("Zoho-oauthtoken {access_token}"))
                .send()
                .await
                .map_err(|e| AppError::bad_request(format!("Zoho account lookup failed: {e}")))?
                .json()
                .await
                .map_err(|e| {
                    AppError::bad_request(format!("Invalid Zoho account response: {e}"))
                })?;

            let list = acct_json
                .get("data")
                .and_then(Value::as_array)
                .ok_or_else(|| {
                    AppError::bad_request(
                        "Zoho did not return a Zoho Mail account for that sign-in.",
                    )
                })?;
            let primary = list
                .iter()
                .find(|a| a.get("isPrimary").and_then(Value::as_bool) == Some(true))
                .or_else(|| list.first())
                .ok_or_else(|| {
                    AppError::bad_request(
                        "Zoho did not return a Zoho Mail account for that sign-in.",
                    )
                })?;

            let zoho_account_id = primary
                .get("accountId")
                .and_then(|v| {
                    v.as_str()
                        .map(ToString::to_string)
                        .or_else(|| v.as_i64().map(|n| n.to_string()))
                })
                .ok_or_else(|| {
                    AppError::bad_request("Zoho did not return a Zoho Mail account ID.")
                })?;

            let email = primary
                .get("primaryEmailAddress")
                .or_else(|| primary.get("mailboxAddress"))
                .or_else(|| primary.get("incomingUserName"))
                .and_then(Value::as_str)
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| is_valid_email(s))
                .ok_or_else(|| {
                    AppError::bad_request(
                        "Zoho did not return a valid email address for that account.",
                    )
                })?;

            let display_name = primary
                .get("accountDisplayName")
                .or_else(|| primary.get("displayName"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.chars().take(200).collect());

            let is_personal_zoho = email
                .split_once('@')
                .map(|(_, d)| d.starts_with("zoho.") || d.starts_with("zohomail."))
                .unwrap_or(false);
            let imap_host = if is_personal_zoho {
                cfg.imap_host
            } else {
                cfg.imap_pro_host
            };
            let expires_at =
                Utc::now() + Duration::seconds(resp.expires_in.unwrap_or(3600).max(60));

            Ok(ResolvedOAuthMailbox {
                email_address: email,
                display_name,
                imap_host: imap_host.into(),
                imap_port: 993,
                imap_secure: true,
                smtp_host: cfg.smtp_host.into(),
                smtp_port: 465,
                smtp_secure: true,
                access_token,
                refresh_token: resp.refresh_token,
                expires_at,
                oauth_tenant: Some(format!("{}:{zoho_account_id}", cfg.code)),
            })
        }
        EmailOAuthProvider::Yahoo => {
            let basic = STANDARD.encode(format!("{client_id}:{client_secret}"));
            let form_body = encode_form_pairs(&[
                ("grant_type", "authorization_code"),
                ("code", code),
                ("redirect_uri", redirect_uri.as_str()),
            ]);
            let resp: OAuthTokenResponse = client
                .post("https://api.login.yahoo.com/oauth2/get_token")
                .header("Authorization", format!("Basic {basic}"))
                .header("Content-Type", "application/x-www-form-urlencoded")
                .body(form_body)
                .send()
                .await
                .map_err(|e| AppError::bad_request(format!("Yahoo token request failed: {e}")))?
                .json()
                .await
                .map_err(|e| AppError::bad_request(format!("Invalid Yahoo token response: {e}")))?;

            let access_token = extract_access_token(&resp, "Yahoo")?;
            let claims = resp.id_token.as_deref().and_then(decode_jwt_payload);
            let mut email = claims
                .as_ref()
                .and_then(|c| c.get("email"))
                .and_then(Value::as_str)
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| is_valid_email(s));
            let mut display_name: Option<String> = claims
                .as_ref()
                .and_then(|c| c.get("name"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.chars().take(200).collect());

            if email.is_none() {
                if let Ok(info) = client
                    .get("https://api.login.yahoo.com/openid/v1/userinfo")
                    .bearer_auth(&access_token)
                    .send()
                    .await
                {
                    if let Ok(json) = info.json::<Value>().await {
                        email = json
                            .get("email")
                            .and_then(Value::as_str)
                            .map(|s| s.trim().to_ascii_lowercase())
                            .filter(|s| is_valid_email(s));
                        if display_name.is_none() {
                            display_name = json
                                .get("name")
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .map(|s| s.chars().take(200).collect());
                        }
                    }
                }
            }

            let email = email.ok_or_else(|| {
                AppError::bad_request(
                    "Yahoo did not return a valid email address for that account.",
                )
            })?;
            let expires_at =
                Utc::now() + Duration::seconds(resp.expires_in.unwrap_or(3600).max(60));

            Ok(ResolvedOAuthMailbox {
                email_address: email,
                display_name,
                imap_host: YAHOO_IMAP_HOST.into(),
                imap_port: 993,
                imap_secure: true,
                smtp_host: YAHOO_SMTP_HOST.into(),
                smtp_port: 465,
                smtp_secure: true,
                access_token,
                refresh_token: resp.refresh_token,
                expires_at,
                oauth_tenant: None,
            })
        }
    }
}

async fn fetch_account(db: &PgPool, organization_id: Uuid, id: Uuid) -> AppResult<EmailAccountRow> {
    repo::find_account(db, organization_id, id)
        .await?
        .ok_or_else(|| AppError::not_found("Mailbox not found"))
}

fn zoho_region_config(code: &str) -> &'static ZohoRegionConfig {
    let normalized = normalize_zoho_region(code).unwrap_or("com");
    ZOHO_REGIONS
        .iter()
        .find(|r| r.code == normalized)
        .unwrap_or(&ZOHO_REGIONS[0])
}

fn normalize_zoho_region(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "us" | "com" => Some("com"),
        "eu" => Some("eu"),
        "in" => Some("in"),
        "au" | "com.au" => Some("com.au"),
        "jp" => Some("jp"),
        "ca" => Some("ca"),
        _ => None,
    }
}

fn region_from_zoho_accounts_server(raw: &str) -> Option<&'static str> {
    let normalized = raw.trim().trim_end_matches('/').to_ascii_lowercase();
    ZOHO_REGIONS
        .iter()
        .find(|r| r.accounts_origin == normalized)
        .map(|r| r.code)
}

fn extract_access_token(resp: &OAuthTokenResponse, label: &str) -> AppResult<String> {
    if let Some(err) = resp.error.as_deref() {
        let detail = resp.error_description.as_deref().unwrap_or(err);
        return Err(AppError::bad_request(format!(
            "{label} OAuth error: {detail}"
        )));
    }
    resp.access_token
        .clone()
        .filter(|t| !t.is_empty())
        .ok_or_else(|| AppError::bad_request(format!("{label} did not return an access token.")))
}

fn oauth_credentials(provider: EmailOAuthProvider) -> (String, String) {
    let get_env = |key: &str| {
        env::var(key)
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
    };
    match provider {
        EmailOAuthProvider::Microsoft => (
            get_env("MICROSOFT_EMAIL_CLIENT_ID").unwrap_or_default(),
            get_env("MICROSOFT_EMAIL_CLIENT_SECRET").unwrap_or_default(),
        ),
        EmailOAuthProvider::Google => (
            get_env("GOOGLE_EMAIL_CLIENT_ID")
                .or_else(|| get_env("GOOGLE_CLIENT_ID"))
                .unwrap_or_default(),
            get_env("GOOGLE_EMAIL_CLIENT_SECRET")
                .or_else(|| get_env("GOOGLE_CLIENT_SECRET"))
                .unwrap_or_default(),
        ),
        EmailOAuthProvider::Zoho => (
            get_env("ZOHO_EMAIL_CLIENT_ID").unwrap_or_default(),
            get_env("ZOHO_EMAIL_CLIENT_SECRET").unwrap_or_default(),
        ),
        EmailOAuthProvider::Yahoo => (
            get_env("YAHOO_EMAIL_CLIENT_ID").unwrap_or_default(),
            get_env("YAHOO_EMAIL_CLIENT_SECRET").unwrap_or_default(),
        ),
    }
}

fn missing_oauth_config_message(provider: EmailOAuthProvider) -> &'static str {
    match provider {
        EmailOAuthProvider::Microsoft => {
            "Microsoft OAuth is not configured on the server yet. Set MICROSOFT_EMAIL_CLIENT_ID and MICROSOFT_EMAIL_CLIENT_SECRET in .env."
        }
        EmailOAuthProvider::Google => {
            "Google email OAuth is not configured on the server yet. Set GOOGLE_EMAIL_CLIENT_ID and GOOGLE_EMAIL_CLIENT_SECRET (or GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET) in .env."
        }
        EmailOAuthProvider::Zoho => {
            "Zoho Mail OAuth is not configured on the server yet. Set ZOHO_EMAIL_CLIENT_ID and ZOHO_EMAIL_CLIENT_SECRET in .env."
        }
        EmailOAuthProvider::Yahoo => {
            "Yahoo Mail OAuth is not configured on the server yet. Set YAHOO_EMAIL_CLIENT_ID and YAHOO_EMAIL_CLIENT_SECRET in .env."
        }
    }
}

fn oauth_redirect_uri(config: &AppConfig, provider: EmailOAuthProvider) -> String {
    let env_key = format!(
        "{}_EMAIL_REDIRECT_URI",
        provider.as_str().to_ascii_uppercase()
    );
    if let Ok(explicit) = env::var(&env_key) {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    format!(
        "{}/{}/inbox/email/oauth/{}/callback",
        config.api_url.trim_end_matches('/'),
        config.api_prefix.trim_matches('/'),
        provider.as_str()
    )
}

fn safe_return_path(raw: Option<&str>) -> String {
    match raw {
        Some(path) if path.starts_with('/') && !path.starts_with("//") => {
            path.chars().take(200).collect()
        }
        _ => "/inbox".to_string(),
    }
}

fn frontend_redirect(frontend_url: &str, path: &str, params: &[(&str, &str)]) -> String {
    let safe_path = safe_return_path(Some(path));
    let base = format!("{}{}", frontend_url.trim_end_matches('/'), safe_path);
    let non_empty: Vec<(&str, &str)> = params
        .iter()
        .copied()
        .filter(|(_, v)| !v.is_empty())
        .collect();
    if non_empty.is_empty() {
        base
    } else {
        let sep = if base.contains('?') { '&' } else { '?' };
        format!("{base}{sep}{}", encode_form_pairs(&non_empty))
    }
}

fn sign_oauth_state(payload: &EmailOAuthState, secret: &str) -> String {
    let json = serde_json::to_vec(payload).unwrap_or_default();
    let encoded = URL_SAFE_NO_PAD.encode(json);
    let mut mac =
        HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC accepts keys of any size");
    mac.update(encoded.as_bytes());
    let sig = URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());
    format!("{encoded}.{sig}")
}

fn verify_oauth_state(
    state: &str,
    expected_provider: EmailOAuthProvider,
    secret: &str,
) -> Option<EmailOAuthState> {
    let (encoded, sig) = state.split_once('.')?;
    if encoded.is_empty() || sig.is_empty() {
        return None;
    }
    let sig_bytes = URL_SAFE_NO_PAD.decode(sig).ok()?;
    let mut mac = HmacSha256::new_from_slice(secret.as_bytes()).ok()?;
    mac.update(encoded.as_bytes());
    mac.verify_slice(&sig_bytes).ok()?;

    let payload_bytes = URL_SAFE_NO_PAD.decode(encoded).ok()?;
    let parsed: EmailOAuthState = serde_json::from_slice(&payload_bytes).ok()?;
    if parsed.exp < Utc::now().timestamp_millis() {
        return None;
    }
    if parsed.provider != expected_provider {
        return None;
    }
    Some(parsed)
}

fn decode_jwt_payload(token: &str) -> Option<Value> {
    let mut parts = token.split('.');
    let _header = parts.next()?;
    let payload = parts.next()?;
    let decoded = URL_SAFE_NO_PAD.decode(payload).ok()?;
    serde_json::from_slice(&decoded).ok()
}

fn normalize_import_mode(raw: Option<&str>) -> &'static str {
    match raw.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
        Some("all") => "all",
        _ => "replies",
    }
}

fn is_valid_email(value: &str) -> bool {
    let Some((local, domain)) = value.split_once('@') else {
        return false;
    };
    !local.is_empty()
        && !domain.is_empty()
        && domain.contains('.')
        && !value.chars().any(char::is_whitespace)
}

fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char);
            }
            _ => {
                out.push('%');
                out.push_str(&format!("{byte:02X}"));
            }
        }
    }
    out
}

fn encode_form_pairs(pairs: &[(&str, &str)]) -> String {
    pairs
        .iter()
        .map(|(k, v)| format!("{}={}", percent_encode(k), percent_encode(v)))
        .collect::<Vec<_>>()
        .join("&")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn oauth_state_signs_and_verifies_roundtrip() {
        let secret = "test-jwt-secret";
        let state = EmailOAuthState {
            provider: EmailOAuthProvider::Zoho,
            org_id: Uuid::new_v4(),
            user_id: Uuid::new_v4(),
            account_id: None,
            return_to: "/inbox".into(),
            tenant: None,
            region: Some("eu".into()),
            exp: Utc::now().timestamp_millis() + 60_000,
        };
        let signed = sign_oauth_state(&state, secret);
        let verified = verify_oauth_state(&signed, EmailOAuthProvider::Zoho, secret)
            .expect("state should verify");
        assert_eq!(verified.org_id, state.org_id);
        assert_eq!(verified.region.as_deref(), Some("eu"));

        // Wrong provider or secret must fail.
        assert!(verify_oauth_state(&signed, EmailOAuthProvider::Google, secret).is_none());
        assert!(verify_oauth_state(&signed, EmailOAuthProvider::Zoho, "other-secret").is_none());
    }

    #[test]
    fn oauth_state_rejects_expired() {
        let secret = "test-jwt-secret";
        let state = EmailOAuthState {
            provider: EmailOAuthProvider::Microsoft,
            org_id: Uuid::new_v4(),
            user_id: Uuid::new_v4(),
            account_id: None,
            return_to: "/inbox".into(),
            tenant: Some("common".into()),
            region: None,
            exp: Utc::now().timestamp_millis() - 1_000,
        };
        let signed = sign_oauth_state(&state, secret);
        assert!(verify_oauth_state(&signed, EmailOAuthProvider::Microsoft, secret).is_none());
    }

    #[test]
    fn zoho_regions_normalize_correctly() {
        assert_eq!(normalize_zoho_region("us"), Some("com"));
        assert_eq!(normalize_zoho_region("eu"), Some("eu"));
        assert_eq!(normalize_zoho_region("in"), Some("in"));
        assert_eq!(normalize_zoho_region("au"), Some("com.au"));
        assert_eq!(normalize_zoho_region("com.au"), Some("com.au"));
        assert_eq!(normalize_zoho_region("jp"), Some("jp"));
        assert_eq!(normalize_zoho_region("ca"), Some("ca"));
        assert_eq!(
            region_from_zoho_accounts_server("https://accounts.zohocloud.ca/"),
            Some("ca")
        );
    }

    #[test]
    fn form_encoding_escapes_special_characters() {
        let encoded = encode_form_pairs(&[
            ("scope", "openid email https://mail.google.com/"),
            ("state", "a.b_c-d"),
        ]);
        assert_eq!(
            encoded,
            "scope=openid%20email%20https%3A%2F%2Fmail.google.com%2F&state=a.b_c-d"
        );
    }
}
