use std::env;

use serde::Serialize;

#[derive(Debug, Clone)]
pub enum AiProviderKind {
    OpenAi,
    Gemini,
}

#[derive(Debug, Clone)]
pub struct AiProviderConfig {
    pub kind: AiProviderKind,
    pub api_key: String,
    pub model: String,
    pub base_url: Option<String>,
}

impl AiProviderConfig {
    pub fn detect() -> Option<Self> {
        let non_empty = |key: &str| {
            env::var(key)
                .ok()
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
        };

        if let Some(api_key) = non_empty("OPENAI_API_KEY") {
            let model = non_empty("OPENAI_MODEL")
                .or_else(|| non_empty("AI_TEXT_MODEL"))
                .unwrap_or_else(|| "gpt-4o-mini".to_string());
            let base_url = non_empty("OPENAI_BASE_URL").or_else(|| non_empty("AI_BASE_URL"));
            return Some(Self {
                kind: AiProviderKind::OpenAi,
                api_key,
                model,
                base_url,
            });
        }

        if let Some(api_key) = non_empty("GEMINI_API_KEY") {
            let model = non_empty("GEMINI_MODEL")
                .or_else(|| non_empty("AI_TEXT_MODEL"))
                .unwrap_or_else(|| "gemini-2.0-flash".to_string());
            return Some(Self {
                kind: AiProviderKind::Gemini,
                api_key,
                model,
                base_url: None,
            });
        }

        if let Some(api_key) = non_empty("AI_API_KEY") {
            let provider_hint = non_empty("AI_PROVIDER")
                .unwrap_or_else(|| "openai".to_string())
                .to_ascii_lowercase();
            let kind = if provider_hint.contains("gemini") || provider_hint.contains("google") {
                AiProviderKind::Gemini
            } else {
                AiProviderKind::OpenAi
            };
            let default_model = match kind {
                AiProviderKind::OpenAi => "gpt-4o-mini",
                AiProviderKind::Gemini => "gemini-2.0-flash",
            };
            let model = non_empty("AI_TEXT_MODEL")
                .or_else(|| non_empty("AI_MODEL"))
                .unwrap_or_else(|| default_model.to_string());
            let base_url = non_empty("AI_BASE_URL").or_else(|| non_empty("OPENAI_BASE_URL"));
            return Some(Self {
                kind,
                api_key,
                model,
                base_url,
            });
        }

        None
    }

    pub fn provider_name(&self) -> &'static str {
        match self.kind {
            AiProviderKind::OpenAi => "openai",
            AiProviderKind::Gemini => "gemini",
        }
    }
}

#[derive(Debug, sqlx::FromRow)]
pub struct AiUsageSummaryRow {
    pub total_generations: i64,
    pub succeeded_generations: i64,
    pub failed_generations: i64,
    pub credits_spent: i64,
    pub cost_usd: f64,
}

#[derive(Debug, sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiUsageModalityRow {
    pub modality: String,
    pub count: i64,
    pub credits_spent: i64,
    pub cost_usd: f64,
}
