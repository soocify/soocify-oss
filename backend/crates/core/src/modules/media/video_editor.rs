use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

use base64::Engine;
use serde_json::{json, Value};
use tokio::process::Command;
use uuid::Uuid;

use crate::{
    error::{AppError, AppResult},
    state::AppState,
};

use super::{
    dto::{
        AudioEnhanceMode, AudioEnhanceResponse, CutRangeDto, RenderClip, RenderClipKind,
        RenderProject, RenderVideoResponse, RenderedVariantView, TrimVideoRequestDto,
        VideoFormatSafeArea, VideoFormatView,
    },
    model::MediaOwner,
    service::{self, is_safe_segment, uploads_root},
};

const RENDER_TIMEOUT_SECS: u64 = 180;
const MAX_DOWNLOAD_BYTES: usize = 200 * 1024 * 1024;
const MAX_CLIPS: usize = 120;
const MAX_OVERLAYS: usize = 400;
const MAX_CUT_RANGES: usize = 200;

/// Channel gains for temperature (warm +, cool -) and tint (magenta +, green -).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ColourGains {
    pub r: f64,
    pub g: f64,
    pub b: f64,
}

/// Resolved media probe metadata for a clip input.
#[derive(Debug, Clone)]
pub struct ClipSourceMeta {
    pub file: String,
    pub has_audio: bool,
}

/// Materialized PNG overlay file metadata for a render pass.
#[derive(Debug, Clone)]
pub struct OverlayFileMeta {
    pub file: String,
    pub x: f64,
    pub y: f64,
    pub start: f64,
    pub end: f64,
    pub fade_in: f64,
    pub fade_out: f64,
}

/// Pure, testable FFmpeg render plan built from a [`RenderProject`].
#[derive(Debug, Clone)]
pub struct BuiltRenderPlan {
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub duration: f64,
    pub crf: u32,
    pub input_args: Vec<String>,
    pub filter_complex: String,
    pub has_audio: bool,
}

/// RAII temporary working directory removed on drop.
struct TempWorkDir {
    path: PathBuf,
}

