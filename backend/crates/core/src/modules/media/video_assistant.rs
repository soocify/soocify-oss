use std::{env, time::Duration};

use serde_json::{json, Map, Value};
use uuid::Uuid;

use crate::{
    error::{AppError, AppResult},
    modules::notifications::{notify_ai_assistant_reply, AiAssistantReplyInput},
    state::AppState,
};

use super::dto::{
    AssistantReply, ColourLook, VideoAssistantReportDto, VideoAssistantReportResponse,
};

const LOOK_IDS: &[&str] = &[
    "none",
    "vivid",
    "bright",
    "warm",
    "cool",
    "cinematic",
    "moody",
    "fade",
    "vintage",
    "bw",
];

const TEXT_PRESETS: &[&str] = &[
    "title", "subtitle", "body", "lower", "boxed", "outline", "neon", "quote",
];

const ACTIONS_GUIDE: &str = r#"
Actions (times are seconds within the SELECTED clip, 0 = its first frame, unless noted):
- {"type":"colour", "brightness"?:-0.5..0.5, "contrast"?:0.5..1.8, "saturation"?:0..2, "temperature"?:-1..1 (warm +), "tint"?:-1..1 (magenta +), "shadows"?:-1..1, "highlights"?:-1..1}  absolute values; omit what should stay
- {"type":"look", "look": one of none|vivid|bright|warm|cool|cinematic|moody|fade|vintage|bw}
- {"type":"auto_enhance"}  automatic exposure/contrast/white-balance fix
- {"type":"cut", "from": s, "to": s}  remove that part of the clip and close the gap (use from=0 to cut the start, to=clip duration to cut the end)
- {"type":"split", "at": s}
- {"type":"speed", "speed": 0.25..4}
- {"type":"volume", "volume": 0..2}  1 = unchanged
- {"type":"mute", "muted": true|false}
- {"type":"fade", "in"?: 0..3, "out"?: 0..3}
- {"type":"frame", "fit"?: "cover"|"contain", "scale"?: 0.1..4, "x"?: 0..1, "y"?: 0..1, "rotation"?: -180..180}  cover fills the frame
- {"type":"clean_audio", "mode": "denoise"|"voice"}  denoise = remove background noise; voice = isolate the speaker
- {"type":"separate_audio"}  put the sound on its own audio track
- {"type":"captions", "language"?: ISO 639-1 code or "", "words_per_caption"?: 1..8}  transcribe speech into captions
- {"type":"text", "text": string, "preset"?: one of title|subtitle|body|lower|boxed|outline|neon|quote, "at"?: s, "duration"?: s}  "at" is seconds on the whole timeline
- {"type":"adjustment_layer", "look"?: look id, "colour"?: {colour fields}}  colour the selected clip's time range (or the whole video) with a separate layer
- {"type":"duplicate"}
- {"type":"delete"}
"#;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LlmProviderKind {
    OpenAi,
    Anthropic,
    Gemini,
}

#[derive(Debug, Clone)]
struct AssistantLlmConfig {
    kind: LlmProviderKind,
    api_key: String,
    model: String,
    base_url: Option<String>,
}

