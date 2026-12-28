use std::time::Duration;

use serde::Serialize;
use serde_json::json;
use uuid::Uuid;

use crate::state::AppState;

use super::{
    dto::{InAppNotificationView, NotificationPreferences},
    repo,
};

/// Input for notifying a user about an AI video-editor assistant reply across
/// in-app notifications, realtime Socket.IO, push devices, and email.
#[derive(Debug, Clone)]
pub struct AiAssistantReplyInput {
    pub organization_id: Uuid,
    pub user_id: Uuid,
    pub request: String,
    pub reply: String,
    pub done: Vec<String>,
    pub failed: Vec<String>,
    pub status: String,
    pub project_id: Option<String>,
    pub project_name: Option<String>,
}

/// Rendered HTML and plain-text email payload mirroring `pug/ai-assistant-reply.pug`.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RenderedAiReplyEmail {
    pub to: String,
    pub subject: String,
    pub preheader: String,
    pub html: String,
    pub text: String,
    pub accent: Option<String>,
}

/// Delivery summary returned by [`notify_ai_assistant_reply`].
#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AiAssistantReplyOutcome {
    pub notified: bool,
    pub notification_id: Option<Uuid>,
    pub in_app_sent: bool,
    pub push_attempted: usize,
    pub push_skipped_by_preference: bool,
    pub email_sent: bool,
    pub email_skipped_by_preference: bool,
    pub email_subject: Option<String>,
}

#[derive(Debug, Clone)]
pub struct NormalizedAiReply {
    pub request: String,
    pub reply: String,
    pub done: Vec<String>,
    pub failed: Vec<String>,
    pub is_error: bool,
    pub title: &'static str,
    pub link: String,
    pub project_id: Option<String>,
    pub project_name: Option<String>,
}

impl NormalizedAiReply {
    pub fn from_input(input: &AiAssistantReplyInput) -> Option<Self> {
        let request = clip_text(input.request.trim(), 300);
        if request.is_empty() {
            return None;
        }
        let reply = clip_text(input.reply.trim(), 600);
        let done = input
            .done
            .iter()
            .take(20)
            .map(|item| clip_text(item.trim(), 160))
            .filter(|s| !s.is_empty())
            .collect();
        let failed = input
            .failed
            .iter()
            .take(20)
            .map(|item| clip_text(item.trim(), 200))
            .filter(|s| !s.is_empty())
            .collect();
        let is_error = input.status.trim().eq_ignore_ascii_case("error");
        let title = if is_error {
            "The AI could not finish your edit"
        } else {
            "The AI replied to your edit"
        };
        let project_id = input
            .project_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| clip_text(s, 100));
        let project_name = input
            .project_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| clip_text(s, 120));
        let link = build_project_link(project_id.as_deref());

        Some(Self {
            request,
            reply,
            done,
            failed,
            is_error,
            title,
            link,
            project_id,
            project_name,
        })
    }

    pub fn in_app_body(&self) -> String {
        format!("“{}” — {}", clip_text(&self.request, 80), self.reply)
    }

    pub fn status_str(&self) -> &'static str {
        if self.is_error {
            "error"
        } else {
            "done"
        }
    }
}

/// Unicode-safe string clipping matching the NestJS `clip(s, n)` helper (`…` suffix).
pub fn clip_text(text: &str, max_chars: usize) -> String {
    if max_chars == 0 {
        return String::new();
    }
    let char_count = text.chars().count();
    if char_count <= max_chars {
        return text.to_string();
    }
    if max_chars == 1 {
        return "…".to_string();
    }
    let mut out: String = text.chars().take(max_chars - 1).collect();
    out.push('…');
    out
}

/// Percent-encodes a query component identically to JS `encodeURIComponent`.
pub fn percent_encode_query_component(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for byte in raw.bytes() {
        let is_unreserved = byte.is_ascii_alphanumeric()
            || matches!(
                byte,
                b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')'
            );
        if is_unreserved {
            out.push(byte as char);
        } else {
            out.push('%');
            out.push_str(&format!("{byte:02X}"));
        }
    }
    out
}

pub fn build_project_link(project_id: Option<&str>) -> String {
    match project_id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(id) => format!(
            "/media/video-editor?project={}",
            percent_encode_query_component(id)
        ),
        None => "/media".to_string(),
    }
}

pub fn should_send_email(prefs: &NotificationPreferences) -> bool {
    prefs.email_notifications && prefs.ai_assistant_replies
}

pub fn should_send_push(prefs: &NotificationPreferences) -> bool {
    prefs.push_notifications && prefs.push_ai_assistant_reply
}