impl TempWorkDir {
    async fn create(prefix: &str) -> AppResult<Self> {
        let path = std::env::temp_dir().join(format!("{prefix}{}", Uuid::new_v4()));
        tokio::fs::create_dir_all(&path)
            .await
            .map_err(|e| AppError::Internal(e.into()))?;
        Ok(Self { path })
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempWorkDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

/// Supported platform aspect ratios & UI safe-area guides (matches `video-formats.ts`).
pub fn video_formats() -> Vec<VideoFormatView> {
    vec![
        VideoFormatView {
            key: "vertical",
            label: "Vertical",
            ratio: "9:16",
            width: 1080,
            height: 1920,
            used_for: &["TikTok", "Reels", "Shorts", "Stories"],
            safe_area: VideoFormatSafeArea {
                top: 0.06,
                bottom: 0.25,
                left: 0.04,
                right: 0.16,
            },
        },
        VideoFormatView {
            key: "square",
            label: "Square",
            ratio: "1:1",
            width: 1080,
            height: 1080,
            used_for: &["Instagram feed", "Facebook", "LinkedIn"],
            safe_area: VideoFormatSafeArea {
                top: 0.04,
                bottom: 0.08,
                left: 0.04,
                right: 0.04,
            },
        },
        VideoFormatView {
            key: "portrait",
            label: "Portrait",
            ratio: "4:5",
            width: 1080,
            height: 1350,
            used_for: &["Instagram feed", "Facebook"],
            safe_area: VideoFormatSafeArea {
                top: 0.04,
                bottom: 0.1,
                left: 0.04,
                right: 0.04,
            },
        },
        VideoFormatView {
            key: "landscape",
            label: "Landscape",
            ratio: "16:9",
            width: 1920,
            height: 1080,
            used_for: &["YouTube", "X", "LinkedIn"],
            safe_area: VideoFormatSafeArea {
                top: 0.05,
                bottom: 0.12,
                left: 0.04,
                right: 0.04,
            },
        },
    ]
}

// ---------------------------------------------------------------------------
// Pure filtergraph builders (unit-tested without requiring ffmpeg binary)
// ---------------------------------------------------------------------------

/// Channel gains for temperature (warm +, cool -) and tint (magenta +, green -).
pub fn colour_gains(temperature: f64, tint: f64) -> ColourGains {
    ColourGains {
        r: (1.0 + 0.25 * temperature + 0.06 * tint).max(0.0),
        g: (1.0 - 0.18 * tint).max(0.0),
        b: (1.0 - 0.25 * temperature + 0.06 * tint).max(0.0),
    }
}

/// Tone-curve points for shadows/highlights (-1..=1), or `None` when flat.
pub fn tone_curve(shadows: f64, highlights: f64) -> Option<[(f64, f64); 5]> {
    if shadows.abs() <= 1e-9 && highlights.abs() <= 1e-9 {
        return None;
    }
    Some([
        (0.0, (0.06 * shadows).max(0.0)),
        (0.25, (0.25 + 0.12 * shadows).clamp(0.0, 1.0)),
        (0.5, 0.5),
        (0.75, (0.75 + 0.12 * highlights).clamp(0.0, 1.0)),
        (1.0, (1.0 + 0.08 * highlights.min(0.0)).min(1.0)),
    ])
}

/// Builds the ordered FFmpeg colour pipeline for a clip or adjustment layer:
/// `eq` (brightness, contrast, saturation) -> optional `hue` -> `colorchannelmixer`
/// (temperature & tint gains) -> optional `colorbalance` -> `curves` (shadows & highlights)
/// -> optional `vignette` -> optional safe `lut3d`.
pub fn build_colour_filters(clip: &RenderClip) -> Vec<String> {
    let mut out = Vec::new();

    let brightness = finite_or(clip.brightness, 0.0).clamp(-1.0, 1.0);
    let contrast = finite_or(clip.contrast, 1.0).clamp(0.0, 3.0);
    let saturation = finite_or(clip.saturation, 1.0).clamp(0.0, 3.0);
    if brightness.abs() > 1e-9 || (contrast - 1.0).abs() > 1e-9 || (saturation - 1.0).abs() > 1e-9 {
        out.push(format!(
            "eq=brightness={brightness:.3}:contrast={contrast:.3}:saturation={saturation:.3}"
        ));
    }

    if let Some(hue) = clip.hue.filter(|v| v.is_finite() && v.abs() > 1e-6) {
        let clamped = hue.clamp(-180.0, 180.0);
        out.push(format!("hue=h={clamped:.2}"));
    }

    let temperature = finite_or(clip.temperature, 0.0).clamp(-1.0, 1.0);
    let tint = finite_or(clip.tint, 0.0).clamp(-1.0, 1.0);
    let gains = colour_gains(temperature, tint);
    if (gains.r - 1.0).abs() > 1e-9 || (gains.g - 1.0).abs() > 1e-9 || (gains.b - 1.0).abs() > 1e-9
    {
        out.push(format!(
            "colorchannelmixer=rr={:.4}:gg={:.4}:bb={:.4}",
            gains.r, gains.g, gains.b
        ));
    }

    if let Some(cb) = &clip.color_balance {
        let rs = finite_or(cb.rs, 0.0).clamp(-1.0, 1.0);
        let gs = finite_or(cb.gs, 0.0).clamp(-1.0, 1.0);
        let bs = finite_or(cb.bs, 0.0).clamp(-1.0, 1.0);
        let rm = finite_or(cb.rm, 0.0).clamp(-1.0, 1.0);
        let gm = finite_or(cb.gm, 0.0).clamp(-1.0, 1.0);
        let bm = finite_or(cb.bm, 0.0).clamp(-1.0, 1.0);
        let rh = finite_or(cb.rh, 0.0).clamp(-1.0, 1.0);
        let gh = finite_or(cb.gh, 0.0).clamp(-1.0, 1.0);
        let bh = finite_or(cb.bh, 0.0).clamp(-1.0, 1.0);
        let any_nonzero = [rs, gs, bs, rm, gm, bm, rh, gh, bh]
            .iter()
            .any(|v| v.abs() > 1e-9);
        if any_nonzero {
            out.push(format!(
                "colorbalance=rs={rs:.3}:gs={gs:.3}:bs={bs:.3}:rm={rm:.3}:gm={gm:.3}:bm={bm:.3}:rh={rh:.3}:gh={gh:.3}:bh={bh:.3}"
            ));
        }
    }

    let shadows = finite_or(clip.shadows, 0.0).clamp(-1.0, 1.0);
    let highlights = finite_or(clip.highlights, 0.0).clamp(-1.0, 1.0);
    if let Some(curve) = tone_curve(shadows, highlights) {
        let pts = curve
            .iter()
            .map(|(x, y)| format!("{x}/{y:.4}"))
            .collect::<Vec<_>>()
            .join(" ");
        out.push(format!("curves=all='{pts}'"));
    }

    if let Some(vig) = clip.vignette.filter(|v| v.is_finite() && *v > 1e-6) {
        let strength = vig.clamp(0.0, 1.0);
        let angle = std::f64::consts::FRAC_PI_4 * strength;
        out.push(format!("vignette=angle={angle:.4}"));
    }

    if let Some(lut_name) = clip.lut.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if is_safe_segment(lut_name) && lut_name.to_ascii_lowercase().ends_with(".cube") {
            let lut_dir = std::env::var("LUT_DIR").unwrap_or_else(|_| "./luts".to_string());
            let lut_path = Path::new(&lut_dir).join(lut_name);
            out.push(format!("lut3d=file='{}'", lut_path.display()));
        }
    }

    out
}

/// Builds the FFmpeg audio filtergraph for `POST /media/audio/enhance`.
pub fn build_audio_enhance_filter(mode: AudioEnhanceMode) -> String {
    match mode {
        AudioEnhanceMode::Denoise => {
            "highpass=f=60,afftdn=nr=20:nf=-35:tn=1,anlmdn=s=0.0005".to_string()
        }
        AudioEnhanceMode::Voice => [
            "highpass=f=100",
            "lowpass=f=7000",
            "afftdn=nr=28:nf=-30:tn=1",
            "agate=threshold=0.015:ratio=3:attack=5:release=250",
            "acompressor=threshold=0.125:ratio=3:attack=5:release=120",
            "dynaudnorm=f=200:g=15",
        ]
        .join(","),
    }
}

/// Chains `atempo` filters because FFmpeg's `atempo` only accepts 0.5..=2.0.
pub fn build_atempo_filters(speed: f64) -> Vec<String> {
    let mut out = Vec::new();
    let mut s = speed.clamp(0.25, 4.0);
    while s >= 2.0 {
        out.push("atempo=2".to_string());
        s /= 2.0;
    }
    while s <= 0.5 {
        out.push("atempo=0.5".to_string());
        s /= 0.5;
    }
    if (s - 1.0).abs() > 0.001 {
        out.push(format!("atempo={s:.4}"));
    }
    out
}

pub fn hex_colour(value: Option<&str>) -> String {
    let hex = value.unwrap_or("#000000").trim();
    if let Some(digits) = hex.strip_prefix('#') {
        if digits.len() == 6 && digits.bytes().all(|b| b.is_ascii_hexdigit()) {
            return format!("0x{digits}");
        }
    }
    "0x000000".to_string()
}

pub fn even_dim(n: f64) -> u32 {
    let safe = if n.is_finite() { n } else { 2.0 };
    ((safe / 2.0).round() as i64 * 2).max(2) as u32
}

pub fn clip_speed(clip: &RenderClip) -> f64 {
    let raw = clip
        .speed
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or(1.0);
    raw.clamp(0.25, 4.0)
}

pub fn clip_duration(clip: &RenderClip) -> f64 {
    let in_sec = if clip.in_sec.is_finite() {
        clip.in_sec
    } else {
        0.0
    };
    let out_sec = if clip.out_sec.is_finite() {
        clip.out_sec
    } else {
        0.0
    };
    ((out_sec - in_sec) / clip_speed(clip)).max(0.05)
}

/// Pure multi-track timeline filtergraph builder supporting:
/// - background canvas
/// - visual clips (`video`, `image`) sorted by `layer`
/// - adjustment layers (`adjustment`) with colour pipeline, `intensity`, and fades
/// - text PNG overlays
/// - per-track volume mixing (`volume * trackVolume`, clamped to 0..=4) with `atempo`, `afade`, `adelay`, and `amix`
pub fn build_render_filtergraph(
    project: &RenderProject,
    clip_sources: &HashMap<String, ClipSourceMeta>,
    overlays: &[OverlayFileMeta],
) -> AppResult<BuiltRenderPlan> {
    let width = even_dim(f64::from(project.width.min(3840)));
    let height = even_dim(f64::from(project.height.min(3840)));
    let fps = project.fps.unwrap_or(30).clamp(12, 60);

    let clips: Vec<&RenderClip> = project
        .clips
        .iter()
        .filter(|c| !c.url.trim().is_empty() || c.kind == RenderClipKind::Adjustment)
        .collect();

    if clips.is_empty() && overlays.is_empty() {
        return Err(AppError::bad_request("The timeline is empty."));
    }
    if clips.len() > MAX_CLIPS {
        return Err(AppError::bad_request(format!(
            "Too many clips ({MAX_CLIPS} at most)."
        )));
    }
    if project.overlays.len() > MAX_OVERLAYS || overlays.len() > MAX_OVERLAYS {
        return Err(AppError::bad_request(format!(
            "Too many text items ({MAX_OVERLAYS} at most)."
        )));
    }

    let max_clip_end = clips
        .iter()
        .map(|c| finite_val(c.start, 0.0) + clip_duration(c))
        .fold(0.1_f64, f64::max);
    let max_overlay_end = overlays
        .iter()
        .map(|o| finite_val(o.end, 0.0))
        .fold(0.1_f64, f64::max);
    let computed_end = max_clip_end.max(max_overlay_end);
    let requested_dur = project
        .duration
        .filter(|d| d.is_finite() && *d > 0.0)
        .unwrap_or(computed_end);
    let duration = requested_dur.min(computed_end).min(30.0 * 60.0);

    let mut input_args: Vec<String> = Vec::new();
    let mut filters: Vec<String> = vec![format!(
        "color=c={}:s={width}x{height}:r={fps}:d={duration:.3}[base]",
        hex_colour(project.background.as_deref())
    )];

    // Map original clip index -> ffmpeg input index
    let mut input_index: HashMap<usize, usize> = HashMap::new();
    let mut next_input: usize = 0;

    for (idx, clip) in clips.iter().enumerate() {
        if clip.kind == RenderClipKind::Adjustment {
            continue;
        }
        let src = clip_sources.get(&clip.url).ok_or_else(|| {
            AppError::bad_request(format!("Missing media source for clip URL: {}", clip.url))
        })?;
        let len = clip_duration(clip);
        if clip.kind == RenderClipKind::Image {
            input_args.extend([
                "-loop".to_string(),
                "1".to_string(),
                "-t".to_string(),
                format!("{len:.3}"),
                "-i".to_string(),
                src.file.clone(),
            ]);
        } else {
            let in_pos = finite_val(clip.in_sec, 0.0).max(0.0);
            let src_len = len * clip_speed(clip);
            input_args.extend([
                "-ss".to_string(),
                format!("{in_pos:.3}"),
                "-t".to_string(),
                format!("{src_len:.3}"),
                "-i".to_string(),
                src.file.clone(),
            ]);
        }
        input_index.insert(idx, next_input);
        next_input += 1;
    }

    // Visual clips + adjustment layers sorted by layer ascending, then original order
    let mut visual: Vec<(usize, &RenderClip)> = clips
        .iter()
        .enumerate()
        .filter(|(_, c)| c.kind != RenderClipKind::Audio)
        .map(|(idx, c)| (idx, *c))
        .collect();
    visual.sort_by(|(ord_a, a), (ord_b, b)| {
        a.layer
            .unwrap_or(0)
            .cmp(&b.layer.unwrap_or(0))
            .then_with(|| ord_a.cmp(ord_b))
    });

    let mut last_label = "base".to_string();

    for (i, &(orig_idx, clip)) in visual.iter().enumerate() {
        let len = clip_duration(clip);
        let start = finite_val(clip.start, 0.0).max(0.0);

        if clip.kind == RenderClipKind::Adjustment {
            let end = start + len;
            let fi = finite_or(clip.fade_in, 0.0).clamp(0.0, len / 2.0);
            let fo = finite_or(clip.fade_out, 0.0).clamp(0.0, len / 2.0);
            let intensity = finite_or(clip.intensity, 1.0).clamp(0.0, 1.0);
            let colour = build_colour_filters(clip);
            if colour.is_empty() || intensity <= 1e-9 {
                continue;
            }
            filters.push(format!("[{last_label}]split=2[ja{i}][jb{i}]"));
            let mut chain = colour;
            chain.push("format=rgba".to_string());
            if intensity < 1.0 {
                chain.push(format!("colorchannelmixer=aa={intensity:.3}"));
            }
            if fi > 0.0 {
                chain.push(format!("fade=t=in:st={start:.3}:d={fi:.3}:alpha=1"));
            }
            if fo > 0.0 {
                chain.push(format!("fade=t=out:st={:.3}:d={fo:.3}:alpha=1", end - fo));
            }
            filters.push(format!("[jb{i}]{}[jc{i}]", chain.join(",")));
            filters.push(format!(
                "[ja{i}][jc{i}]overlay=enable='between(t,{start:.3},{end:.3})'[b{i}]"
            ));
            last_label = format!("b{i}");
            continue;
        }

        let Some(&k) = input_index.get(&orig_idx) else {
            continue;
        };
        let w = even_dim(finite_or(clip.w, f64::from(width)));
        let h = even_dim(finite_or(clip.h, f64::from(height)));
        let cx = finite_or(clip.x, 0.0) + f64::from(w) / 2.0;
        let cy = finite_or(clip.y, 0.0) + f64::from(h) / 2.0;
        let fi = finite_or(clip.fade_in, 0.0).clamp(0.0, len / 2.0);
        let fo = finite_or(clip.fade_out, 0.0).clamp(0.0, len / 2.0);
        let rot = finite_or(clip.rotation, 0.0);
        let opacity = finite_or(clip.opacity, 1.0).clamp(0.0, 1.0);
        let speed = clip_speed(clip);

        let mut chain = vec![
            format!("setpts=(PTS-STARTPTS)/{speed}"),
            format!("fps={fps}"),
            format!("scale={w}:{h}"),
        ];
        chain.extend(build_colour_filters(clip));
        chain.push("format=rgba".to_string());
        if rot.abs() > 1e-6 {
            let rad = rot * std::f64::consts::PI / 180.0;
            chain.push(format!("rotate={rad}:ow=rotw({rad}):oh=roth({rad}):c=none"));
        }
        if opacity < 1.0 {
            chain.push(format!("colorchannelmixer=aa={opacity:.3}"));
        }
        if fi > 0.0 {
            chain.push(format!("fade=t=in:st=0:d={fi:.3}:alpha=1"));
        }
        if fo > 0.0 {
            chain.push(format!("fade=t=out:st={:.3}:d={fo:.3}:alpha=1", len - fo));
        }
        chain.push(format!("setpts=PTS+{start:.3}/TB"));

        filters.push(format!("[{k}:v]{}[v{i}]", chain.join(",")));
        filters.push(format!(
            "[{last_label}][v{i}]overlay=x='{cx:.1}-overlay_w/2':y='{cy:.1}-overlay_h/2':enable='between(t,{start:.3},{:.3})':eof_action=pass[b{i}]",
            start + len
        ));
        last_label = format!("b{i}");
    }

    // Text PNG overlays
    for (i, ov) in overlays.iter().enumerate() {
        let start = finite_val(ov.start, 0.0).max(0.0);
        let len = (finite_val(ov.end, start) - start).max(0.05);
        let fi = finite_val(ov.fade_in, 0.0).clamp(0.0, len / 2.0);
        let fo = finite_val(ov.fade_out, 0.0).clamp(0.0, len / 2.0);

        input_args.extend([
            "-loop".to_string(),
            "1".to_string(),
            "-t".to_string(),
            format!("{len:.3}"),
            "-i".to_string(),
            ov.file.clone(),
        ]);
        let k = next_input;
        next_input += 1;

        let mut chain = vec!["format=rgba".to_string(), format!("fps={fps}")];
        if fi > 0.0 {
            chain.push(format!("fade=t=in:st=0:d={fi:.3}:alpha=1"));
        }
        if fo > 0.0 {
            chain.push(format!("fade=t=out:st={:.3}:d={fo:.3}:alpha=1", len - fo));
        }
        chain.push(format!("setpts=PTS-STARTPTS+{start:.3}/TB"));

        filters.push(format!("[{k}:v]{}[t{i}]", chain.join(",")));
        filters.push(format!(
            "[{last_label}][t{i}]overlay=x={}:y={}:enable='between(t,{start:.3},{:.3})':eof_action=pass[o{i}]",
            ov.x.round() as i64,
            ov.y.round() as i64,
            start + len
        ));
        last_label = format!("o{i}");
    }

    filters.push(format!("[{last_label}]format=yuv420p[outv]"));

    // Audible clips: audio clips + unmuted video clips that have an audio stream
    let mut audio_labels: Vec<String> = Vec::new();
    for (orig_idx, clip) in clips.iter().enumerate() {
        let is_audible = clip.kind == RenderClipKind::Audio
            || (clip.kind == RenderClipKind::Video && !clip.muted);
        if !is_audible {
            continue;
        }
        let has_audio = clip_sources.get(&clip.url).is_some_and(|s| s.has_audio);
        if !has_audio {
            continue;
        }

        let clip_vol = finite_or(clip.volume, 1.0);
        let track_vol = finite_or(clip.track_volume, 1.0);
        let volume = (clip_vol * track_vol).clamp(0.0, 4.0);
        if volume <= 1e-9 {
            continue;
        }

        let Some(&k) = input_index.get(&orig_idx) else {
            continue;
        };
        let len = clip_duration(clip);
        let fi = finite_or(clip.fade_in, 0.0).clamp(0.0, len / 2.0);
        let fo = finite_or(clip.fade_out, 0.0).clamp(0.0, len / 2.0);
        let delay = (finite_val(clip.start, 0.0).max(0.0) * 1000.0).round() as i64;
        let audio_idx = audio_labels.len();

        let mut chain = vec!["asetpts=PTS-STARTPTS".to_string()];
        chain.extend(build_atempo_filters(clip_speed(clip)));
        chain.push(format!("volume={volume:.3}"));
        if fi > 0.0 {
            chain.push(format!("afade=t=in:st=0:d={fi:.3}"));
        }
        if fo > 0.0 {
            chain.push(format!("afade=t=out:st={:.3}:d={fo:.3}", len - fo));
        }
        chain.push(format!("adelay={delay}|{delay}"));
        chain.push("aformat=sample_rates=48000:channel_layouts=stereo".to_string());

        filters.push(format!("[{k}:a]{}[a{audio_idx}]", chain.join(",")));
        audio_labels.push(format!("[a{audio_idx}]"));
    }

    let has_audio = !audio_labels.is_empty();
    if has_audio {
        filters.push(format!(
            "{}amix=inputs={}:normalize=0:dropout_transition=0,apad,atrim=0:{duration:.3}[outa]",
            audio_labels.join(""),
            audio_labels.len()
        ));
    }

    let crf = match project.quality.as_deref() {
        Some("high") => 18,
        Some("small") => 27,
        _ => 21,
    };

    Ok(BuiltRenderPlan {
        width,
        height,
        fps,
        duration,
        crf,
        input_args,
        filter_complex: filters.join(";"),
        has_audio,
    })
}

/// Sort, clamp to clip bounds, drop slivers (< 0.05s) and merge overlaps.
pub fn normalise_ranges(keep: &[CutRangeDto], total: f64) -> AppResult<Vec<CutRangeDto>> {
    let limit = if total > 0.0 { total } else { f64::INFINITY };
    let mut sorted: Vec<CutRangeDto> = keep
        .iter()
        .map(|r| CutRangeDto {
            start: finite_val(r.start, 0.0).max(0.0),
            end: finite_val(r.end, 0.0).min(limit),
        })
        .filter(|r| r.end - r.start >= 0.05)
        .collect();
    sorted.sort_by(|a, b| a.start.total_cmp(&b.start));

    let mut merged: Vec<CutRangeDto> = Vec::new();
    for r in sorted {
        if let Some(last) = merged.last_mut() {
            if r.start <= last.end + 0.02 {
                last.end = last.end.max(r.end);
                continue;
            }
        }
        merged.push(r);
    }

    if merged.len() > MAX_CUT_RANGES {
        return Err(AppError::bad_request(format!(
            "Too many cuts in one clip ({MAX_CUT_RANGES} at most)."
        )));
    }
    Ok(merged)
}

pub fn stderr_has_audio(stderr: &str) -> bool {
    stderr
        .lines()
        .any(|line| line.contains("Stream #") && line.contains("Audio:"))
}

pub fn parse_ffmpeg_duration(stderr: &str) -> Option<f64> {
    let marker = "Duration:";
    let idx = stderr.find(marker)?;
    let rest = stderr[idx + marker.len()..].trim_start();
    let token = rest.split(',').next()?.trim();
    let mut parts = token.split(':');
    let h: f64 = parts.next()?.parse().ok()?;
    let m: f64 = parts.next()?.parse().ok()?;
    let s: f64 = parts.next()?.parse().ok()?;
    Some(h * 3600.0 + m * 60.0 + s)
}

fn format_timecode(seconds: f64) -> String {
    let safe = if seconds.is_finite() {
        seconds.max(0.0)
    } else {
        0.0
    };
    let hours = (safe / 3600.0).floor() as u64;
    let minutes = ((safe % 3600.0) / 60.0).floor() as u64;
    let rest = safe % 60.0;
    format!("{hours:02}:{minutes:02}:{rest:06.3}")
}

fn finite_or(opt: Option<f64>, default: f64) -> f64 {
    opt.filter(|v| v.is_finite()).unwrap_or(default)
}

fn finite_val(v: f64, default: f64) -> f64 {
    if v.is_finite() {
        v
    } else {
        default
    }
}

// ---------------------------------------------------------------------------
// Async FFmpeg execution operations
// ---------------------------------------------------------------------------

fn ffmpeg_bin() -> String {
    std::env::var("FFMPEG_PATH")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "ffmpeg".to_string())
}

