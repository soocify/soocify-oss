use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;
use uuid::Uuid;

use super::model::MediaAssetRow;

#[derive(Debug, Clone, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct MediaAssetView {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub storage_key: String,
    pub url: String,
    pub size_bytes: i64,
    pub mime_type: Option<String>,
    pub source: String,
    pub name: Option<String>,
    pub collection: Option<String>,
    pub tags: Vec<String>,
    pub created_at: DateTime<Utc>,
}

impl From<MediaAssetRow> for MediaAssetView {
    fn from(r: MediaAssetRow) -> Self {
        Self {
            id: r.id,
            organization_id: r.organization_id,
            storage_key: r.storage_key,
            url: r.url,
            size_bytes: r.size_bytes,
            mime_type: r.mime_type,
            source: r.source,
            name: r.name,
            collection: r.collection,
            tags: r.tags,
            created_at: r.created_at,
        }
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryQuery {
    pub collection: Option<String>,
    #[serde(alias = "q")]
    pub search: Option<String>,
    pub tag: Option<String>,
    pub kind: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAssetDto {
    pub id: Option<Uuid>,
    pub ids: Option<Vec<Uuid>>,
    pub name: Option<String>,
    pub collection: Option<String>,
    pub tags: Option<Vec<String>>,
    pub add_tags: Option<Vec<String>>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct RenameCollectionDto {
    pub from: String,
    pub to: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteByUrlQuery {
    pub url: String,
}

// ---------------------------------------------------------------------------
// Video editor AI assistant & colour look DTOs
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ColourLook {
    pub brightness: f64,
    pub contrast: f64,
    pub saturation: f64,
    pub temperature: f64,
    pub tint: f64,
    pub shadows: f64,
    pub highlights: f64,
    pub name: String,
}

impl Default for ColourLook {
    fn default() -> Self {
        Self {
            brightness: 0.0,
            contrast: 1.0,
            saturation: 1.0,
            temperature: 0.0,
            tint: 0.0,
            shadows: 0.0,
            highlights: 0.0,
            name: "Custom look".to_string(),
        }
    }
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ColourLookRequestDto {
    #[serde(default)]
    pub prompt: String,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct VideoAssistantRequestDto {
    #[serde(default)]
    pub instruction: String,
    pub context: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AssistantReply {
    pub reply: String,
    pub actions: Vec<Value>,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct VideoAssistantReportDto {
    #[serde(default)]
    pub request: String,
    #[serde(default)]
    pub reply: String,
    #[serde(default)]
    pub done: Vec<String>,
    #[serde(default)]
    pub failed: Vec<String>,
    pub status: Option<String>,
    pub project_id: Option<String>,
    pub project_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct VideoAssistantReportResponse {
    pub notified: bool,
}

// ---------------------------------------------------------------------------
// Audio enhancement & multi-track video render DTOs
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum AudioEnhanceMode {
    Denoise,
    Voice,
}

impl AudioEnhanceMode {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "denoise" => Some(Self::Denoise),
            "voice" => Some(Self::Voice),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AudioEnhanceRequestDto {
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub mode: String,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AudioEnhanceResponse {
    pub url: String,
    pub duration: f64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ColorBalanceDto {
    pub rs: Option<f64>,
    pub gs: Option<f64>,
    pub bs: Option<f64>,
    pub rm: Option<f64>,
    pub gm: Option<f64>,
    pub bm: Option<f64>,
    pub rh: Option<f64>,
    pub gh: Option<f64>,
    pub bh: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum RenderClipKind {
    Video,
    Image,
    Audio,
    Adjustment,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct RenderClip {
    pub kind: RenderClipKind,
    /// Empty for adjustment layers.
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub start: f64,
    #[serde(rename = "in", default)]
    pub in_sec: f64,
    #[serde(rename = "out", default)]
    pub out_sec: f64,
    pub speed: Option<f64>,
    /// The audio track's volume, multiplied into the clip's volume.
    pub track_volume: Option<f64>,
    pub volume: Option<f64>,
    #[serde(default)]
    pub muted: bool,
    pub fade_in: Option<f64>,
    pub fade_out: Option<f64>,
    pub layer: Option<i32>,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub w: Option<f64>,
    pub h: Option<f64>,
    pub rotation: Option<f64>,
    pub opacity: Option<f64>,
    pub brightness: Option<f64>,
    pub contrast: Option<f64>,
    pub saturation: Option<f64>,
    pub temperature: Option<f64>,
    pub tint: Option<f64>,
    pub shadows: Option<f64>,
    pub highlights: Option<f64>,
    /// Adjustment layers: how strongly they apply (0..=1).
    pub intensity: Option<f64>,
    /// Optional extended colour controls (hue shift in degrees, vignette strength 0..=1, RGB balance, LUT filename).
    pub hue: Option<f64>,
    pub vignette: Option<f64>,
    pub color_balance: Option<ColorBalanceDto>,
    pub lut: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct RenderOverlay {
    #[serde(default)]
    pub png: String,
    #[serde(default)]
    pub x: f64,
    #[serde(default)]
    pub y: f64,
    #[serde(default)]
    pub start: f64,
    #[serde(default)]
    pub end: f64,
    pub fade_in: Option<f64>,
    pub fade_out: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct RenderProject {
    pub name: Option<String>,
    #[serde(default = "default_render_width")]
    pub width: u32,
    #[serde(default = "default_render_height")]
    pub height: u32,
    pub fps: Option<u32>,
    pub background: Option<String>,
    pub duration: Option<f64>,
    pub quality: Option<String>,
    #[serde(default)]
    pub clips: Vec<RenderClip>,
    #[serde(default)]
    pub overlays: Vec<RenderOverlay>,
}

fn default_render_width() -> u32 {
    1080
}

fn default_render_height() -> u32 {
    1920
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct RenderVideoRequestDto {
    pub project: Option<RenderProject>,
    pub collection: Option<String>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct RenderVideoResponse {
    pub url: String,
    pub bytes: usize,
    pub duration: f64,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct VideoFormatSafeArea {
    pub top: f64,
    pub bottom: f64,
    pub left: f64,
    pub right: f64,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct VideoFormatView {
    pub key: &'static str,
    pub label: &'static str,
    pub ratio: &'static str,
    pub width: u32,
    pub height: u32,
    pub used_for: &'static [&'static str],
    pub safe_area: VideoFormatSafeArea,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct TrimVideoRequestDto {
    #[serde(default)]
    pub source_url: String,
    pub start: Option<f64>,
    pub end: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CutRangeDto {
    pub start: f64,
    pub end: f64,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CutVideoRequestDto {
    #[serde(default)]
    pub source_url: String,
    #[serde(default)]
    pub keep: Vec<CutRangeDto>,
    pub collection: Option<String>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct RenderedVariantView {
    pub format: String,
    pub ratio: String,
    pub width: u32,
    pub height: u32,
    pub url: String,
    pub bytes: usize,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CoverFrameRequestDto {
    #[serde(default)]
    pub source_url: String,
    pub at_seconds: Option<f64>,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct FilmstripRequestDto {
    #[serde(default)]
    pub source_url: String,
    pub count: Option<u32>,
}
