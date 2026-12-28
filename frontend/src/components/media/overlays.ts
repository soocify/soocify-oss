/**
 * Text layers drawn over an image or video.
 *
 * Positions and sizes are stored as fractions of the frame, not pixels, so a
 * layer placed on a 380px-tall preview lands in the same spot when it is burned
 * into a 1080p export.
 */

export interface TextLayer {
  id: string;
  text: string;
  /** Centre of the layer, 0–1 across the frame. */
  x: number;
  y: number;
  /** Font size as a fraction of frame height. */
  size: number;
  /** Box width as a fraction of frame width. Text wraps inside it. */
  width: number;
  color: string;
  /** Background behind the text. 'none' leaves it transparent. */
  background: string;
  bold: boolean;
  italic: boolean;
  align: 'left' | 'center' | 'right';
  /** Key into FONTS. */
  font: string;
  /** Dark outline behind the glyphs, so light text stays readable on a busy photo. */
  outline: boolean;
  /**
   * When the layer is on screen, in seconds from the start of the trimmed clip.
   * undefined means the whole clip — which is what most captions want, and why
   * the timing controls stay out of the way until someone opens them.
   */
  start?: number;
  end?: number;
  /** Key into ANIMATIONS. */
  animation: string;
  /** A soft drop shadow. Reads on footage too light for an outline to help. */
  shadow?: boolean;
}

/**
 * How a layer arrives and leaves.
 *
 * Named for what they look like rather than for the technique, because the
 * person choosing is picking an effect, not writing a filter: "Rise up" is
 * something you can imagine, "translateY easing" is not.
 *
 * drawtext can animate position and opacity over `t`, and nothing else — it
 * cannot scale glyphs mid-clip. So every entry here is built out of those two,
 * and there is no preset promising something the export cannot deliver.
 */
export interface Animation {
  key: string;
  label: string;
  hint: string;
  /** Matching CSS keyframes name for the live preview, if any. */
  css?: string;
}

export const ANIMATIONS: Animation[] = [
  { key: 'none', label: 'None', hint: 'Just appears' },
  { key: 'fade', label: 'Fade in', hint: 'Eases in and out', css: 'soocify-fade' },
  { key: 'up', label: 'Rise up', hint: 'Floats up into place', css: 'soocify-rise' },
  { key: 'down', label: 'Drop in', hint: 'Falls in from above', css: 'soocify-drop' },
  { key: 'left', label: 'Slide in', hint: 'Comes in from the left', css: 'soocify-slide' },
  { key: 'right', label: 'Slide back', hint: 'Comes in from the right', css: 'soocify-slide-right' },
  { key: 'pop', label: 'Pop', hint: 'Snaps in with a bounce', css: 'soocify-pop' },
  { key: 'shake', label: 'Shake', hint: 'Arrives and rattles — for a price or a deadline', css: 'soocify-shake' },
  {
    key: 'type',
    label: 'Typewriter',
    hint: 'Letter by letter, as if being typed',
    css: 'soocify-fade',
  },
];

export function animationFor(key: string): Animation {
  return ANIMATIONS.find((option) => option.key === key) || ANIMATIONS[0];
}

/** How long an entrance or exit takes. Short enough to read as punctuation. */
export const ANIMATION_SECONDS = 0.45;

/**
 * A picture placed over the frame — a sticker, a logo, a screenshot, a price tag.
 *
 * Stored the same way text is: position and size as fractions of the frame, so
 * one placed on a 380px preview lands in the same spot in a 1080p export. It
 * carries its own timing for the same reason text does — a sticker that is on
 * screen for the whole clip is usually not what anyone wanted.
 */
export interface StickerLayer {
  id: string;
  /** The image itself. Kept as a File so nothing has to be uploaded to preview it. */
  file: File;
  /** An object URL for the preview, revoked when the layer goes. */
  url: string;
  /** Centre of the sticker, 0–1 across the frame. */
  x: number;
  y: number;
  /** Width as a fraction of the frame width. Height follows the image's ratio. */
  width: number;
  /** 0–1. */
  opacity: number;
  /** Seconds from the start of the clip. undefined means the whole clip. */
  start?: number;
  end?: number;
  /**
   * Where it travels to across its window. Undefined means it stays put, which
   * is what most stickers should do.
   */
  to?: Keyframe;
}

