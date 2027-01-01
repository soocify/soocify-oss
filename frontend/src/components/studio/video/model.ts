/**
 * The video editor's project model.
 *
 * A project is tracks of clips on one timeline. Video and image clips draw into the
 * frame (V1 at the bottom, higher tracks on top), adjustment layers on a video track
 * recolour everything below them, text clips draw over everything, and video and
 * audio clips are mixed. Clips sharing a `link` (a video and its sound) move, trim,
 * split and delete together. The same geometry is used by the live preview
 * and by the server render, so what you see is what you export.
 */

export type TrackKind = 'video' | 'audio' | 'text';
export type ClipKind = 'video' | 'image' | 'audio' | 'text' | 'adjustment';

export interface MediaRef {
  id: string;
  url: string;
  name: string;
  kind: 'video' | 'image' | 'audio';
  duration: number;
  width: number;
  height: number;
  thumb?: string;
  /** Transcript of the source, cached once fetched (source-time seconds). */
  words?: { start: number; end: number; text: string }[];
  /** The language `words` were transcribed in ('' = detected). */
  wordsLang?: string;
}

export interface Transform {
  /** Centre of the clip, as a fraction of the frame. */
  x: number;
  y: number;
  /** 1 = fit inside the frame (or fill it when `fit` is cover). */
  scale: number;
  rotation: number;
  opacity: number;
}

export interface Adjust {
  brightness: number; // -1 … 1, 0 = unchanged
  contrast: number; // 0 … 2, 1 = unchanged
  saturation: number; // 0 … 3, 1 = unchanged
  /** Newer settings; absent in older projects, which read them as 0. */
  temperature?: number; // -1 … 1, warmer +
  tint?: number; // -1 … 1, magenta +, green −
  shadows?: number; // -1 … 1, lifted +
  highlights?: number; // -1 … 1, brighter +
}

export interface TextStyle {
  content: string;
  font: string;
  size: number; // px at project resolution
  weight: number;
  color: string;
  background: string; // '' = none
  stroke: number;
  strokeColor: string;
  align: 'left' | 'center' | 'right';
  uppercase: boolean;
  shadow: boolean;
  /** Text box width as a fraction of the frame width. */
  maxWidth: number;
}

export interface Clip {
  id: string;
  trackId: string;
  kind: ClipKind;
  mediaId?: string;
  /** Where the clip sits on the timeline. */
  start: number;
  /** Source in/out points (seconds into the media). Text and images: 0 … length. */
  in: number;
  out: number;
  speed: number;
  volume: number;
  muted: boolean;
  fadeIn: number;
  fadeOut: number;
  fit: 'contain' | 'cover';
  transform: Transform;
  adjust: Adjust;
  text?: TextStyle;
  /** Marks generated captions, so they can be restyled or removed together. */
  caption?: boolean;
  /** Clips with the same link (a video and its separated sound) are edited together. */
  link?: string;
  /** User-given name (adjustment layers). */
  label?: string;
  /** Adjustment layers can be switched off without removing them. */
  disabled?: boolean;
  /** Adjustment layers: how strongly the colour applies, 0 … 1. */
  intensity?: number;
  /** Set when the sound was cleaned up: the media it was made from, to go back to. */
  originalMediaId?: string;
}

export interface Track {
  id: string;
  kind: TrackKind;
  name: string;
  muted: boolean;
  hidden: boolean;
  locked: boolean;
  /** Audio tracks: a volume applied on top of each clip's. Default 1. */
  volume?: number;
  /** Audio tracks: draw waveforms. Default on. */
  waveform?: boolean;
}

export interface Project {
  id: string;
  name: string;
  width: number;
  height: number;
  fps: number;
  background: string;
  tracks: Track[];
  clips: Clip[];
  media: Record<string, MediaRef>;
  updatedAt: number;
}

export const FORMATS = [
  { id: '9:16', label: 'Vertical', hint: 'Reels, TikTok, Shorts, Stories', width: 1080, height: 1920 },
  { id: '1:1', label: 'Square', hint: 'Feed posts', width: 1080, height: 1080 },
  { id: '4:5', label: 'Portrait', hint: 'Instagram and Facebook feed', width: 1080, height: 1350 },
  { id: '16:9', label: 'Landscape', hint: 'YouTube, X, LinkedIn', width: 1920, height: 1080 },
] as const;

export const VIDEO_MIN_SIZE = 128;
export const VIDEO_MAX_SIZE = 3840;