impl AssistantLlmConfig {
    fn detect() -> Option<Self> {
        let non_empty = |key: &str| {
            env::var(key)
                .ok()
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
        };

        if let Some(api_key) = non_empty("GEMINI_API_KEY") {
            let model = non_empty("GEMINI_TEXT_MODEL")
                .or_else(|| non_empty("GEMINI_MODEL"))
                .or_else(|| non_empty("AI_TEXT_MODEL"))
                .unwrap_or_else(|| "gemini-2.0-flash".to_string());
            return Some(Self {
                kind: LlmProviderKind::Gemini,
                api_key,
                model,
                base_url: None,
            });
        }

        if let Some(api_key) = non_empty("OPENAI_API_KEY") {
            let model = non_empty("OPENAI_ASSISTANT_MODEL")
                .or_else(|| non_empty("OPENAI_TRANSLATE_MODEL"))
                .or_else(|| non_empty("OPENAI_MODEL"))
                .or_else(|| non_empty("AI_TEXT_MODEL"))
                .unwrap_or_else(|| "gpt-4o-mini".to_string());
            let base_url = non_empty("OPENAI_BASE_URL").or_else(|| non_empty("AI_BASE_URL"));
            return Some(Self {
                kind: LlmProviderKind::OpenAi,
                api_key,
                model,
                base_url,
            });
        }

        if let Some(api_key) = non_empty("ANTHROPIC_API_KEY") {
            let model = non_empty("ANTHROPIC_MODEL")
                .or_else(|| non_empty("AI_TEXT_MODEL"))
                .unwrap_or_else(|| "claude-3-5-haiku-latest".to_string());
            let base_url = non_empty("ANTHROPIC_BASE_URL");
            return Some(Self {
                kind: LlmProviderKind::Anthropic,
                api_key,
                model,
                base_url,
            });
        }

        if let Some(api_key) = non_empty("AI_API_KEY") {
            let hint = non_empty("AI_PROVIDER")
                .unwrap_or_else(|| "openai".to_string())
                .to_ascii_lowercase();
            let kind = if hint.contains("anthropic") || hint.contains("claude") {
                LlmProviderKind::Anthropic
            } else if hint.contains("gemini") || hint.contains("google") {
                LlmProviderKind::Gemini
            } else {
                LlmProviderKind::OpenAi
            };
            let default_model = match kind {
                LlmProviderKind::OpenAi => "gpt-4o-mini",
                LlmProviderKind::Anthropic => "claude-3-5-haiku-latest",
                LlmProviderKind::Gemini => "gemini-2.0-flash",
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
}

/// Colour settings for a described look ("warm golden hour").
pub async fn colour_look(prompt: &str) -> AppResult<ColourLook> {
    let text = take_chars(prompt.trim(), 400);
    if text.is_empty() {
        return Err(AppError::bad_request("Describe the look you want."));
    }

    let Some(cfg) = AssistantLlmConfig::detect() else {
        return Ok(fallback_colour_look(&text));
    };

    let system = concat!(
        "You are a colourist. Turn the description of a video look into JSON with these numeric keys: ",
        "brightness (-0.5..0.5, 0 neutral), contrast (0.5..1.8, 1 neutral), saturation (0..2, 1 neutral), ",
        "temperature (-1..1, positive warmer), tint (-1..1, positive magenta, negative green), ",
        "shadows (-1..1, positive lifts shadows), highlights (-1..1, positive brightens highlights), ",
        "and name (2-3 words). Keep changes tasteful; most values should stay close to neutral."
    );

    let raw = call_llm_json(&cfg, system, &text, 0.2).await?;
    Ok(clamp_colour_look(&raw))
}

/// Turn a natural-language edit request into validated, clamped editor actions.
pub async fn plan(instruction: &str, context: Option<&Value>) -> AppResult<AssistantReply> {
    let text = take_chars(instruction.trim(), 600);
    if text.is_empty() {
        return Err(AppError::bad_request("Tell the AI what to do."));
    }

    let Some(cfg) = AssistantLlmConfig::detect() else {
        return Ok(fallback_plan(&text, context));
    };

    let ctx_raw = context
        .and_then(|v| serde_json::to_string(v).ok())
        .unwrap_or_else(|| "{}".to_string());
    let ctx = take_chars(&ctx_raw, 4000);

    let system = format!(
        "You edit short social videos inside a timeline editor. The user asks for a change; you answer with \
         JSON {{\"reply\": one short sentence saying what you did (or a question if the request is unclear or impossible), \
         \"actions\": [...]}} using ONLY the actions below, in the order they should run. Act on the selected clip. \
         If no clip is selected and the request needs one, return no actions and ask the user to select a clip. \
         Never invent media. Prefer the fewest actions that do what was asked. Keep colour changes tasteful.\n{ACTIONS_GUIDE}"
    );
    let user_msg = format!("Editor state: {ctx}\n\nRequest: {text}");

    let raw = call_llm_json(&cfg, &system, &user_msg, 0.1).await?;
    Ok(sanitize_plan_response(&raw))
}

/// Dispatch the AI assistant reply report asynchronously so the editor is not blocked.
pub fn report_assistant_reply(
    state: &AppState,
    organization_id: Uuid,
    user_id: Uuid,
    body: VideoAssistantReportDto,
) -> VideoAssistantReportResponse {
    let request = body.request.trim().to_string();
    if request.is_empty() {
        return VideoAssistantReportResponse { notified: false };
    }

    let status = match body.status.as_deref() {
        Some(s) if s.eq_ignore_ascii_case("error") => "error".to_string(),
        _ => "done".to_string(),
    };
    let project_id = body
        .project_id
        .as_deref()
        .map(|s| take_chars(s, 100))
        .filter(|s| !s.is_empty());
    let project_name = body
        .project_name
        .as_deref()
        .map(|s| take_chars(s, 120))
        .filter(|s| !s.is_empty());

    let input = AiAssistantReplyInput {
        organization_id,
        user_id,
        request,
        reply: body.reply,
        done: body.done,
        failed: body.failed,
        status,
        project_id,
        project_name,
    };

    let state_cloned = state.clone();
    tokio::spawn(async move {
        let _ = notify_ai_assistant_reply(&state_cloned, input).await;
    });

    VideoAssistantReportResponse { notified: true }
}

async fn call_llm_json(
    cfg: &AssistantLlmConfig,
    system: &str,
    user: &str,
    temperature: f64,
) -> AppResult<Value> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(45))
        .build()
        .map_err(|e| AppError::Internal(anyhow::anyhow!("Failed to build HTTP client: {e}")))?;

    let content = match cfg.kind {
        LlmProviderKind::OpenAi => {
            let base = cfg
                .base_url
                .as_deref()
                .unwrap_or("https://api.openai.com/v1")
                .trim_end_matches('/');
            let url = format!("{base}/chat/completions");
            let resp = client
                .post(&url)
                .bearer_auth(&cfg.api_key)
                .json(&json!({
                    "model": cfg.model,
                    "temperature": temperature,
                    "response_format": { "type": "json_object" },
                    "messages": [
                        { "role": "system", "content": system },
                        { "role": "user", "content": user }
                    ]
                }))
                .send()
                .await
                .map_err(|e| AppError::bad_request(format!("AI request failed: {e}")))?;

            let status = resp.status();
            let body: Value = resp.json().await.map_err(|_| {
                AppError::bad_request("The AI answered in a form we could not read. Try again.")
            })?;
            if !status.is_success() {
                let detail = body
                    .pointer("/error/message")
                    .and_then(Value::as_str)
                    .unwrap_or("Upstream AI error");
                return Err(AppError::bad_request(format!(
                    "AI provider error ({}): {detail}",
                    status.as_u16()
                )));
            }
            body.pointer("/choices/0/message/content")
                .and_then(Value::as_str)
                .unwrap_or("{}")
                .to_string()
        }
        LlmProviderKind::Anthropic => {
            let base = cfg
                .base_url
                .as_deref()
                .unwrap_or("https://api.anthropic.com")
                .trim_end_matches('/');
            let url = format!("{base}/v1/messages");
            let resp = client
                .post(&url)
                .header("x-api-key", &cfg.api_key)
                .header("anthropic-version", "2023-06-01")
                .json(&json!({
                    "model": cfg.model,
                    "max_tokens": 1024,
                    "temperature": temperature,
                    "system": format!("{system}\nReturn valid JSON only with no markdown fences."),
                    "messages": [
                        { "role": "user", "content": user }
                    ]
                }))
                .send()
                .await
                .map_err(|e| AppError::bad_request(format!("AI request failed: {e}")))?;

            let status = resp.status();
            let body: Value = resp.json().await.map_err(|_| {
                AppError::bad_request("The AI answered in a form we could not read. Try again.")
            })?;
            if !status.is_success() {
                let detail = body
                    .pointer("/error/message")
                    .and_then(Value::as_str)
                    .unwrap_or("Upstream AI error");
                return Err(AppError::bad_request(format!(
                    "AI provider error ({}): {detail}",
                    status.as_u16()
                )));
            }
            body.pointer("/content/0/text")
                .and_then(Value::as_str)
                .unwrap_or("{}")
                .to_string()
        }
        LlmProviderKind::Gemini => {
            if cfg.model.is_empty()
                || cfg.model.len() > 128
                || !cfg
                    .model
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
            {
                return Err(AppError::bad_request("Invalid Gemini model name"));
            }
            let url = format!(
                "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
                cfg.model
            );
            let resp = client
                .post(&url)
                .header("x-goog-api-key", &cfg.api_key)
                .json(&json!({
                    "systemInstruction": {
                        "parts": [{ "text": system }]
                    },
                    "generationConfig": {
                        "temperature": temperature,
                        "responseMimeType": "application/json"
                    },
                    "contents": [
                        {
                            "role": "user",
                            "parts": [{ "text": user }]
                        }
                    ]
                }))
                .send()
                .await
                .map_err(|e| AppError::bad_request(format!("AI request failed: {e}")))?;

            let status = resp.status();
            let body: Value = resp.json().await.map_err(|_| {
                AppError::bad_request("The AI answered in a form we could not read. Try again.")
            })?;
            if !status.is_success() {
                let detail = body
                    .pointer("/error/message")
                    .and_then(Value::as_str)
                    .unwrap_or("Upstream AI error");
                return Err(AppError::bad_request(format!(
                    "AI provider error ({}): {detail}",
                    status.as_u16()
                )));
            }
            body.pointer("/candidates/0/content/parts/0/text")
                .and_then(Value::as_str)
                .unwrap_or("{}")
                .to_string()
        }
    };

    parse_json_object(&content)
}

/// Parses a JSON object from an LLM response, stripping optional markdown fences.
pub fn parse_json_object(raw: &str) -> AppResult<Value> {
    let trimmed = raw.trim();
    if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
        if val.is_object() {
            return Ok(val);
        }
    }

