use std::time::{Duration, Instant};

use chrono::{Datelike, TimeZone, Utc};
use serde_json::{json, Value};
use sqlx::PgPool;
use uuid::Uuid;

use crate::error::{AppError, AppResult};

use super::{
    dto::{
        AiContentProfileView, AiGenerateResponse, AiGenerationView, AiTemplateView,
        CreateAiTemplateDto, GenerateContentDto, ListGenerationsQuery, ProfileQuery,
        UpdateAiProfileDto, UpdateAiTemplateDto, UsageQuery,
    },
    model::{AiProviderConfig, AiProviderKind},
    providers, repo,
};

pub async fn status(pool: &PgPool, organization_id: Uuid) -> Value {
    let provider = providers::resolve_ai_studio_provider(pool, organization_id).await;
    let configured = provider.is_some();

    json!({
        "configured": configured,
        "provider": provider.as_ref().map(|p| p.provider_name()),
        "textModel": provider.as_ref().map(|p| p.model.as_str()),
        "imageModel": Value::Null,
        "videoAvailable": false,
        "pricing": {
            "text": 1,
            "image": 5,
            "video": 50,
            "enhance": 3
        }
    })
}

pub async fn get_profile(
    pool: &PgPool,
    organization_id: Uuid,
    query: ProfileQuery,
) -> AppResult<AiContentProfileView> {
    if let Some(profile) = repo::find_profile(
        pool,
        organization_id,
        query.client_id,
        query.social_account_id,
    )
    .await?
    {
        return Ok(profile);
    }

    let created = repo::create_default_profile(
        pool,
        organization_id,
        query.client_id,
        query.social_account_id,
    )
    .await?;

    Ok(created)
}

pub async fn update_profile(
    pool: &PgPool,
    organization_id: Uuid,
    query: ProfileQuery,
    body: UpdateAiProfileDto,
) -> AppResult<AiContentProfileView> {
    let client_id = query.client_id.or(body.client_id);
    let social_account_id = query.social_account_id.or(body.social_account_id);
    let emoji_policy = body.emoji_policy.as_deref().map(normalize_emoji_policy);

    let row = repo::upsert_profile(
        pool,
        organization_id,
        client_id,
        social_account_id,
        body,
        emoji_policy,
    )
    .await?;

    Ok(row)
}

pub async fn list_templates(
    pool: &PgPool,
    organization_id: Uuid,
) -> AppResult<Vec<AiTemplateView>> {
    let rows = repo::list_templates(pool, organization_id).await?;
    Ok(rows)
}

pub async fn create_template(
    pool: &PgPool,
    organization_id: Uuid,
    user_id: Uuid,
    body: CreateAiTemplateDto,
) -> AppResult<AiTemplateView> {
    let name = body.name.trim();
    if name.is_empty() {
        return Err(AppError::bad_request("Template name is required"));
    }
    let prompt_template = body.prompt_template.trim();
    if prompt_template.is_empty() {
        return Err(AppError::bad_request("Template promptTemplate is required"));
    }
    let modality = normalize_modality(body.modality.as_deref());

    let row = repo::insert_template(
        pool,
        organization_id,
        user_id,
        name,
        body.description,
        modality,
        prompt_template,
        body.variables,
    )
    .await?;

    Ok(row)
}

pub async fn update_template(
    pool: &PgPool,
    organization_id: Uuid,
    id: Uuid,
    body: UpdateAiTemplateDto,
) -> AppResult<AiTemplateView> {
    if let Some(ref name) = body.name {
        if name.trim().is_empty() {
            return Err(AppError::bad_request("Template name cannot be empty"));
        }
    }
    if let Some(ref pt) = body.prompt_template {
        if pt.trim().is_empty() {
            return Err(AppError::bad_request(
                "Template promptTemplate cannot be empty",
            ));
        }
    }

    let modality = body
        .modality
        .as_deref()
        .map(|m| normalize_modality(Some(m)));

    let row = repo::update_template(
        pool,
        id,
        organization_id,
        body.name.map(|s| s.trim().to_string()),
        body.description,
        modality,
        body.prompt_template.map(|s| s.trim().to_string()),
        body.variables,
    )
    .await?
    .ok_or_else(|| AppError::not_found("AI template not found"))?;

    Ok(row)
}

