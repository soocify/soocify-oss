/**
 * Preview guides: where each platform's buttons and captions cover a vertical
 * video, and composition grids. Drawn over the preview only, never exported.
 *
 * Safe zones are approximations of each app's interface at 9:16; the apps move
 * their buttons now and then, so they are a guide, not a guarantee.
 */

export type SafeZone = 'off' | 'tiktok' | 'reels' | 'shorts' | 'generic';

export interface Guides {
  safe: SafeZone;
  thirds: boolean;
  golden: boolean;
  grid: boolean;
  diagonals: boolean;
  centre: boolean;
}

export const NO_GUIDES: Guides = { safe: 'off', thirds: false, golden: false, grid: false, diagonals: false, centre: false };

/** Covered margins as fractions of the frame. */
const ZONES: Record<Exclude<SafeZone, 'off' | 'generic'>, { label: string; top: number; bottom: number; left: number; right: number }> = {
  tiktok: { label: 'TikTok', top: 0.09, bottom: 0.25, left: 0.05, right: 0.14 },
  reels: { label: 'Instagram Reels', top: 0.12, bottom: 0.22, left: 0.05, right: 0.12 },
  shorts: { label: 'YouTube Shorts', top: 0.1, bottom: 0.23, left: 0.05, right: 0.14 },
};

export const SAFE_ZONE_OPTIONS: { id: SafeZone; label: string; verticalOnly?: boolean }[] = [
  { id: 'off', label: 'None' },
  { id: 'tiktok', label: 'TikTok', verticalOnly: true },
  { id: 'reels', label: 'Instagram Reels', verticalOnly: true },
  { id: 'shorts', label: 'YouTube Shorts', verticalOnly: true },
  { id: 'generic', label: 'Title / action safe' },
];

const STORE_KEY = 'soocify.videoGuides.v1';

export function loadGuides(): Guides {
  try {
    return { ...NO_GUIDES, ...JSON.parse(localStorage.getItem(STORE_KEY) || '{}') };
  } catch {
    return NO_GUIDES;
  }
}

export function storeGuides(g: Guides) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(g));
  } catch {
    /* fine */
  }
}

export const anyGuide = (g: Guides) => g.safe !== 'off' || g.thirds || g.golden || g.grid || g.diagonals || g.centre;

/** Draw the guides in project coordinates; `q` is the preview's scale (for line widths). */
export function drawGuides(ctx: CanvasRenderingContext2D, W: number, H: number, q: number, g: Guides) {
  if (!anyGuide(g)) return;
  const line = (x1: number, y1: number, x2: number, y2: number) => {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  };
  ctx.save();
  ctx.lineWidth = 1.5 / q;

  if (g.grid) {
    ctx.strokeStyle = 'rgba(255,255,255,0.38)';
    const cell = Math.min(W, H) / 6;
    for (let x = cell; x < W - 1; x += cell) line(x, 0, x, H);
    for (let y = cell; y < H - 1; y += cell) line(0, y, W, y);
  }
  if (g.thirds) {
    ctx.strokeStyle = 'rgba(255,255,255,0.7)';
    for (const f of [1 / 3, 2 / 3]) {
      line(W * f, 0, W * f, H);
      line(0, H * f, W, H * f);
    }
  }
  if (g.golden) {
    ctx.strokeStyle = 'rgba(250,204,21,0.85)';
    for (const f of [0.382, 0.618]) {
      line(W * f, 0, W * f, H);
      line(0, H * f, W, H * f);
    }
  }
  if (g.diagonals) {
    ctx.strokeStyle = 'rgba(96,165,250,0.75)';
    line(0, 0, W, H);
    line(W, 0, 0, H);
  }
  if (g.centre) {
    ctx.strokeStyle = 'rgba(34,211,238,0.85)';
    const arm = Math.min(W, H) * 0.04;
    line(W / 2 - arm, H / 2, W / 2 + arm, H / 2);
    line(W / 2, H / 2 - arm, W / 2, H / 2 + arm);
  }

  if (g.safe === 'generic') {
    ctx.setLineDash([10 / q, 8 / q]);
    ctx.strokeStyle = 'rgba(255,255,255,0.6)';
    ctx.strokeRect(W * 0.05, H * 0.05, W * 0.9, H * 0.9); // action safe
    ctx.strokeStyle = 'rgba(250,204,21,0.8)';
    ctx.strokeRect(W * 0.1, H * 0.1, W * 0.8, H * 0.8); // title safe
    ctx.setLineDash([]);
    label(ctx, 'Title safe', W * 0.1 + 8 / q, H * 0.1 + 8 / q, q);
  } else if (g.safe !== 'off') {
    const z = ZONES[g.safe];
    const top = H * z.top;
    const bottom = H * z.bottom;
    const left = W * z.left;
    const right = W * z.right;
    ctx.fillStyle = 'rgba(239,68,68,0.22)';
    ctx.fillRect(0, 0, W, top);
    ctx.fillRect(0, H - bottom, W, bottom);
    ctx.fillRect(0, top, left, H - top - bottom);
    ctx.fillRect(W - right, top, right, H - top - bottom);
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.setLineDash([10 / q, 8 / q]);
    ctx.strokeRect(left, top, W - left - right, H - top - bottom);
    ctx.setLineDash([]);
    // Rough shapes of what sits there, so the zone reads at a glance.
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    const r = right * 0.28;
    for (let i = 0; i < 4; i++) {
      ctx.beginPath();
      ctx.arc(W - right / 2, H - bottom - r * 1.6 - i * r * 3.2, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillRect(left + 4 / q, H - bottom + bottom * 0.2, W * 0.5, bottom * 0.1);
    ctx.fillRect(left + 4 / q, H - bottom + bottom * 0.38, W * 0.62, bottom * 0.08);
    label(ctx, `${z.label} · keep text inside the box`, left + 8 / q, top + 8 / q, q);
  }
  ctx.restore();
}

function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, q: number) {
  ctx.save();
  // Sized to the frame, so it reads the same however small the preview is drawn.
  const size = Math.max(13 / q, ctx.canvas.height / q / 48);
  ctx.font = `600 ${size}px Inter, system-ui, sans-serif`;
  ctx.textBaseline = 'top';
  const w = ctx.measureText(text).width;
  ctx.fillStyle = 'rgba(0,0,0,0.6)';
  ctx.fillRect(x - size * 0.3, y - size * 0.25, w + size * 0.6, size * 1.5);
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText(text, x, y);
  ctx.restore();
}
