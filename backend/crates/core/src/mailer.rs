//! Async SMTP email delivery, `email_logs` persistence, open-tracking pixel
//! injection, and HTML email templates.
//!
//! Uses `lettre` over `tokio1-rustls-tls`. When SMTP is not configured in the
//! environment, outbound emails are recorded as `skipped` and logged cleanly so
//! local / self-hosted development installs never crash.

use std::time::Duration;

use lettre::{
    message::{header::ContentType, Mailbox, MultiPart, SinglePart},
    transport::smtp::authentication::Credentials,
    AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor,
};
use serde::Serialize;
use serde_json::Value;
use sqlx::PgPool;
use uuid::Uuid;

use crate::{
    error::{AppError, AppResult},
    modules::email_log::inject_pixel,
};

const DEFAULT_SMTP_PORT: u16 = 587;
const DEFAULT_SMTP_SECURE_PORT: u16 = 465;
const DEFAULT_FROM_EMAIL: &str = "noreply@soocify.local";
const DEFAULT_FROM_NAME: &str = "Soocify";
const SMTP_TIMEOUT_SECS: u64 = 15;

/// Outbound SMTP transport configuration parsed from environment variables.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SmtpConfig {
    pub host: String,
    pub port: u16,
    pub user: Option<String>,
    pub pass: Option<String>,
    pub from_email: String,
    pub from_name: String,
    /// `true` uses implicit TLS (typically port 465); `false` uses STARTTLS relay (port 587).
    pub secure: bool,
}

impl SmtpConfig {
    /// Reads SMTP configuration from process environment variables.
    ///
    /// Returns `None` if `SMTP_HOST` is missing or empty.
    pub fn from_env() -> Option<Self> {
        Self::from_lookup(|key| std::env::var(key).ok())
    }

    /// Reads SMTP configuration using a custom key lookup (useful for testing or DB overrides).
    pub fn from_lookup<F>(lookup: F) -> Option<Self>
    where
        F: Fn(&str) -> Option<String>,
    {
        let get = |key: &str| -> Option<String> {
            lookup(key)
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
        };

        let host = get("SMTP_HOST")?;

        let explicit_secure = get("SMTP_SECURE").and_then(|v| parse_bool_flag(&v));
        let explicit_port = get("SMTP_PORT").and_then(|v| v.parse::<u16>().ok());

        let port = match (explicit_port, explicit_secure) {
            (Some(p), _) => p,
            (None, Some(true)) => DEFAULT_SMTP_SECURE_PORT,
            (None, _) => DEFAULT_SMTP_PORT,
        };

        let secure = explicit_secure.unwrap_or(port == DEFAULT_SMTP_SECURE_PORT);

        let user = get("SMTP_USER");
        let pass = get("SMTP_PASS").or_else(|| get("SMTP_PASSWORD"));
        let from_email = get("SMTP_FROM")
            .or_else(|| get("EMAIL_FROM"))
            .unwrap_or_else(|| DEFAULT_FROM_EMAIL.to_string());
        let from_name = get("SMTP_FROM_NAME").unwrap_or_else(|| DEFAULT_FROM_NAME.to_string());

        Some(Self {
            host,
            port,
            user,
            pass,
            from_email,
            from_name,
            secure,
        })
    }

    fn sender_mailbox(&self) -> AppResult<Mailbox> {
        let clean_name = sanitize_header(&self.from_name);
        let clean_email = sanitize_header(&self.from_email);
        let address = clean_email.parse().map_err(|err| {
            AppError::Internal(anyhow::anyhow!(
                "Invalid SMTP_FROM email address '{clean_email}': {err}"
            ))
        })?;
        let display_name = if clean_name.is_empty() {
            None
        } else {
            Some(clean_name)
        };
        Ok(Mailbox::new(display_name, address))
    }
}