pub async fn delete_template(pool: &PgPool, organization_id: Uuid, id: Uuid) -> AppResult<()> {
    let rows_affected = repo::delete_template(pool, id, organization_id).await?;
    if rows_affected == 0 {
        return Err(AppError::not_found("AI template not found"));
    }
    Ok(())
}

pub async fn generate(
    pool: &PgPool,
    organization_id: Uuid,
    user_id: Uuid,
    body: GenerateContentDto,
) -> AppResult<AiGenerateResponse> {
    let prompt = body.prompt.trim();
    if prompt.is_empty() {
        return Err(AppError::bad_request("Prompt is required"));
    }
    if prompt.len() > 4000 {
        return Err(AppError::bad_request(
            "Prompt must be 4000 characters or fewer",
        ));
    }

    let mut provider = providers::resolve_ai_studio_provider(pool, organization_id)
        .await
        .ok_or_else(|| {
            AppError::bad_request(
                "AI provider is not configured. Add an API key in Settings → AI Providers or set OPENAI_API_KEY, GEMINI_API_KEY, or AI_API_KEY in .env.",
            )
        })?;

    if let Some(ref model_override) = body.model {
        let trimmed = model_override.trim();
        if !trimmed.is_empty() {
            provider.model = trimmed.to_string();
        }
    }

    let modality = normalize_modality(body.modality.as_deref());
    let variants = body.variants.unwrap_or(1).clamp(1, 4);
    let platform = body
        .platform
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    // Load brand profile if present
    let profile = repo::find_profile(
        pool,
        organization_id,
        body.client_id,
        body.social_account_id,
    )
    .await?;

    // Load template if referenced
    let template = if let Some(tid) = body.template_id {
        repo::find_template(pool, tid, organization_id).await?
    } else {
        None
    };

    let system_prompt = build_system_prompt(
        profile.as_ref(),
        template.as_ref(),
        platform.as_deref(),
        body.language.as_deref(),
        variants,
    );

    let params_json = body.params.clone().unwrap_or_else(|| {
        json!({
            "variants": variants,
            "language": body.language,
            "templateId": body.template_id,
            "clientId": body.client_id,
            "socialAccountId": body.social_account_id,
            "provider": provider.provider_name(),
        })
    });

    // Record the pending/running generation first so usage/failures are tracked
    let pending_id = repo::insert_running_generation(
        pool,
        organization_id,
        user_id,
        modality,
        prompt,
        platform.as_deref(),
        &provider.model,
        &params_json,
    )
    .await?;

    let started = Instant::now();
    let call_result = call_ai_provider(&provider, &system_prompt, prompt).await;
    let duration_ms = started.elapsed().as_millis().min(i32::MAX as u128) as i32;

    match call_result {
        Ok(generated_text) => {
            let outputs = json!([
                {
                    "type": modality,
                    "text": generated_text,
                    "platform": platform,
                }
            ]);

            let row =
                repo::mark_generation_succeeded(pool, pending_id, &outputs, duration_ms).await?;

            Ok(AiGenerateResponse {
                generation: row,
                text: generated_text,
            })
        }
        Err(err_msg) => {
            let _ = repo::mark_generation_failed(pool, pending_id, &err_msg, duration_ms).await;

            Err(AppError::bad_request(format!(
                "AI generation failed: {err_msg}"
            )))
        }
    }
}

pub async fn list_generations(
    pool: &PgPool,
    organization_id: Uuid,
    query: ListGenerationsQuery,
) -> AppResult<Vec<AiGenerationView>> {
    let limit = query.limit.unwrap_or(25).clamp(1, 100);
    let modality = query
        .modality
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let status_filter = query
        .status
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let rows =
        repo::list_generations(pool, organization_id, modality, status_filter, limit).await?;
    Ok(rows)
}