    // Strip ```json ... ``` fences or leading/trailing prose around the outermost JSON object.
    if let (Some(start), Some(end)) = (trimmed.find('{'), trimmed.rfind('}')) {
        if end >= start {
            if let Ok(val) = serde_json::from_str::<Value>(&trimmed[start..=end]) {
                if val.is_object() {
                    return Ok(val);
                }
            }
        }
    }

    Err(AppError::bad_request(
        "The AI answered in a form we could not read. Try again.",
    ))
}

fn take_chars(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

fn clamp_num(val: Option<&Value>, lo: f64, hi: f64) -> Option<f64> {
    let raw = match val? {
        Value::Number(n) => n.as_f64()?,
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                return None;
            }
            trimmed.parse::<f64>().ok()?
        }
        _ => return None,
    };
    if !raw.is_finite() {
        return None;
    }
    Some(raw.clamp(lo, hi))
}

fn sanitize_colour_map(val: Option<&Value>) -> Map<String, Value> {
    let mut out = Map::new();
    let Some(obj) = val.and_then(Value::as_object) else {
        return out;
    };
    let bounds: &[(&str, f64, f64)] = &[
        ("brightness", -0.5, 0.5),
        ("contrast", 0.5, 1.8),
        ("saturation", 0.0, 2.0),
        ("temperature", -1.0, 1.0),
        ("tint", -1.0, 1.0),
        ("shadows", -1.0, 1.0),
        ("highlights", -1.0, 1.0),
    ];
    for &(key, lo, hi) in bounds {
        if let Some(n) = clamp_num(obj.get(key), lo, hi) {
            out.insert(key.to_string(), json!(n));
        }
    }
    out
}

