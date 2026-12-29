use std::env;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::PgPool;
use uuid::Uuid;

use crate::{
    crypto,
    error::{AppError, AppResult},
    modules::{
        ai::model::{AiProviderConfig, AiProviderKind},
        ai_chat::model::{AiChatProviderConfig, AiChatProviderKind},
    },
};

const DEFAULT_OPENAI_MODEL: &str = "gpt-4o-mini";
const DEFAULT_GEMINI_MODEL: &str = "gemini-2.0-flash";
const DEFAULT_ANTHROPIC_MODEL: &str = "claude-3-5-sonnet-latest";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredProviderEntry {
    #[serde(skip_serializing_if = "Option::is_none")]
    api_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    base_url: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredAiProviders {
    #[serde(skip_serializing_if = "Option::is_none")]
    default_provider: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    openai: Option<StoredProviderEntry>,
    #[serde(skip_serializing_if = "Option::is_none")]
    gemini: Option<StoredProviderEntry>,
    #[serde(skip_serializing_if = "Option::is_none")]
    anthropic: Option<StoredProviderEntry>,
}

#[derive(Debug, Clone, Default)]
struct EnvProviderSnapshot {
    api_key: Option<String>,
    model: Option<String>,
    base_url: Option<String>,
}

#[derive(Debug, Clone, Default)]
struct EnvProviders {
    openai: EnvProviderSnapshot,
    gemini: EnvProviderSnapshot,
    anthropic: EnvProviderSnapshot,
}

impl EnvProviders {
    fn from_env() -> Self {
        let non_empty = |key: &str| {
            env::var(key)
                .ok()
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
        };

        Self {
            openai: EnvProviderSnapshot {
                api_key: non_empty("OPENAI_API_KEY"),
                model: non_empty("OPENAI_MODEL").or_else(|| non_empty("AI_TEXT_MODEL")),
                base_url: non_empty("OPENAI_BASE_URL").or_else(|| non_empty("AI_BASE_URL")),
            },
            gemini: EnvProviderSnapshot {
                api_key: non_empty("GEMINI_API_KEY"),
                model: non_empty("GEMINI_MODEL").or_else(|| non_empty("AI_TEXT_MODEL")),
                base_url: None,
            },
            anthropic: EnvProviderSnapshot {
                api_key: non_empty("ANTHROPIC_API_KEY"),
                model: non_empty("ANTHROPIC_MODEL").or_else(|| non_empty("AI_TEXT_MODEL")),
                base_url: non_empty("ANTHROPIC_BASE_URL"),
            },
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProviderStatusView {
    pub configured: bool,
    pub source: &'static str,
    pub masked_key: Option<String>,
    pub model: String,
    pub default_model: &'static str,
    pub base_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProvidersMap {
    pub openai: AiProviderStatusView,
    pub gemini: AiProviderStatusView,
    pub anthropic: AiProviderStatusView,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProvidersView {
    pub default_provider: String,
    pub providers: AiProvidersMap,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAiProviderEntryDto {
    pub api_key: Option<String>,
    pub clear_api_key: Option<bool>,
    pub model: Option<String>,
    pub base_url: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAiProvidersDto {
    pub default_provider: Option<String>,
    pub openai: Option<UpdateAiProviderEntryDto>,
    pub gemini: Option<UpdateAiProviderEntryDto>,
    pub anthropic: Option<UpdateAiProviderEntryDto>,
}

/// Masks an API key so only a short prefix/suffix hint is ever returned to clients.
pub fn mask_api_key(raw: &str) -> String {
    let trimmed = raw.trim();
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() >= 10 {
        let prefix: String = chars[..3].iter().collect();
        let suffix: String = chars[chars.len() - 4..].iter().collect();
        format!("{prefix}...{suffix}")
    } else {
        "••••".to_string()
    }
}

fn validate_base_url(raw: &str) -> AppResult<Option<String>> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let rest = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"));
    match rest {
        Some(host_part) if !host_part.is_empty() && !host_part.contains(char::is_whitespace) => {
            Ok(Some(trimmed.to_string()))
        }
        _ => Err(AppError::bad_request(
            "Base URL must be a valid http:// or https:// URL",
        )),
    }
}

fn decrypt_non_empty(stored: Option<&str>) -> Option<String> {
    stored
        .map(crypto::decrypt_token)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn clean_opt(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn build_status_view(
    stored: Option<&StoredProviderEntry>,
    env_snap: &EnvProviderSnapshot,
    default_model: &'static str,
    allow_base_url: bool,
) -> AiProviderStatusView {
    let workspace_key = decrypt_non_empty(stored.and_then(|e| e.api_key.as_deref()));
    let workspace_model = clean_opt(stored.and_then(|e| e.model.as_deref()));
    let workspace_base_url = if allow_base_url {
        clean_opt(stored.and_then(|e| e.base_url.as_deref()))
    } else {
        None
    };

    let model = workspace_model
        .or_else(|| env_snap.model.clone())
        .unwrap_or_else(|| default_model.to_string());
    let base_url = if allow_base_url {
        workspace_base_url.or_else(|| env_snap.base_url.clone())
    } else {
        None
    };

    if let Some(key) = workspace_key {
        AiProviderStatusView {
            configured: true,
            source: "workspace",
            masked_key: Some(mask_api_key(&key)),
            model,
            default_model,
            base_url,
        }
    } else if let Some(ref key) = env_snap.api_key {
        AiProviderStatusView {
            configured: true,
            source: "env",
            masked_key: Some(mask_api_key(key)),
            model,
            default_model,
            base_url,
        }
    } else {
        AiProviderStatusView {
            configured: false,
            source: "none",
            masked_key: None,
            model,
            default_model,
            base_url,
        }
    }
}

fn build_providers_view(stored: &StoredAiProviders, env_snap: &EnvProviders) -> AiProvidersView {
    let default_provider = stored
        .default_provider
        .as_deref()
        .filter(|p| matches!(*p, "openai" | "gemini" | "anthropic"))
        .unwrap_or("auto")
        .to_string();

    AiProvidersView {
        default_provider,
        providers: AiProvidersMap {
            openai: build_status_view(
                stored.openai.as_ref(),
                &env_snap.openai,
                DEFAULT_OPENAI_MODEL,
                true,
            ),
            gemini: build_status_view(
                stored.gemini.as_ref(),
                &env_snap.gemini,
                DEFAULT_GEMINI_MODEL,
                false,
            ),
            anthropic: build_status_view(
                stored.anthropic.as_ref(),
                &env_snap.anthropic,
                DEFAULT_ANTHROPIC_MODEL,
                true,
            ),
        },
    }
}

fn apply_entry_update(
    slot: &mut Option<StoredProviderEntry>,
    patch: UpdateAiProviderEntryDto,
    allow_base_url: bool,
) -> AppResult<()> {
    let mut entry = slot.take().unwrap_or_default();

    if patch.clear_api_key == Some(true) {
        entry.api_key = None;
    } else if let Some(raw_key) = patch.api_key {
        let trimmed = raw_key.trim();
        if !trimmed.is_empty() {
            entry.api_key = Some(crypto::encrypt_token(trimmed));
        }
    }

    if let Some(raw_model) = patch.model {
        let trimmed = raw_model.trim();
        entry.model = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        };
    }

    if allow_base_url {
        if let Some(raw_url) = patch.base_url {
            entry.base_url = validate_base_url(&raw_url)?;
        }
    } else {
        entry.base_url = None;
    }

    if entry.api_key.is_none() && entry.model.is_none() && entry.base_url.is_none() {
        *slot = None;
    } else {
        *slot = Some(entry);
    }

    Ok(())
}

fn apply_provider_updates(
    stored: &mut StoredAiProviders,
    body: UpdateAiProvidersDto,
) -> AppResult<()> {
    if let Some(dp) = body.default_provider {
        let normalized = dp.trim().to_ascii_lowercase();
        match normalized.as_str() {
            "" | "auto" => stored.default_provider = None,
            "openai" | "gemini" | "anthropic" => stored.default_provider = Some(normalized),
            _ => {
                return Err(AppError::bad_request(
                    "defaultProvider must be one of: auto, openai, gemini, anthropic",
                ));
            }
        }
    }

    if let Some(patch) = body.openai {
        apply_entry_update(&mut stored.openai, patch, true)?;
    }
    if let Some(patch) = body.gemini {
        apply_entry_update(&mut stored.gemini, patch, false)?;
    }
    if let Some(patch) = body.anthropic {
        apply_entry_update(&mut stored.anthropic, patch, true)?;
    }

    Ok(())
}

async fn load_stored_providers(
    pool: &PgPool,
    organization_id: Uuid,
) -> AppResult<StoredAiProviders> {
    let raw: Option<Option<Value>> =
        sqlx::query_scalar("SELECT settings->'aiProviders' FROM organizations WHERE id = $1")
            .bind(organization_id)
            .fetch_optional(pool)
            .await?;

    Ok(raw
        .flatten()
        .and_then(|v| serde_json::from_value::<StoredAiProviders>(v).ok())
        .unwrap_or_default())
}

pub async fn get_providers(pool: &PgPool, organization_id: Uuid) -> AppResult<AiProvidersView> {
    let stored = load_stored_providers(pool, organization_id).await?;
    Ok(build_providers_view(&stored, &EnvProviders::from_env()))
}

pub async fn update_providers(
    pool: &PgPool,
    organization_id: Uuid,
    body: UpdateAiProvidersDto,
) -> AppResult<AiProvidersView> {
    let mut stored = load_stored_providers(pool, organization_id).await?;
    apply_provider_updates(&mut stored, body)?;

    let json_val = serde_json::to_value(&stored).map_err(|e| AppError::Internal(e.into()))?;

    sqlx::query(
        r#"
        UPDATE organizations
           SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{aiProviders}', $2::jsonb, true),
               updated_at = NOW()
         WHERE id = $1
        "#,
    )
    .bind(organization_id)
    .bind(&json_val)
    .execute(pool)
    .await?;

    get_providers(pool, organization_id).await
}

fn studio_provider_from_entry(
    stored: &StoredAiProviders,
    provider_name: &str,
) -> Option<AiProviderConfig> {
    match provider_name {
        "openai" => {
            let entry = stored.openai.as_ref()?;
            let api_key = decrypt_non_empty(entry.api_key.as_deref())?;
            let model = clean_opt(entry.model.as_deref())
                .unwrap_or_else(|| DEFAULT_OPENAI_MODEL.to_string());
            let base_url = clean_opt(entry.base_url.as_deref());
            Some(AiProviderConfig {
                kind: AiProviderKind::OpenAi,
                api_key,
                model,
                base_url,
            })
        }
        "gemini" => {
            let entry = stored.gemini.as_ref()?;
            let api_key = decrypt_non_empty(entry.api_key.as_deref())?;
            let model = clean_opt(entry.model.as_deref())
                .unwrap_or_else(|| DEFAULT_GEMINI_MODEL.to_string());
            Some(AiProviderConfig {
                kind: AiProviderKind::Gemini,
                api_key,
                model,
                base_url: None,
            })
        }
        _ => None,
    }
}

fn resolve_studio_from_stored(
    stored: &StoredAiProviders,
    env_fallback: Option<AiProviderConfig>,
) -> Option<AiProviderConfig> {
    let order: [&str; 2] = match stored.default_provider.as_deref() {
        Some("gemini") => ["gemini", "openai"],
        _ => ["openai", "gemini"],
    };

    for name in order {
        if let Some(cfg) = studio_provider_from_entry(stored, name) {
            return Some(cfg);
        }
    }

    env_fallback
}

pub async fn resolve_ai_studio_provider(
    pool: &PgPool,
    organization_id: Uuid,
) -> Option<AiProviderConfig> {
    let stored = load_stored_providers(pool, organization_id)
        .await
        .unwrap_or_default();
    resolve_studio_from_stored(&stored, AiProviderConfig::detect())
}

fn chat_provider_from_entry(
    stored: &StoredAiProviders,
    provider_name: &str,
) -> Option<AiChatProviderConfig> {
    match provider_name {
        "openai" => {
            let entry = stored.openai.as_ref()?;
            let api_key = decrypt_non_empty(entry.api_key.as_deref())?;
            let model = clean_opt(entry.model.as_deref())
                .unwrap_or_else(|| DEFAULT_OPENAI_MODEL.to_string());
            let base_url = clean_opt(entry.base_url.as_deref());
            Some(AiChatProviderConfig {
                kind: AiChatProviderKind::OpenAi,
                api_key,
                model,
                base_url,
            })
        }
        "anthropic" => {
            let entry = stored.anthropic.as_ref()?;
            let api_key = decrypt_non_empty(entry.api_key.as_deref())?;
            let model = clean_opt(entry.model.as_deref())
                .unwrap_or_else(|| DEFAULT_ANTHROPIC_MODEL.to_string());
            let base_url = clean_opt(entry.base_url.as_deref());
            Some(AiChatProviderConfig {
                kind: AiChatProviderKind::Anthropic,
                api_key,
                model,
                base_url,
            })
        }
        "gemini" => {
            let entry = stored.gemini.as_ref()?;
            let api_key = decrypt_non_empty(entry.api_key.as_deref())?;
            let model = clean_opt(entry.model.as_deref())
                .unwrap_or_else(|| DEFAULT_GEMINI_MODEL.to_string());
            Some(AiChatProviderConfig {
                kind: AiChatProviderKind::Gemini,
                api_key,
                model,
                base_url: None,
            })
        }
        _ => None,
    }
}

fn resolve_chat_from_stored(
    stored: &StoredAiProviders,
    env_fallback: Option<AiChatProviderConfig>,
) -> Option<AiChatProviderConfig> {
    let order: [&str; 3] = match stored.default_provider.as_deref() {
        Some("anthropic") => ["anthropic", "openai", "gemini"],
        Some("gemini") => ["gemini", "openai", "anthropic"],
        _ => ["openai", "anthropic", "gemini"],
    };

    for name in order {
        if let Some(cfg) = chat_provider_from_entry(stored, name) {
            return Some(cfg);
        }
    }

    env_fallback
}

pub async fn resolve_ai_chat_provider(
    pool: &PgPool,
    organization_id: Uuid,
) -> Option<AiChatProviderConfig> {
    let stored = load_stored_providers(pool, organization_id)
        .await
        .unwrap_or_default();
    resolve_chat_from_stored(&stored, AiChatProviderConfig::detect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mask_api_key_masks_long_and_short_keys() {
        assert_eq!(mask_api_key("test-openai-key-1234"), "tes...1234");
        assert_eq!(mask_api_key("  demo-gemini-key-9876  "), "dem...9876");
        assert_eq!(mask_api_key("shortkey"), "••••");
        assert_eq!(mask_api_key("123456789"), "••••");
        assert_eq!(mask_api_key("1234567890"), "123...7890");
        assert_eq!(mask_api_key(""), "••••");
    }

    #[test]
    fn workspace_key_overrides_env_key_in_studio_and_chat_resolution() {
        let mut stored = StoredAiProviders::default();
        apply_provider_updates(
            &mut stored,
            UpdateAiProvidersDto {
                openai: Some(UpdateAiProviderEntryDto {
                    api_key: Some("test-openai-key-1234".to_string()),
                    model: Some("gpt-4.1-mini".to_string()),
                    base_url: Some("https://proxy.example.com/v1".to_string()),
                    ..Default::default()
                }),
                ..Default::default()
            },
        )
        .expect("valid update");

        let env_studio = Some(AiProviderConfig {
            kind: AiProviderKind::Gemini,
            api_key: "env-gemini-key-0000".to_string(),
            model: DEFAULT_GEMINI_MODEL.to_string(),
            base_url: None,
        });
        let resolved_studio = resolve_studio_from_stored(&stored, env_studio).expect("studio");
        assert_eq!(resolved_studio.provider_name(), "openai");
        assert_eq!(resolved_studio.api_key, "test-openai-key-1234");
        assert_eq!(resolved_studio.model, "gpt-4.1-mini");
        assert_eq!(
            resolved_studio.base_url.as_deref(),
            Some("https://proxy.example.com/v1")
        );

        let env_chat = Some(AiChatProviderConfig {
            kind: AiChatProviderKind::Anthropic,
            api_key: "env-claude-key-0000".to_string(),
            model: DEFAULT_ANTHROPIC_MODEL.to_string(),
            base_url: None,
        });
        let resolved_chat = resolve_chat_from_stored(&stored, env_chat).expect("chat");
        assert_eq!(resolved_chat.provider_name(), "openai");
        assert_eq!(resolved_chat.api_key, "test-openai-key-1234");
    }

    #[test]
    fn falls_back_to_env_when_workspace_unconfigured() {
        let stored = StoredAiProviders::default();
        let env_studio = Some(AiProviderConfig {
            kind: AiProviderKind::Gemini,
            api_key: "demo-gemini-key-9876".to_string(),
            model: DEFAULT_GEMINI_MODEL.to_string(),
            base_url: None,
        });
        let resolved = resolve_studio_from_stored(&stored, env_studio).expect("env fallback");
        assert_eq!(resolved.provider_name(), "gemini");
        assert_eq!(resolved.api_key, "demo-gemini-key-9876");

        let env_snap = EnvProviders {
            gemini: EnvProviderSnapshot {
                api_key: Some("demo-gemini-key-9876".to_string()),
                model: None,
                base_url: None,
            },
            ..Default::default()
        };
        let view = build_providers_view(&stored, &env_snap);
        assert_eq!(view.default_provider, "auto");
        assert!(view.providers.gemini.configured);
        assert_eq!(view.providers.gemini.source, "env");
        assert_eq!(
            view.providers.gemini.masked_key.as_deref(),
            Some("dem...9876")
        );
        assert!(!view.providers.openai.configured);
        assert_eq!(view.providers.openai.source, "none");
        assert!(view.providers.openai.masked_key.is_none());
    }

    #[test]
    fn default_provider_selection_is_honored() {
        let mut stored = StoredAiProviders::default();
        apply_provider_updates(
            &mut stored,
            UpdateAiProvidersDto {
                default_provider: Some("gemini".to_string()),
                openai: Some(UpdateAiProviderEntryDto {
                    api_key: Some("test-openai-key-1234".to_string()),
                    ..Default::default()
                }),
                gemini: Some(UpdateAiProviderEntryDto {
                    api_key: Some("demo-gemini-key-9876".to_string()),
                    model: Some("gemini-2.5-flash".to_string()),
                    ..Default::default()
                }),
                anthropic: Some(UpdateAiProviderEntryDto {
                    api_key: Some("demo-claude-key-4321".to_string()),
                    ..Default::default()
                }),
            },
        )
        .expect("valid update");

        let studio = resolve_studio_from_stored(&stored, None).expect("studio");
        assert_eq!(studio.provider_name(), "gemini");
        assert_eq!(studio.model, "gemini-2.5-flash");

        let chat = resolve_chat_from_stored(&stored, None).expect("chat");
        assert_eq!(chat.provider_name(), "gemini");

        // Switch default to anthropic: chat picks anthropic, studio falls back to openai.
        apply_provider_updates(
            &mut stored,
            UpdateAiProvidersDto {
                default_provider: Some("anthropic".to_string()),
                ..Default::default()
            },
        )
        .expect("valid default update");

        let chat_anthropic = resolve_chat_from_stored(&stored, None).expect("chat");
        assert_eq!(chat_anthropic.provider_name(), "anthropic");

        let studio_fallback = resolve_studio_from_stored(&stored, None).expect("studio");
        assert_eq!(studio_fallback.provider_name(), "openai");

        // Clearing defaultProvider via "auto" resets to auto.
        apply_provider_updates(
            &mut stored,
            UpdateAiProvidersDto {
                default_provider: Some("auto".to_string()),
                ..Default::default()
            },
        )
        .expect("reset default");
        assert!(stored.default_provider.is_none());
    }

    #[test]
    fn rejects_invalid_base_url_and_default_provider() {
        let mut stored = StoredAiProviders::default();
        let err = apply_provider_updates(
            &mut stored,
            UpdateAiProvidersDto {
                openai: Some(UpdateAiProviderEntryDto {
                    base_url: Some("ftp://bad.example.com".to_string()),
                    ..Default::default()
                }),
                ..Default::default()
            },
        )
        .unwrap_err();
        assert!(matches!(err, AppError::BadRequest(_)));

        let err2 = apply_provider_updates(
            &mut stored,
            UpdateAiProvidersDto {
                anthropic: Some(UpdateAiProviderEntryDto {
                    base_url: Some("https://".to_string()),
                    ..Default::default()
                }),
                ..Default::default()
            },
        )
        .unwrap_err();
        assert!(matches!(err2, AppError::BadRequest(_)));

        let err3 = apply_provider_updates(
            &mut stored,
            UpdateAiProvidersDto {
                default_provider: Some("unknown-provider".to_string()),
                ..Default::default()
            },
        )
        .unwrap_err();
        assert!(matches!(err3, AppError::BadRequest(_)));
    }
}