pub async fn get_generation(
    pool: &PgPool,
    organization_id: Uuid,
    id: Uuid,
) -> AppResult<AiGenerationView> {
    let row = repo::find_generation(pool, id, organization_id)
        .await?
        .ok_or_else(|| AppError::not_found("AI generation not found"))?;
    Ok(row)
}

pub async fn usage(pool: &PgPool, organization_id: Uuid, query: UsageQuery) -> AppResult<Value> {
    let days = query.days.unwrap_or(30).clamp(1, 365);

    let summary = repo::usage_summary(pool, organization_id, days).await?;
    let by_modality = repo::usage_by_modality(pool, organization_id, days).await?;

    Ok(json!({
        "days": days,
        "totalGenerations": summary.total_generations,
        "succeededGenerations": summary.succeeded_generations,
        "failedGenerations": summary.failed_generations,
        "creditsSpent": summary.credits_spent,
        "costUsd": summary.cost_usd,
        "byModality": by_modality,
    }))
}

pub async fn credits(pool: &PgPool, organization_id: Uuid) -> AppResult<Value> {
    let now = Utc::now();
    let year = now.year();
    let month = now.month();
    let (next_year, next_month) = if month == 12 {
        (year + 1, 1)
    } else {
        (year, month + 1)
    };
    let period_start = Utc
        .with_ymd_and_hms(year, month, 1, 0, 0, 0)
        .single()
        .unwrap_or(now);
    let resets_at = Utc
        .with_ymd_and_hms(next_year, next_month, 1, 0, 0, 0)
        .single()
        .unwrap_or(now);

    let monthly_used = repo::count_generations_since(pool, organization_id, period_start).await?;
    let total_used = repo::count_total_generations(pool, organization_id).await?;

    Ok(json!({
        "monthlyAllowance": -1,
        "monthlyUsed": monthly_used,
        "monthlyRemaining": -1,
        "purchasedBalance": 0,
        "totalAvailable": -1,
        "unlimited": true,
        "totalUsed": total_used,
        "totalPurchased": 0,
        "period": format!("{year:04}-{month:02}"),
        "periodStart": period_start.to_rfc3339(),
        "resetsAt": resets_at.to_rfc3339(),
        "costs": {
            "compose": 1,
            "trainAccount": 3,
            "text": 1,
            "image": 5,
            "enhance": 3,
            "video": 50
        }
    }))
}

fn normalize_modality(raw: Option<&str>) -> &'static str {
    match raw.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
        Some("image") => "image",
        Some("video") => "video",
        Some("enhance") => "enhance",
        _ => "text",
    }
}

fn normalize_emoji_policy(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "none" => "none",
        "liberal" => "liberal",
        _ => "sparing",
    }
}

