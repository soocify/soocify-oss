import { GIFEncoder, applyPalette, quantize } from 'gifenc';
import { loadImage, safeObjectUrl } from './shared';

/** How a layer enters during its page's time, for GIF export. */
export type LayerAnimation = 'none' | 'fade' | 'slide-up' | 'slide-left' | 'pop' | 'blink';

interface LayerBase {
  id: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  opacity: number;
  visible: boolean;
  locked: boolean;
  animation: LayerAnimation;
}

export interface ImageLayer extends LayerBase {
  type: 'image';
  /** The stored URL (what background removal and saving use). */
  url: string;
  fit: 'cover' | 'contain';
  radius: number;
  flipX: boolean;
}

export interface TextLayer extends LayerBase {
  type: 'text';
  text: string;
  fontFamily: string;
  fontSize: number;
  fontWeight: 400 | 600 | 700 | 900;
  italic: boolean;
  color: string;
  align: 'left' | 'center' | 'right';
  vAlign: 'top' | 'middle' | 'bottom';
  lineHeight: number;
  letterSpacing: number;
  uppercase: boolean;
  strokeColor: string;
  strokeWidth: number;
  background: string | null;
  padding: number;
  shadow: boolean;
}

export interface ShapeLayer extends LayerBase {
  type: 'shape';
  shape: 'rect' | 'ellipse' | 'line';
  fill: string;
  stroke: string;
  strokeWidth: number;
  radius: number;
}

export type Layer = ImageLayer | TextLayer | ShapeLayer;

export interface Page {
  id: string;
  background: string;
  layers: Layer[];
  /** How long this page shows in a GIF, in milliseconds. */
  duration: number;
}

export interface EditorDoc {
  width: number;
  height: number;
  pages: Page[];
}

export const SIZE_PRESETS: { label: string; width: number; height: number }[] = [
  { label: 'Square post · 1080×1080', width: 1080, height: 1080 },
  { label: 'Portrait post · 1080×1350', width: 1080, height: 1350 },
  { label: 'Story / Reel · 1080×1920', width: 1080, height: 1920 },
  { label: 'Landscape · 1200×675', width: 1200, height: 675 },
  { label: 'YouTube thumbnail · 1280×720', width: 1280, height: 720 },
  { label: 'Pinterest pin · 1000×1500', width: 1000, height: 1500 },
  { label: 'LinkedIn banner · 1584×396', width: 1584, height: 396 },
];

export const uid = () => Math.random().toString(36).slice(2, 10);

const base = (name: string, x: number, y: number, w: number, h: number): LayerBase => ({
  id: uid(),
  name,
  x,
  y,
  w,
  h,
  rotation: 0,
  opacity: 1,
  visible: true,
  locked: false,
  animation: 'none',
});

export function newTextLayer(doc: Pick<EditorDoc, 'width' | 'height'>, patch: Partial<TextLayer> = {}): TextLayer {
  const w = Math.round(doc.width * 0.8);
  const h = Math.round(doc.height * 0.15);
  return {
    ...base('Text', Math.round((doc.width - w) / 2), Math.round((doc.height - h) / 2), w, h),
    type: 'text',
    text: 'Your text here',
    fontFamily: 'Inter',
    fontSize: Math.round(doc.width / 14),
    fontWeight: 700,
    italic: false,
    color: '#ffffff',
    align: 'center',
    vAlign: 'middle',
    lineHeight: 1.15,
    letterSpacing: 0,
    uppercase: false,
    strokeColor: '#000000',
    strokeWidth: 0,
    background: null,
    padding: 0,
    shadow: true,
    ...patch,
  };
}

export function newShapeLayer(doc: Pick<EditorDoc, 'width' | 'height'>, shape: ShapeLayer['shape'], patch: Partial<ShapeLayer> = {}): ShapeLayer {
  const size = Math.round(Math.min(doc.width, doc.height) * 0.35);
  return {
    ...base(shape === 'ellipse' ? 'Circle' : shape === 'line' ? 'Line' : 'Rectangle', Math.round((doc.width - size) / 2), Math.round((doc.height - size) / 2), size, shape === 'line' ? 8 : size),
    type: 'shape',
    shape,
    fill: shape === 'line' ? '#ffffff' : '#F97316',
    stroke: '#000000',
    strokeWidth: 0,
    radius: shape === 'rect' ? 24 : 0,
    ...patch,
  };
}