/// Parameters for sending and logging an outbound email.
#[derive(Debug, Clone, Default)]
pub struct SendEmailParams {
    pub to: String,
    pub subject: String,
    pub html: Option<String>,
    pub text: Option<String>,
    pub template: Option<String>,
    pub category: Option<String>,
    pub organization_id: Option<Uuid>,
    pub user_id: Option<Uuid>,
    pub related_type: Option<String>,
    pub related_id: Option<Uuid>,
    pub metadata: Option<Value>,
}

/// Final delivery status stored in `email_logs.status`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum EmailDeliveryStatus {
    Sent,
    Skipped,
    Failed,
}

impl EmailDeliveryStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Sent => "sent",
            Self::Skipped => "skipped",
            Self::Failed => "failed",
        }
    }
}

/// Result returned by [`send_email`] and [`send_email_with_config`].
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EmailSendResult {
    pub log_id: Option<Uuid>,
    pub status: EmailDeliveryStatus,
    pub sent: bool,
    pub error: Option<String>,
}

/// Rendered email content produced by template helper functions.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RenderedEmail {
    pub subject: String,
    pub html: String,
    pub text: String,
}

/// Single metric row rendered in [`render_performance_report_email`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PerformanceMetric {
    pub label: String,
    pub value: String,
}

fn parse_bool_flag(raw: &str) -> Option<bool> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "true" | "1" | "yes" | "on" => Some(true),
        "false" | "0" | "no" | "off" => Some(false),
        _ => None,
    }
}

fn sanitize_header(input: &str) -> String {
    input
        .chars()
        .filter(|&c| c != '\r' && c != '\n')
        .collect::<String>()
        .trim()
        .to_string()
}

fn build_transport(cfg: &SmtpConfig) -> AppResult<AsyncSmtpTransport<Tokio1Executor>> {
    let builder = if cfg.secure {
        AsyncSmtpTransport::<Tokio1Executor>::relay(&cfg.host)
    } else {
        AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(&cfg.host)
    }
    .map_err(|err| {
        AppError::Internal(anyhow::anyhow!(
            "Failed to configure SMTP transport for '{}': {err}",
            cfg.host
        ))
    })?;

    let mut builder = builder
        .port(cfg.port)
        .timeout(Some(Duration::from_secs(SMTP_TIMEOUT_SECS)));

    if let (Some(user), Some(pass)) = (cfg.user.as_deref(), cfg.pass.as_deref()) {
        builder = builder.credentials(Credentials::new(user.to_string(), pass.to_string()));
    }

    Ok(builder.build())
}

fn build_message(
    cfg: &SmtpConfig,
    to: &str,
    subject: &str,
    html: Option<&str>,
    text: Option<&str>,
) -> AppResult<Message> {
    let from = cfg.sender_mailbox()?;
    let clean_to = sanitize_header(to);
    let to_mailbox: Mailbox = clean_to.parse().map_err(|err| {
        AppError::bad_request(format!("Invalid recipient email '{clean_to}': {err}"))
    })?;
    let clean_subject = sanitize_header(subject);

    let builder = Message::builder()
        .from(from)
        .to(to_mailbox)
        .subject(clean_subject);

    let message = match (html, text) {
        (Some(html_body), Some(text_body)) => builder.multipart(MultiPart::alternative_plain_html(
            text_body.to_string(),
            html_body.to_string(),
        )),
        (Some(html_body), None) => builder.singlepart(
            SinglePart::builder()
                .header(ContentType::TEXT_HTML)
                .body(html_body.to_string()),
        ),
        (None, Some(text_body)) => builder.singlepart(
            SinglePart::builder()
                .header(ContentType::TEXT_PLAIN)
                .body(text_body.to_string()),
        ),
        (None, None) => builder.singlepart(
            SinglePart::builder()
                .header(ContentType::TEXT_PLAIN)
                .body(String::new()),
        ),
    }
    .map_err(|err| AppError::Internal(anyhow::anyhow!("Failed to build email message: {err}")))?;

    Ok(message)
}