/** Clamps a video dimension to valid even pixels (required by H.264/MP4). */
export function clampVideoDimension(value: number, fallback = 1080): number {
  const n = Number.isFinite(value) && value > 0 ? value : fallback;
  const clamped = Math.min(VIDEO_MAX_SIZE, Math.max(VIDEO_MIN_SIZE, n));
  return Math.max(VIDEO_MIN_SIZE, Math.round(clamped / 2) * 2);
}

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

export const clipLength = (c: Clip) => Math.max(0.05, (c.out - c.in) / (c.speed || 1));
export const clipEnd = (c: Clip) => c.start + clipLength(c);

export function projectDuration(p: Project): number {
  return p.clips.reduce((max, c) => Math.max(max, clipEnd(c)), 0);
}

export function newProject(format: { width: number; height: number }, name = 'Untitled video'): Project {
  return {
    id: uid(),
    name,
    width: clampVideoDimension(format.width, 1080),
    height: clampVideoDimension(format.height, 1920),
    fps: 30,
    background: '#000000',
    tracks: [
      { id: uid(), kind: 'text', name: 'T1', muted: false, hidden: false, locked: false },
      { id: uid(), kind: 'video', name: 'V2', muted: false, hidden: false, locked: false },
      { id: uid(), kind: 'video', name: 'V1', muted: false, hidden: false, locked: false },
      { id: uid(), kind: 'audio', name: 'A1', muted: false, hidden: false, locked: false },
      { id: uid(), kind: 'audio', name: 'A2', muted: false, hidden: false, locked: false },
    ],
    clips: [],
    media: {},
    updatedAt: Date.now(),
  };
}

const baseClip = (trackId: string, kind: ClipKind, start: number): Omit<Clip, 'in' | 'out'> => ({
  id: uid(),
  trackId,
  kind,
  start,
  speed: 1,
  volume: 1,
  muted: false,
  fadeIn: 0,
  fadeOut: 0,
  fit: 'contain',
  transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0, opacity: 1 },
  adjust: { brightness: 0, contrast: 1, saturation: 1 },
});

/** An adjustment layer: no media, just colour applied to what is below it. */
export function adjustmentClip(trackId: string, start: number, length = 5, adjust?: Partial<Adjust>, label = 'Adjustment'): Clip {
  const clip = { ...baseClip(trackId, 'adjustment', start), in: 0, out: length, label, intensity: 1 } as Clip;
  clip.adjust = { ...clip.adjust, temperature: 0, tint: 0, shadows: 0, highlights: 0, ...(adjust || {}) };
  return clip;
}

/** The clip and every clip linked to it. */
export function linkedIds(clips: Clip[], ids: string[]): string[] {
  const links = new Set(clips.filter((c) => ids.includes(c.id) && c.link).map((c) => c.link));
  if (!links.size) return ids;
  return Array.from(new Set([...ids, ...clips.filter((c) => c.link && links.has(c.link)).map((c) => c.id)]));
}

/** Copies of clips with new ids and new link ids (pairs stay pairs, linked to each other only). */
export function cloneClips(clips: Clip[], shift = 0): Clip[] {
  const links = new Map<string, string>();
  return clips.map((c) => {
    let link = c.link;
    if (link) {
      if (!links.has(link)) links.set(link, uid());
      link = links.get(link);
    }
    return {
      ...c,
      id: uid(),
      link,
      start: Math.max(0, c.start + shift),
      transform: { ...c.transform },
      adjust: { ...c.adjust },
      text: c.text ? { ...c.text } : undefined,
    };
  });
}

/** Which tracks a clip may sit on. */
export const fitsTrack = (clip: Pick<Clip, 'kind'>, track: Pick<Track, 'kind'>) =>
  track.kind === 'text'
    ? clip.kind === 'text'
    : track.kind === 'audio'
      ? clip.kind === 'audio'
      : clip.kind === 'video' || clip.kind === 'image' || clip.kind === 'adjustment';

export function mediaClip(media: MediaRef, trackId: string, start: number): Clip {
  const length = media.kind === 'image' ? 4 : Math.max(0.1, media.duration || 5);
  return { ...baseClip(trackId, media.kind, start), mediaId: media.id, in: 0, out: length };
}