async fn run_ffmpeg(args: &[String]) -> AppResult<()> {
    let bin = ffmpeg_bin();
    let mut cmd = Command::new(&bin);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let child = cmd
        .spawn()
        .map_err(|e| AppError::bad_request(format!("Could not start ffmpeg ({bin}): {e}")))?;

    let output = tokio::time::timeout(
        Duration::from_secs(RENDER_TIMEOUT_SECS),
        child.wait_with_output(),
    )
    .await
    .map_err(|_| AppError::bad_request("The render took too long and was stopped."))?
    .map_err(|e| AppError::bad_request(format!("Failed while running ffmpeg: {e}")))?;

    if output.status.success() {
        return Ok(());
    }

    let stderr = String::from_utf8_lossy(&output.stderr);
    let tail: String = stderr
        .chars()
        .rev()
        .take(1200)
        .collect::<String>()
        .chars()
        .rev()
        .collect();
    tracing::error!(code = ?output.status.code(), stderr = %tail, "ffmpeg exited with failure");
    Err(AppError::bad_request("The video could not be rendered."))
}

async fn probe_ffmpeg_stderr(file: &Path) -> String {
    let bin = ffmpeg_bin();
    let Ok(output) = tokio::time::timeout(
        Duration::from_secs(30),
        Command::new(&bin)
            .args(["-i", &file.to_string_lossy()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .output(),
    )
    .await
    else {
        return String::new();
    };

    match output {
        Ok(out) => String::from_utf8_lossy(&out.stderr).into_owned(),
        Err(_) => String::new(),
    }
}

/// Safely resolves either an own uploaded media URL directly from `uploads_root()`
/// or fetches a remote `http(s)` URL into `work_dir`. Rejects local filesystem paths.
async fn download_source(
    state: &AppState,
    source_url: &str,
    work_dir: &Path,
) -> AppResult<PathBuf> {
    let trimmed = source_url.trim();
    if trimmed.is_empty() {
        return Err(AppError::bad_request("No video to work from."));
    }
    if !(trimmed.starts_with("http://") || trimmed.starts_with("https://")) {
        return Err(AppError::bad_request(
            "Video source must be a valid http(s) URL.",
        ));
    }

    let own_prefix = format!(
        "{}/{}/media/files/",
        state.config.api_url.trim_end_matches('/'),
        state.config.api_prefix.trim_matches('/')
    );
    let dest = work_dir.join(format!("source-{}", Uuid::new_v4()));

    if let Some(rest) = trimmed.strip_prefix(&own_prefix) {
        let path_only = rest.split('?').next().unwrap_or(rest);
        if let Some((subdir, filename)) = path_only.split_once('/') {
            if is_safe_segment(subdir) && is_safe_segment(filename) {
                let local_src = uploads_root().join(subdir).join(filename);
                if tokio::fs::try_exists(&local_src).await.unwrap_or(false) {
                    tokio::fs::copy(&local_src, &dest)
                        .await
                        .map_err(|_| AppError::bad_request("Could not read the video source."))?;
                    return Ok(dest);
                }
            }
        }
    }

    let safe_url = crate::modules::content_sources::service::validate_public_url_async(trimmed)
        .await
        .map_err(|_| AppError::bad_request("Video source URL must be a public http(s) URL."))?;

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(60))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| AppError::Internal(e.into()))?;

    let resp = client
        .get(safe_url)
        .send()
        .await
        .map_err(|_| AppError::bad_request("Could not read the video source."))?;
    if !resp.status().is_success() {
        return Err(AppError::bad_request("Could not read the video source."));
    }
    if let Some(len) = resp.content_length() {
        if len as usize > MAX_DOWNLOAD_BYTES {
            return Err(AppError::bad_request(
                "Source file exceeds maximum allowed size (200 MB).",
            ));
        }
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|_| AppError::bad_request("Could not read the video source."))?;
    if bytes.len() > MAX_DOWNLOAD_BYTES {
        return Err(AppError::bad_request(
            "Source file exceeds maximum allowed size (200 MB).",
        ));
    }

    tokio::fs::write(&dest, &bytes)
        .await
        .map_err(|e| AppError::Internal(e.into()))?;
    Ok(dest)
}