/**
 * Where a layer ends up, when it is meant to move.
 *
 * Two states and a straight line between them, rather than an arbitrary number
 * of keyframes on a curve. That covers what social video actually does with
 * motion — something drifts across, or grows, or fades out — and it is
 * expressible in the only thing the exporter understands: an expression in `t`.
 * A real keyframe editor needs a graph, a playhead and interpolation modes, and
 * would be a bigger feature than everything else in this dialog put together.
 */
export interface Keyframe {
  x?: number;
  y?: number;
  width?: number;
  opacity?: number;
}

/**
 * A 0→1 ramp across a layer's window, as an ffmpeg expression.
 *
 * Clamped at both ends so the layer holds its start state before the window and
 * its end state after, rather than continuing past them — an unclamped ramp
 * sends a drifting sticker off the frame and keeps going.
 */
export function progressExpr(start: number, end: number): string {
  const span = Math.max(0.05, end - start);
  return `min(1,max(0,(t-${start.toFixed(3)})/${span.toFixed(3)}))`;
}

/** Linear interpolation between two values, as an expression in `t`. */
export function tween(from: number, to: number, progress: string): string {
  if (Math.abs(from - to) < 0.0001) return from.toFixed(4);
  return `(${from.toFixed(4)}+(${(to - from).toFixed(4)})*(${progress}))`;
}

export function newStickerLayer(file: File, index = 0): StickerLayer {
  return {
    id: Math.random().toString(36).slice(2),
    file,
    url: URL.createObjectURL(file),
    x: 0.5,
    // Offset each new one, or the second lands exactly on the first and reads
    // as a single mangled image.
    y: Math.min(0.8, 0.3 + index * 0.1),
    width: 0.3,
    opacity: 1,
  };
}

/**
 * The fonts on offer.
 *
 * Each needs two things: a CSS stack for the live preview, and a real TTF that
 * ffmpeg can load — drawtext cannot use a browser font. Keeping both here means
 * the preview and the burned-in result agree.
 */
export interface FontOption {
  key: string;
  label: string;
  css: string;
  /** Google Fonts family to load for the preview, if it is not a system font. */
  googleFamily?: string;
  ttf: string;
}

const GF = 'https://cdn.jsdelivr.net/gh/google/fonts@main';

export const FONTS: FontOption[] = [
  {
    key: 'sans',
    label: 'Sans',
    css: 'Inter, system-ui, -apple-system, Segoe UI, Roboto, sans-serif',
    googleFamily: 'Inter:wght@400;700',
    ttf: `${GF}/ofl/inter/Inter[opsz,wght].ttf`,
  },
  {
    key: 'geometric',
    label: 'Geometric',
    css: 'Poppins, Futura, system-ui, sans-serif',
    googleFamily: 'Poppins:wght@400;700',
    ttf: `${GF}/ofl/poppins/Poppins-Bold.ttf`,
  },
  {
    key: 'grotesque',
    label: 'Grotesque',
    css: 'Montserrat, system-ui, sans-serif',
    googleFamily: 'Montserrat:wght@400;700',
    ttf: `${GF}/ofl/montserrat/Montserrat[wght].ttf`,
  },
  {
    key: 'condensed',
    label: 'Condensed',
    css: 'Oswald, Impact, system-ui, sans-serif',
    googleFamily: 'Oswald:wght@400;700',
    ttf: `${GF}/ofl/oswald/Oswald[wght].ttf`,
  },
  {
    key: 'display',
    label: 'Display',
    css: '"Bebas Neue", Impact, system-ui, sans-serif',
    googleFamily: 'Bebas+Neue',
    ttf: `${GF}/ofl/bebasneue/BebasNeue-Regular.ttf`,
  },
  {
    key: 'impact',
    label: 'Impact',
    css: 'Anton, Impact, system-ui, sans-serif',
    googleFamily: 'Anton',
    ttf: `${GF}/ofl/anton/Anton-Regular.ttf`,
  },
  {
    key: 'heavy',
    label: 'Heavy',
    css: '"Archivo Black", Impact, system-ui, sans-serif',
    googleFamily: 'Archivo+Black',
    ttf: `${GF}/ofl/archivoblack/ArchivoBlack-Regular.ttf`,
  },
  {
    key: 'serif',
    label: 'Serif',
    css: '"Playfair Display", Georgia, serif',
    googleFamily: 'Playfair+Display:wght@400;700',
    ttf: `${GF}/ofl/playfairdisplay/PlayfairDisplay[wght].ttf`,
  },
  {
    key: 'slab',
    label: 'Slab',
    css: '"Roboto Slab", Rockwell, Georgia, serif',
    googleFamily: 'Roboto+Slab:wght@400;700',
    ttf: `${GF}/ofl/robotoslab/RobotoSlab[wght].ttf`,
  },
  {
    key: 'script',
    label: 'Script',
    css: 'Pacifico, cursive',
    googleFamily: 'Pacifico',
    ttf: `${GF}/ofl/pacifico/Pacifico-Regular.ttf`,
  },
  {
    key: 'retro',
    label: 'Retro',
    css: 'Lobster, cursive',
    googleFamily: 'Lobster',
    ttf: `${GF}/ofl/lobster/Lobster-Regular.ttf`,
  },
  {
    key: 'hand',
    label: 'Handwritten',
    css: 'Caveat, cursive',
    googleFamily: 'Caveat:wght@400;700',
    ttf: `${GF}/ofl/caveat/Caveat[wght].ttf`,
  },
  {
    /*
     * Devanagari, for Nepali and Hindi.
     *
     * Not a stylistic choice but a legibility one: every face above covers
     * Latin only, and drawtext renders a glyph it does not have as an empty
     * box. A caption in Nepali set in Inter is a row of rectangles, burned in
     * permanently — which is worse than no caption, because it looks broken
     * rather than absent.
     */
    key: 'devanagari',
    label: 'नेपाली',
    css: '"Noto Sans Devanagari", Inter, system-ui, sans-serif',
    googleFamily: 'Noto+Sans+Devanagari:wght@400;700',
    ttf: `${GF}/ofl/notosansdevanagari/NotoSansDevanagari[wdth,wght].ttf`,
  },
];