export function newImageLayer(
  doc: Pick<EditorDoc, 'width' | 'height'>,
  url: string,
  natural: { width: number; height: number },
  patch: Partial<ImageLayer> = {},
): ImageLayer {
  // Fit inside 90% of the page, keeping the picture's own shape.
  const scale = Math.min((doc.width * 0.9) / natural.width, (doc.height * 0.9) / natural.height, 1.5);
  const w = Math.round(natural.width * scale);
  const h = Math.round(natural.height * scale);
  return {
    ...base('Image', Math.round((doc.width - w) / 2), Math.round((doc.height - h) / 2), w, h),
    type: 'image',
    url,
    fit: 'cover',
    radius: 0,
    flipX: false,
    ...patch,
  };
}

export function newPage(background = '#111827'): Page {
  return { id: uid(), background, layers: [], duration: 1500 };
}

export function newDoc(width = 1080, height = 1080): EditorDoc {
  return { width, height, pages: [newPage()] };
}

/** Images decoded once, keyed by stored URL. */
export class ImageCache {
  private images = new Map<string, HTMLImageElement>();
  private pending = new Map<string, Promise<HTMLImageElement>>();

  get(url: string): HTMLImageElement | undefined {
    return this.images.get(url);
  }

  load(url: string): Promise<HTMLImageElement> {
    const hit = this.images.get(url);
    if (hit) return Promise.resolve(hit);
    let p = this.pending.get(url);
    if (!p) {
      p = safeObjectUrl(url)
        .then(loadImage)
        .then((img) => {
          this.images.set(url, img);
          return img;
        });
      this.pending.set(url, p);
    }
    return p;
  }

  async loadAll(doc: EditorDoc) {
    const urls = new Set<string>();
    doc.pages.forEach((p) => p.layers.forEach((l) => l.type === 'image' && urls.add(l.url)));
    await Promise.all(Array.from(urls).map((u) => this.load(u).catch(() => undefined)));
  }
}

/** Where and how a layer sits at time t (0..1) of its page, for animated export. */
function animated(layer: Layer, t: number | null) {
  if (t === null || layer.animation === 'none') return { dx: 0, dy: 0, scale: 1, alpha: 1 };
  const ease = (v: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, v)), 3);
  const p = ease(t / 0.45); // enter over the first 45% of the page, then hold
  switch (layer.animation) {
    case 'fade':
      return { dx: 0, dy: 0, scale: 1, alpha: p };
    case 'slide-up':
      return { dx: 0, dy: (1 - p) * layer.h * 0.6, scale: 1, alpha: p };
    case 'slide-left':
      return { dx: (1 - p) * layer.w * 0.6, dy: 0, scale: 1, alpha: p };
    case 'pop': {
      const overshoot = p < 1 ? 0.6 + 0.5 * p : 1;
      return { dx: 0, dy: 0, scale: Math.min(1.1, overshoot), alpha: Math.min(1, p * 2) };
    }
    case 'blink':
      return { dx: 0, dy: 0, scale: 1, alpha: Math.floor(t * 6) % 2 === 0 ? 1 : 0 };
    default:
      return { dx: 0, dy: 0, scale: 1, alpha: 1 };
  }
}

function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/** Break text into lines that fit the box width. Respects explicit line breaks. */
export function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (!words.length) {
      lines.push('');
      continue;
    }
    let line = words[0];
    for (const word of words.slice(1)) {
      const test = `${line} ${word}`;
      if (ctx.measureText(test).width <= maxWidth) line = test;
      else {
        lines.push(line);
        line = word;
      }
    }
    lines.push(line);
  }
  return lines;
}