fn escape_html(input: &str) -> String {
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

/// Renders HTML and plain-text email bodies for an AI assistant reply notification.
pub fn render_ai_reply_email(
    to: &str,
    normalized: &NormalizedAiReply,
    frontend_url: &str,
) -> RenderedAiReplyEmail {
    let subject = format!(
        "{}: “{}”",
        normalized.title,
        clip_text(&normalized.request, 50)
    );
    let preheader = clip_text(&normalized.reply, 120);
    let accent = if normalized.is_error {
        Some("#dc2626".to_string())
    } else {
        None
    };
    let button_color = accent.as_deref().unwrap_or("#2563eb");
    let base_url = frontend_url.trim_end_matches('/');
    let project_url = if base_url.is_empty() {
        normalized.link.clone()
    } else {
        format!("{base_url}{}", normalized.link)
    };

    // Plain-text body
    let mut text_lines = Vec::new();
    match &normalized.project_name {
        Some(name) => text_lines.push(format!("You asked the AI in {name}:")),
        None => text_lines.push("You asked the AI:".to_string()),
    }
    text_lines.push(format!("\"{}\"", normalized.request));
    text_lines.push(String::new());
    text_lines.push("It replied:".to_string());
    text_lines.push(normalized.reply.clone());
    if !normalized.done.is_empty() {
        text_lines.push(String::new());
        text_lines.push("What it did:".to_string());
        for item in &normalized.done {
            text_lines.push(format!("✓ {item}"));
        }
    }
    if !normalized.failed.is_empty() {
        text_lines.push(String::new());
        text_lines.push("Not done:".to_string());
        for item in &normalized.failed {
            text_lines.push(format!("- {item}"));
        }
    }
    text_lines.push(String::new());
    text_lines.push("Every change the AI made can be undone in the editor.".to_string());
    text_lines.push(format!("Open the project: {project_url}"));

    // HTML body
    let mut html = String::new();
    html.push_str("<!doctype html><html><body style=\"font-family:system-ui,-apple-system,sans-serif;color:#111827;line-height:1.5;max-width:600px;margin:0 auto;padding:24px;\">");
    html.push_str(&format!(
        "<h2 style=\"margin:0 0 16px;color:{button_color};\">{heading}</h2>",
        heading = escape_html(normalized.title)
    ));
    html.push_str("<p>You asked the AI");
    if let Some(name) = &normalized.project_name {
        html.push_str(&format!(" in <strong>{}</strong>", escape_html(name)));
    }
    html.push_str(":</p>");
    html.push_str(&format!(
        "<p style=\"background:#f3f4f6;border-left:3px solid {button_color};padding:10px 14px;border-radius:4px;\">&ldquo;{}&rdquo;</p>",
        escape_html(&normalized.request)
    ));
    html.push_str(&format!(
        "<p><strong>It replied:</strong><br>{}</p>",
        escape_html(&normalized.reply)
    ));
    if !normalized.done.is_empty() {
        html.push_str("<p><strong>What it did:</strong>");
        for item in &normalized.done {
            html.push_str(&format!("<br>&#10003; {}", escape_html(item)));
        }
        html.push_str("</p>");
    }
    if !normalized.failed.is_empty() {
        html.push_str("<div style=\"background:#fef2f2;border:1px solid #fecaca;padding:12px 14px;border-radius:6px;margin:12px 0;\"><strong>Not done:</strong>");
        for item in &normalized.failed {
            html.push_str(&format!("<br>{}", escape_html(item)));
        }
        html.push_str("</div>");
    }
    html.push_str("<p style=\"color:#6b7280;font-size:13px;\">Every change the AI made can be undone in the editor.</p>");
    html.push_str(&format!(
        "<p><a href=\"{url}\" style=\"display:inline-block;background:{button_color};color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px;font-weight:600;\">Open the project</a></p>",
        url = escape_html(&project_url)
    ));
    html.push_str("</body></html>");

    RenderedAiReplyEmail {
        to: to.to_string(),
        subject,
        preheader,
        html,
        text: text_lines.join("\n"),
        accent,
    }
}

/// Notify the user who prompted the video editor's AI assistant:
/// 1. Stores an in-app notification row and emits `notification:new` over Socket.IO to `user:{id}`.
/// 2. Checks `NotificationPreferences` (`push_notifications && push_ai_assistant_reply`) and
///    dispatches push notifications to active devices when permitted.
/// 3. Checks `NotificationPreferences` (`email_notifications && ai_assistant_replies`), renders
///    the HTML/text email payload, records delivery intent/log, and forwards to a configured mail
///    transport if present.
///
/// Never panics or returns an error that would block the video editor response.
pub async fn notify_ai_assistant_reply(
    state: &AppState,
    input: AiAssistantReplyInput,
) -> AiAssistantReplyOutcome {
    let Some(normalized) = NormalizedAiReply::from_input(&input) else {
        return AiAssistantReplyOutcome::default();
    };

    let mut outcome = AiAssistantReplyOutcome {
        notified: true,
        ..AiAssistantReplyOutcome::default()
    };

    let in_app_body = normalized.in_app_body();
    let metadata = json!({
        "request": normalized.request,
        "reply": normalized.reply,
        "done": normalized.done,
        "failed": normalized.failed,
        "status": normalized.status_str(),
        "projectId": normalized.project_id,
    });

    // 1. In-app notification + realtime Socket.IO `notification:new`
    match repo::insert_in_app_notification(
        &state.db,
        input.organization_id,
        input.user_id,
        "ai_assistant_reply",
        normalized.title,
        Some(&in_app_body),
        Some(&normalized.link),
        &metadata,
    )
    .await
    {
        Ok(row) => {
            outcome.notification_id = Some(row.id);
            outcome.in_app_sent = true;

            let view = InAppNotificationView::from(row);
            let room = format!("user:{}", input.user_id);
            let io = state.io.clone();
            tokio::spawn(async move {
                let _ = io.to(room).emit("notification:new", &view).await;
            });
        }
        Err(err) => {
            tracing::error!(
                error = %err,
                user_id = %input.user_id,
                organization_id = %input.organization_id,
                "Failed to persist in-app AI assistant reply notification"
            );
        }
    }

    // 2. Load user email, active state, and preferences
    let user_info = match repo::fetch_user_email_and_prefs(&state.db, input.user_id).await {
        Ok(info) => info,
        Err(err) => {
            tracing::error!(
                error = %err,
                user_id = %input.user_id,
                "Failed to load user notification preferences for AI assistant reply"
            );
            return outcome;
        }
    };

    let Some((email, is_active, raw_prefs)) = user_info else {
        return outcome;
    };

    let prefs = raw_prefs
        .and_then(|v| serde_json::from_value::<NotificationPreferences>(v).ok())
        .unwrap_or_default();

    // 3. Push dispatch if permitted and active devices exist
    if should_send_push(&prefs) {
        match repo::list_active_devices(&state.db, input.user_id).await {
            Ok(devices) if !devices.is_empty() => {
                outcome.push_attempted = devices.len();
                let push_payload = json!({
                    "userId": input.user_id,
                    "organizationId": input.organization_id,
                    "event": "aiAssistantReply",
                    "collapseKey": "ai_assistant_reply",
                    "title": normalized.title,
                    "body": clip_text(&normalized.reply, 180),
                    "data": {
                        "type": "ai_assistant_reply",
                        "link": normalized.link,
                    },
                    "devices": devices.iter().map(|d| json!({
                        "id": d.id,
                        "platform": d.platform,
                        "endpoint": d.endpoint,
                    })).collect::<Vec<_>>(),
                });

                tracing::info!(
                    user_id = %input.user_id,
                    organization_id = %input.organization_id,
                    device_count = devices.len(),
                    event = "ai_assistant_reply",
                    "Dispatched push notification intent for AI assistant reply"
                );

                if let Ok(webhook_url) = std::env::var("PUSH_WEBHOOK_URL") {
                    let trimmed = webhook_url.trim().to_string();
                    if !trimmed.is_empty() {
                        tokio::spawn(async move {
                            if let Ok(client) = reqwest::Client::builder()
                                .timeout(Duration::from_secs(10))
                                .build()
                            {
                                if let Err(err) =
                                    client.post(&trimmed).json(&push_payload).send().await
                                {
                                    tracing::warn!(
                                        error = %err,
                                        "Push webhook dispatch failed for AI assistant reply"
                                    );
                                }
                            }
                        });
                    }
                }
            }
            Ok(_) => {}
            Err(err) => {
                tracing::warn!(
                    error = %err,
                    user_id = %input.user_id,
                    "Failed to query active devices for AI assistant reply push"
                );
            }
        }
    } else {
        outcome.push_skipped_by_preference = true;
    }

    // 4. Email render + delivery intent/log (and optional HTTP mail relay)
    if !is_active || email.trim().is_empty() || !should_send_email(&prefs) {
        outcome.email_skipped_by_preference = true;
        return outcome;
    }

    let rendered = render_ai_reply_email(email.trim(), &normalized, &state.config.frontend_url);
    outcome.email_subject = Some(rendered.subject.clone());
    outcome.email_sent = true;

    tracing::info!(
        user_id = %input.user_id,
        organization_id = %input.organization_id,
        to = %rendered.to,
        subject = %rendered.subject,
        html_bytes = rendered.html.len(),
        text_bytes = rendered.text.len(),
        "Recorded AI assistant reply notification email delivery"
    );

    if let Ok(webhook_url) = std::env::var("MAIL_WEBHOOK_URL") {
        let trimmed = webhook_url.trim().to_string();
        if !trimmed.is_empty() {
            let org_id = input.organization_id;
            let mail_payload = json!({
                "organizationId": org_id,
                "to": rendered.to,
                "subject": rendered.subject,
                "preheader": rendered.preheader,
                "html": rendered.html,
                "text": rendered.text,
                "template": "ai-assistant-reply",
                "accent": rendered.accent,
            });
            tokio::spawn(async move {
                if let Ok(client) = reqwest::Client::builder()
                    .timeout(Duration::from_secs(10))
                    .build()
                {
                    if let Err(err) = client.post(&trimmed).json(&mail_payload).send().await {
                        tracing::warn!(
                            error = %err,
                            "Mail webhook dispatch failed for AI assistant reply"
                        );
                    }
                }
            });
        }
    }

    outcome
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_input(status: &str) -> AiAssistantReplyInput {
        AiAssistantReplyInput {
            organization_id: Uuid::new_v4(),
            user_id: Uuid::new_v4(),
            request: "cut the first 2 seconds and make it warmer".to_string(),
            reply: "Cut the first two seconds and warmed it up.".to_string(),
            done: vec!["Cut 0.0–2.0 s".to_string(), "Adjusted colour".to_string()],
            failed: vec!["Reframed: this clip is not in the picture".to_string()],
            status: status.to_string(),
            project_id: Some("p 1".to_string()),
            project_name: Some("Launch <teaser>".to_string()),
        }
    }

    #[test]
    fn clip_text_handles_ascii_and_unicode() {
        assert_eq!(clip_text("hello", 10), "hello");
        assert_eq!(clip_text("abcdef", 4), "abc…");
        assert_eq!(clip_text("✨🎬warmth", 4), "✨🎬w…");
    }

    #[test]
    fn build_project_link_encodes_project_id() {
        assert_eq!(
            build_project_link(Some("p 1")),
            "/media/video-editor?project=p%201"
        );
        assert_eq!(build_project_link(None), "/media");
        assert_eq!(build_project_link(Some("   ")), "/media");
    }

    #[test]
    fn render_email_for_done_and_error_statuses() {
        let done_input = sample_input("done");
        let norm = NormalizedAiReply::from_input(&done_input).expect("normalized");
        assert_eq!(norm.link, "/media/video-editor?project=p%201");

        let rendered = render_ai_reply_email("me@example.test", &norm, "https://app.example.test/");
        assert_eq!(rendered.to, "me@example.test");
        assert!(rendered.subject.starts_with("The AI replied to your edit:"));
        assert!(rendered.accent.is_none());
        assert!(rendered.html.contains("Launch &lt;teaser&gt;"));
        assert!(rendered.html.contains("&#10003; Cut 0.0–2.0 s"));
        assert!(rendered
            .html
            .contains("Reframed: this clip is not in the picture"));
        assert!(rendered
            .html
            .contains("https://app.example.test/media/video-editor?project=p%201"));
        assert!(rendered.text.contains("What it did:"));
        assert!(rendered.text.contains("Not done:"));

        let err_input = sample_input("error");
        let err_norm = NormalizedAiReply::from_input(&err_input).expect("normalized");
        let err_mail =
            render_ai_reply_email("me@example.test", &err_norm, "https://app.example.test");
        assert_eq!(err_mail.accent.as_deref(), Some("#dc2626"));
        assert!(err_mail
            .subject
            .starts_with("The AI could not finish your edit:"));
    }

    #[test]
    fn preference_gates_respect_master_and_event_toggles() {
        let mut prefs = NotificationPreferences::default();
        assert!(should_send_email(&prefs));
        assert!(should_send_push(&prefs));

        prefs.ai_assistant_replies = false;
        assert!(!should_send_email(&prefs));
        assert!(should_send_push(&prefs));

        prefs.ai_assistant_replies = true;
        prefs.email_notifications = false;
        assert!(!should_send_email(&prefs));

        prefs.push_ai_assistant_reply = false;
        assert!(!should_send_push(&prefs));

        prefs.push_ai_assistant_reply = true;
        prefs.push_notifications = false;
        assert!(!should_send_push(&prefs));
    }
}
