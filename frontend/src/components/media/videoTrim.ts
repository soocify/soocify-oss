import { FFmpeg } from '@/vendor/ffmpeg';
import { fetchFile, toBlobURL } from '@ffmpeg/util';
import {
  TextLayer,
  StickerLayer,
  layersToDrawText,
  fontFor,
  escapeDrawText,
  progressExpr,
  tween,
} from './overlays';
import { lookFor, adjustmentsToFfmpeg, MotionKey } from './looks';
import { BrandKit, LogoPosition, overlayPosition, brandLogo } from './brandKit';
import api from '@/services/api';

/**
 * Trim a video in the browser with ffmpeg.wasm.
 *
 * The single-threaded core is used deliberately: the multi-threaded one needs
 * SharedArrayBuffer, which requires COOP/COEP headers on every page. Slower, but
 * it works without changing how the whole app is served.
 */

const CORE_VERSION = '0.12.6';
const CORE_BASE = `https://unpkg.com/@ffmpeg/core@${CORE_VERSION}/dist/umd`;

let ffmpeg: FFmpeg | null = null;
let loading: Promise<FFmpeg> | null = null;

/** ~25MB of wasm, so it is fetched on first use rather than at page load. */
export async function getFFmpeg(onProgress?: (ratio: number) => void): Promise<FFmpeg> {
  if (ffmpeg) return ffmpeg;
  if (loading) return loading;

  loading = (async () => {
    const instance = new FFmpeg();
    if (onProgress) {
      instance.on('progress', ({ progress }) => onProgress(Math.min(1, Math.max(0, progress))));
    }
    await instance.load({
      coreURL: await toBlobURL(`${CORE_BASE}/ffmpeg-core.js`, 'text/javascript'),
      wasmURL: await toBlobURL(`${CORE_BASE}/ffmpeg-core.wasm`, 'application/wasm'),
    });
    ffmpeg = instance;
    return instance;
  })();

  return loading;
}

export interface AudioTrack {
  file: File;
  /** 0–1. Applied to the added track, not the original. */
  volume: number;
  /** replace drops the original audio; mix keeps both. */
  mode: 'replace' | 'mix';
  /** Original audio level when mixing. 0 mutes it. */
  originalVolume: number;
}

/**
 * drawtext needs a real font file inside the wasm filesystem — it cannot use a
 * browser font. DejaVu is pulled once per session and cached there.
 */
const FALLBACK_FONT = 'https://cdn.jsdelivr.net/npm/dejavu-fonts-ttf@2.37.3/ttf/DejaVuSans-Bold.ttf';
const loadedFonts = new Set<string>();

/** Put a layer's font into the wasm filesystem, once per session. */
async function ensureFont(instance: FFmpeg, fontKey: string): Promise<string> {
  const option = fontFor(fontKey);
  const target = `font-${option.key}.ttf`;
  if (loadedFonts.has(target)) return target;

  let bytes: ArrayBuffer | null = null;
  try {
    const response = await fetch(option.ttf);
    if (response.ok) bytes = await response.arrayBuffer();
  } catch {
    // Fall through to the bundled fallback below.
  }

  if (!bytes) {
    // A missing typeface should downgrade the styling, not fail the export.
    const fallback = await fetch(FALLBACK_FONT);
    if (!fallback.ok) throw new Error('Could not load a font for the text overlay.');
    bytes = await fallback.arrayBuffer();
  }

  await instance.writeFile(target, new Uint8Array(bytes));
  loadedFonts.add(target);
  return target;
}

export interface VideoOptions {
  /** Text burned into the frame. */
  layers?: TextLayer[];
  /** Centre-crop to this width/height ratio. undefined leaves the frame alone. */
  aspect?: number;
  /** Cap the long edge, e.g. 1080. Smaller files upload faster and are accepted more widely. */
  maxHeight?: number;
  /** Constant rate factor: lower is better quality and a bigger file. */
  quality?: 'high' | 'balanced' | 'small';
  /** A named grade from ./looks. 'none' or omitted leaves the colour alone. */
  look?: string;
  /** Manual brightness/contrast/saturation, as CSS percentages. */
  adjustments?: { brightness: number; contrast: number; saturation: number };
  /**
   * Allow the no-re-encode path when nothing but the trim was asked for. The
   * cut then snaps to the nearest keyframe, so it is offered rather than
   * assumed.
   */
  allowCopy?: boolean;
  /** The client's look, applied at render rather than baked in at upload. */
  brand?: BrandBurn | null;
  /** Playback rate. 1 leaves the clip alone. */
  speed?: number;
  /** Freeze the first frame for this many seconds before the clip runs. */
  holdFirstFrame?: number;
  /** Pictures placed over the frame. */
  stickers?: StickerLayer[];
  /** Knock out a background colour and put something else behind it. */
  chroma?: ChromaKey | null;
}

