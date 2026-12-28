use serde_json::{json, Value};

use crate::error::{AppError, AppResult};

use super::types::{
    compose_caption, is_video_url, validate_public_url, AccountCredentials, PlatformAccountMetrics,
    PublishOutcome, PublishPayload,
};

pub const WHATSAPP_GRAPH_URL: &str = "https://graph.facebook.com/v21.0";

const MAX_BODY_CHARS: usize = 4_096;

fn resolve_phone_number_id(account: &AccountCredentials) -> AppResult<&str> {
    let id = account
        .meta_str("phoneNumberId")
        .unwrap_or(account.account_id.as_str())
        .trim();
    if id.is_empty() {
        return Err(AppError::bad_request(
            "WhatsApp account is missing phone_number_id",
        ));
    }
    Ok(id)
}

fn resolve_recipient<'a>(
    account: &'a AccountCredentials,
    payload: &'a PublishPayload,
) -> Option<&'a str> {
    payload
        .metadata
        .as_ref()
        .and_then(|m| {
            m.get("recipient")
                .or_else(|| m.get("to"))
                .or_else(|| m.get("whatsappTo"))
                .or_else(|| m.get("phone"))
                .or_else(|| m.pointer("/whatsapp/to"))
        })
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| account.meta_str("defaultRecipient"))
        .or_else(|| account.meta_str("recipient"))
}

fn build_message_payload(to: &str, body_text: &str, media_url: Option<&str>) -> Value {
    if let Some(url) = media_url {
        let lower = url.split('?').next().unwrap_or(url).to_ascii_lowercase();
        if is_video_url(url) {
            return json!({
                "messaging_product": "whatsapp",
                "recipient_type": "individual",
                "to": to,
                "type": "video",
                "video": {
                    "link": url,
                    "caption": body_text,
                },
            });
        }
        if lower.ends_with(".pdf") {
            return json!({
                "messaging_product": "whatsapp",
                "recipient_type": "individual",
                "to": to,
                "type": "document",
                "document": {
                    "link": url,
                    "caption": body_text,
                },
            });
        }
        return json!({
            "messaging_product": "whatsapp",
            "recipient_type": "individual",
            "to": to,
            "type": "image",
            "image": {
                "link": url,
                "caption": body_text,
            },
        });
    }

    json!({
        "messaging_product": "whatsapp",
        "recipient_type": "individual",
        "to": to,
        "type": "text",
        "text": {
            "preview_url": true,
            "body": body_text,
        },
    })
}

async fn parse_whatsapp_response(resp: reqwest::Response) -> AppResult<Value> {
    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| AppError::bad_request(format!("Failed to read WhatsApp response: {e}")))?;
    let body: Value = serde_json::from_str(&text).unwrap_or_else(|_| json!({ "raw": text }));

    if !status.is_success() || body.get("error").is_some() {
        let msg = body
            .pointer("/error/error_user_msg")
            .or_else(|| body.pointer("/error/message"))
            .and_then(Value::as_str)
            .unwrap_or("WhatsApp Cloud API request failed");
        return Err(AppError::bad_request(format!(
            "WhatsApp API error [HTTP {}]: {msg}",
            status.as_u16()
        )));
    }

    Ok(body)
}

pub async fn publish(
    client: &reqwest::Client,
    account: &AccountCredentials,
    payload: &PublishPayload,
) -> AppResult<PublishOutcome> {
    let token = account.require_access_token()?;
    let phone_number_id = resolve_phone_number_id(account)?;
    let to = resolve_recipient(account, payload).ok_or_else(|| {
        AppError::bad_request(
            "WhatsApp Business has no public feed; provide metadata.recipient (or account defaultRecipient) to send a Cloud API message.",
        )
    })?;

    let mut body_text = compose_caption(&payload.content, &payload.hashtags, Some(MAX_BODY_CHARS));
    if let Some(link) = payload
        .link_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if !body_text.contains(link) {
            body_text = if body_text.is_empty() {
                link.to_string()
            } else {
                format!("{body_text}\n\n{link}")
            };
            if body_text.chars().count() > MAX_BODY_CHARS {
                body_text = body_text.chars().take(MAX_BODY_CHARS).collect();
            }
        }
    }

    let safe_media = match payload.media_urls.first() {
        Some(url) => Some(validate_public_url(url, false)?),
        None => None,
    };

    if body_text.is_empty() && safe_media.is_none() {
        return Err(AppError::bad_request(
            "WhatsApp message requires text content or a media attachment",
        ));
    }

    let request_body = build_message_payload(to, &body_text, safe_media.as_deref());
    let resp = client
        .post(format!("{WHATSAPP_GRAPH_URL}/{phone_number_id}/messages"))
        .bearer_auth(token)
        .json(&request_body)
        .send()
        .await
        .map_err(|e| AppError::bad_request(format!("WhatsApp send request failed: {e}")))?;

    let data = parse_whatsapp_response(resp).await?;
    let message_id = data
        .pointer("/messages/0/id")
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::bad_request("WhatsApp response did not include a message ID"))?
        .to_string();

    Ok(PublishOutcome {
        external_post_id: message_id,
        published_url: None,
        platform_response: data,
    })
}