/// Clamps raw JSON fields into a valid [`ColourLook`], matching `VideoAssistantService.colourLook`.
pub fn clamp_colour_look(raw: &Value) -> ColourLook {
    let c = sanitize_colour_map(Some(raw));
    let get = |key: &str, default: f64| c.get(key).and_then(Value::as_f64).unwrap_or(default);
    let name = raw
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| take_chars(s, 40))
        .unwrap_or_else(|| "Custom look".to_string());

    ColourLook {
        brightness: get("brightness", 0.0),
        contrast: get("contrast", 1.0),
        saturation: get("saturation", 1.0),
        temperature: get("temperature", 0.0),
        tint: get("tint", 0.0),
        shadows: get("shadows", 0.0),
        highlights: get("highlights", 0.0),
        name,
    }
}

/// Validates and clamps a single assistant action, returning `None` if unknown or invalid.
pub fn sanitize_action(v: &Value) -> Option<Value> {
    let obj = v.as_object()?;
    let action_type = obj.get("type").and_then(Value::as_str)?;
    let look = obj
        .get("look")
        .and_then(Value::as_str)
        .filter(|s| LOOK_IDS.contains(s));

    match action_type {
        "colour" => {
            let mut c = sanitize_colour_map(Some(v));
            if c.is_empty() {
                return None;
            }
            c.insert("type".to_string(), json!("colour"));
            Some(Value::Object(c))
        }
        "look" => look.map(|l| json!({ "type": "look", "look": l })),
        "auto_enhance" | "separate_audio" | "duplicate" | "delete" => {
            Some(json!({ "type": action_type }))
        }
        "cut" => {
            let from = clamp_num(obj.get("from"), 0.0, 36_000.0)?;
            let to = clamp_num(obj.get("to"), 0.0, 36_000.0)?;
            if to - from > 0.02 {
                Some(json!({ "type": "cut", "from": from, "to": to }))
            } else {
                None
            }
        }
        "split" => {
            let at = clamp_num(obj.get("at"), 0.0, 36_000.0)?;
            Some(json!({ "type": "split", "at": at }))
        }
        "speed" => {
            let speed = clamp_num(obj.get("speed"), 0.25, 4.0)?;
            Some(json!({ "type": "speed", "speed": speed }))
        }
        "volume" => {
            let volume = clamp_num(obj.get("volume"), 0.0, 2.0)?;
            Some(json!({ "type": "volume", "volume": volume }))
        }
        "mute" => {
            let muted = obj.get("muted") != Some(&Value::Bool(false));
            Some(json!({ "type": "mute", "muted": muted }))
        }
        "fade" => {
            let mut out = Map::new();
            if let Some(fi) = clamp_num(obj.get("in"), 0.0, 3.0) {
                out.insert("in".to_string(), json!(fi));
            }
            if let Some(fo) = clamp_num(obj.get("out"), 0.0, 3.0) {
                out.insert("out".to_string(), json!(fo));
            }
            if out.is_empty() {
                return None;
            }
            out.insert("type".to_string(), json!("fade"));
            Some(Value::Object(out))
        }
        "frame" => {
            let mut out = Map::new();
            if let Some(fit) = obj
                .get("fit")
                .and_then(Value::as_str)
                .filter(|s| matches!(*s, "cover" | "contain"))
            {
                out.insert("fit".to_string(), json!(fit));
            }
            if let Some(scale) = clamp_num(obj.get("scale"), 0.1, 4.0) {
                out.insert("scale".to_string(), json!(scale));
            }
            if let Some(x) = clamp_num(obj.get("x"), -0.5, 1.5) {
                out.insert("x".to_string(), json!(x));
            }
            if let Some(y) = clamp_num(obj.get("y"), -0.5, 1.5) {
                out.insert("y".to_string(), json!(y));
            }
            if let Some(rotation) = clamp_num(obj.get("rotation"), -180.0, 180.0) {
                out.insert("rotation".to_string(), json!(rotation));
            }
            if out.is_empty() {
                return None;
            }
            out.insert("type".to_string(), json!("frame"));
            Some(Value::Object(out))
        }
        "clean_audio" => {
            let mode = match obj.get("mode").and_then(Value::as_str) {
                Some("voice") => "voice",
                _ => "denoise",
            };
            Some(json!({ "type": "clean_audio", "mode": mode }))
        }
        "captions" => {
            let mut out = Map::new();
            out.insert("type".to_string(), json!("captions"));
            if let Some(lang) = obj.get("language").and_then(Value::as_str) {
                if lang.len() <= 3 && lang.bytes().all(|b| b.is_ascii_lowercase()) {
                    out.insert("language".to_string(), json!(lang));
                }
            }
            if let Some(wpc) = clamp_num(obj.get("words_per_caption"), 1.0, 8.0) {
                out.insert("words_per_caption".to_string(), json!(wpc));
            }
            Some(Value::Object(out))
        }
        "text" => {
            let text = obj
                .get("text")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| take_chars(s, 200))?;
            let mut out = Map::new();
            out.insert("type".to_string(), json!("text"));
            out.insert("text".to_string(), json!(text));
            if let Some(preset) = obj
                .get("preset")
                .and_then(Value::as_str)
                .filter(|s| TEXT_PRESETS.contains(s))
            {
                out.insert("preset".to_string(), json!(preset));
            }
            if let Some(at) = clamp_num(obj.get("at"), 0.0, 36_000.0) {
                out.insert("at".to_string(), json!(at));
            }
            if let Some(duration) = clamp_num(obj.get("duration"), 0.5, 60.0) {
                out.insert("duration".to_string(), json!(duration));
            }
            Some(Value::Object(out))
        }
        "adjustment_layer" => {
            let mut out = Map::new();
            out.insert("type".to_string(), json!("adjustment_layer"));
            if let Some(l) = look {
                out.insert("look".to_string(), json!(l));
            }
            let colour = sanitize_colour_map(obj.get("colour"));
            if !colour.is_empty() {
                out.insert("colour".to_string(), Value::Object(colour));
            }
            Some(Value::Object(out))
        }
        _ => None,
    }
}