/**
 * Green screen.
 *
 * Worth being exact about what this is, because "background removal" in a
 * consumer editor usually means a segmentation model that finds a person in
 * arbitrary footage. This is not that. It keys out one colour, which works
 * beautifully against an actual screen and badly against a green cushion —
 * so the UI calls it green screen rather than promising the other thing.
 *
 * similarity is how far from the key colour still counts as background: too low
 * leaves a fringe, too high eats the subject. blend softens the resulting edge.
 */
export interface ChromaKey {
  /** The colour being removed, as hex. */
  color: string;
  /** 0.01–1. Around 0.15 suits a well-lit screen. */
  similarity: number;
  /** 0–1. A little softens the cut edge. */
  blend: number;
  /** What goes behind: an image, or a flat colour when none is given. */
  backgroundFile?: File | null;
  backgroundColor?: string;
}

/**
 * Stickers, as the inputs and graph fragments needed to draw them.
 *
 * Each one is a separate input to ffmpeg and a separate overlay in the chain,
 * so unlike text they cannot be part of a plain -vf: this returns the pieces and
 * lets the caller assemble them alongside whatever else needs a named label.
 *
 * Scaled by frame width rather than to a pixel size, so the same sticker sits
 * the same size on a 1080 export and a 720 one.
 */
/**
 * PNG bytes for anything the wasm build can actually decode.
 *
 * ffmpeg.wasm has no librsvg, so an SVG is undecodable to it — and both call
 * sites below wrote whatever they were given under a `.png` name, so ffmpeg was
 * handed XML and told it was a bitmap. It exits without producing an output
 * file, and the `readFile` that follows throws "ErrnoError: FS error", which
 * names the symptom three steps downstream of the cause.
 *
 * The browser can rasterise an SVG perfectly well, so it does that here first.
 * Anything already raster is passed through untouched.
 */
async function rasterBytes(source: Blob, fallbackSize = 512): Promise<Uint8Array> {
  const isSvg =
    source.type === 'image/svg+xml' ||
    (source instanceof File && /\.svg$/i.test(source.name));

  if (!isSvg) {
    return new Uint8Array(await source.arrayBuffer());
  }

  const url = URL.createObjectURL(source);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error('That logo could not be read as an image.'));
      element.src = url;
    });

    // An SVG without width/height attributes reports 0, which would produce an
    // empty canvas rather than an error.
    const width = image.naturalWidth || fallbackSize;
    const height = image.naturalHeight || fallbackSize;

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This browser could not prepare the logo.');
    context.drawImage(image, 0, 0, width, height);

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/png'),
    );
    if (!blob) throw new Error('The logo could not be converted for the video.');
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function stickerChain(
  instance: FFmpeg,
  stickers: StickerLayer[] | undefined,
  firstIndex: number,
  clipSeconds: number,
): Promise<{ inputs: string[]; build: (base: string, out: string) => string }> {
  const usable = (stickers || []).filter((sticker) => sticker.file);
  if (!usable.length) {
    return { inputs: [], build: () => '' };
  }

  const inputs: string[] = [];

  for (const [index, sticker] of usable.entries()) {
    const name = `sticker-${index}.png`;
    // Rasterised first: the name says png, so the bytes have to be png.
    await instance.writeFile(name, await rasterBytes(sticker.file as Blob));
    inputs.push(name);
  }

  const build = (base: string, out: string) => {
    const parts: string[] = [];
    let current = base;

    usable.forEach((sticker, index) => {
      const input = firstIndex + index;
      const next = index === usable.length - 1 ? out : `[sv${index}]`;

      /*
       * scale2ref, because a sticker's size is a fraction of the frame and a
       * plain scale filter cannot see the frame.
       *
       * Inside `scale`, `iw` is the sticker's own width — so "30% of the width"
       * would mean 30% of the sticker, which is not a size anybody asked for.
       * scale2ref takes the video as a reference and exposes it as `main_w`,
       * and hands back both streams: the scaled sticker and the untouched
       * reference, which then carries on as the base.
       */
      const from = sticker.start ?? 0;
      const to = sticker.end ?? clipSeconds;
      const moving = sticker.to || null;
      const progress = moving ? progressExpr(from, to) : '';

      /*
       * Size is fixed for the whole clip even when the layer moves.
       *
       * scale runs once per frame but `scale2ref` resolves its expression at
       * initialisation, so a width that changes with `t` simply would not — and
       * a sticker that silently refuses to grow is worse than one that cannot.
       * A growing sticker needs zoompan or a scaled overlay chain, which is a
       * larger change than this feature is worth.
       */
      const width = moving?.width ?? sticker.width;

      parts.push(
        `[${input}:v]format=rgba,colorchannelmixer=aa=${sticker.opacity.toFixed(2)}[raw${index}]`,
        // h=-1 keeps the image's own proportions; scaling both axes to fractions
        // of the frame would squash every sticker into the frame's shape.
        `[raw${index}]${current}scale2ref=w=main_w*${width.toFixed(4)}:h=-1` +
          `[st${index}][ref${index}]`,
      );

      const enable =
        sticker.start !== undefined || sticker.end !== undefined
          ? `:enable='between(t,${from.toFixed(3)},${to.toFixed(3)})'`
          : '';

      // Overlay's x and y are evaluated per frame, so motion lives here.
      const x = moving
        ? `W*${tween(sticker.x, moving.x ?? sticker.x, progress)}-w/2`
        : `W*${sticker.x.toFixed(4)}-w/2`;
      const y = moving
        ? `H*${tween(sticker.y, moving.y ?? sticker.y, progress)}-h/2`
        : `H*${sticker.y.toFixed(4)}-h/2`;

      parts.push(
        `[ref${index}][st${index}]overlay=x='${x}':y='${y}'${enable}${next}`,
      );

      current = next;
    });

    return parts.join(';');
  };

  return { inputs, build };
}