async fn open_email_log(db: &PgPool, params: &SendEmailParams) -> Option<Uuid> {
    let category = params
        .category
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("transactional");
    let recipient: String = params.to.trim().chars().take(320).collect();
    let subject: String = params.subject.trim().chars().take(500).collect();
    let template: Option<String> = params
        .template
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(100).collect());
    let related_type: Option<String> = params
        .related_type
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(40).collect());
    let metadata = params
        .metadata
        .clone()
        .unwrap_or_else(|| Value::Object(serde_json::Map::new()));

    let res: Result<Uuid, sqlx::Error> = sqlx::query_scalar(
        r#"
        INSERT INTO email_logs (
            organization_id, user_id, recipient, subject, template, category,
            status, related_type, related_id, metadata
        )
        VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7, $8, $9)
        RETURNING id
        "#,
    )
    .bind(params.organization_id)
    .bind(params.user_id)
    .bind(recipient)
    .bind(subject)
    .bind(template)
    .bind(category)
    .bind(related_type)
    .bind(params.related_id)
    .bind(metadata)
    .fetch_one(db)
    .await;

    match res {
        Ok(id) => Some(id),
        Err(err) => {
            tracing::error!(error = %err, to = %params.to, "Could not insert email_logs row");
            None
        }
    }
}

async fn finalize_email_log(
    db: &PgPool,
    log_id: Option<Uuid>,
    status: EmailDeliveryStatus,
    body_html: Option<&str>,
    error_message: Option<&str>,
) {
    let Some(id) = log_id else {
        return;
    };

    let res = sqlx::query(
        r#"
        UPDATE email_logs
           SET status = $2,
               sent_at = CASE WHEN $2 = 'sent' THEN NOW() ELSE sent_at END,
               body_html = COALESCE($3, body_html),
               error_message = $4,
               updated_at = NOW()
         WHERE id = $1
        "#,
    )
    .bind(id)
    .bind(status.as_str())
    .bind(body_html)
    .bind(error_message)
    .execute(db)
    .await;

    if let Err(err) = res {
        tracing::error!(email_log_id = %id, error = %err, "Could not finalize email_logs row");
    }
}

/// Sends an email using `SmtpConfig::from_env()`, recording the attempt in `email_logs`
/// and injecting an open-tracking pixel when `api_url` is non-empty.
pub async fn send_email(
    db: &PgPool,
    api_url: &str,
    params: SendEmailParams,
) -> AppResult<EmailSendResult> {
    let cfg = SmtpConfig::from_env();
    send_email_with_config(db, api_url, cfg.as_ref(), params).await
}

