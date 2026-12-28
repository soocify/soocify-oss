use std::env;

use chrono::{DateTime, Utc};
use serde::Serialize;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AiChatProviderKind {
    OpenAi,
    Anthropic,
    Gemini,
}

#[derive(Debug, Clone)]
pub struct AiChatProviderConfig {
    pub kind: AiChatProviderKind,
    pub api_key: String,
    pub model: String,
    pub base_url: Option<String>,
}

impl AiChatProviderConfig {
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
                kind: AiChatProviderKind::OpenAi,
                api_key,
                model,
                base_url,
            });
        }

        if let Some(api_key) = non_empty("ANTHROPIC_API_KEY") {
            let model = non_empty("ANTHROPIC_MODEL")
                .or_else(|| non_empty("AI_TEXT_MODEL"))
                .unwrap_or_else(|| "claude-3-5-sonnet-latest".to_string());
            let base_url = non_empty("ANTHROPIC_BASE_URL");
            return Some(Self {
                kind: AiChatProviderKind::Anthropic,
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
                kind: AiChatProviderKind::Gemini,
                api_key,
                model,
                base_url: None,
            });
        }

        if let Some(api_key) = non_empty("AI_API_KEY") {
            let provider_hint = non_empty("AI_PROVIDER")
                .unwrap_or_else(|| "openai".to_string())
                .to_ascii_lowercase();
            let kind = if provider_hint.contains("anthropic") || provider_hint.contains("claude") {
                AiChatProviderKind::Anthropic
            } else if provider_hint.contains("gemini") || provider_hint.contains("google") {
                AiChatProviderKind::Gemini
            } else {
                AiChatProviderKind::OpenAi
            };
            let default_model = match kind {
                AiChatProviderKind::OpenAi => "gpt-4o-mini",
                AiChatProviderKind::Anthropic => "claude-3-5-sonnet-latest",
                AiChatProviderKind::Gemini => "gemini-2.0-flash",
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
            AiChatProviderKind::OpenAi => "openai",
            AiChatProviderKind::Anthropic => "anthropic",
            AiChatProviderKind::Gemini => "gemini",
        }
    }
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct BrandProfileRow {
    pub brand_voice: Option<String>,
    pub audience: Option<String>,
    pub industry: Option<String>,
    pub languages: Vec<String>,
    pub banned_words: Vec<String>,
    pub default_cta: Option<String>,
    pub auto_approve_tools: Vec<String>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct SocialAccountLite {
    pub id: Uuid,
    pub platform: String,
    pub name: String,
    pub active: bool,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct CategoryLite {
    pub id: Uuid,
    pub name: String,
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct RecentPostLite {
    pub id: Uuid,
    pub title: Option<String>,
    pub content: Option<String>,
    pub status: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct TemplateLite {
    pub id: Uuid,
    pub name: String,
    pub description: Option<String>,
    pub modality: String,
}

#[derive(Debug, Default)]
pub struct TokenUsageAccumulator {
    pub prompt_tokens: i64,
    pub completion_tokens: i64,
    pub total_tokens: i64,
    pub calls: i32,
    pub model: Option<String>,
    pub provider: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ProviderToolCall {
    pub id: String,
    pub name: String,
    pub arguments: serde_json::Value,
}

#[derive(Debug, Clone)]
pub struct ProviderTurnResult {
    pub content: Option<String>,
    pub tool_calls: Vec<ProviderToolCall>,
    pub model: String,
    pub prompt_tokens: i64,
    pub completion_tokens: i64,
    pub total_tokens: i64,
}