/**
 * Audio pitch-corrected to match a new video rate.
 *
 * atempo only accepts 0.5–2.0 per instance, so anything outside that has to be
 * chained. Within our three speeds one instance is always enough, but the
 * helper is written to chain anyway — the alternative is a filter that silently
 * fails the day someone adds a 4× option.
 */
function atempoChain(speed: number): string {
  const steps: number[] = [];
  let remaining = speed;

  while (remaining > 2.0001) {
    steps.push(2);
    remaining /= 2;
  }
  while (remaining < 0.4999) {
    steps.push(0.5);
    remaining /= 0.5;
  }
  steps.push(remaining);

  return steps.map((step) => `atempo=${step.toFixed(4)}`).join(',');
}

export interface BrandBurn {
  kit: BrandKit;
  /** Overrides the kit's stored corner for this one render. */
  logoPosition: LogoPosition;
  /** Hold the last frame and put the CTA on it. */
  outro: boolean;
}

/**
 * The logo, fetched and put into the wasm filesystem.
 *
 * Cached per URL: an agency renders the same client's clips one after another,
 * and re-fetching the same PNG each time is the kind of waste nobody notices
 * until the connection is bad.
 */
const loadedLogos = new Map<string, string>();

async function ensureLogo(instance: FFmpeg, url: string): Promise<string | null> {
  const cached = loadedLogos.get(url);
  if (cached) return cached;

  try {
    // Through the backend rather than straight at the URL: the logo lives on the
    // storage domain, which serves no CORS headers, so a direct fetch is refused
    // even though the browser will happily render it in an <img>.
    let bytes: ArrayBuffer;
    // The type travels with the bytes: this comes from a URL, so there is no
    // filename to infer "this is an SVG" from.
    let logoType = /\.svg(\?|$)/i.test(url) ? 'image/svg+xml' : '';
    try {
      const { data } = await api.fetchMediaBlob(url);
      logoType = (data as Blob).type || logoType;
      bytes = await (data as Blob).arrayBuffer();
    } catch {
      // A logo hosted somewhere else entirely — the proxy refuses those by
      // design, and some hosts do send the headers.
      const direct = await fetch(url);
      if (!direct.ok) return null;
      logoType = direct.headers.get('content-type') || logoType;
      bytes = await direct.arrayBuffer();
    }

    const target = `logo-${loadedLogos.size}.png`;
    await instance.writeFile(target, await rasterBytes(new Blob([bytes], { type: logoType })));
    loadedLogos.set(url, target);
    return target;
  } catch {
    // A missing logo should cost the bug, not the render.
    return null;
  }
}

/**
 * The colour part of the chain, in the order a grade is normally applied: the
 * named look first, then whatever the sliders say on top of it. Reversing them
 * would mean the sliders grade an ungraded frame and the look then overrides
 * them, which is not what moving a slider looks like it should do.
 */
/**
 * The hold-frame outro.
 *
 * `tpad` clones the last frame for a few seconds rather than concatenating a
 * separate card, which matters more than it sounds: a concat needs both halves
 * to agree on dimensions, frame rate, pixel format and timebase, and any
 * disagreement shows up as a stutter or a re-encode of the whole clip. Freezing
 * the frame that is already there cannot disagree with itself.
 *
 * The CTA is then drawn only over that held section, on a scrim dark enough to
 * read against whatever the last frame happens to be.
 */