/// Sends an email using an explicit optional [`SmtpConfig`], recording the attempt
/// in `email_logs`. When `cfg` is `None`, marks the log entry as `skipped`.
pub async fn send_email_with_config(
    db: &PgPool,
    api_url: &str,
    cfg: Option<&SmtpConfig>,
    params: SendEmailParams,
) -> AppResult<EmailSendResult> {
    let log_id = open_email_log(db, &params).await;

    let tracked_html = match (params.html.as_deref(), log_id, api_url.trim()) {
        (Some(raw_html), Some(id), base) if !base.is_empty() => {
            Some(inject_pixel(raw_html, base, id))
        }
        (Some(raw_html), _, _) => Some(raw_html.to_string()),
        (None, _, _) => None,
    };

    let Some(cfg) = cfg else {
        let reason = "SMTP not configured";
        tracing::info!(
            to = %params.to,
            subject = %params.subject,
            "SMTP not configured; skipping email delivery"
        );
        finalize_email_log(
            db,
            log_id,
            EmailDeliveryStatus::Skipped,
            tracked_html.as_deref(),
            Some(reason),
        )
        .await;
        return Ok(EmailSendResult {
            log_id,
            status: EmailDeliveryStatus::Skipped,
            sent: false,
            error: Some(reason.to_string()),
        });
    };

    let message = match build_message(
        cfg,
        &params.to,
        &params.subject,
        tracked_html.as_deref(),
        params.text.as_deref(),
    ) {
        Ok(msg) => msg,
        Err(err) => {
            let reason = err.to_string();
            tracing::error!(to = %params.to, error = %reason, "Failed to construct email");
            finalize_email_log(
                db,
                log_id,
                EmailDeliveryStatus::Failed,
                tracked_html.as_deref(),
                Some(&reason),
            )
            .await;
            return Ok(EmailSendResult {
                log_id,
                status: EmailDeliveryStatus::Failed,
                sent: false,
                error: Some(reason),
            });
        }
    };

    let transport = match build_transport(cfg) {
        Ok(t) => t,
        Err(err) => {
            let reason = err.to_string();
            tracing::error!(host = %cfg.host, error = %reason, "Failed to initialize SMTP transport");
            finalize_email_log(
                db,
                log_id,
                EmailDeliveryStatus::Failed,
                tracked_html.as_deref(),
                Some(&reason),
            )
            .await;
            return Ok(EmailSendResult {
                log_id,
                status: EmailDeliveryStatus::Failed,
                sent: false,
                error: Some(reason),
            });
        }
    };

    match transport.send(message).await {
        Ok(_) => {
            tracing::info!(to = %params.to, subject = %params.subject, "Email sent successfully");
            finalize_email_log(
                db,
                log_id,
                EmailDeliveryStatus::Sent,
                tracked_html.as_deref(),
                None,
            )
            .await;
            Ok(EmailSendResult {
                log_id,
                status: EmailDeliveryStatus::Sent,
                sent: true,
                error: None,
            })
        }
        Err(err) => {
            let reason = err.to_string();
            tracing::error!(
                to = %params.to,
                subject = %params.subject,
                error = %reason,
                "Failed to send email via SMTP"
            );
            finalize_email_log(
                db,
                log_id,
                EmailDeliveryStatus::Failed,
                tracked_html.as_deref(),
                Some(&reason),
            )
            .await;
            Ok(EmailSendResult {
                log_id,
                status: EmailDeliveryStatus::Failed,
                sent: false,
                error: Some(reason),
            })
        }
    }
}