/// Clean up a clip's audio (`denoise` or `voice`) and save as M4A in the media library.
pub async fn enhance_audio(
    state: &AppState,
    source_url: &str,
    mode_raw: &str,
    owner: Option<&MediaOwner>,
) -> AppResult<AudioEnhanceResponse> {
    if source_url.trim().is_empty() {
        return Err(AppError::bad_request("Give the url of a clip."));
    }
    let mode = AudioEnhanceMode::parse(mode_raw)
        .ok_or_else(|| AppError::bad_request("Mode must be denoise or voice."))?;

    let work_dir = TempWorkDir::create("soocify-audio-").await?;
    let source = download_source(state, source_url, work_dir.path()).await?;
    let probe = probe_ffmpeg_stderr(&source).await;
    if !stderr_has_audio(&probe) {
        return Err(AppError::bad_request("This clip has no sound to clean up."));
    }

    let filter = build_audio_enhance_filter(mode);
    let output = work_dir.path().join("clean.m4a");
    let args = vec![
        "-i".to_string(),
        source.to_string_lossy().into_owned(),
        "-vn".to_string(),
        "-af".to_string(),
        filter,
        "-c:a".to_string(),
        "aac".to_string(),
        "-b:a".to_string(),
        "192k".to_string(),
        "-movflags".to_string(),
        "+faststart".to_string(),
        "-y".to_string(),
        output.to_string_lossy().into_owned(),
    ];
    run_ffmpeg(&args).await?;

    let bytes = tokio::fs::read(&output)
        .await
        .map_err(|e| AppError::Internal(e.into()))?;
    let out_probe = probe_ffmpeg_stderr(&output).await;
    let duration = parse_ffmpeg_duration(&out_probe).unwrap_or(10.0);

    let file_name = match mode {
        AudioEnhanceMode::Voice => "voice.m4a",
        AudioEnhanceMode::Denoise => "clean.m4a",
    };
    let stored =
        service::save_media_bytes(state, owner, file_name, Some("audio/mp4"), &bytes).await?;

    Ok(AudioEnhanceResponse {
        url: stored.url,
        duration,
    })
}

