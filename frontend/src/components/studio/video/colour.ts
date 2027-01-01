/**
 * Colour: the settings a clip or adjustment layer carries, how the preview draws
 * them, and the automatic ways of choosing them.
 *
 * The server render applies the same operations in the same order (see
 * colourFilters in video-editor.service.ts): eq (brightness, contrast, saturation),
 * then channel gains (temperature, tint), then a tone curve (shadows, highlights).
 * colourGains and toneCurve are copied from there; keep them identical.
 */
import type { Adjust } from './model';
import { safeObjectUrl } from '../shared';

export const NEUTRAL: Required<Adjust> = {
  brightness: 0,
  contrast: 1,
  saturation: 1,
  temperature: 0,
  tint: 0,
  shadows: 0,
  highlights: 0,
};

/** Old projects only stored brightness, contrast and saturation. */
export const full = (a: Partial<Adjust> | undefined): Required<Adjust> => ({ ...NEUTRAL, ...(a || {}) });

export const isNeutral = (a: Partial<Adjust> | undefined) => {
  const f = full(a);
  return (Object.keys(NEUTRAL) as (keyof Adjust)[]).every((k) => Math.abs(f[k] - NEUTRAL[k]) < 0.001);
};

export function colourGains(temperature: number, tint: number) {
  return {
    r: Math.max(0, 1 + 0.25 * temperature + 0.06 * tint),
    g: Math.max(0, 1 - 0.18 * tint),
    b: Math.max(0, 1 - 0.25 * temperature + 0.06 * tint),
  };
}

export function toneCurve(shadows: number, highlights: number): [number, number][] | null {
  if (!shadows && !highlights) return null;
  return [
    [0, Math.max(0, 0.06 * shadows)],
    [0.25, Math.min(1, Math.max(0, 0.25 + 0.12 * shadows))],
    [0.5, 0.5],
    [0.75, Math.min(1, Math.max(0, 0.75 + 0.12 * highlights))],
    [1, Math.min(1, 1 + 0.08 * Math.min(0, highlights))],
  ];
}

/** Natural cubic spline through the points, sampled at n evenly spaced x in 0 … 1 (as ffmpeg's curves does). */
function sampleSpline(pts: [number, number][], n = 33): number[] {
  const k = pts.length;
  const x = pts.map((p) => p[0]);
  const y = pts.map((p) => p[1]);
  const h = x.slice(1).map((v, i) => v - x[i]);
  const alpha = new Array(k).fill(0);
  for (let i = 1; i < k - 1; i++) alpha[i] = (3 / h[i]) * (y[i + 1] - y[i]) - (3 / h[i - 1]) * (y[i] - y[i - 1]);
  const l = new Array(k).fill(1);
  const mu = new Array(k).fill(0);
  const z = new Array(k).fill(0);
  for (let i = 1; i < k - 1; i++) {
    l[i] = 2 * (x[i + 1] - x[i - 1]) - h[i - 1] * mu[i - 1];
    mu[i] = h[i] / l[i];
    z[i] = (alpha[i] - h[i - 1] * z[i - 1]) / l[i];
  }
  const c = new Array(k).fill(0);
  const b = new Array(k).fill(0);
  const d = new Array(k).fill(0);
  for (let j = k - 2; j >= 0; j--) {
    c[j] = z[j] - mu[j] * c[j + 1];
    b[j] = (y[j + 1] - y[j]) / h[j] - (h[j] * (c[j + 1] + 2 * c[j])) / 3;
    d[j] = (c[j + 1] - c[j]) / (3 * h[j]);
  }
  const out: number[] = [];
  for (let s = 0; s < n; s++) {
    const t = s / (n - 1);
    let j = 0;
    while (j < k - 2 && t > x[j + 1]) j++;
    const dx = t - x[j];
    out.push(Math.max(0, Math.min(1, y[j] + b[j] * dx + c[j] * dx * dx + d[j] * dx * dx * dx)));
  }
  return out;
}

/* ---------- Preview: a canvas filter string ---------- */

let defs: SVGSVGElement | null = null;
const filterIds = new Map<string, string>();
const NS = 'http://www.w3.org/2000/svg';