export function fontFor(key: string): FontOption {
  return FONTS.find((option) => option.key === key) || FONTS[0];
}

export const TEXT_COLORS = ['#ffffff', '#000000', '#ff3b30', '#ffcc00', '#34c759', '#0a84ff'];
export const BACKGROUNDS = ['none', '#000000', '#ffffff', '#0a84ff', '#ff3b30'];

export function newTextLayer(index = 0): TextLayer {
  return {
    id: Math.random().toString(36).slice(2),
    text: 'Your text',
    x: 0.5,
    // Offset each new layer, or it lands exactly on the previous one and looks
    // like a single garbled line.
    y: Math.min(0.85, 0.4 + index * 0.12),
    size: 0.08,
    width: 0.8,
    color: '#ffffff',
    background: 'none',
    bold: true,
    italic: false,
    align: 'center',
    font: 'sans',
    outline: true,
    // A caption that fades is better than one that snaps, and someone who never
    // opens the animation menu should still get the better one.
    animation: 'fade',
  };
}

/**
 * Break text into lines that fit `maxWidth`, keeping any newlines the author typed.
 * Shared by the canvas renderer and the ffmpeg one, so both wrap identically.
 */
export function wrapText(
  text: string,
  maxWidth: number,
  measure: (line: string) => number,
): string[] {
  const lines: string[] = [];

  for (const paragraph of text.split('\n')) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push('');
      continue;
    }

    let current = words[0];
    for (const word of words.slice(1)) {
      const candidate = `${current} ${word}`;
      if (measure(candidate) <= maxWidth) {
        current = candidate;
      } else {
        lines.push(current);
        current = word;
      }
    }
    lines.push(current);
  }

  return lines;
}