/// Render a multi-track timeline project (with adjustment layers, colour pipeline,
/// overlays, and per-track volume mixing) to MP4 and save it to the library.
pub async fn render_project(
    state: &AppState,
    project: RenderProject,
    owner: Option<&MediaOwner>,
) -> AppResult<RenderVideoResponse> {
    let work_dir = TempWorkDir::create("soocify-render-").await?;

    // Download & probe each unique media source URL once
    let mut sources: HashMap<String, ClipSourceMeta> = HashMap::new();
    for clip in &project.clips {
        if clip.kind == RenderClipKind::Adjustment || clip.url.trim().is_empty() {
            continue;
        }
        if sources.contains_key(&clip.url) {
            continue;
        }
        let file = download_source(state, &clip.url, work_dir.path()).await?;
        let probe = probe_ffmpeg_stderr(&file).await;
        sources.insert(
            clip.url.clone(),
            ClipSourceMeta {
                file: file.to_string_lossy().into_owned(),
                has_audio: stderr_has_audio(&probe),
            },
        );
    }

    // Materialize data-URI PNG overlays to disk
    let mut overlay_metas: Vec<OverlayFileMeta> = Vec::new();
    for (idx, ov) in project.overlays.iter().enumerate() {
        let Some(b64) = ov.png.strip_prefix("data:image/png;base64,") else {
            continue;
        };
        let Ok(decoded) = base64::engine::general_purpose::STANDARD.decode(b64) else {
            continue;
        };
        let path = work_dir.path().join(format!("text-{idx}.png"));
        tokio::fs::write(&path, &decoded)
            .await
            .map_err(|e| AppError::Internal(e.into()))?;
        overlay_metas.push(OverlayFileMeta {
            file: path.to_string_lossy().into_owned(),
            x: ov.x,
            y: ov.y,
            start: ov.start,
            end: ov.end,
            fade_in: ov.fade_in.unwrap_or(0.0),
            fade_out: ov.fade_out.unwrap_or(0.0),
        });
    }

    let plan = build_render_filtergraph(&project, &sources, &overlay_metas)?;
    let output = work_dir.path().join("render.mp4");

    let mut args = plan.input_args;
    args.extend([
        "-filter_complex".to_string(),
        plan.filter_complex,
        "-map".to_string(),
        "[outv]".to_string(),
    ]);
    if plan.has_audio {
        args.extend([
            "-map".to_string(),
            "[outa]".to_string(),
            "-c:a".to_string(),
            "aac".to_string(),
            "-b:a".to_string(),
            "192k".to_string(),
        ]);
    } else {
        args.push("-an".to_string());
    }
    args.extend([
        "-c:v".to_string(),
        "libx264".to_string(),
        "-preset".to_string(),
        "veryfast".to_string(),
        "-crf".to_string(),
        plan.crf.to_string(),
        "-pix_fmt".to_string(),
        "yuv420p".to_string(),
        "-r".to_string(),
        plan.fps.to_string(),
        "-t".to_string(),
        format!("{:.3}", plan.duration),
        "-movflags".to_string(),
        "+faststart".to_string(),
        "-y".to_string(),
        output.to_string_lossy().into_owned(),
    ]);

    run_ffmpeg(&args).await?;

    let bytes = tokio::fs::read(&output)
        .await
        .map_err(|e| AppError::Internal(e.into()))?;
    let clean_base: String = project
        .name
        .as_deref()
        .unwrap_or("video")
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | ' '))
        .collect::<String>()
        .trim()
        .chars()
        .take(60)
        .collect();
    let file_name = if clean_base.is_empty() {
        "video.mp4".to_string()
    } else {
        format!("{clean_base}.mp4")
    };

    let stored =
        service::save_media_bytes(state, owner, &file_name, Some("video/mp4"), &bytes).await?;

    Ok(RenderVideoResponse {
        url: stored.url,
        bytes: bytes.len(),
        duration: plan.duration,
    })
}