/** An SVG filter for the gains and tone curve, created once per distinct setting. */
function svgFilter(a: Required<Adjust>): string | null {
  const curve = toneCurve(a.shadows, a.highlights);
  const g = colourGains(a.temperature, a.tint);
  const hasGains = Math.abs(g.r - 1) > 0.0005 || Math.abs(g.g - 1) > 0.0005 || Math.abs(g.b - 1) > 0.0005;
  if (!hasGains && !curve) return null;
  const key = [g.r, g.g, g.b, a.shadows, a.highlights].map((v) => v.toFixed(3)).join('|');
  const known = filterIds.get(key);
  if (known) return known;
  if (typeof document === 'undefined') return null;
  if (!defs) {
    defs = document.createElementNS(NS, 'svg');
    defs.setAttribute('aria-hidden', 'true');
    defs.setAttribute('width', '0');
    defs.setAttribute('height', '0');
    defs.style.position = 'absolute';
    defs.style.pointerEvents = 'none';
    document.body.appendChild(defs);
  }
  const id = `soocify-colour-${filterIds.size + 1}`;
  const filter = document.createElementNS(NS, 'filter');
  filter.setAttribute('id', id);
  filter.setAttribute('color-interpolation-filters', 'sRGB');
  if (hasGains) {
    const m = document.createElementNS(NS, 'feColorMatrix');
    m.setAttribute('type', 'matrix');
    m.setAttribute('values', `${g.r} 0 0 0 0  0 ${g.g} 0 0 0  0 0 ${g.b} 0 0  0 0 0 1 0`);
    filter.appendChild(m);
  }
  if (curve) {
    const table = sampleSpline(curve).map((v) => v.toFixed(4)).join(' ');
    const ct = document.createElementNS(NS, 'feComponentTransfer');
    for (const ch of ['feFuncR', 'feFuncG', 'feFuncB']) {
      const f = document.createElementNS(NS, ch);
      f.setAttribute('type', 'table');
      f.setAttribute('tableValues', table);
      ct.appendChild(f);
    }
    filter.appendChild(ct);
  }
  defs.appendChild(filter);
  filterIds.set(key, id);
  return id;
}

/** The canvas `filter` for a colour setting ('none' when neutral). */
export function canvasFilter(adjust: Partial<Adjust> | undefined): string {
  const a = full(adjust);
  const parts: string[] = [];
  if (a.brightness) parts.push(`brightness(${1 + a.brightness})`);
  if (a.contrast !== 1) parts.push(`contrast(${a.contrast})`);
  if (a.saturation !== 1) parts.push(`saturate(${a.saturation})`);
  const id = svgFilter(a);
  if (id) parts.push(`url(#${id})`);
  return parts.length ? parts.join(' ') : 'none';
}

/** A CSS filter for thumbnails (the gains and curve are left out: close enough at that size). */
export const thumbFilter = (adjust: Partial<Adjust>) => {
  const a = full(adjust);
  const warm = a.temperature > 0 ? `sepia(${Math.min(0.5, a.temperature * 0.4)})` : '';
  const cool = a.temperature < 0 ? `hue-rotate(${a.temperature * 20}deg)` : '';
  return `brightness(${1 + a.brightness}) contrast(${a.contrast}) saturate(${a.saturation}) ${warm} ${cool}`.trim();
};

/* ---------- Looks ---------- */

export interface Look {
  id: string;
  label: string;
  adjust: Required<Adjust>;
}

const look = (id: string, label: string, a: Partial<Adjust>): Look => ({ id, label, adjust: full(a) });

export const LOOKS: Look[] = [
  look('none', 'None', {}),
  look('vivid', 'Vivid', { brightness: 0.02, contrast: 1.15, saturation: 1.45 }),
  look('bright', 'Bright', { brightness: 0.12, contrast: 1.05, saturation: 1.1, shadows: 0.3 }),
  look('warm', 'Warm', { temperature: 0.45, saturation: 1.1, highlights: 0.15 }),
  look('cool', 'Cool', { temperature: -0.45, tint: -0.05, contrast: 1.05 }),
  look('cinematic', 'Cinematic', { contrast: 1.2, saturation: 0.9, temperature: 0.15, tint: -0.2, shadows: -0.3, highlights: 0.2 }),
  look('moody', 'Moody', { brightness: -0.08, contrast: 1.25, saturation: 0.75, shadows: -0.4 }),
  look('fade', 'Faded', { brightness: 0.06, contrast: 0.8, saturation: 0.8, shadows: 0.6 }),
  look('vintage', 'Vintage', { contrast: 0.9, saturation: 0.7, temperature: 0.35, tint: 0.1, shadows: 0.5, highlights: -0.3 }),
  look('bw', 'B&W', { contrast: 1.15, saturation: 0 }),
];