fn build_system_prompt(
    profile: Option<&AiContentProfileView>,
    template: Option<&AiTemplateView>,
    platform: Option<&str>,
    language: Option<&str>,
    variants: i32,
) -> String {
    let mut parts = vec![
        "You are a concise, creative social media copywriter working inside Soocify.".to_string(),
    ];

    if let Some(p) = platform {
        let guidance = match p.to_ascii_lowercase().as_str() {
            "instagram" => "Target Instagram: engaging hook in the first line, max 5 relevant hashtags at the end.",
            "facebook" => "Target Facebook: conversational, 1-3 short paragraphs.",
            "tiktok" => "Target TikTok: punchy spoken-style hook in the first three words, max 5 hashtags.",
            "twitter" | "x" => "Target X/Twitter: under 280 characters, single sharp idea.",
            "linkedin" => "Target LinkedIn: professional, clear takeaway, readable short paragraphs.",
            "youtube" => "Target YouTube: compelling title under 70 characters plus a clear description.",
            _ => "Write social copy tailored to the requested platform.",
        };
        parts.push(guidance.to_string());
    }

    if let Some(lang) = language.map(str::trim).filter(|s| !s.is_empty()) {
        parts.push(format!("Write in language: {lang}."));
    }

    if variants > 1 {
        parts.push(format!(
            "Provide {variants} distinct variants clearly separated."
        ));
    }

    if let Some(prof) = profile {
        if let Some(v) = prof.brand_voice.as_deref().filter(|s| !s.trim().is_empty()) {
            parts.push(format!("Brand voice: {v}"));
        }
        if let Some(a) = prof.audience.as_deref().filter(|s| !s.trim().is_empty()) {
            parts.push(format!("Target audience: {a}"));
        }
        if let Some(i) = prof.industry.as_deref().filter(|s| !s.trim().is_empty()) {
            parts.push(format!("Industry: {i}"));
        }
        if let Some(cta) = prof.default_cta.as_deref().filter(|s| !s.trim().is_empty()) {
            parts.push(format!("Preferred CTA: {cta}"));
        }
        if !prof.banned_words.is_empty() {
            parts.push(format!(
                "Never use these words: {}",
                prof.banned_words.join(", ")
            ));
        }
        parts.push(format!("Emoji policy: {}.", prof.emoji_policy));
        if let Some(ctx) = prof
            .extra_context
            .as_deref()
            .filter(|s| !s.trim().is_empty())
        {
            parts.push(format!("Additional brand context: {ctx}"));
        }
    }

    if let Some(tpl) = template {
        parts.push(format!(
            "Follow template '{}' instructions: {}",
            tpl.name, tpl.prompt_template
        ));
    }

    parts.join("\n")
}

async fn call_ai_provider(
    provider: &AiProviderConfig,
    system_prompt: &str,
    user_prompt: &str,
) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(45))
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {e}"))?;

    match provider.kind {
        AiProviderKind::OpenAi => {
            let base = provider
                .base_url
                .as_deref()
                .unwrap_or("https://api.openai.com/v1")
                .trim_end_matches('/');
            let url = format!("{base}/chat/completions");

            let resp = client
                .post(&url)
                .bearer_auth(&provider.api_key)
                .json(&json!({
                    "model": provider.model,
                    "messages": [
                        { "role": "system", "content": system_prompt },
                        { "role": "user", "content": user_prompt }
                    ],
                    "temperature": 0.7
                }))
                .send()
                .await
                .map_err(|e| format!("OpenAI request error: {e}"))?;

            let status = resp.status();
            let body: Value = resp
                .json()
                .await
                .map_err(|e| format!("Failed to parse OpenAI response: {e}"))?;

            if !status.is_success() {
                let err_detail = body
                    .pointer("/error/message")
                    .and_then(Value::as_str)
                    .unwrap_or("Upstream OpenAI error");
                return Err(format!("HTTP {}: {err_detail}", status.as_u16()));
            }

            let text = body
                .pointer("/choices/0/message/content")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "OpenAI returned an empty completion".to_string())?;

            Ok(text.to_string())
        }
        AiProviderKind::Gemini => {
            if provider.model.is_empty()
                || provider.model.len() > 128
                || !provider
                    .model
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
            {
                return Err("Invalid Gemini model name".to_string());
            }
            let url = format!(
                "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
                provider.model
            );

            let resp = client
                .post(&url)
                .header("x-goog-api-key", &provider.api_key)
                .json(&json!({
                    "systemInstruction": {
                        "parts": [{ "text": system_prompt }]
                    },
                    "contents": [
                        {
                            "role": "user",
                            "parts": [{ "text": user_prompt }]
                        }
                    ]
                }))
                .send()
                .await
                .map_err(|e| format!("Gemini request error: {e}"))?;

            let status = resp.status();
            let body: Value = resp
                .json()
                .await
                .map_err(|e| format!("Failed to parse Gemini response: {e}"))?;

            if !status.is_success() {
                let err_detail = body
                    .pointer("/error/message")
                    .and_then(Value::as_str)
                    .unwrap_or("Upstream Gemini error");
                return Err(format!("HTTP {}: {err_detail}", status.as_u16()));
            }

            let text = body
                .pointer("/candidates/0/content/parts/0/text")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "Gemini returned an empty completion".to_string())?;

            Ok(text.to_string())
        }
    }
}