/// Stream-copy trim without re-encoding.
pub async fn trim_video(
    state: &AppState,
    req: TrimVideoRequestDto,
    owner: Option<&MediaOwner>,
) -> AppResult<RenderedVariantView> {
    if req.start.is_none() && req.end.is_none() {
        return Err(AppError::bad_request("Give a start or an end to trim to."));
    }

    let work_dir = TempWorkDir::create("soocify-trim-").await?;
    let source = download_source(state, &req.source_url, work_dir.path()).await?;
    let output = work_dir.path().join("trimmed.mp4");

    let mut args = Vec::new();
    if let Some(s) = req.start {
        args.extend(["-ss".to_string(), format_timecode(s)]);
    }
    if let Some(e) = req.end {
        args.extend(["-to".to_string(), format_timecode(e)]);
    }
    args.extend([
        "-i".to_string(),
        source.to_string_lossy().into_owned(),
        "-c".to_string(),
        "copy".to_string(),
        "-movflags".to_string(),
        "+faststart".to_string(),
        "-y".to_string(),
        output.to_string_lossy().into_owned(),
    ]);

    run_ffmpeg(&args).await?;
    let bytes = tokio::fs::read(&output)
        .await
        .map_err(|e| AppError::Internal(e.into()))?;
    let stored =
        service::save_media_bytes(state, owner, "trimmed.mp4", Some("video/mp4"), &bytes).await?;

    Ok(RenderedVariantView {
        format: "vertical".to_string(),
        ratio: "source".to_string(),
        width: 0,
        height: 0,
        url: stored.url,
        bytes: bytes.len(),
    })
}

/// Keep only the specified time ranges and re-encode to MP4.
pub async fn cut_video(
    state: &AppState,
    source_url: &str,
    keep: &[CutRangeDto],
    owner: Option<&MediaOwner>,
) -> AppResult<RenderVideoResponse> {
    let work_dir = TempWorkDir::create("soocify-cut-").await?;
    let source = download_source(state, source_url, work_dir.path()).await?;
    let probe = probe_ffmpeg_stderr(&source).await;
    let total = parse_ffmpeg_duration(&probe).unwrap_or(10.0);
    let has_audio = stderr_has_audio(&probe);

    let ranges = normalise_ranges(keep, total)?;
    if !keep.is_empty() && ranges.is_empty() {
        return Err(AppError::bad_request(
            "Nothing left to keep: every part of the clip was cut.",
        ));
    }

    let output = work_dir.path().join("cut.mp4");
    let mut args = vec!["-i".to_string(), source.to_string_lossy().into_owned()];

    if !ranges.is_empty() {
        let mut parts = Vec::new();
        let mut labels = Vec::new();
        for (i, r) in ranges.iter().enumerate() {
            parts.push(format!(
                "[0:v]trim=start={:.3}:end={:.3},setpts=PTS-STARTPTS,scale=trunc(iw/2)*2:trunc(ih/2)*2[v{i}]",
                r.start, r.end
            ));
            if has_audio {
                parts.push(format!(
                    "[0:a]atrim=start={:.3}:end={:.3},asetpts=PTS-STARTPTS[a{i}]",
                    r.start, r.end
                ));
                labels.push(format!("[v{i}][a{i}]"));
            } else {
                labels.push(format!("[v{i}]"));
            }
        }
        let concat = format!(
            "{}concat=n={}:v=1:a={}[outv]{}",
            labels.join(""),
            ranges.len(),
            if has_audio { 1 } else { 0 },
            if has_audio { "[outa]" } else { "" }
        );
        parts.push(concat);
        args.extend(["-filter_complex".to_string(), parts.join(";")]);
        args.extend(["-map".to_string(), "[outv]".to_string()]);
        if has_audio {
            args.extend(["-map".to_string(), "[outa]".to_string()]);
        }
    } else {
        args.extend([
            "-vf".to_string(),
            "scale=trunc(iw/2)*2:trunc(ih/2)*2".to_string(),
        ]);
    }

    args.extend([
        "-c:v".to_string(),
        "libx264".to_string(),
        "-preset".to_string(),
        "veryfast".to_string(),
        "-crf".to_string(),
        "21".to_string(),
        "-pix_fmt".to_string(),
        "yuv420p".to_string(),
    ]);
    if has_audio {
        args.extend([
            "-c:a".to_string(),
            "aac".to_string(),
            "-b:a".to_string(),
            "160k".to_string(),
        ]);
    } else {
        args.push("-an".to_string());
    }
    args.extend([
        "-movflags".to_string(),
        "+faststart".to_string(),
        "-y".to_string(),
        output.to_string_lossy().into_owned(),
    ]);

    run_ffmpeg(&args).await?;
    let bytes = tokio::fs::read(&output)
        .await
        .map_err(|e| AppError::Internal(e.into()))?;
    let stored =
        service::save_media_bytes(state, owner, "edited.mp4", Some("video/mp4"), &bytes).await?;
    let duration = if ranges.is_empty() {
        total
    } else {
        ranges.iter().map(|r| r.end - r.start).sum()
    };

    Ok(RenderVideoResponse {
        url: stored.url,
        bytes: bytes.len(),
        duration,
    })
}