function outroFilters(
  brand: BrandBurn,
  clipSeconds: number,
  fontFile: string | null,
): string[] {
  const seconds = Math.max(0.5, Math.min(10, Number(brand.kit.videoOutroSeconds) || 2));
  const filters = [`tpad=stop_mode=clone:stop_duration=${seconds.toFixed(2)}`];

  const cta = (brand.kit.videoCta || '').trim();
  if (!cta || !fontFile) return filters;

  const from = clipSeconds.toFixed(3);
  const to = (clipSeconds + seconds).toFixed(3);
  const window = `between(t,${from},${to})`;
  const colour = (brand.kit.videoTextColor || brand.kit.primaryColor || '#ffffff').replace(
    '#',
    '0x',
  );

  filters.push(
    // Full-frame scrim rather than a box behind the words: the outro is a card,
    // and a card that shows three-quarters of the previous shot reads as a bug.
    `drawbox=x=0:y=0:w=iw:h=ih:color=black@0.55:t=fill:enable='${window}'`,
    `drawtext=fontfile=${fontFile}:text='${escapeDrawText(cta)}':fontsize=h*0.075:` +
      `fontcolor=${colour}:x=(w-text_w)/2:y=(h-text_h)/2:enable='${window}':` +
      // Eases in over the first third of a second, so it does not slam on.
      `alpha='min(1,max(0,(t-${from})/0.35))'`,
  );

  return filters;
}

/**
 * The brand's filters, split by where they can go.
 *
 * `before` are ordinary -vf entries. The logo is not one of them: an overlay
 * takes a second input, and a second input means -filter_complex and explicit
 * stream labels — so it is handed back separately for the caller to assemble.
 */
async function brandChain(
  instance: FFmpeg,
  brand: BrandBurn | null | undefined,
  clipSeconds: number,
): Promise<{ before: string[]; logoFile: string | null; logoPosition: LogoPosition }> {
  if (!brand) return { before: [], logoFile: null, logoPosition: 'none' };

  const before: string[] = [];

  if (brand.outro && brand.kit.videoOutroEnabled) {
    let fontFile: string | null = null;
    try {
      fontFile = await ensureFont(instance, brand.kit.videoFont || 'sans');
    } catch {
      // Without a font the card still holds, it just carries no words.
    }
    before.push(...outroFilters(brand, clipSeconds, fontFile));
  }

  const logoUrl = brand.logoPosition === 'none' ? null : brandLogo(brand.kit);
  const logoFile = logoUrl ? await ensureLogo(instance, logoUrl) : null;

  return { before, logoFile, logoPosition: brand.logoPosition };
}

function colourFilters(options: VideoOptions): string[] {
  const filters: string[] = [];
  const look = lookFor(options.look ?? 'none');
  if (look.ffmpeg) filters.push(look.ffmpeg);
  if (options.adjustments) {
    const eq = adjustmentsToFfmpeg(options.adjustments);
    if (eq) filters.push(eq);
  }
  return filters;
}

export const CRF: Record<NonNullable<VideoOptions['quality']>, string> = {
  high: '20',
  balanced: '24',
  small: '30',
};