function drawText(ctx: CanvasRenderingContext2D, layer: TextLayer) {
  const text = layer.uppercase ? layer.text.toUpperCase() : layer.text;
  const pad = layer.padding;
  ctx.font = `${layer.italic ? 'italic ' : ''}${layer.fontWeight} ${layer.fontSize}px "${layer.fontFamily}", Inter, Arial, sans-serif`;
  (ctx as any).letterSpacing = `${layer.letterSpacing}px`;
  const lines = wrapText(ctx, text, Math.max(10, layer.w - pad * 2));
  const lineH = layer.fontSize * layer.lineHeight;
  const blockH = lines.length * lineH;

  if (layer.background) {
    ctx.fillStyle = layer.background;
    roundedRect(ctx, 0, 0, layer.w, layer.h, Math.min(24, layer.fontSize * 0.3));
    ctx.fill();
  }

  let y =
    layer.vAlign === 'top' ? pad : layer.vAlign === 'bottom' ? layer.h - pad - blockH : (layer.h - blockH) / 2;
  ctx.textBaseline = 'top';
  ctx.textAlign = layer.align;
  const x = layer.align === 'left' ? pad : layer.align === 'right' ? layer.w - pad : layer.w / 2;

  for (const line of lines) {
    const ty = y + (lineH - layer.fontSize) / 2;
    if (layer.shadow) {
      ctx.shadowColor = 'rgba(0,0,0,0.45)';
      ctx.shadowBlur = layer.fontSize * 0.12;
      ctx.shadowOffsetY = layer.fontSize * 0.04;
    }
    if (layer.strokeWidth > 0) {
      ctx.lineJoin = 'round';
      ctx.miterLimit = 2;
      ctx.strokeStyle = layer.strokeColor;
      ctx.lineWidth = layer.strokeWidth * 2;
      ctx.strokeText(line, x, ty);
      ctx.shadowColor = 'transparent';
    }
    ctx.fillStyle = layer.color;
    ctx.fillText(line, x, ty);
    ctx.shadowColor = 'transparent';
    y += lineH;
  }
  (ctx as any).letterSpacing = '0px';
}

function drawImage(ctx: CanvasRenderingContext2D, layer: ImageLayer, img: HTMLImageElement | undefined) {
  ctx.save();
  if (layer.radius > 0) {
    roundedRect(ctx, 0, 0, layer.w, layer.h, layer.radius);
    ctx.clip();
  }
  if (!img) {
    ctx.fillStyle = 'rgba(127,127,127,0.25)';
    ctx.fillRect(0, 0, layer.w, layer.h);
    ctx.restore();
    return;
  }
  if (layer.flipX) {
    ctx.translate(layer.w, 0);
    ctx.scale(-1, 1);
  }
  const ir = img.naturalWidth / img.naturalHeight;
  const br = layer.w / layer.h;
  if (layer.fit === 'cover') {
    let sw = img.naturalWidth;
    let sh = img.naturalHeight;
    if (ir > br) sw = sh * br;
    else sh = sw / br;
    ctx.drawImage(img, (img.naturalWidth - sw) / 2, (img.naturalHeight - sh) / 2, sw, sh, 0, 0, layer.w, layer.h);
  } else {
    let dw = layer.w;
    let dh = layer.h;
    if (ir > br) dh = dw / ir;
    else dw = dh * ir;
    ctx.drawImage(img, (layer.w - dw) / 2, (layer.h - dh) / 2, dw, dh);
  }
  ctx.restore();
}

function drawShape(ctx: CanvasRenderingContext2D, layer: ShapeLayer) {
  ctx.fillStyle = layer.fill;
  ctx.strokeStyle = layer.stroke;
  ctx.lineWidth = layer.strokeWidth;
  if (layer.shape === 'ellipse') {
    ctx.beginPath();
    ctx.ellipse(layer.w / 2, layer.h / 2, layer.w / 2, layer.h / 2, 0, 0, Math.PI * 2);
  } else {
    roundedRect(ctx, 0, 0, layer.w, layer.h, layer.shape === 'line' ? layer.h / 2 : layer.radius);
  }
  ctx.fill();
  if (layer.strokeWidth > 0) ctx.stroke();
}

/**
 * Draw one page. `t` is the time through the page (0..1) when exporting animation,
 * or null for the still (final) look.
 */
