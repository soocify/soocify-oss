use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

use crate::error::{AppError, AppResult};

use super::dto::EmailAccountView;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EmailOAuthProvider {
    Microsoft,
    Google,
    Zoho,
    Yahoo,
}

impl EmailOAuthProvider {
    pub fn parse(raw: &str) -> AppResult<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "microsoft" => Ok(Self::Microsoft),
            "google" => Ok(Self::Google),
            "zoho" => Ok(Self::Zoho),
            "yahoo" => Ok(Self::Yahoo),
            _ => Err(AppError::bad_request(format!(
                "Unsupported email OAuth provider \"{raw}\"."
            ))),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Microsoft => "microsoft",
            Self::Google => "google",
            Self::Zoho => "zoho",
            Self::Yahoo => "yahoo",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Microsoft => "Microsoft",
            Self::Google => "Google",
            Self::Zoho => "Zoho",
            Self::Yahoo => "Yahoo",
        }
    }

    pub fn auth_type(self) -> &'static str {
        match self {
            Self::Microsoft => "oauth_microsoft",
            Self::Google => "oauth_google",
            Self::Zoho => "oauth_zoho",
            Self::Yahoo => "oauth_yahoo",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ZohoRegionConfig {
    pub code: &'static str,
    pub accounts_origin: &'static str,
    pub mail_origin: &'static str,
    pub imap_host: &'static str,
    pub imap_pro_host: &'static str,
    pub smtp_host: &'static str,
}

pub const ZOHO_REGIONS: &[ZohoRegionConfig] = &[
    ZohoRegionConfig {
        code: "com",
        accounts_origin: "https://accounts.zoho.com",
        mail_origin: "https://mail.zoho.com",
        imap_host: "imap.zoho.com",
        imap_pro_host: "imappro.zoho.com",
        smtp_host: "smtp.zoho.com",
    },
    ZohoRegionConfig {
        code: "eu",
        accounts_origin: "https://accounts.zoho.eu",
        mail_origin: "https://mail.zoho.eu",
        imap_host: "imap.zoho.eu",
        imap_pro_host: "imappro.zoho.eu",
        smtp_host: "smtp.zoho.eu",
    },
    ZohoRegionConfig {
        code: "in",
        accounts_origin: "https://accounts.zoho.in",
        mail_origin: "https://mail.zoho.in",
        imap_host: "imap.zoho.in",
        imap_pro_host: "imappro.zoho.in",
        smtp_host: "smtp.zoho.in",
    },
    ZohoRegionConfig {
        code: "com.au",
        accounts_origin: "https://accounts.zoho.com.au",
        mail_origin: "https://mail.zoho.com.au",
        imap_host: "imap.zoho.com.au",
        imap_pro_host: "imappro.zoho.com.au",
        smtp_host: "smtp.zoho.com.au",
    },
    ZohoRegionConfig {
        code: "jp",
        accounts_origin: "https://accounts.zoho.jp",
        mail_origin: "https://mail.zoho.jp",
        imap_host: "imap.zoho.jp",
        imap_pro_host: "imappro.zoho.jp",
        smtp_host: "smtp.zoho.jp",
    },
    ZohoRegionConfig {
        code: "ca",
        accounts_origin: "https://accounts.zohocloud.ca",
        mail_origin: "https://mail.zohocloud.ca",
        imap_host: "imap.zohocloud.ca",
        imap_pro_host: "imappro.zohocloud.ca",
        smtp_host: "smtp.zohocloud.ca",
    },
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmailOAuthState {
    pub provider: EmailOAuthProvider,
    pub org_id: Uuid,
    pub user_id: Uuid,
    pub account_id: Option<Uuid>,
    pub return_to: String,
    pub tenant: Option<String>,
    pub region: Option<String>,
    pub exp: i64,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct EmailAccountRow {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub email_address: String,
    pub display_name: Option<String>,
    pub auth_type: String,
    pub imap_host: String,
    pub imap_port: i32,
    pub imap_secure: bool,
    pub imap_user: String,
    pub imap_password: Option<String>,
    pub smtp_host: String,
    pub smtp_port: i32,
    pub smtp_secure: bool,
    pub smtp_user: String,
    pub smtp_password: Option<String>,
    pub oauth_refresh_token: Option<String>,
    pub oauth_tenant: Option<String>,
    pub signature: Option<String>,
    pub signature_links: Value,
    pub import_mode: String,
    pub is_active: bool,
    pub last_synced_at: Option<DateTime<Utc>>,
    pub last_error: Option<String>,
    pub history_import: Option<Value>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl From<EmailAccountRow> for EmailAccountView {
    fn from(r: EmailAccountRow) -> Self {
        let has_password = r.imap_password.as_deref().is_some_and(|s| !s.is_empty())
            || r.oauth_refresh_token
                .as_deref()
                .is_some_and(|s| !s.is_empty());
        let signature_links = if r.signature_links.is_array() {
            r.signature_links
        } else {
            Value::Array(Vec::new())
        };
        Self {
            id: r.id,
            organization_id: r.organization_id,
            email_address: r.email_address,
            display_name: r.display_name,
            auth_type: r.auth_type,
            imap_host: r.imap_host,
            imap_port: r.imap_port,
            imap_secure: r.imap_secure,
            imap_user: r.imap_user,
            smtp_host: r.smtp_host,
            smtp_port: r.smtp_port,
            smtp_secure: r.smtp_secure,
            smtp_user: r.smtp_user,
            has_password,
            signature: r.signature,
            signature_links,
            import_mode: r.import_mode,
            is_active: r.is_active,
            last_synced_at: r.last_synced_at,
            last_error: r.last_error,
            history_import: r.history_import,
            created_at: r.created_at,
            updated_at: r.updated_at,
        }
    }
}

#[derive(Debug, Clone)]
pub struct ResolvedOAuthMailbox {
    pub email_address: String,
    pub display_name: Option<String>,
    pub imap_host: String,
    pub imap_port: i32,
    pub imap_secure: bool,
    pub smtp_host: String,
    pub smtp_port: i32,
    pub smtp_secure: bool,
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub expires_at: DateTime<Utc>,
    pub oauth_tenant: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct OAuthTokenResponse {
    pub access_token: Option<String>,
    pub refresh_token: Option<String>,
    pub expires_in: Option<i64>,
    pub id_token: Option<String>,
    pub error: Option<String>,
    pub error_description: Option<String>,
}

#[derive(Debug, Clone)]
pub struct CreateEmailAccountParams {
    pub organization_id: Uuid,
    pub email_address: String,
    pub display_name: Option<String>,
    pub imap_host: String,
    pub imap_port: i32,
    pub imap_secure: bool,
    pub imap_user: String,
    pub imap_password: Option<String>,
    pub smtp_host: String,
    pub smtp_port: i32,
    pub smtp_secure: bool,
    pub smtp_user: String,
    pub smtp_password: Option<String>,
    pub signature: Option<String>,
    pub signature_links: Value,
    pub import_mode: &'static str,
    pub created_by_user_id: Uuid,
}

#[derive(Debug, Clone)]
pub struct UpdateEmailAccountParams {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub display_name: Option<String>,
    pub imap_host: String,
    pub imap_port: i32,
    pub imap_secure: bool,
    pub imap_user: String,
    pub imap_password: Option<String>,
    pub smtp_host: String,
    pub smtp_port: i32,
    pub smtp_secure: bool,
    pub smtp_user: String,
    pub smtp_password: Option<String>,
    pub signature: Option<String>,
    pub signature_links: Value,
    pub import_mode: String,
    pub is_active: bool,
    pub imap_changed: bool,
}

#[derive(Debug, Clone)]
pub struct SendEmailRecordParams {
    pub organization_id: Uuid,
    pub account_id: Uuid,
    pub message_external_id: String,
    pub to: String,
    pub participant_name: String,
    pub participant_avatar: Option<String>,
    pub subject: String,
    pub now: DateTime<Utc>,
    pub preview: String,
    pub thread_meta: Value,
    pub author_name: String,
    pub author_email: String,
    pub text: String,
    pub sent_by_user_id: Uuid,
    pub message_meta: Value,
    pub lead_id: Option<Uuid>,
}

#[derive(Debug, Clone)]
pub struct OAuthCallbackOutcome {
    pub redirect_url: String,
    pub connected_org_id: Option<Uuid>,
}