export async function trimVideo(
  file: File,
  startSeconds: number,
  endSeconds: number,
  onProgress?: (ratio: number) => void,
  audio?: AudioTrack | null,
  options: VideoOptions = {},
): Promise<File> {
  const instance = await getFFmpeg(onProgress);

  const extension = (file.name.match(/\.([^.]+)$/)?.[1] || 'mp4').toLowerCase();
  const input = `input.${extension}`;
  const output = 'output.mp4';
  const audioName = audio ? `music.${(audio.file.name.match(/\.([^.]+)$/)?.[1] || 'mp3').toLowerCase()}` : null;

  await instance.writeFile(input, await fetchFile(file));
  if (audio && audioName) {
    await instance.writeFile(audioName, await fetchFile(audio.file));
  }

  // -ss/-to after -i is frame-accurate, at the cost of decoding to the start
  // point. Accuracy matters more than speed for a trim set by eye.
  const trimArgs = ['-ss', startSeconds.toFixed(3), '-to', endSeconds.toFixed(3)];
  // Centre-crop to the target ratio, then cap the height. Both are expressed
  // against the source dimensions so ffmpeg computes them per file.
  const filters: string[] = [];
  if (options.aspect) {
    const a = options.aspect.toFixed(6);
    filters.push(
      `crop='if(gte(iw/ih,${a}),ih*${a},iw)':'if(gte(iw/ih,${a}),ih,iw/${a})'`,
    );
  }
  if (options.maxHeight) {
    // -2 keeps width even, which h264 requires.
    filters.push(`scale=-2:'min(${options.maxHeight},ih)'`);
  }

  /*
   * Speed and the held first frame come before everything else that is measured
   * in seconds.
   *
   * setpts rewrites presentation timestamps, so a clip at 2× is genuinely half
   * as long afterwards — which means any text window or outro set against the
   * original length would land in the wrong place if it were applied first.
   */
  const speed = options.speed && options.speed > 0 ? options.speed : 1;
  if (speed !== 1) {
    filters.push(`setpts=${(1 / speed).toFixed(6)}*PTS`);
  }

  if (options.holdFirstFrame && options.holdFirstFrame > 0) {
    // A held opening frame buys a scroll-stopper a moment to be read before the
    // motion starts, which is most of why it gets used.
    filters.push(
      `tpad=start_mode=clone:start_duration=${options.holdFirstFrame.toFixed(2)}`,
    );
  }

  // After the geometry and before the text: a grade should not tint the caption.
  filters.push(...colourFilters(options));

  /*
   * How long the clip is once speed and the held frame are accounted for.
   *
   * Everything timed — text windows, the outro — is drawn after setpts, so it is
   * measured against this rather than against the trim. A caption authored at
   * 0:02 of an eight-second clip is at 0:01 once that clip runs at double speed;
   * leaving it at 0:02 would move it onto different footage.
   */
  const hold = options.holdFirstFrame && options.holdFirstFrame > 0 ? options.holdFirstFrame : 0;
  const trimmedSeconds = endSeconds - startSeconds;
  const renderedSeconds = trimmedSeconds / speed + hold;

  const toRenderTime = (at: number) => at / speed + hold;

  const layers = (options.layers || [])
    .filter((layer) => layer.text.trim())
    .map((layer) => ({
      ...layer,
      start: layer.start === undefined ? undefined : toRenderTime(layer.start),
      end: layer.end === undefined ? undefined : toRenderTime(layer.end),
    }));

  if (layers.length) {
    // Measured on a canvas at the same relative size ffmpeg will render, so the
    // pre-wrapped lines match what the preview showed.
    const measurer = document.createElement('canvas').getContext('2d');
    const measure = (line: string, layer: TextLayer) => {
      if (!measurer) return line.length * layer.size * 0.5;
      const px = 100;
      measurer.font = `${layer.italic ? 'italic ' : ''}${layer.bold ? '700' : '400'} ${px}px ${fontFor(layer.font).css}`;
      // Width as a fraction of the frame, assuming a 16:9-ish frame for the
      // ratio between font height and frame width.
      return (measurer.measureText(line).width / px) * layer.size * 0.56;
    };

    for (const layer of layers) {
      const fontFile = await ensureFont(instance, layer.font);
      filters.push(...layersToDrawText([layer], fontFile, measure, renderedSeconds));
    }
  }

  // Brand last: the bug sits over everything, and the outro extends the clip, so
  // both have to come after anything measured against the original length.
  const brandFilters = await brandChain(instance, options.brand, renderedSeconds);
  filters.push(...brandFilters.before);

  const videoFilterArgs = filters.length ? ['-vf', filters.join(',')] : [];

  const encodeArgs = [
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-crf', CRF[options.quality ?? 'balanced'],
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    // Music is usually longer than the clip; stop when the video does.
    '-shortest',
    '-movflags', '+faststart',
  ];

  const run = async (args: string[]) => instance.exec(args);

  /*
   * The green-screen background, if there is one.
   *
   * It has to be an input rather than a filter, because an image behind the
   * keyed footage is a second stream to composite. A flat colour does not —
   * `color` is a source filter and needs no input at all — so only the image
   * case adds to the index arithmetic below.
   */
  const chroma = options.chroma;
  const chromaBgName = chroma?.backgroundFile ? 'chroma-bg.png' : null;
  if (chroma?.backgroundFile && chromaBgName) {
    await instance.writeFile(chromaBgName, await fetchFile(chroma.backgroundFile));
  }

  const logoFile = brandFilters.logoFile;

  // Stickers come after the logo in the input list, so their indices shift with
  // whether music and a logo are present.
  const stickerBase =
    1 + (audio && audioName ? 1 : 0) + (chromaBgName ? 1 : 0) + (logoFile ? 1 : 0);
  const stickers = await stickerChain(
    instance,
    options.stickers,
    stickerBase,
    renderedSeconds,
  );
  const opacity = Math.min(1, Math.max(0, (options.brand?.kit.videoLogoOpacity ?? 85) / 100));

  /**
   * The video half of a filter_complex, given the index the logo was added at.
   *
   * Returns the graph and the label to map, so callers do not have to know
   * whether a label was produced at all — with no filters and no logo there is
   * nothing to name, and mapping a label that was never created is an error.
   */
  const videoGraph = (logoIndex: number): { graph: string; label: string } => {
    // The background comes immediately before the logo in the input list, so
    // its index is derivable rather than threaded through as another argument.
    const chromaBgIndex = logoIndex - (logoFile ? 1 : 0);
    const chain = filters.length ? `[0:v]${filters.join(',')}[vbase];` : '';
    const base = filters.length ? '[vbase]' : '[0:v]';

    // Where the picture has got to before the stickers go on.
    let graph = chain;
    let label = filters.length ? '[vbase]' : '';
    let current = base;

    if (chroma) {
      /*
       * Keyed first, so everything downstream sees the composited picture.
       *
       * The order inside matters too: chromakey produces transparency, and a
       * later filter that does not understand alpha will flatten it against
       * black. format=yuva420p keeps the alpha alive until the overlay
       * consumes it.
       */
      const key =
        `chromakey=${chroma.color.replace('#', '0x')}:` +
        `${chroma.similarity.toFixed(3)}:${chroma.blend.toFixed(3)}`;

      graph += `${current}format=yuva420p,${key}[keyed];`;

      if (chromaBgName) {
        // scale2ref again: the background has to match the footage, and a still
        // chosen from a phone gallery never does.
        graph +=
          `[${chromaBgIndex}:v][keyed]scale2ref=w=main_w:h=main_h[bg][keyedref];` +
          `[bg][keyedref]overlay=0:0:format=auto[vkey];`;
      } else {
        const colour = (chroma.backgroundColor || '#000000').replace('#', '0x');
        // The source is sized from the keyed footage rather than guessed, so a
        // portrait clip does not end up on a landscape plate.
        graph +=
          `color=c=${colour}:size=1920x1920:rate=30[plate];` +
          `[plate][keyed]scale2ref=w=main_w:h=main_h[plateref][keyedref];` +
          `[plateref][keyedref]overlay=0:0:format=auto[vkey];`;
      }

      current = '[vkey]';
      label = '[vkey]';
    }

    if (logoFile) {
      // format=rgba first: a logo saved without an alpha channel has nothing
      // for colorchannelmixer to scale, and the bug comes out fully opaque.
      graph +=
        `[${logoIndex}:v]format=rgba,colorchannelmixer=aa=${opacity.toFixed(2)}[lg];` +
        `${current}[lg]overlay=${overlayPosition(brandFilters.logoPosition)}:format=auto[vlogo];`;
      current = '[vlogo]';
      label = '[vlogo]';
    }

    if (stickers.inputs.length) {
      graph += `${stickers.build(current, '[vout]')};`;
      label = '[vout]';
    }

    // Nothing named anything: map the raw stream rather than a label that was
    // never created, which is an error rather than a no-op.
    if (!label) return { graph: '', label: '0:v:0' };

    return { graph, label };
  };

  const chromaInput = chromaBgName ? ['-i', chromaBgName] : [];
  const logoInput = logoFile ? ['-i', logoFile] : [];
  const stickerInputs = stickers.inputs.flatMap((name) => ['-i', name]);

  if (audio && audioName) {
    // 0 is the video, 1 the music, 2 the logo if there is one.
    const { graph, label } = videoGraph(2);

    const build = (audioGraph: string) => [
      '-i', input,
      '-i', audioName,
      ...chromaInput,
      ...logoInput,
      ...stickerInputs,
      ...trimArgs,
      '-filter_complex', graph + audioGraph,
      '-map', label,
      '-map', '[aout]',
      ...encodeArgs,
      output,
    ];

    const mixArgs = build(
      `[0:a]volume=${audio.originalVolume.toFixed(2)}${
        speed === 1 ? '' : `,${atempoChain(speed)}`
      }[a0];` +
        `[1:a]volume=${audio.volume.toFixed(2)}[a1];` +
        `[a0][a1]amix=inputs=2:duration=shortest:dropout_transition=0[aout]`,
    );

    const replaceArgs = build(`[1:a]volume=${audio.volume.toFixed(2)}[aout]`);

    if (audio.mode === 'mix') {
      try {
        await run(mixArgs);
      } catch {
        // A clip with no audio track has no [0:a] to mix, and amix fails. The
        // sensible result there is simply the added music.
        await run(replaceArgs);
      }
    } else {
      await run(replaceArgs);
    }
  } else if (
    !filters.length &&
    !logoFile &&
    !chroma &&
    !stickers.inputs.length &&
    !options.maxHeight &&
    options.allowCopy
  ) {
    /*
     * Trim only: copy the streams instead of re-encoding them.
     *
     * Orders of magnitude faster, and the picture is bit-identical because no
     * pixel is touched. The catch is that a copied stream can only start on a
     * keyframe, so ffmpeg moves the in-point back to the nearest one — up to a
     * couple of seconds on a clip from a phone. That is why this is a choice in
     * the UI rather than something applied whenever it happens to be possible.
     *
     * -ss goes before -i here, unlike the encode path: input seeking jumps
     * straight to that keyframe rather than decoding everything up to it.
     */
    await run([
      '-ss', startSeconds.toFixed(3),
      '-to', endSeconds.toFixed(3),
      '-i', input,
      '-c', 'copy',
      '-avoid_negative_ts', 'make_zero',
      '-movflags', '+faststart',
      output,
    ]);
  } else if (logoFile || chroma || stickers.inputs.length || speed !== 1) {
    // 0 is the video, 1 the logo: no music input to shift the indices.
    const { graph, label } = videoGraph(1);

    /*
     * The source's own audio, retimed to match.
     *
     * Two attempts rather than one: a graph naming [0:a] fails outright on a
     * clip that has no audio stream, and phone screen recordings and exported
     * renders frequently have none. `-map 0:a?` is the tolerant form, but it
     * cannot carry a filter — so the filtered version is tried first and the
     * bare one catches the silent files.
     */
    const withAudio = [
      '-i', input,
      ...chromaInput,
      ...logoInput,
      ...stickerInputs,
      ...trimArgs,
      '-filter_complex',
      speed === 1 ? graph : `${graph}[0:a]${atempoChain(speed)}[aout];`,
      '-map', label,
      ...(speed === 1 ? ['-map', '0:a?'] : ['-map', '[aout]']),
      ...encodeArgs,
      output,
    ];

    try {
      await run(withAudio);
    } catch {
      await run([
        '-i', input,
        ...chromaInput,
        ...logoInput,
        ...stickerInputs,
        ...trimArgs,
        '-filter_complex', graph,
        '-map', label,
        '-an',
        ...encodeArgs,
        output,
      ]);
    }
  } else {
    await run(['-i', input, ...trimArgs, ...videoFilterArgs, ...encodeArgs, output]);
  }

  const data = await instance.readFile(output);
  await instance.deleteFile(input);
  if (audioName) await instance.deleteFile(audioName).catch(() => undefined);
  if (chromaBgName) await instance.deleteFile(chromaBgName).catch(() => undefined);
  for (const name of stickers.inputs) {
    await instance.deleteFile(name).catch(() => undefined);
  }
  await instance.deleteFile(output);

  // readFile returns a Uint8Array view; hand Blob the underlying buffer.
  const bytes = data as Uint8Array;
  const blob = new Blob([bytes.slice().buffer], { type: 'video/mp4' });
  const name = file.name.replace(/\.[^.]+$/, '') + '-trimmed.mp4';
  return new File([blob], name, { type: 'video/mp4' });
}