/// Validates and clamps a full AI assistant reply JSON object.
pub fn sanitize_plan_response(raw: &Value) -> AssistantReply {
    let actions: Vec<Value> = raw
        .get("actions")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .take(12)
                .filter_map(sanitize_action)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    let reply = raw
        .get("reply")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| take_chars(s, 300))
        .unwrap_or_else(|| {
            if actions.is_empty() {
                "I could not do that here.".to_string()
            } else {
                "Done.".to_string()
            }
        });

    AssistantReply { reply, actions }
}

// ---------------------------------------------------------------------------
// Deterministic fallback parser (used when no LLM API key is configured)
// ---------------------------------------------------------------------------

pub fn fallback_colour_look(prompt: &str) -> ColourLook {
    let lower = prompt.to_ascii_lowercase();
    let mut brightness = 0.0_f64;
    let mut contrast = 1.0_f64;
    let mut saturation = 1.0_f64;
    let mut temperature = 0.0_f64;
    let mut tint = 0.0_f64;
    let mut shadows = 0.0_f64;
    let mut highlights = 0.0_f64;
    let mut label: Option<&str> = None;

    if lower.contains("golden hour") || lower.contains("sunset") {
        temperature += 0.4;
        brightness += 0.05;
        saturation += 0.18;
        shadows += 0.1;
        label = Some("Golden hour");
    } else if lower.contains("warm") || lower.contains("amber") || lower.contains("sunny") {
        temperature += 0.3;
        saturation += 0.1;
        label = Some("Warm glow");
    }

    if lower.contains("cool")
        || lower.contains("cold")
        || lower.contains("winter")
        || lower.contains("arctic")
        || lower.contains("blue")
    {
        temperature -= 0.32;
        contrast += 0.08;
        saturation -= 0.05;
        label.get_or_insert("Cool tone");
    }

    if lower.contains("cinematic") || lower.contains("film") || lower.contains("movie") {
        contrast += 0.2;
        saturation -= 0.08;
        shadows -= 0.15;
        highlights -= 0.1;
        temperature += 0.08;
        label = Some("Cinematic film");
    }

    if lower.contains("moody")
        || lower.contains("dark")
        || lower.contains("noir")
        || lower.contains("dramatic")
    {
        brightness -= 0.12;
        contrast += 0.25;
        saturation -= 0.22;
        shadows -= 0.25;
        label.get_or_insert("Moody contrast");
    }

    if lower.contains("vintage")
        || lower.contains("retro")
        || lower.contains("fade")
        || lower.contains("faded")
    {
        contrast -= 0.12;
        saturation -= 0.2;
        temperature += 0.16;
        shadows += 0.22;
        label.get_or_insert("Vintage fade");
    }

    if lower.contains("vivid")
        || lower.contains("vibrant")
        || lower.contains("punchy")
        || lower.contains("pop")
    {
        contrast += 0.15;
        saturation += 0.35;
        label.get_or_insert("Vivid pop");
    }

    if lower.contains("bright") || lower.contains("airy") || lower.contains("pastel") {
        brightness += 0.12;
        shadows += 0.18;
        contrast -= 0.05;
        label.get_or_insert("Bright airy");
    }

    if lower.contains("black and white")
        || lower.contains("b&w")
        || lower.contains("monochrome")
        || lower.split_whitespace().any(|w| w == "bw")
    {
        saturation = 0.0;
        contrast += 0.2;
        label = Some("Monochrome");
    }

    if lower.contains("magenta") || lower.contains("pink") || lower.contains("neon") {
        tint += 0.25;
        saturation += 0.2;
        label.get_or_insert("Neon magenta");
    }

    if lower.contains("green") || lower.contains("emerald") || lower.contains("matrix") {
        tint -= 0.25;
        contrast += 0.1;
        label.get_or_insert("Emerald tint");
    }

    let name = label.unwrap_or("Custom look").to_string();
    clamp_colour_look(&json!({
        "brightness": brightness,
        "contrast": contrast,
        "saturation": saturation,
        "temperature": temperature,
        "tint": tint,
        "shadows": shadows,
        "highlights": highlights,
        "name": name,
    }))
}