const SAVED_KEY = 'soocify.videoLooks.v1';

export function savedLooks(): Look[] {
  try {
    const list = JSON.parse(localStorage.getItem(SAVED_KEY) || '[]') as Look[];
    return list.map((l) => ({ ...l, adjust: full(l.adjust) }));
  } catch {
    return [];
  }
}

export function saveLook(label: string, adjust: Partial<Adjust>): Look[] {
  const list = [{ id: `saved-${Date.now().toString(36)}`, label: label.trim().slice(0, 40) || 'My look', adjust: full(adjust) }, ...savedLooks()].slice(0, 40);
  localStorage.setItem(SAVED_KEY, JSON.stringify(list));
  return list;
}

export function deleteLook(id: string): Look[] {
  const list = savedLooks().filter((l) => l.id !== id);
  localStorage.setItem(SAVED_KEY, JSON.stringify(list));
  return list;
}

/* ---------- Automatic colour ---------- */

interface Stats {
  r: number;
  g: number;
  b: number;
  /** Mean RGB of near-neutral pixels (excludes saturated carpets/skies from WB). */
  nr: number;
  ng: number;
  nb: number;
  neutralShare: number;
  luma: number;
  low: number; // 2nd percentile of luma
  p10: number;
  p90: number;
  high: number; // 98th percentile of luma
  sat: number;
  dark: number; // share of pixels below 0.12
  clipped: number; // share of pixels above 0.95
}

function stats(data: Uint8ClampedArray): Stats {
  let r = 0;
  let g = 0;
  let b = 0;
  let nr = 0;
  let ng = 0;
  let nb = 0;
  let neutralCount = 0;
  let luma = 0;
  let sat = 0;
  let dark = 0;
  let clipped = 0;
  const hist = new Array(256).fill(0);
  const n = Math.max(1, data.length / 4);
  for (let i = 0; i < data.length; i += 4) {
    const R = data[i] / 255;
    const G = data[i + 1] / 255;
    const B = data[i + 2] / 255;
    const max = Math.max(R, G, B);
    const min = Math.min(R, G, B);
    const chroma = max - min;
    const L = 0.2126 * R + 0.7152 * G + 0.0722 * B;
    r += R;
    g += G;
    b += B;
    luma += L;
    sat += chroma;
    if (L < 0.12) dark++;
    if (L > 0.95) clipped++;
    // Near-neutral, non-clipped midtones/highlights give reliable white balance
    // without being skewed by a dominant coloured wall, carpet or sky.
    if (L > 0.18 && L < 0.92 && chroma < 0.22) {
      nr += R;
      ng += G;
      nb += B;
      neutralCount++;
    }
    hist[Math.round(L * 255)]++;
  }
  const pct = (p: number) => {
    let acc = 0;
    for (let i = 0; i < 256; i++) {
      acc += hist[i];
      if (acc >= n * p) return i / 255;
    }
    return 1;
  };
  const useNeutral = neutralCount > n * 0.04;
  return {
    r: r / n,
    g: g / n,
    b: b / n,
    nr: useNeutral ? nr / neutralCount : r / n,
    ng: useNeutral ? ng / neutralCount : g / n,
    nb: useNeutral ? nb / neutralCount : b / n,
    neutralShare: neutralCount / n,
    luma: luma / n,
    low: pct(0.02),
    p10: pct(0.1),
    p90: pct(0.9),
    high: pct(0.98),
    sat: sat / n,
    dark: dark / n,
    clipped: clipped / n,
  };
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Number.isFinite(v) ? v : 0));
const round = (a: Required<Adjust>): Required<Adjust> =>
  Object.fromEntries(Object.entries(a).map(([k, v]) => [k, Math.round(v * 100) / 100])) as Required<Adjust>;