/** Grab a still at a given moment, for use as the post's thumbnail. */
export async function captureFrame(file: File, atSeconds: number): Promise<File> {
  const url = URL.createObjectURL(file);
  try {
    const video = document.createElement('video');
    video.src = url;
    video.muted = true;

    await new Promise<void>((resolve, reject) => {
      video.addEventListener('loadeddata', () => resolve());
      video.addEventListener('error', () => reject(new Error('Could not read that video.')));
    });

    video.currentTime = Math.min(atSeconds, Math.max(0, video.duration - 0.05));
    await new Promise<void>((resolve) => video.addEventListener('seeked', () => resolve(), { once: true }));

    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d')?.drawImage(video, 0, 0);

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.9),
    );
    if (!blob) throw new Error('Could not capture that frame.');

    return new File([blob], file.name.replace(/\.[^.]+$/, '') + '-thumb.jpg', {
      type: 'image/jpeg',
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export interface StillToVideoOptions extends VideoOptions {
  /** How long the finished clip runs, in seconds. */
  seconds: number;
  /** Ken Burns direction. 'none' holds the frame still. */
  motion?: MotionKey;
  /** Frame ratio of the output. Defaults to the still's own. */
  aspect?: number;
}

const STILL_FPS = 30;

/**
 * Turn a still into a clip.
 *
 * Worth doing because the platforms do not treat the two equally: a photo posted
 * as a photo is a feed post, and the same photo as a 6-second clip is a Reel, a
 * TikTok or a Short, which is where the reach is.
 *
 * A held still reads as a broken video, so the default is a slow push. zoompan
 * samples from whatever it is handed, and at output size that sampling is
 * visible as a stutter on every frame — so the image is scaled up first and the
 * movement happens with pixels to spare.
 */
export async function imageToVideo(
  file: File,
  options: StillToVideoOptions,
  onProgress?: (ratio: number) => void,
  audio?: AudioTrack | null,
): Promise<File> {
  const instance = await getFFmpeg(onProgress);

  const extension = (file.name.match(/\.([^.]+)$/)?.[1] || 'jpg').toLowerCase();
  const input = `still.${extension}`;
  const output = 'still-output.mp4';
  const audioName = audio
    ? `still-music.${(audio.file.name.match(/\.([^.]+)$/)?.[1] || 'mp3').toLowerCase()}`
    : null;

  await instance.writeFile(input, await fetchFile(file));
  if (audio && audioName) await instance.writeFile(audioName, await fetchFile(audio.file));

  const seconds = Math.max(1, Math.min(60, options.seconds));
  const frames = Math.round(seconds * STILL_FPS);

  // Even dimensions, which h264 requires.
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  const height = even(options.maxHeight ?? 1080);
  const width = even(height * (options.aspect ?? 1));

  const motion: MotionKey = options.motion ?? 'in';
  // Held at a constant zoom for the pans, so the movement is only sideways.
  const PAN_ZOOM = 1.15;
  const progress = `on/${Math.max(1, frames - 1)}`;
  const zoompan = (() => {
    const centre = { x: 'iw/2-(iw/zoom/2)', y: 'ih/2-(ih/zoom/2)' };
    switch (motion) {
      case 'none':
        return { z: '1', ...centre };
      case 'out':
        // Counting down from the end of the push, so it finishes on the full frame.
        return { z: `max(1.001,1.25-0.25*(${progress}))`, ...centre };
      case 'left':
        return { z: `${PAN_ZOOM}`, x: `(iw-iw/zoom)*(1-(${progress}))`, y: centre.y };
      case 'right':
        return { z: `${PAN_ZOOM}`, x: `(iw-iw/zoom)*(${progress})`, y: centre.y };
      case 'up':
        return { z: `${PAN_ZOOM}`, x: centre.x, y: `(ih-ih/zoom)*(1-(${progress}))` };
      case 'in':
      default:
        return { z: `1+0.25*(${progress})`, ...centre };
    }
  })();

  const filters = [
    // Fill the target frame first: the still's ratio is rarely the post's.
    `scale=${width * 3}:${height * 3}:force_original_aspect_ratio=increase`,
    `crop=${width * 3}:${height * 3}`,
    `zoompan=z='${zoompan.z}':x='${zoompan.x}':y='${zoompan.y}':d=${frames}:s=${width}x${height}:fps=${STILL_FPS}`,
    ...colourFilters(options),
  ];

  const layers = (options.layers || []).filter((layer) => layer.text.trim());
  if (layers.length) {
    const measurer = document.createElement('canvas').getContext('2d');
    const measure = (line: string, layer: TextLayer) => {
      if (!measurer) return line.length * layer.size * 0.5;
      const px = 100;
      measurer.font = `${layer.italic ? 'italic ' : ''}${layer.bold ? '700' : '400'} ${px}px ${fontFor(layer.font).css}`;
      return (measurer.measureText(line).width / px) * layer.size * 0.56;
    };
    for (const layer of layers) {
      const fontFile = await ensureFont(instance, layer.font);
      filters.push(...layersToDrawText([layer], fontFile, measure, seconds));
    }
  }

  const brandFilters = await brandChain(instance, options.brand, seconds);
  filters.push(...brandFilters.before);

  // The still is input 0, music 1 if present, the logo last.
  const logoIndex = audioName ? 2 : 1;
  const opacity = Math.min(100, Math.max(0, options.brand?.kit.videoLogoOpacity ?? 85)) / 100;

  /*
   * One graph, built in one place.
   *
   * ffmpeg takes only the last -filter_complex it is given, so video and audio
   * have to be described together the moment either of them needs a named
   * label. Passing two is not an error message — it is the first one silently
   * disappearing.
   */
  const graphParts: string[] = [];
  const maps: string[] = [];

  if (brandFilters.logoFile) {
    graphParts.push(`[0:v]${filters.join(',')}[vbase]`);
    // format=rgba first: a logo saved without an alpha channel has nothing for
    // colorchannelmixer to scale, and the bug comes out fully opaque.
    graphParts.push(
      `[${logoIndex}:v]format=rgba,colorchannelmixer=aa=${opacity.toFixed(2)}[lg]`,
    );
    graphParts.push(
      `[vbase][lg]overlay=${overlayPosition(brandFilters.logoPosition)}:format=auto[vout]`,
    );
    maps.push('-map', '[vout]');
  }

  if (audioName && audio && brandFilters.logoFile) {
    graphParts.push(`[1:a]volume=${audio.volume.toFixed(2)}[aout]`);
    maps.push('-map', '[aout]');
  }

  const args = [
    '-loop', '1',
    '-i', input,
    ...(audioName ? ['-i', audioName] : []),
    ...(brandFilters.logoFile ? ['-i', brandFilters.logoFile] : []),
    '-t', seconds.toFixed(2),
    ...(graphParts.length
      ? ['-filter_complex', graphParts.join(';'), ...maps]
      : ['-vf', filters.join(',')]),
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-crf', CRF[options.quality ?? 'balanced'],
    '-pix_fmt', 'yuv420p',
    '-r', String(STILL_FPS),
  ];

  if (audioName && audio) {
    // Already filtered and mapped inside the graph when there is one.
    if (!brandFilters.logoFile) args.push('-af', `volume=${audio.volume.toFixed(2)}`);
    args.push('-c:a', 'aac', '-shortest');
  }

  args.push('-movflags', '+faststart', output);

  await instance.exec(args);

  const data = await instance.readFile(output);
  await instance.deleteFile(input).catch(() => undefined);
  if (audioName) await instance.deleteFile(audioName).catch(() => undefined);
  await instance.deleteFile(output).catch(() => undefined);

  const bytes = data as Uint8Array;
  const blob = new Blob([bytes.slice().buffer], { type: 'video/mp4' });
  return new File([blob], file.name.replace(/\.[^.]+$/, '') + '-clip.mp4', {
    type: 'video/mp4',
  });
}