pub fn fallback_plan(instruction: &str, context: Option<&Value>) -> AssistantReply {
    let lower = instruction.to_ascii_lowercase();
    let explicitly_unselected = context
        .and_then(|c| c.get("selected"))
        .is_some_and(Value::is_null);

    let mut raw_actions: Vec<Value> = Vec::new();
    let mut descriptions: Vec<&str> = Vec::new();

    // Timeline-level text overlay: add text "..." or add title "..."
    if let Some(quoted) = extract_quoted_text(instruction) {
        if lower.contains("text")
            || lower.contains("title")
            || lower.contains("subtitle")
            || lower.contains("quote")
            || lower.contains("caption")
        {
            let preset = if lower.contains("subtitle") {
                "subtitle"
            } else if lower.contains("quote") {
                "quote"
            } else if lower.contains("lower") {
                "lower"
            } else if lower.contains("neon") {
                "neon"
            } else {
                "title"
            };
            raw_actions.push(json!({
                "type": "text",
                "text": quoted,
                "preset": preset,
                "at": 0.0,
                "duration": 3.0,
            }));
            descriptions.push("added text");
        }
    }

    // Cut start: "cut the first 2 seconds" / "trim first 3.5 s"
    if let Some(secs) = extract_number_after_any(&lower, &["first ", "start ", "opening "]) {
        if (lower.contains("cut") || lower.contains("trim") || lower.contains("remove"))
            && secs > 0.02
        {
            raw_actions.push(json!({ "type": "cut", "from": 0.0, "to": secs }));
            descriptions.push("trimmed the start");
        }
    } else if let Some((from, to)) = extract_from_to(&lower) {
        if (lower.contains("cut") || lower.contains("remove")) && to - from > 0.02 {
            raw_actions.push(json!({ "type": "cut", "from": from, "to": to }));
            descriptions.push("cut the requested range");
        }
    }

    // Split at N seconds
    if lower.contains("split") {
        if let Some(at) = extract_number_after_any(&lower, &["split at ", "at "]) {
            raw_actions.push(json!({ "type": "split", "at": at }));
            descriptions.push("split the clip");
        }
    }

    // Speed
    if let Some(speed) = extract_speed(&lower) {
        raw_actions.push(json!({ "type": "speed", "speed": speed }));
        descriptions.push("changed playback speed");
    }

    // Mute / unmute / volume
    if lower.contains("unmute") {
        raw_actions.push(json!({ "type": "mute", "muted": false }));
        descriptions.push("unmuted the clip");
    } else if lower.contains("mute") || lower.contains("silence audio") {
        raw_actions.push(json!({ "type": "mute", "muted": true }));
        descriptions.push("muted the clip");
    } else if lower.contains("louder") || lower.contains("boost volume") {
        raw_actions.push(json!({ "type": "volume", "volume": 1.5 }));
        descriptions.push("raised volume");
    } else if lower.contains("quieter")
        || lower.contains("softer")
        || lower.contains("lower volume")
    {
        raw_actions.push(json!({ "type": "volume", "volume": 0.5 }));
        descriptions.push("lowered volume");
    } else if let Some(vol) = extract_volume(&lower) {
        raw_actions.push(json!({ "type": "volume", "volume": vol }));
        descriptions.push("adjusted volume");
    }

    // Fade in / out
    let fade_in = lower.contains("fade in");
    let fade_out = lower.contains("fade out");
    if fade_in || fade_out {
        let mut obj = Map::new();
        obj.insert("type".to_string(), json!("fade"));
        if fade_in {
            obj.insert("in".to_string(), json!(0.6));
        }
        if fade_out {
            obj.insert("out".to_string(), json!(0.6));
        }
        raw_actions.push(Value::Object(obj));
        descriptions.push("added fades");
    }

    // Audio cleanup & separation
    if lower.contains("isolate voice")
        || lower.contains("voice isolation")
        || lower.contains("clean voice")
        || lower.contains("enhance voice")
    {
        raw_actions.push(json!({ "type": "clean_audio", "mode": "voice" }));
        descriptions.push("isolated the voice");
    } else if lower.contains("denoise")
        || lower.contains("remove noise")
        || lower.contains("background noise")
        || lower.contains("clean audio")
    {
        raw_actions.push(json!({ "type": "clean_audio", "mode": "denoise" }));
        descriptions.push("reduced background noise");
    }

    if lower.contains("separate audio") || lower.contains("detach audio") {
        raw_actions.push(json!({ "type": "separate_audio" }));
        descriptions.push("separated the audio track");
    }

    if lower.contains("auto enhance") || lower.contains("auto-enhance") {
        raw_actions.push(json!({ "type": "auto_enhance" }));
        descriptions.push("auto-enhanced the clip");
    }

    if (lower.contains("caption") || lower.contains("subtitle") || lower.contains("transcribe"))
        && extract_quoted_text(instruction).is_none()
    {
        raw_actions.push(json!({ "type": "captions" }));
        descriptions.push("generated captions");
    }

    // Adjustment layer / colour / looks
    let mut colour_obj = Map::new();
    if lower.contains("warmer") || lower.contains("warm up") || lower.contains("warm it") {
        colour_obj.insert("temperature".to_string(), json!(0.25));
    } else if lower.contains("cooler") || lower.contains("colder") {
        colour_obj.insert("temperature".to_string(), json!(-0.25));
    }
    if lower.contains("brighter") || lower.contains("brighten") {
        colour_obj.insert("brightness".to_string(), json!(0.12));
    } else if lower.contains("darker") || lower.contains("darken") {
        colour_obj.insert("brightness".to_string(), json!(-0.12));
    }
    if lower.contains("more contrast") || lower.contains("punchier") {
        colour_obj.insert("contrast".to_string(), json!(1.2));
    }
    if lower.contains("more saturated") || lower.contains("more colorful") {
        colour_obj.insert("saturation".to_string(), json!(1.25));
    } else if lower.contains("desaturate") || lower.contains("less saturated") {
        colour_obj.insert("saturation".to_string(), json!(0.7));
    }

    let matched_look = LOOK_IDS.iter().copied().find(|&id| {
        id != "none"
            && (lower.contains(id)
                || (id == "bw"
                    && (lower.contains("black and white")
                        || lower.contains("b&w")
                        || lower.contains("monochrome"))))
    });

    if lower.contains("adjustment layer") {
        let mut adj = Map::new();
        adj.insert("type".to_string(), json!("adjustment_layer"));
        if let Some(l) = matched_look {
            adj.insert("look".to_string(), json!(l));
        }
        if !colour_obj.is_empty() {
            adj.insert("colour".to_string(), Value::Object(colour_obj.clone()));
        }
        raw_actions.push(Value::Object(adj));
        descriptions.push("added an adjustment layer");
    } else if !colour_obj.is_empty() {
        colour_obj.insert("type".to_string(), json!("colour"));
        raw_actions.push(Value::Object(colour_obj));
        descriptions.push("adjusted colour");
    } else if let Some(l) = matched_look {
        raw_actions.push(json!({ "type": "look", "look": l }));
        descriptions.push("applied a colour look");
    }

    if lower.contains("duplicate") {
        raw_actions.push(json!({ "type": "duplicate" }));
        descriptions.push("duplicated the clip");
    }
    if lower.contains("delete clip") || lower.contains("delete this") {
        raw_actions.push(json!({ "type": "delete" }));
        descriptions.push("deleted the clip");
    }

    let actions: Vec<Value> = raw_actions
        .iter()
        .take(12)
        .filter_map(sanitize_action)
        .collect();

    if explicitly_unselected {
        let timeline_only: Vec<Value> = actions
            .into_iter()
            .filter(|a| {
                matches!(
                    a.get("type").and_then(Value::as_str),
                    Some("text" | "adjustment_layer")
                )
            })
            .collect();
        if timeline_only.is_empty() {
            return AssistantReply {
                reply: "Select a clip first so I can apply that edit.".to_string(),
                actions: Vec::new(),
            };
        }
        return AssistantReply {
            reply: "Applied your timeline edit.".to_string(),
            actions: timeline_only,
        };
    }

    if actions.is_empty() {
        return AssistantReply {
            reply: "I could not match that to an editor action. Try asking to cut, adjust colour, change speed, or clean audio.".to_string(),
            actions,
        };
    }

    let summary = descriptions.join(", ");
    let mut chars = summary.chars();
    let reply = match chars.next() {
        Some(first) => format!("{}{}.", first.to_uppercase(), chars.as_str()),
        None => "Done.".to_string(),
    };

    AssistantReply { reply, actions }
}