/// Extract a single cover still frame from a video at `at_seconds`.
pub async fn cover_frame(state: &AppState, source_url: &str, at_seconds: f64) -> AppResult<Value> {
    let work_dir = TempWorkDir::create("soocify-cover-").await?;
    let source = download_source(state, source_url, work_dir.path()).await?;
    let output = work_dir.path().join("cover.jpg");

    let args = vec![
        "-ss".to_string(),
        format_timecode(at_seconds),
        "-i".to_string(),
        source.to_string_lossy().into_owned(),
        "-frames:v".to_string(),
        "1".to_string(),
        "-q:v".to_string(),
        "3".to_string(),
        "-y".to_string(),
        output.to_string_lossy().into_owned(),
    ];
    run_ffmpeg(&args).await?;
    let bytes = tokio::fs::read(&output)
        .await
        .map_err(|e| AppError::Internal(e.into()))?;
    let stored =
        service::save_media_bytes(state, None, "cover.jpg", Some("image/jpeg"), &bytes).await?;
    Ok(json!({ "url": stored.url }))
}

/// Generate a filmstrip of thumbnail stills along a clip for timeline scrubbing.
pub async fn filmstrip(state: &AppState, source_url: &str, count: u32) -> AppResult<Value> {
    let frames = count.clamp(2, 16);
    let work_dir = TempWorkDir::create("soocify-strip-").await?;
    let source = download_source(state, source_url, work_dir.path()).await?;
    let probe = probe_ffmpeg_stderr(&source).await;
    let duration = parse_ffmpeg_duration(&probe).unwrap_or(10.0);
    let step = duration / f64::from(frames);

    let mut urls = Vec::new();
    for idx in 0..frames {
        let output = work_dir.path().join(format!("frame-{idx}.jpg"));
        let args = vec![
            "-ss".to_string(),
            format_timecode(f64::from(idx) * step),
            "-i".to_string(),
            source.to_string_lossy().into_owned(),
            "-frames:v".to_string(),
            "1".to_string(),
            "-vf".to_string(),
            "scale=160:-2".to_string(),
            "-q:v".to_string(),
            "6".to_string(),
            "-y".to_string(),
            output.to_string_lossy().into_owned(),
        ];
        run_ffmpeg(&args).await?;
        let bytes = tokio::fs::read(&output)
            .await
            .map_err(|e| AppError::Internal(e.into()))?;
        let stored = service::save_media_bytes(
            state,
            None,
            &format!("frame-{idx}.jpg"),
            Some("image/jpeg"),
            &bytes,
        )
        .await?;
        urls.push(stored.url);
    }

    Ok(json!({ "urls": urls }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::modules::media::dto::ColorBalanceDto;

    fn base_clip(kind: RenderClipKind, url: &str) -> RenderClip {
        RenderClip {
            kind,
            url: url.to_string(),
            start: 0.0,
            in_sec: 0.0,
            out_sec: 5.0,
            speed: None,
            track_volume: None,
            volume: None,
            muted: false,
            fade_in: None,
            fade_out: None,
            layer: None,
            x: None,
            y: None,
            w: None,
            h: None,
            rotation: None,
            opacity: None,
            brightness: None,
            contrast: None,
            saturation: None,
            temperature: None,
            tint: None,
            shadows: None,
            highlights: None,
            intensity: None,
            hue: None,
            vignette: None,
            color_balance: None,
            lut: None,
        }
    }

    #[test]
    fn audio_enhance_filters_match_denoise_and_voice_pipelines() {
        let denoise = build_audio_enhance_filter(AudioEnhanceMode::Denoise);
        assert_eq!(
            denoise,
            "highpass=f=60,afftdn=nr=20:nf=-35:tn=1,anlmdn=s=0.0005"
        );

        let voice = build_audio_enhance_filter(AudioEnhanceMode::Voice);
        assert!(voice.contains("highpass=f=100"));
        assert!(voice.contains("lowpass=f=7000"));
        assert!(voice.contains("afftdn=nr=28:nf=-30:tn=1"));
        assert!(voice.contains("agate=threshold=0.015:ratio=3:attack=5:release=250"));
        assert!(voice.contains("acompressor=threshold=0.125:ratio=3:attack=5:release=120"));
        assert!(voice.contains("dynaudnorm=f=200:g=15"));
    }

    #[test]
    fn colour_pipeline_builds_eq_hue_channelmixer_colorbalance_curves_and_vignette() {
        let neutral = base_clip(RenderClipKind::Video, "https://cdn.example/a.mp4");
        assert!(build_colour_filters(&neutral).is_empty());

        let mut graded = neutral;
        graded.brightness = Some(0.15);
        graded.contrast = Some(1.2);
        graded.saturation = Some(1.3);
        graded.temperature = Some(0.4);
        graded.tint = Some(-0.2);
        graded.shadows = Some(0.3);
        graded.highlights = Some(-0.2);
        graded.hue = Some(15.0);
        graded.vignette = Some(0.5);
        graded.color_balance = Some(ColorBalanceDto {
            rs: Some(0.1),
            bs: Some(-0.1),
            ..ColorBalanceDto::default()
        });

        let filters = build_colour_filters(&graded);
        assert!(filters
            .iter()
            .any(|f| f == "eq=brightness=0.150:contrast=1.200:saturation=1.300"));
        assert!(filters.iter().any(|f| f == "hue=h=15.00"));
        assert!(filters
            .iter()
            .any(|f| f.starts_with("colorchannelmixer=rr=")));
        assert!(filters
            .iter()
            .any(|f| f.starts_with("colorbalance=rs=0.100:gs=0.000:bs=-0.100")));
        assert!(filters.iter().any(|f| f.starts_with("curves=all='0/")));
        assert!(filters.iter().any(|f| f.starts_with("vignette=angle=")));
    }

    #[test]
    fn render_filtergraph_handles_adjustment_layers_with_intensity_and_fades() {
        let video = base_clip(RenderClipKind::Video, "https://cdn.example/v.mp4");
        let mut adj = base_clip(RenderClipKind::Adjustment, "");
        adj.layer = Some(2);
        adj.start = 1.0;
        adj.in_sec = 0.0;
        adj.out_sec = 3.0;
        adj.temperature = Some(0.5);
        adj.contrast = Some(1.15);
        adj.intensity = Some(0.75);
        adj.fade_in = Some(0.5);
        adj.fade_out = Some(0.5);

        // Neutral adjustment layer should be skipped cleanly
        let mut noop_adj = base_clip(RenderClipKind::Adjustment, "");
        noop_adj.layer = Some(3);

        let project = RenderProject {
            name: Some("Look Test".to_string()),
            width: 1080,
            height: 1920,
            fps: Some(30),
            background: Some("#112233".to_string()),
            duration: Some(5.0),
            quality: Some("high".to_string()),
            clips: vec![video, adj, noop_adj],
            overlays: vec![],
        };

        let mut sources = HashMap::new();
        sources.insert(
            "https://cdn.example/v.mp4".to_string(),
            ClipSourceMeta {
                file: "/tmp/v.mp4".to_string(),
                has_audio: false,
            },
        );

        let plan = build_render_filtergraph(&project, &sources, &[]).expect("valid plan");
        assert_eq!(plan.crf, 18);
        assert!(!plan.has_audio);
        assert!(plan
            .filter_complex
            .contains("color=c=0x112233:s=1080x1920:r=30"));
        assert!(plan.filter_complex.contains("[b0]split=2[ja1][jb1]"));
        assert!(plan.filter_complex.contains("colorchannelmixer=aa=0.750"));
        assert!(plan
            .filter_complex
            .contains("fade=t=in:st=1.000:d=0.500:alpha=1"));
        assert!(plan
            .filter_complex
            .contains("fade=t=out:st=3.500:d=0.500:alpha=1"));
        assert!(plan
            .filter_complex
            .contains("[ja1][jc1]overlay=enable='between(t,1.000,4.000)'[b1]"));
        assert!(!plan.filter_complex.contains("[ja2]"));
    }

    #[test]
    fn render_filtergraph_mixes_per_track_volume_and_chains_atempo() {
        let mut vid = base_clip(RenderClipKind::Video, "https://cdn.example/v.mp4");
        vid.volume = Some(0.8);
        vid.track_volume = Some(0.5); // effective 0.400
        vid.speed = Some(4.0); // chains atempo=2,atempo=2

        let mut music = base_clip(RenderClipKind::Audio, "https://cdn.example/m.mp3");
        music.start = 1.5;
        music.volume = Some(2.5);
        music.track_volume = Some(2.0); // 5.0 -> clamped to 4.000
        music.fade_in = Some(0.5);
        music.fade_out = Some(0.5);

        let mut muted_vid = base_clip(RenderClipKind::Video, "https://cdn.example/v2.mp4");
        muted_vid.muted = true;

        let mut silent_track = base_clip(RenderClipKind::Audio, "https://cdn.example/m.mp3");
        silent_track.track_volume = Some(0.0);

        let project = RenderProject {
            name: None,
            width: 1081, // rounded to even
            height: 1920,
            fps: Some(30),
            background: None,
            duration: None,
            quality: None,
            clips: vec![vid, music, muted_vid, silent_track],
            overlays: vec![],
        };

        let mut sources = HashMap::new();
        sources.insert(
            "https://cdn.example/v.mp4".to_string(),
            ClipSourceMeta {
                file: "/tmp/v.mp4".to_string(),
                has_audio: true,
            },
        );
        sources.insert(
            "https://cdn.example/v2.mp4".to_string(),
            ClipSourceMeta {
                file: "/tmp/v2.mp4".to_string(),
                has_audio: true,
            },
        );
        sources.insert(
            "https://cdn.example/m.mp3".to_string(),
            ClipSourceMeta {
                file: "/tmp/m.mp3".to_string(),
                has_audio: true,
            },
        );

        let plan = build_render_filtergraph(&project, &sources, &[]).expect("valid render plan");
        assert_eq!(plan.width % 2, 0);
        assert!(plan.has_audio);
        assert!(plan
            .filter_complex
            .contains("atempo=2,atempo=2,volume=0.400"));
        assert!(plan.filter_complex.contains("volume=4.000"));
        assert!(plan.filter_complex.contains("adelay=1500|1500"));
        assert!(plan
            .filter_complex
            .contains("[a0][a1]amix=inputs=2:normalize=0:dropout_transition=0,apad,atrim=0:"));
    }

    #[test]
    fn atempo_and_range_normalisation_edge_cases() {
        assert_eq!(build_atempo_filters(1.0), Vec::<String>::new());
        assert_eq!(build_atempo_filters(4.0), vec!["atempo=2", "atempo=2"]);
        assert_eq!(build_atempo_filters(0.25), vec!["atempo=0.5", "atempo=0.5"]);

        let ranges = normalise_ranges(
            &[
                CutRangeDto {
                    start: 3.0,
                    end: 5.0,
                },
                CutRangeDto {
                    start: 0.0,
                    end: 2.0,
                },
                CutRangeDto {
                    start: 1.99,
                    end: 3.01,
                },
            ],
            10.0,
        )
        .expect("normalised");
        assert_eq!(
            ranges,
            vec![CutRangeDto {
                start: 0.0,
                end: 5.0
            }]
        );
    }

    #[test]
    fn empty_timeline_is_rejected() {
        let project = RenderProject {
            name: None,
            width: 1080,
            height: 1920,
            fps: None,
            background: None,
            duration: None,
            quality: None,
            clips: vec![],
            overlays: vec![],
        };
        let err = build_render_filtergraph(&project, &HashMap::new(), &[]).unwrap_err();
        assert!(err.to_string().contains("empty"));
    }
}