export const TEXT_PRESETS: { id: string; label: string; sample: string; style: Partial<TextStyle>; y: number }[] = [
  { id: 'title', label: 'Title', sample: 'Big title', y: 0.42, style: { size: 110, weight: 800, shadow: true } },
  { id: 'subtitle', label: 'Subtitle', sample: 'A short subtitle', y: 0.55, style: { size: 60, weight: 600 } },
  { id: 'body', label: 'Body text', sample: 'Add your text here', y: 0.5, style: { size: 48, weight: 500 } },
  { id: 'lower', label: 'Lower third', sample: 'Name · Role', y: 0.8, style: { size: 52, weight: 700, background: '#F97316', color: '#FFFFFF' } },
  { id: 'boxed', label: 'Boxed', sample: 'Boxed text', y: 0.5, style: { size: 64, weight: 800, background: '#FFFFFF', color: '#111111' } },
  { id: 'outline', label: 'Outline', sample: 'OUTLINED', y: 0.5, style: { size: 96, weight: 900, stroke: 10, strokeColor: '#000000', uppercase: true } },
  { id: 'neon', label: 'Neon', sample: 'Neon glow', y: 0.5, style: { size: 90, weight: 800, color: '#22D3EE', shadow: true } },
  { id: 'quote', label: 'Quote', sample: '“A great quote”', y: 0.5, style: { size: 64, weight: 500, font: 'Georgia, serif' } },
];

export const CAPTION_STYLES: { id: string; label: string; style: Partial<TextStyle> }[] = [
  { id: 'bold', label: 'Bold white', style: { size: 64, weight: 900, color: '#FFFFFF', stroke: 8, strokeColor: '#000000', uppercase: true, background: '' } },
  { id: 'yellow', label: 'Yellow pop', style: { size: 66, weight: 900, color: '#FACC15', stroke: 8, strokeColor: '#000000', uppercase: true, background: '' } },
  { id: 'boxed', label: 'Boxed', style: { size: 52, weight: 700, color: '#FFFFFF', stroke: 0, background: 'rgba(0,0,0,0.75)', uppercase: false } },
  { id: 'clean', label: 'Clean', style: { size: 50, weight: 600, color: '#FFFFFF', stroke: 0, background: '', shadow: true, uppercase: false } },
  { id: 'brand', label: 'Brand', style: { size: 56, weight: 800, color: '#FFFFFF', stroke: 0, background: '#F97316', uppercase: false } },
];

export function textClip(trackId: string, start: number, preset: (typeof TEXT_PRESETS)[number] | null, content?: string): Clip {
  const style: TextStyle = {
    content: content ?? preset?.sample ?? 'Text',
    font: 'Inter, system-ui, sans-serif',
    size: 64,
    weight: 700,
    color: '#FFFFFF',
    background: '',
    stroke: 0,
    strokeColor: '#000000',
    align: 'center',
    uppercase: false,
    shadow: false,
    maxWidth: 0.86,
    ...(preset?.style || {}),
  };
  const clip = { ...baseClip(trackId, 'text', start), in: 0, out: 3, text: style } as Clip;
  clip.transform.y = preset?.y ?? 0.5;
  return clip;
}

/** The box a visual clip occupies in the frame, before rotation (px, centre-based). */
export function clipBox(c: Clip, media: MediaRef | undefined, W: number, H: number) {
  const mw = media?.width || W;
  const mh = media?.height || H;
  const fit = c.fit === 'cover' ? Math.max(W / mw, H / mh) : Math.min(W / mw, H / mh);
  const w = mw * fit * c.transform.scale;
  const h = mh * fit * c.transform.scale;
  return { cx: c.transform.x * W, cy: c.transform.y * H, w, h };
}

/** Fade multiplier at timeline time t (0 … 1). */
export function fadeAt(c: Clip, t: number): number {
  const len = clipLength(c);
  const local = t - c.start;
  let a = 1;
  if (c.fadeIn > 0 && local < c.fadeIn) a = Math.min(a, local / c.fadeIn);
  if (c.fadeOut > 0 && local > len - c.fadeOut) a = Math.min(a, (len - local) / c.fadeOut);
  return Math.max(0, Math.min(1, a));
}

/** Wrap text into lines that fit `maxWidth` pixels. */
export function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    const words = para.split(/\s+/).filter(Boolean);
    let line = '';
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (ctx.measureText(next).width > maxWidth && line) {
        out.push(line);
        line = word;
      } else line = next;
    }
    out.push(line);
  }
  return out;
}