fn extract_quoted_text(input: &str) -> Option<String> {
    for quote in ['"', '\''] {
        if let Some(start) = input.find(quote) {
            let rest = &input[start + quote.len_utf8()..];
            if let Some(end) = rest.find(quote) {
                let candidate = rest[..end].trim();
                if !candidate.is_empty() {
                    return Some(candidate.to_string());
                }
            }
        }
    }
    None
}

fn parse_leading_number(s: &str) -> Option<f64> {
    let token: String = s
        .trim_start()
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '.')
        .collect();
    if token.is_empty() {
        return None;
    }
    token.parse::<f64>().ok().filter(|n| n.is_finite())
}

fn extract_number_after_any(lower: &str, markers: &[&str]) -> Option<f64> {
    for marker in markers {
        if let Some(idx) = lower.find(marker) {
            if let Some(n) = parse_leading_number(&lower[idx + marker.len()..]) {
                return Some(n);
            }
        }
    }
    None
}

fn extract_from_to(lower: &str) -> Option<(f64, f64)> {
    let from_idx = lower.find("from ")?;
    let after_from = &lower[from_idx + 5..];
    let from = parse_leading_number(after_from)?;
    let to_idx = after_from.find(" to ")?;
    let to = parse_leading_number(&after_from[to_idx + 4..])?;
    Some((from, to))
}