/// Tests connectivity and authentication against the given [`SmtpConfig`].
pub async fn test_smtp_connection(cfg: &SmtpConfig) -> AppResult<()> {
    let transport = build_transport(cfg)?;
    let ok = transport.test_connection().await.map_err(|err| {
        AppError::Internal(anyhow::anyhow!(
            "SMTP connection test to {}:{} failed: {err}",
            cfg.host,
            cfg.port
        ))
    })?;
    if !ok {
        return Err(AppError::Internal(anyhow::anyhow!(
            "SMTP server {}:{} rejected connection test",
            cfg.host,
            cfg.port
        )));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// HTML escaping & transactional email templates
// ---------------------------------------------------------------------------

/// Escapes HTML special characters (`&`, `<`, `>`, `"`, `'`) to prevent markup injection.
pub fn escape_html(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn safe_href(url: &str) -> String {
    let trimmed = url.trim();
    if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        escape_html(trimmed)
    } else {
        "#".to_string()
    }
}

fn render_layout(title: &str, accent_hex: &str, heading: &str, body_html: &str) -> String {
    let safe_title = escape_html(title);
    let safe_heading = escape_html(heading);
    format!(
        r#"<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>{safe_title}</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#18181b;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f4f4f5;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background-color:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e4e4e7;">
          <tr>
            <td style="background-color:{accent_hex};padding:20px 28px;color:#ffffff;">
              <div style="font-size:13px;letter-spacing:0.06em;text-transform:uppercase;opacity:0.9;">Soocify</div>
              <h1 style="margin:6px 0 0;font-size:20px;line-height:1.3;font-weight:600;color:#ffffff;">{safe_heading}</h1>
            </td>
          </tr>
          <tr>
            <td style="padding:28px;font-size:15px;line-height:1.6;color:#27272a;">
              {body_html}
            </td>
          </tr>
          <tr>
            <td style="padding:18px 28px;background-color:#fafafa;border-top:1px solid #e4e4e7;font-size:12px;color:#71717a;">
              Sent by Soocify. If you did not expect this email, you can safely ignore it.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>"#
    )
}

fn render_button(label: &str, url: &str, color_hex: &str) -> String {
    let safe_label = escape_html(label);
    let href = safe_href(url);
    format!(
        r#"<p style="margin:24px 0;"><a href="{href}" style="display:inline-block;padding:12px 22px;background-color:{color_hex};color:#ffffff;text-decoration:none;border-radius:8px;font-weight:600;font-size:14px;">{safe_label}</a></p>"#
    )
}

/// Renders a welcome email for a newly registered user.
pub fn render_welcome_email(recipient_name: &str, dashboard_url: &str) -> RenderedEmail {
    let name = recipient_name.trim();
    let greeting = if name.is_empty() {
        "Welcome to Soocify!".to_string()
    } else {
        format!("Hi {}, welcome to Soocify!", escape_html(name))
    };
    let subject = "Welcome to Soocify".to_string();
    let button = render_button("Open Dashboard", dashboard_url, "#2563eb");
    let body = format!(
        "<p style=\"margin-top:0;\">{greeting}</p>\
         <p>Your workspace is ready. Connect your social accounts, schedule posts, and track performance from one place.</p>\
         {button}"
    );
    let html = render_layout(&subject, "#2563eb", "Welcome to Soocify", &body);
    let text = format!(
        "Welcome to Soocify!\n\nYour workspace is ready. Open your dashboard: {dashboard_url}"
    );
    RenderedEmail {
        subject,
        html,
        text,
    }
}

/// Renders an email verification message with a confirmation link.
pub fn render_verify_email(recipient_name: &str, verify_url: &str) -> RenderedEmail {
    let name = recipient_name.trim();
    let greeting = if name.is_empty() {
        "Hello,".to_string()
    } else {
        format!("Hi {},", escape_html(name))
    };
    let subject = "Verify your email address".to_string();
    let button = render_button("Verify Email", verify_url, "#2563eb");
    let escaped_url = escape_html(verify_url);
    let body = format!(
        "<p style=\"margin-top:0;\">{greeting}</p>\
         <p>Please confirm your email address to activate your Soocify account.</p>\
         {button}\
         <p style=\"font-size:13px;color:#71717a;word-break:break-all;\">Or copy this link: {escaped_url}</p>"
    );
    let html = render_layout(&subject, "#2563eb", "Verify Your Email", &body);
    let text = format!("Please verify your email address for Soocify by visiting:\n{verify_url}");
    RenderedEmail {
        subject,
        html,
        text,
    }
}

/// Renders a password reset email with expiry notice.
pub fn render_password_reset_email(
    recipient_name: &str,
    reset_url: &str,
    expires_in_minutes: u32,
) -> RenderedEmail {
    let name = recipient_name.trim();
    let greeting = if name.is_empty() {
        "Hello,".to_string()
    } else {
        format!("Hi {},", escape_html(name))
    };
    let subject = "Reset your Soocify password".to_string();
    let button = render_button("Reset Password", reset_url, "#2563eb");
    let body = format!(
        "<p style=\"margin-top:0;\">{greeting}</p>\
         <p>We received a request to reset your password. This link expires in {expires_in_minutes} minutes.</p>\
         {button}\
         <p style=\"font-size:13px;color:#71717a;\">If you did not request a password reset, no action is needed.</p>"
    );
    let html = render_layout(&subject, "#2563eb", "Reset Your Password", &body);
    let text = format!(
        "Reset your Soocify password (expires in {expires_in_minutes} minutes):\n{reset_url}"
    );
    RenderedEmail {
        subject,
        html,
        text,
    }
}

/// Renders an organization/workspace invitation email.
pub fn render_invitation_email(
    inviter_name: &str,
    organization_name: &str,
    role: &str,
    accept_url: &str,
) -> RenderedEmail {
    let subject = format!("You're invited to join {organization_name} on Soocify");
    let button = render_button("Accept Invitation", accept_url, "#2563eb");
    let body = format!(
        "<p style=\"margin-top:0;\"><strong>{}</strong> invited you to join <strong>{}</strong> as <strong>{}</strong>.</p>\
         <p>Click the button below to accept the invitation and access the workspace.</p>\
         {button}",
        escape_html(inviter_name),
        escape_html(organization_name),
        escape_html(role),
    );
    let html = render_layout(&subject, "#2563eb", "Workspace Invitation", &body);
    let text = format!(
        "{inviter_name} invited you to join {organization_name} as {role}.\n\nAccept invitation: {accept_url}"
    );
    RenderedEmail {
        subject,
        html,
        text,
    }
}

/// Renders a notification email when a scheduled post publishes successfully.
pub fn render_post_published_email(
    post_excerpt: &str,
    platforms: &[String],
    post_url: &str,
) -> RenderedEmail {
    let platform_list = if platforms.is_empty() {
        "your connected accounts".to_string()
    } else {
        platforms.join(", ")
    };
    let subject = "Your scheduled post has been published".to_string();
    let button = render_button("View Post", post_url, "#16a34a");
    let body = format!(
        "<p style=\"margin-top:0;\">Your post was successfully published to <strong>{}</strong>.</p>\
         <blockquote style=\"margin:16px 0;padding:12px 16px;background-color:#f4f4f5;border-left:4px solid #16a34a;border-radius:4px;color:#3f3f46;\">{}</blockquote>\
         {button}",
        escape_html(&platform_list),
        escape_html(post_excerpt),
    );
    let html = render_layout(&subject, "#16a34a", "Post Published", &body);
    let text = format!(
        "Your post was published to {platform_list}.\n\n\"{post_excerpt}\"\n\nView post: {post_url}"
    );
    RenderedEmail {
        subject,
        html,
        text,
    }
}

/// Renders an alert email when publishing a post fails.
pub fn render_post_failed_email(
    post_excerpt: &str,
    platform: &str,
    error_reason: &str,
    post_url: &str,
) -> RenderedEmail {
    let subject = format!("Post failed to publish on {platform}");
    let button = render_button("Review & Retry Post", post_url, "#dc2626");
    let body = format!(
        "<p style=\"margin-top:0;\">We could not publish your post to <strong>{}</strong>.</p>\
         <blockquote style=\"margin:16px 0;padding:12px 16px;background-color:#fef2f2;border-left:4px solid #dc2626;border-radius:4px;color:#7f1d1d;\">{}</blockquote>\
         <p><strong>Error details:</strong> {}</p>\
         {button}",
        escape_html(platform),
        escape_html(post_excerpt),
        escape_html(error_reason),
    );
    let html = render_layout(&subject, "#dc2626", "Post Publishing Failed", &body);
    let text = format!(
        "Your post failed to publish on {platform}.\n\nPost: {post_excerpt}\nError: {error_reason}\n\nReview post: {post_url}"
    );
    RenderedEmail {
        subject,
        html,
        text,
    }
}

/// Renders an alert email when a scheduled post missed its publishing window.
pub fn render_post_missed_email(
    post_excerpt: &str,
    scheduled_at: &str,
    post_url: &str,
) -> RenderedEmail {
    let subject = "A scheduled post missed its publish time".to_string();
    let button = render_button("Reschedule Post", post_url, "#d97706");
    let body = format!(
        "<p style=\"margin-top:0;\">Your post scheduled for <strong>{}</strong> missed its publishing window.</p>\
         <blockquote style=\"margin:16px 0;padding:12px 16px;background-color:#fffbeb;border-left:4px solid #d97706;border-radius:4px;color:#78350f;\">{}</blockquote>\
         {button}",
        escape_html(scheduled_at),
        escape_html(post_excerpt),
    );
    let html = render_layout(&subject, "#d97706", "Scheduled Post Missed", &body);
    let text = format!(
        "Your post scheduled for {scheduled_at} missed its publishing window.\n\n\"{post_excerpt}\"\n\nReschedule: {post_url}"
    );
    RenderedEmail {
        subject,
        html,
        text,
    }
}

/// Renders a periodic performance summary email with key metrics.
pub fn render_performance_report_email(
    organization_name: &str,
    period_label: &str,
    metrics: &[PerformanceMetric],
    dashboard_url: &str,
) -> RenderedEmail {
    let subject = format!("{organization_name} performance report ({period_label})");
    let mut rows_html = String::new();
    let mut rows_text = String::new();
    for metric in metrics {
        rows_html.push_str(&format!(
            "<tr>\
               <td style=\"padding:10px 12px;border-bottom:1px solid #e4e4e7;color:#52525b;\">{}</td>\
               <td style=\"padding:10px 12px;border-bottom:1px solid #e4e4e7;text-align:right;font-weight:600;color:#18181b;\">{}</td>\
             </tr>",
            escape_html(&metric.label),
            escape_html(&metric.value),
        ));
        rows_text.push_str(&format!("- {}: {}\n", metric.label, metric.value));
    }

    let table_html = if rows_html.is_empty() {
        "<p>No activity was recorded during this reporting window.</p>".to_string()
    } else {
        format!(
            "<table role=\"presentation\" width=\"100%\" cellspacing=\"0\" cellpadding=\"0\" \
             style=\"margin:16px 0;border-collapse:collapse;border:1px solid #e4e4e7;border-radius:8px;\">\
             {rows_html}</table>"
        )
    };

    let button = render_button("View Full Analytics", dashboard_url, "#2563eb");
    let body = format!(
        "<p style=\"margin-top:0;\">Here is the performance summary for <strong>{}</strong> ({}).</p>\
         {table_html}\
         {button}",
        escape_html(organization_name),
        escape_html(period_label),
    );
    let html = render_layout(&subject, "#2563eb", "Performance Report", &body);
    let text = format!(
        "{organization_name} performance report ({period_label})\n\n{rows_text}\nView analytics: {dashboard_url}"
    );
    RenderedEmail {
        subject,
        html,
        text,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn lookup_from<'a>(pairs: &'a [(&'a str, &'a str)]) -> impl Fn(&str) -> Option<String> + 'a {
        let map: HashMap<&str, &str> = pairs.iter().copied().collect();
        move |k: &str| map.get(k).map(|v| (*v).to_string())
    }

    #[test]
    fn smtp_config_returns_none_without_host() {
        let cfg = SmtpConfig::from_lookup(lookup_from(&[("SMTP_PORT", "587")]));
        assert!(cfg.is_none());

        let blank_host = SmtpConfig::from_lookup(lookup_from(&[("SMTP_HOST", "   ")]));
        assert!(blank_host.is_none());
    }

    #[test]
    fn smtp_config_parses_defaults_and_aliases() {
        let cfg = SmtpConfig::from_lookup(lookup_from(&[
            ("SMTP_HOST", "smtp.example.com"),
            ("SMTP_USER", "apikey"),
            ("SMTP_PASSWORD", "secret"),
            ("EMAIL_FROM", "hello@example.com"),
        ]))
        .expect("configured");

        assert_eq!(cfg.host, "smtp.example.com");
        assert_eq!(cfg.port, 587);
        assert!(!cfg.secure);
        assert_eq!(cfg.user.as_deref(), Some("apikey"));
        assert_eq!(cfg.pass.as_deref(), Some("secret"));
        assert_eq!(cfg.from_email, "hello@example.com");
        assert_eq!(cfg.from_name, "Soocify");
    }

    #[test]
    fn smtp_config_handles_secure_and_port_465() {
        let implicit_tls = SmtpConfig::from_lookup(lookup_from(&[
            ("SMTP_HOST", "smtp.example.com"),
            ("SMTP_SECURE", "true"),
        ]))
        .expect("configured");
        assert_eq!(implicit_tls.port, 465);
        assert!(implicit_tls.secure);

        let port_465 = SmtpConfig::from_lookup(lookup_from(&[
            ("SMTP_HOST", "smtp.example.com"),
            ("SMTP_PORT", "465"),
        ]))
        .expect("configured");
        assert_eq!(port_465.port, 465);
        assert!(port_465.secure);

        let explicit_starttls = SmtpConfig::from_lookup(lookup_from(&[
            ("SMTP_HOST", "smtp.example.com"),
            ("SMTP_PORT", "2525"),
            ("SMTP_SECURE", "false"),
            ("SMTP_FROM", "team@example.com"),
            ("SMTP_FROM_NAME", "Acme Team"),
        ]))
        .expect("configured");
        assert_eq!(explicit_starttls.port, 2525);
        assert!(!explicit_starttls.secure);
        assert_eq!(explicit_starttls.from_email, "team@example.com");
        assert_eq!(explicit_starttls.from_name, "Acme Team");
    }

    #[test]
    fn escape_html_neutralizes_injection() {
        let raw = r#"<script>alert("xss" & '1')</script>"#;
        let escaped = escape_html(raw);
        assert_eq!(
            escaped,
            "&lt;script&gt;alert(&quot;xss&quot; &amp; &#39;1&#39;)&lt;/script&gt;"
        );
    }

    #[test]
    fn template_renderers_escape_user_input_and_reject_unsafe_hrefs() {
        let welcome = render_welcome_email("<b>Alice</b>", "https://app.example.com");
        assert!(welcome.html.contains("&lt;b&gt;Alice&lt;/b&gt;"));
        assert!(!welcome.html.contains("<b>Alice</b>"));
        assert!(welcome.html.contains("https://app.example.com"));

        let verify = render_verify_email("Bob", "javascript:alert(1)");
        assert!(verify.html.contains("href=\"#\""));

        let reset = render_password_reset_email("Cara", "https://app.example.com/reset", 30);
        assert!(reset.html.contains("30 minutes"));
        assert!(reset.text.contains("https://app.example.com/reset"));

        let invite = render_invitation_email(
            "Dan <admin>",
            "Acme & Co",
            "editor",
            "https://app.example.com/invite/1",
        );
        assert!(invite.html.contains("Dan &lt;admin&gt;"));
        assert!(invite.html.contains("Acme &amp; Co"));

        let published = render_post_published_email(
            "Launch day!",
            &["X".into(), "LinkedIn".into()],
            "https://app.example.com/posts/1",
        );
        assert!(published.html.contains("X, LinkedIn"));

        let failed = render_post_failed_email(
            "Promo post",
            "Instagram",
            "Token <expired>",
            "https://app.example.com/posts/2",
        );
        assert!(failed.html.contains("Token &lt;expired&gt;"));

        let missed = render_post_missed_email(
            "Morning update",
            "2026-12-28 09:00 UTC",
            "https://app.example.com/posts/3",
        );
        assert!(missed.html.contains("2026-12-28 09:00 UTC"));

        let report = render_performance_report_email(
            "Acme",
            "Last 7 days",
            &[
                PerformanceMetric {
                    label: "Impressions".into(),
                    value: "12,450".into(),
                },
                PerformanceMetric {
                    label: "Engagement <rate>".into(),
                    value: "4.8%".into(),
                },
            ],
            "https://app.example.com/analytics",
        );
        assert!(report.html.contains("12,450"));
        assert!(report.html.contains("Engagement &lt;rate&gt;"));
        assert!(report.text.contains("- Impressions: 12,450"));
    }
}