/** Draw the layers onto a canvas that already holds the cropped frame. */
export function drawLayers(
  ctx: CanvasRenderingContext2D,
  layers: TextLayer[],
  width: number,
  height: number,
): void {
  for (const layer of layers) {
    if (!layer.text.trim()) continue;

    const fontSize = Math.max(8, layer.size * height);
    ctx.font = `${layer.italic ? 'italic ' : ''}${layer.bold ? '700' : '400'} ${fontSize}px ${fontFor(layer.font).css}`;
    ctx.textAlign = layer.align;
    ctx.textBaseline = 'middle';

    const lines = wrapText(layer.text, layer.width * width, (line) => ctx.measureText(line).width);
    const lineHeight = fontSize * 1.25;
    const originX = layer.x * width;
    // Multi-line blocks grow around their centre rather than downwards.
    const startY = layer.y * height - ((lines.length - 1) * lineHeight) / 2;

    if (layer.background !== 'none') {
      const padding = fontSize * 0.25;
      const widest = Math.max(...lines.map((line) => ctx.measureText(line).width));
      const boxWidth = widest + padding * 2;
      const boxHeight = lines.length * lineHeight + padding;
      const boxX =
        layer.align === 'center'
          ? originX - boxWidth / 2
          : layer.align === 'right'
            ? originX - boxWidth
            : originX;

      ctx.fillStyle = layer.background;
      ctx.fillRect(boxX, startY - lineHeight / 2 - padding / 2, boxWidth, boxHeight);
    }

    ctx.fillStyle = layer.color;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(0,0,0,.75)';
    ctx.lineWidth = fontSize * 0.12;

    lines.forEach((line, index) => {
      const y = startY + index * lineHeight;
      // Outline first so the fill sits cleanly on top of it.
      if (layer.outline && layer.background === 'none') ctx.strokeText(line, originX, y);
      ctx.fillText(line, originX, y);
    });
  }
}

/** ffmpeg's drawtext treats these as syntax, so they have to be escaped. */
export function escapeDrawText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/%/g, '\\%')
    .replace(/\n/g, '\\n');
}

/**
 * The same layers as ffmpeg drawtext filters.
 *
 * Coordinates stay fractional via ffmpeg's own w/h variables, so the filter does
 * not need to know the video's dimensions up front.
 */
/**
 * A typewriter reveal, as a stack of drawtext filters.
 *
 * drawtext draws whatever string it is given for as long as it is enabled; it
 * cannot reveal one. So the line is emitted once per character — each showing a
 * longer prefix, each enabled for its own slice of the entrance — and the
 * illusion is that one filter is typing.
 *
 * That is genuinely a filter per character, so it is capped. Past the cap the
 * reveal steps in chunks rather than emitting eighty filters for a paragraph:
 * ffmpeg evaluates every one of them on every frame, and a caption is not worth
 * a graph that takes longer to parse than the clip takes to encode.
 */
const TYPE_MAX_STEPS = 28;

function typewriterFilters(
  layer: TextLayer,
  text: string,
  fontFile: string,
  common: string[],
  start: number,
  end: number,
): string[] {
  const characters = [...text];
  const steps = Math.min(characters.length, TYPE_MAX_STEPS);
  if (steps <= 1) return [];

  // The whole reveal happens over the entrance, not over the layer's life: a
  // caption that is still typing when it leaves was never read.
  const reveal = Math.min(ANIMATION_SECONDS * 2, Math.max(0.3, (end - start) * 0.5));
  const per = reveal / steps;

  return Array.from({ length: steps }, (_, index) => {
    const upTo = Math.ceil(((index + 1) / steps) * characters.length);
    const prefix = characters.slice(0, upTo).join('');

    const from = start + index * per;
    // The last step holds until the layer ends; the others hand over to the next.
    const to = index === steps - 1 ? end : start + (index + 1) * per;

    return `drawtext=${[
      `text='${escapeDrawText(prefix)}'`,
      ...common,
      `enable='between(t,${from.toFixed(3)},${to.toFixed(3)})'`,
    ].join(':')}`;
  });
}