fn extract_speed(lower: &str) -> Option<f64> {
    if lower.contains("slow motion") || lower.contains("slower") || lower.contains("half speed") {
        return Some(0.5);
    }
    if lower.contains("double speed") {
        return Some(2.0);
    }
    for token in lower.split_whitespace() {
        let cleaned = token.trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '.');
        if let Some(num_str) = cleaned.strip_suffix('x') {
            if let Ok(n) = num_str.parse::<f64>() {
                if n.is_finite() && n > 0.0 {
                    return Some(n);
                }
            }
        }
    }
    if lower.contains("speed") {
        if let Some(n) = extract_number_after_any(lower, &["speed to ", "speed "]) {
            return Some(n);
        }
    }
    if lower.contains("faster") || lower.contains("speed up") {
        return Some(1.5);
    }
    None
}

fn extract_volume(lower: &str) -> Option<f64> {
    if !lower.contains("volume") {
        return None;
    }
    let idx = lower.find("volume")?;
    let rest = &lower[idx + 6..];
    let rest = rest.trim_start().strip_prefix("to ").unwrap_or(rest);
    let n = parse_leading_number(rest)?;
    if rest.contains('%') || n > 2.0 {
        Some(n / 100.0)
    } else {
        Some(n)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_plan_keeps_valid_actions_clamps_values_and_drops_invalid() {
        let raw = json!({
            "reply": "Cut the start and warmed it up.",
            "actions": [
                { "type": "cut", "from": 0, "to": 2 },
                { "type": "colour", "temperature": 5, "brightness": "x", "contrast": 1.2 },
                { "type": "speed", "speed": 40 },
                { "type": "rm -rf", "path": "/" },
                { "type": "look", "look": "not-a-look" },
                { "type": "clean_audio", "mode": "something" },
                { "type": "text", "text": "   " },
                { "type": "cut", "from": 3, "to": 3 }
            ]
        });

        let out = sanitize_plan_response(&raw);
        assert_eq!(out.reply, "Cut the start and warmed it up.");
        assert_eq!(
            out.actions,
            vec![
                json!({ "type": "cut", "from": 0.0, "to": 2.0 }),
                json!({ "type": "colour", "contrast": 1.2, "temperature": 1.0 }),
                json!({ "type": "speed", "speed": 4.0 }),
                json!({ "type": "clean_audio", "mode": "denoise" }),
            ]
        );
    }

    #[test]
    fn clamp_colour_look_bounds_values_and_fills_defaults() {
        let look = clamp_colour_look(&json!({
            "brightness": 3,
            "contrast": 1.1,
            "name": "Golden hour"
        }));
        assert_eq!(
            look,
            ColourLook {
                brightness: 0.5,
                contrast: 1.1,
                saturation: 1.0,
                temperature: 0.0,
                tint: 0.0,
                shadows: 0.0,
                highlights: 0.0,
                name: "Golden hour".to_string(),
            }
        );
    }

    #[test]
    fn fallback_colour_look_generates_meaningful_presets() {
        let golden = fallback_colour_look("warm golden hour");
        assert!(golden.temperature > 0.2);
        assert_eq!(golden.name, "Golden hour");

        let bw = fallback_colour_look("dramatic black and white");
        assert!((bw.saturation - 0.0).abs() < 1e-9);
        assert!(bw.contrast > 1.1);
        assert_eq!(bw.name, "Monochrome");

        let cool = fallback_colour_look("cool winter morning");
        assert!(cool.temperature < -0.2);
    }

    #[test]
    fn fallback_plan_parses_multi_action_instructions_and_selection_guard() {
        let out = fallback_plan(
            "cut the first 2 seconds, make it warmer, speed 2x and isolate voice",
            Some(&json!({ "selected": { "kind": "video" } })),
        );
        assert_eq!(out.actions.len(), 4);
        assert_eq!(
            out.actions[0],
            json!({ "type": "cut", "from": 0.0, "to": 2.0 })
        );
        assert_eq!(out.actions[1], json!({ "type": "speed", "speed": 2.0 }));
        assert_eq!(
            out.actions[2],
            json!({ "type": "clean_audio", "mode": "voice" })
        );
        assert_eq!(
            out.actions[3],
            json!({ "type": "colour", "temperature": 0.25 })
        );

        let no_sel = fallback_plan("make it warmer", Some(&json!({ "selected": null })));
        assert!(no_sel.actions.is_empty());
        assert!(no_sel.reply.to_ascii_lowercase().contains("select a clip"));
    }

    #[test]
    fn parse_json_object_handles_fenced_responses() {
        let parsed = parse_json_object("```json\n{\"reply\":\"Done.\",\"actions\":[]}\n```")
            .expect("should parse fenced json");
        assert_eq!(parsed["reply"], "Done.");
    }
}