/** Draw a text clip at full opacity × alpha. Returns its bounding box (unrotated). */
export function drawText(ctx: CanvasRenderingContext2D, c: Clip, W: number, H: number, alpha = 1) {
  const s = c.text!;
  const content = s.uppercase ? s.content.toUpperCase() : s.content;
  ctx.save();
  ctx.globalAlpha = alpha * c.transform.opacity;
  const size = s.size * c.transform.scale;
  ctx.font = `${s.weight} ${size}px ${s.font}`;
  ctx.textBaseline = 'middle';
  const lines = wrapLines(ctx, content, s.maxWidth * W);
  const lh = size * 1.2;
  const widths = lines.map((l) => ctx.measureText(l).width);
  const boxW = Math.max(...widths, 1);
  const boxH = lines.length * lh;
  const cx = c.transform.x * W;
  const cy = c.transform.y * H;
  ctx.translate(cx, cy);
  ctx.rotate((c.transform.rotation * Math.PI) / 180);
  const padX = size * 0.35;
  const padY = size * 0.18;
  if (s.background) {
    ctx.fillStyle = s.background;
    lines.forEach((l, i) => {
      const w = widths[i];
      const x = s.align === 'left' ? -boxW / 2 : s.align === 'right' ? boxW / 2 - w : -w / 2;
      const y = -boxH / 2 + i * lh;
      const r = size * 0.18;
      roundRect(ctx, x - padX, y - padY / 2, w + padX * 2, lh + padY, r);
      ctx.fill();
    });
  }
  ctx.textAlign = s.align;
  const ax = s.align === 'left' ? -boxW / 2 : s.align === 'right' ? boxW / 2 : 0;
  if (s.shadow) {
    ctx.shadowColor = s.color === '#22D3EE' ? 'rgba(34,211,238,0.9)' : 'rgba(0,0,0,0.6)';
    ctx.shadowBlur = size * 0.35;
  }
  lines.forEach((l, i) => {
    const y = -boxH / 2 + i * lh + lh / 2;
    if (s.stroke > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = s.stroke * c.transform.scale;
      ctx.strokeStyle = s.strokeColor;
      ctx.strokeText(l, ax, y);
    }
    ctx.fillStyle = s.color;
    ctx.fillText(l, ax, y);
  });
  ctx.restore();
  return { cx, cy, w: boxW + padX * 2, h: boxH + padY };
}

export function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export const formatTC = (t: number, fps = 30) => {
  const safe = Math.max(0, t);
  const m = Math.floor(safe / 60);
  const s = Math.floor(safe % 60);
  const f = Math.floor((safe % 1) * fps);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}:${String(f).padStart(2, '0')}`;
};

/* ---------- Persistence (this browser, scoped per workspace) ---------- */

function workspaceScope(): string {
  try {
    if (typeof window === 'undefined') return 'default';
    const raw = localStorage.getItem('user');
    if (!raw) return 'default';
    const parsed = JSON.parse(raw) as { organizationId?: string; organization?: { id?: string } };
    return parsed.organizationId || parsed.organization?.id || 'default';
  } catch {
    return 'default';
  }
}

const indexKey = () => `soocify.videoProjects.v2.${workspaceScope()}`;
const projectKey = (id: string) => `soocify.videoProject.${workspaceScope()}.${id}`;

export interface ProjectSummary {
  id: string;
  name: string;
  width: number;
  height: number;
  updatedAt: number;
  duration: number;
  thumb?: string;
}

export function listProjects(): ProjectSummary[] {
  try {
    return (JSON.parse(localStorage.getItem(indexKey()) || '[]') as ProjectSummary[]).sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

export function loadProject(id: string): Project | null {
  try {
    const raw = localStorage.getItem(projectKey(id));
    return raw ? (JSON.parse(raw) as Project) : null;
  } catch {
    return null;
  }
}

export function saveProject(p: Project) {
  const firstVisual = p.clips.find((c) => c.kind === 'video' || c.kind === 'image');
  const thumb = firstVisual?.mediaId ? p.media[firstVisual.mediaId]?.thumb : undefined;
  localStorage.setItem(projectKey(p.id), JSON.stringify(p));
  const list = listProjects().filter((s) => s.id !== p.id);
  list.unshift({ id: p.id, name: p.name, width: p.width, height: p.height, updatedAt: p.updatedAt, duration: projectDuration(p), thumb });
  localStorage.setItem(indexKey(), JSON.stringify(list.slice(0, 50)));
}

export function deleteProject(id: string) {
  localStorage.removeItem(projectKey(id));
  localStorage.setItem(indexKey(), JSON.stringify(listProjects().filter((s) => s.id !== id)));
}