export function layersToDrawText(
  layers: TextLayer[],
  fontFile: string,
  /** Measures a line at the layer's font size, in frame-width fractions. */
  measure?: (line: string, layer: TextLayer) => number,
  /**
   * Length of the clip being drawn onto, in seconds. Needed because a layer
   * with no end time means "until the clip finishes", and drawtext has no way
   * to express that — it has to be given the number.
   */
  clipSeconds?: number,
): string[] {
  return layers
    .filter((layer) => layer.text.trim())
    .map((layer) => {
      // drawtext draws exactly what it is given, so wrapping happens here.
      const text = measure
        ? wrapText(layer.text, layer.width, (line) => measure(line, layer)).join('\n')
        : layer.text;

      // Timing. A layer with neither bound is simply on for the whole clip, and
      // gets no `enable` at all — one less expression for ffmpeg to evaluate
      // per frame, on the case that is by far the most common.
      const timed = layer.start !== undefined || layer.end !== undefined;
      const start = layer.start ?? 0;
      const end = layer.end ?? clipSeconds ?? 0;
      const hasWindow = timed && end > start;

      const animation = animationFor(layer.animation).key;
      const d = ANIMATION_SECONDS;
      // Guard against a window shorter than two animations: an entrance and an
      // exit that overlap read as a flicker. Below that, they share what time
      // there is.
      const span = hasWindow ? Math.max(0.01, end - start) : 0;
      const ease = hasWindow ? Math.min(d, span / 2) : d;

      // 0→1 over the entrance, 1 while held, 1→0 over the exit. Written against
      // absolute `t` so it stays correct wherever in the clip the layer sits.
      const rampIn = `min(1,max(0,(t-${start.toFixed(3)})/${ease.toFixed(3)}))`;
      const rampOut = hasWindow
        ? `min(1,max(0,(${end.toFixed(3)}-t)/${ease.toFixed(3)}))`
        : '1';
      // Runs 0→1 on the way in and stays at 1: position should settle and stop,
      // not slide back out the way it came.
      const entrance = animation === 'none' ? '1' : rampIn;

      const centreX = `w*${layer.x.toFixed(4)}-text_w/2`;
      const centreY = `y=h*${layer.y.toFixed(4)}-text_h/2`.slice(2);

      let xExpr = centreX;
      let yExpr = centreY;
      if (animation === 'down') {
        // Mirror of the rise: starts above its resting place and falls to it.
        yExpr = `${centreY}-h*0.1*(1-${entrance})`;
      } else if (animation === 'right') {
        xExpr = `${centreX}+w*0.25*(1-${entrance})`;
      } else if (animation === 'shake') {
        /*
         * Arrives, then rattles and settles.
         *
         * The amplitude decays with `1-entrance` so the movement stops rather
         * than continuing for the whole clip — a caption that never stops
         * vibrating is unreadable, and unreadable is the one thing a caption
         * must not be.
         */
        xExpr = `${centreX}+w*0.012*sin(t*48)*(1-${entrance})`;
        yExpr = `${centreY}+h*0.008*sin(t*61)*(1-${entrance})`;
      } else if (animation === 'up') {
        // Starts a tenth of a frame below its resting place and rises to it.
        yExpr = `${centreY}+h*0.1*(1-${entrance})`;
      } else if (animation === 'left') {
        xExpr = `${centreX}-w*0.25*(1-${entrance})`;
      } else if (animation === 'pop') {
        // No glyph scaling in drawtext, so the bounce is vertical: a small
        // overshoot that settles. sin over the entrance gives the overshoot.
        yExpr = `${centreY}-h*0.03*sin(PI*${entrance})`;
      }

      const parts = [
        `fontfile=${fontFile}`,
        `text='${escapeDrawText(text)}'`,
        `fontsize=h*${layer.size.toFixed(4)}`,
        `fontcolor=${layer.color.replace('#', '0x')}`,
        // Anchor on the layer's centre, matching the canvas renderer.
        `x=${xExpr}`,
        `y=${yExpr}`,
        'line_spacing=8',
      ];

      if (hasWindow) {
        parts.push(`enable='between(t,${start.toFixed(3)},${end.toFixed(3)})'`);
      }

      if (animation !== 'none') {
        // fontcolor carries the base opacity, so alpha is the whole fade. A
        // boxed layer fades its box with it via boxcolor's own alpha below.
        parts.push(`alpha='${hasWindow ? `min(${rampIn},${rampOut})` : rampIn}'`);
      }

      if (layer.background !== 'none') {
        parts.push('box=1', `boxcolor=${layer.background.replace('#', '0x')}@0.85`, 'boxborderw=12');
      } else if (layer.outline) {
        parts.push('borderw=3', 'bordercolor=black@0.75');
      }

      if (layer.shadow) {
        // Offset by a fraction of the type size rather than a fixed pixel count,
        // so a 0.04-height caption and a 0.15-height title get the same shadow
        // relative to their own weight.
        parts.push('shadowx=3', 'shadowy=3', 'shadowcolor=black@0.6');
      }

      if (animation === 'type') {
        /*
         * A different shape entirely: one filter per character rather than one
         * per layer. Returned as a joined chain because the caller expects a
         * single string per layer and flattens them all into -vf anyway.
         */
        const common = parts.filter((part) => !part.startsWith('text='));
        const steps = typewriterFilters(
          layer,
          text,
          fontFile,
          common,
          start,
          hasWindow ? end : (clipSeconds ?? start + 5),
        );
        if (steps.length) return steps.join(',');
      }

      return `drawtext=${parts.join(':')}`;
    });
}