pub async fn validate_token(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<bool> {
    let token = match account.require_access_token() {
        Ok(t) => t,
        Err(_) => return Ok(false),
    };
    let phone_number_id = match resolve_phone_number_id(account) {
        Ok(id) => id,
        Err(_) => return Ok(false),
    };

    let resp = client
        .get(format!("{WHATSAPP_GRAPH_URL}/{phone_number_id}"))
        .query(&[
            ("fields", "id,display_phone_number,verified_name"),
            ("access_token", token),
        ])
        .send()
        .await;

    match resp {
        Ok(r) if r.status().is_success() => {
            let body: Value = r.json().await.unwrap_or(Value::Null);
            Ok(body
                .get("id")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.is_empty()))
        }
        _ => Ok(false),
    }
}

pub async fn fetch_metrics(
    client: &reqwest::Client,
    account: &AccountCredentials,
) -> AppResult<PlatformAccountMetrics> {
    let token = account.require_access_token()?;
    let phone_number_id = resolve_phone_number_id(account)?;

    let resp = client
        .get(format!("{WHATSAPP_GRAPH_URL}/{phone_number_id}"))
        .query(&[
            (
                "fields",
                "id,display_phone_number,verified_name,quality_rating,messaging_limit_tier",
            ),
            ("access_token", token),
        ])
        .send()
        .await
        .map_err(|e| {
            AppError::bad_request(format!("Failed to fetch WhatsApp account info: {e}"))
        })?;

    let data = parse_whatsapp_response(resp).await?;

    Ok(PlatformAccountMetrics {
        follower_count: 0,
        following_count: 0,
        posts_count: 0,
        impressions: 0,
        reach: 0,
        engagement_rate: 0.0,
        raw: data,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    fn sample_account(metadata: Option<Value>) -> AccountCredentials {
        AccountCredentials {
            id: Uuid::new_v4(),
            organization_id: Uuid::new_v4(),
            platform: "whatsapp".to_string(),
            account_id: "100200300".to_string(),
            account_name: "Support WA".to_string(),
            access_token: Some("EAAG_test".to_string()),
            refresh_token: None,
            token_expires_at: None,
            metadata,
            is_active: true,
            needs_reconnect: false,
        }
    }

    fn sample_payload(metadata: Option<Value>) -> PublishPayload {
        PublishPayload {
            post_id: Uuid::new_v4(),
            content: "Hello customer!".to_string(),
            title: None,
            content_type: "text".to_string(),
            media_urls: vec![],
            hashtags: vec![],
            mentions: vec![],
            link_url: None,
            first_comment: None,
            metadata,
        }
    }

    #[test]
    fn resolves_recipient_from_payload_or_account_metadata() {
        let acct = sample_account(Some(json!({ "defaultRecipient": "+15550001111" })));
        let empty = sample_payload(None);
        assert_eq!(resolve_recipient(&acct, &empty), Some("+15550001111"));

        let overridden = sample_payload(Some(json!({ "recipient": "+15559998888" })));
        assert_eq!(resolve_recipient(&acct, &overridden), Some("+15559998888"));
    }

    #[test]
    fn builds_text_image_video_and_document_payloads() {
        let text = build_message_payload("+15551234567", "Hi there", None);
        assert_eq!(text["type"], "text");
        assert_eq!(text["text"]["body"], "Hi there");

        let img = build_message_payload(
            "+15551234567",
            "Look",
            Some("https://cdn.example.com/pic.png"),
        );
        assert_eq!(img["type"], "image");
        assert_eq!(img["image"]["link"], "https://cdn.example.com/pic.png");

        let vid = build_message_payload(
            "+15551234567",
            "Watch",
            Some("https://cdn.example.com/clip.mp4"),
        );
        assert_eq!(vid["type"], "video");

        let doc = build_message_payload(
            "+15551234567",
            "Brochure",
            Some("https://cdn.example.com/menu.pdf"),
        );
        assert_eq!(doc["type"], "document");
    }
}