/**
 * Correct exposure, midtone contrast, shadow/highlight balance, natural vibrance
 * and neutral-pixel white balance without washing out skin tones or crushing contrast.
 */
function enhanceFrom(s: Stats): Required<Adjust> {
  const wbStrength = s.neutralShare > 0.08 ? 0.5 : 0.25;
  const temperature = clamp((wbStrength * (s.nb - s.nr)) / (0.28 * Math.max(0.08, s.nr + s.nb)), -0.25, 0.25);
  const tint = clamp((wbStrength * (1 - (s.nr + s.nb) / (2 * Math.max(0.08, s.ng)))) / 0.22, -0.18, 0.18);

  const midSpread = Math.max(0.22, s.p90 - s.p10);
  const contrast = clamp(0.72 / midSpread, 1.04, 1.26);

  const brightness = clamp((0.5 - s.luma) * 0.45, -0.12, 0.18);

  const shadows = s.dark > 0.12 ? clamp((s.dark - 0.12) * 0.9, 0.05, 0.35) : 0;

  const highlights = s.clipped > 0.03 || s.high > 0.95 ? clamp(-Math.max(s.clipped * 2.5, (s.high - 0.92) * 2.5), -0.35, -0.05) : 0;

  const saturation = s.sat < 0.28 ? clamp(1.06 + (0.28 - s.sat) * 0.65, 1.06, 1.22) : clamp(1.08 - (s.sat - 0.28) * 0.35, 0.96, 1.08);

  return round({
    brightness,
    contrast,
    saturation,
    temperature,
    tint,
    shadows,
    highlights,
  });
}

/** Settings that move a frame's colour towards a reference image's. */
function matchFrom(s: Stats, ref: Stats): Required<Adjust> {
  const k = ref.r / Math.max(0.01, ref.b) / (s.r / Math.max(0.01, s.b));
  const greenRef = ref.g / Math.max(0.01, (ref.r + ref.b) / 2);
  const greenNow = s.g / Math.max(0.01, (s.r + s.b) / 2);
  return round({
    brightness: clamp((ref.luma - s.luma) * 0.8, -0.4, 0.4),
    contrast: clamp(Math.max(0.15, ref.high - ref.low) / Math.max(0.15, s.high - s.low), 0.6, 1.6),
    saturation: clamp(ref.sat / Math.max(0.03, s.sat), 0, 2),
    temperature: clamp((k - 1) / (0.25 * (1 + k)), -1, 1),
    tint: clamp((1 - greenRef / greenNow) / 0.18, -1, 1),
    shadows: clamp((ref.low - s.low) * 4, -0.6, 0.6),
    highlights: clamp((ref.high - s.high) * 3, -0.6, 0.6),
  });
}

function pixels(source: CanvasImageSource, w: number, h: number): Uint8ClampedArray {
  const scale = Math.min(1, 384 / Math.max(w, h, 1));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
}

/** The pixels of a still image or of a video frame at `at` seconds. */
export async function framePixels(url: string, kind: 'video' | 'image', at = 0): Promise<Uint8ClampedArray> {
  const src = await safeObjectUrl(url);
  if (kind === 'image') {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = src;
    await img.decode();
    return pixels(img, img.naturalWidth, img.naturalHeight);
  }
  const video = document.createElement('video');
  video.crossOrigin = 'anonymous';
  video.muted = true;
  video.preload = 'auto';
  video.src = src;
  await new Promise<void>((resolve, reject) => {
    video.onloadeddata = () => resolve();
    video.onerror = () => reject(new Error('Could not read that clip.'));
  });
  video.currentTime = Math.max(0, Math.min(at, (video.duration || 1) - 0.05));
  await new Promise<void>((resolve) => {
    video.onseeked = () => resolve();
    setTimeout(resolve, 3000);
  });
  return pixels(video, video.videoWidth, video.videoHeight);
}

export async function autoEnhance(frame: Uint8ClampedArray): Promise<Required<Adjust>> {
  return enhanceFrom(stats(frame));
}

export async function matchImage(frame: Uint8ClampedArray, file: File): Promise<Required<Adjust>> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return matchFrom(stats(frame), stats(pixels(img, img.naturalWidth, img.naturalHeight)));
  } finally {
    URL.revokeObjectURL(url);
  }
}