export function renderPage(
  ctx: CanvasRenderingContext2D,
  doc: EditorDoc,
  page: Page,
  images: ImageCache,
  t: number | null = null,
  options: { hideIds?: Set<string> } = {},
) {
  ctx.save();
  ctx.clearRect(0, 0, doc.width, doc.height);
  if (page.background && page.background !== 'transparent') {
    ctx.fillStyle = page.background;
    ctx.fillRect(0, 0, doc.width, doc.height);
  }
  for (const layer of page.layers) {
    if (!layer.visible || options.hideIds?.has(layer.id)) continue;
    const a = animated(layer, t);
    if (a.alpha <= 0) continue;
    ctx.save();
    ctx.globalAlpha = layer.opacity * a.alpha;
    const cx = layer.x + layer.w / 2 + a.dx;
    const cy = layer.y + layer.h / 2 + a.dy;
    ctx.translate(cx, cy);
    ctx.rotate((layer.rotation * Math.PI) / 180);
    ctx.scale(a.scale, a.scale);
    ctx.translate(-layer.w / 2, -layer.h / 2);
    if (layer.type === 'image') drawImage(ctx, layer, images.get(layer.url));
    else if (layer.type === 'text') drawText(ctx, layer);
    else drawShape(ctx, layer);
    ctx.restore();
  }
  ctx.restore();
}

export async function pageToBlob(doc: EditorDoc, page: Page, images: ImageCache, type = 'image/png'): Promise<Blob> {
  await images.loadAll({ ...doc, pages: [page] });
  const canvas = document.createElement('canvas');
  canvas.width = doc.width;
  canvas.height = doc.height;
  const ctx = canvas.getContext('2d')!;
  renderPage(ctx, doc, page, images);
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Export failed.'))), type, 0.95),
  );
}

export interface GifOptions {
  /** Longest side of the GIF. GIFs get large fast; 720 keeps most under 10 MB. */
  maxSide: number;
  fps: number;
  loop: boolean;
}

/**
 * Every page becomes part of the GIF. A page with animated layers is rendered as
 * frames across its duration; a still page is one frame held for its duration.
 */
export async function exportGif(
  doc: EditorDoc,
  images: ImageCache,
  opts: GifOptions,
  onProgress?: (p: number) => void,
): Promise<Blob> {
  await images.loadAll(doc);
  const scale = Math.min(1, opts.maxSide / Math.max(doc.width, doc.height));
  const w = Math.max(2, Math.round(doc.width * scale));
  const h = Math.max(2, Math.round(doc.height * scale));
  const full = document.createElement('canvas');
  full.width = doc.width;
  full.height = doc.height;
  const fctx = full.getContext('2d')!;
  const small = document.createElement('canvas');
  small.width = w;
  small.height = h;
  const sctx = small.getContext('2d', { willReadFrequently: true })!;

  const gif = GIFEncoder();
  const frameMs = Math.round(1000 / opts.fps);
  const plan: { page: Page; t: number | null; delay: number }[] = [];
  for (const page of doc.pages) {
    const animatedPage = page.layers.some((l) => l.visible && l.animation !== 'none');
    if (!animatedPage) {
      plan.push({ page, t: null, delay: page.duration });
    } else {
      const count = Math.max(2, Math.round(page.duration / frameMs));
      for (let i = 0; i < count; i++) plan.push({ page, t: i / (count - 1), delay: frameMs });
    }
  }
  if (plan.length > 300) throw new Error('That GIF would have more than 300 frames. Shorten the pages or lower the frame rate.');

  for (const [i, frame] of plan.entries()) {
    renderPage(fctx, doc, frame.page, images, frame.t);
    sctx.clearRect(0, 0, w, h);
    sctx.drawImage(full, 0, 0, w, h);
    const { data } = sctx.getImageData(0, 0, w, h);
    const palette = quantize(data, 256);
    const index = applyPalette(data, palette);
    gif.writeFrame(index, w, h, { palette, delay: frame.delay, repeat: opts.loop ? 0 : -1 });
    onProgress?.((i + 1) / plan.length);
    // Let the page paint progress between frames.
    if (i % 4 === 3) await new Promise((r) => setTimeout(r, 0));
  }
  gif.finish();
  return new Blob([gif.bytes() as BlobPart], { type: 'image/gif' });
}
