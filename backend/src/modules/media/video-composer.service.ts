import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { spawn } from 'child_process';
import { createHash, randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import axios from 'axios';
import { publicFetchOptions } from '../../common/utils/public-fetch';
import { FFMPEG_PATH as ffmpegPath } from '@/common/utils/ffmpeg-path';
import { MediaService } from './media.service';
import { getErrorMessage } from '../../common/utils';

/** One slide: an image, and how long it holds. */
interface Slide {
  file: string;
}

export interface SlideshowInput {
  /** Images, in order. Two to six; more than six makes each slide too brief to read. */
  imageUrls: string[];
  /** The headline — a venue or vendor name. */
  title: string;
  /** Where it is, or what it does. Optional. */
  subtitle?: string;
  /** The call to action drawn on the last frames, e.g. "Book on TheNimto". */
  callToAction?: string;
  /**
   * The link the call to action refers to, drawn under it.
   *
   * A video cannot be clicked, so the point of showing a short, memorable URL is that
   * someone can type it — and because it is a tracked short link, the clicks that follow
   * are attributable to this video rather than to social traffic in general.
   */
  callToActionUrl?: string;
  /** A local path or URL to a music bed. Silent when omitted. */
  audioUrl?: string;
  /** How one slide becomes the next. Defaults to a crossfade. */
  transition?: TransitionKey;
}

/**
 * The transitions worth offering.
 *
 * xfade ships around fifty. Most of them are the same idea at a different angle,
 * and a menu of fifty is a menu nobody reads — so this is six that look
 * different from one another, named for what they do rather than for the filter.
 *
 * Every one costs the same to render: xfade decodes both slides across the
 * overlap regardless of which shape it draws.
 */
export const TRANSITIONS = {
  fade: { label: 'Crossfade', xfade: 'fade' },
  wipe: { label: 'Wipe', xfade: 'wipeleft' },
  slide: { label: 'Slide', xfade: 'slideleft' },
  up: { label: 'Push up', xfade: 'smoothup' },
  circle: { label: 'Circle', xfade: 'circleopen' },
  dissolve: { label: 'Dissolve', xfade: 'pixelize' },
} as const;

export type TransitionKey = keyof typeof TRANSITIONS;

export function isTransitionKey(value: string): value is TransitionKey {
  return Object.prototype.hasOwnProperty.call(TRANSITIONS, value);
}

/**
 * Turns a set of photographs into a vertical video.
 *
 * TikTok and YouTube Shorts have no concept of an image post, so a listing with only
 * photographs cannot reach them at all. This makes something they will accept: 1080×1920,
 * a slow pan across each photograph, crossfades between them, and the name, location and
 * call to action held over the lower third.
 *
 * Worth being straight about what this is: a slideshow. It clears the bar for publishing
 * and it will not compete with footage someone actually shot. Ten seconds of a walk
 * through a hall beats it, so treat this as the floor rather than the goal.
 */
@Injectable()
export class VideoComposerService {
  private readonly logger = new Logger(VideoComposerService.name);

  /** 9:16, which is what both platforms show full screen. */
  private static readonly WIDTH = 1080;
  private static readonly HEIGHT = 1920;
  private static readonly FPS = 25;

  /** Seconds each photograph holds, including the fade into the next. */
  private static readonly SLIDE_SECONDS = 3.5;
  private static readonly FADE_SECONDS = 0.5;

  /** Fewer than two is not a slideshow; beyond six nobody reads the overlay. */
  private static readonly MIN_SLIDES = 2;
  private static readonly MAX_SLIDES = 6;

  private static readonly DOWNLOAD_TIMEOUT_MS = 20000;
  private static readonly MAX_IMAGE_BYTES = 15 * 1024 * 1024;

  /**
   * Where to find a font.
   *
   * drawtext needs a real file. Relying on fontconfig fails in a slim container — the
   * text silently does not render and the video looks finished until someone watches it —
   * so a path is always passed explicitly, and the first that exists wins. VIDEO_FONT_PATH
   * overrides for anything unusual.
   */
  private static readonly FONT_CANDIDATES = [
    process.env.VIDEO_FONT_PATH,
    '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
    '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
    '/usr/share/fonts/TTF/DejaVuSans-Bold.ttf',
    '/System/Library/Fonts/Supplemental/Arial Bold.ttf',
    '/System/Library/Fonts/Helvetica.ttc',
  ].filter(Boolean) as string[];

  constructor(private readonly mediaService: MediaService) {}

  /** Whether a video can be produced at all in this deployment. */
  get isAvailable(): boolean {
    return Boolean(ffmpegPath) && Boolean(this.fontPath());
  }

  /**
   * Build the video and store it, returning its public URL.
   *
   * Everything happens in a temporary directory that is removed whether or not the render
   * succeeds — a failed job must not leave hundreds of megabytes of stills behind.
   */
  async composeSlideshow(input: SlideshowInput): Promise<{ url: string; durationSeconds: number }> {
    if (!ffmpegPath) {
      throw new BadRequestException('Video rendering is not available on this server.');
    }

    const font = this.fontPath();

    if (!font) {
      throw new BadRequestException(
        'No font available for video text. Set VIDEO_FONT_PATH to a .ttf file.',
      );
    }

    const urls = (input.imageUrls || []).filter(Boolean).slice(0, VideoComposerService.MAX_SLIDES);

    if (urls.length < VideoComposerService.MIN_SLIDES) {
      throw new BadRequestException(
        `A video needs at least ${VideoComposerService.MIN_SLIDES} images; this post has ${urls.length}.`,
      );
    }

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'soocify-video-'));

    try {
      const slides = await this.downloadSlides(urls, workDir);
      const audio = input.audioUrl ? await this.downloadAudio(input.audioUrl, workDir) : null;

      const output = path.join(workDir, 'out.mp4');
      const duration = this.durationOf(slides.length);

      await this.render({ slides, audio, output, font, duration, input });

      const buffer = fs.readFileSync(output);
      const url = await this.store(buffer, input.title);

      this.logger.log(
        `Composed a ${duration}s video from ${slides.length} images for "${input.title}"`,
      );

      return { url, durationSeconds: duration };
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }

  /** Total length: each slide holds, and each fade overlaps the one before. */
  private durationOf(slideCount: number): number {
    const { SLIDE_SECONDS, FADE_SECONDS } = VideoComposerService;
    return Number(
      (slideCount * SLIDE_SECONDS - (slideCount - 1) * FADE_SECONDS).toFixed(2),
    );
  }

  private fontPath(): string | null {
    return VideoComposerService.FONT_CANDIDATES.find(candidate => fs.existsSync(candidate)) ?? null;
  }

  /**
   * Fetch each image to disk.
   *
   * One that cannot be fetched is skipped rather than failing the job: a listing with a
   * broken photograph should still get a video from the rest.
   */
  private async downloadSlides(urls: string[], workDir: string): Promise<Slide[]> {
    const slides: Slide[] = [];

    for (const [index, url] of urls.entries()) {
      try {
        const response = await axios.get<ArrayBuffer>(url, {
          ...publicFetchOptions(url),
          responseType: 'arraybuffer',
          timeout: VideoComposerService.DOWNLOAD_TIMEOUT_MS,
          maxContentLength: VideoComposerService.MAX_IMAGE_BYTES,
          headers: { 'User-Agent': 'Soocify/1.0 (+https://soocify.com)' },
        });

        const file = path.join(workDir, `slide-${index}.img`);
        fs.writeFileSync(file, Buffer.from(response.data));
        slides.push({ file });
      } catch (error) {
        this.logger.warn(`Skipping image ${url}: ${getErrorMessage(error)}`);
      }
    }

    if (slides.length < VideoComposerService.MIN_SLIDES) {
      throw new BadRequestException(
        'Not enough of the images could be downloaded to build a video.',
      );
    }

    return slides;
  }

  /** A remote music track is fetched safely; arbitrary local filesystem paths are rejected. */
  private async downloadAudio(source: string, workDir: string): Promise<string | null> {
    if (!/^https?:\/\//i.test(source)) {
      return null;
    }

    try {
      const response = await axios.get<ArrayBuffer>(source, {
        ...publicFetchOptions(source),
        responseType: 'arraybuffer',
        timeout: VideoComposerService.DOWNLOAD_TIMEOUT_MS,
        maxContentLength: 25 * 1024 * 1024,
      });

      const file = path.join(workDir, 'audio.bin');
      fs.writeFileSync(file, Buffer.from(response.data));

      return file;
    } catch (error) {
      // Silent is better than failed: the video is still publishable.
      this.logger.warn(`Could not fetch the music bed: ${getErrorMessage(error)}`);
      return null;
    }
  }

  /** Escape the characters ffmpeg's filter syntax treats specially. */
  private escapeDrawText(value: string): string {
    return String(value)
      .replace(/\\/g, '\\\\')
      .replace(/:/g, '\\:')
      .replace(/'/g, "’")
      .replace(/%/g, '\\%')
      .replace(/[\r\n]+/g, ' ')
      .trim();
  }

  /** The filter graph, and the render itself. */
  private async render(context: {
    slides: Slide[];
    audio: string | null;
    output: string;
    font: string;
    duration: number;
    input: SlideshowInput;
  }): Promise<void> {
    const { slides, audio, output, font, duration, input } = context;
    const { WIDTH, HEIGHT, FPS, SLIDE_SECONDS, FADE_SECONDS } = VideoComposerService;

    const frames = Math.round(SLIDE_SECONDS * FPS);
    const args: string[] = ['-hide_banner', '-loglevel', 'error'];

    slides.forEach(slide => {
      args.push('-loop', '1', '-t', String(SLIDE_SECONDS), '-i', slide.file);
    });

    if (audio) args.push('-i', audio);

    const filters: string[] = [];

    slides.forEach((_, index) => {
      // Cover the frame, then drift slowly in or out. Alternating the direction stops a
      // run of slides feeling mechanical.
      const zoom =
        index % 2 === 0
          ? `min(zoom+0.0012,1.15)`
          : `if(lte(zoom,1.0),1.15,max(1.001,zoom-0.0012))`;

      filters.push(
        `[${index}:v]scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=increase,` +
          `crop=${WIDTH}:${HEIGHT},` +
          `zoompan=z='${zoom}':d=${frames}:s=${WIDTH}x${HEIGHT}:fps=${FPS},setsar=1[v${index}]`,
      );
    });

    // Chain the transitions: each starts as the previous slide is ending.
    const transition =
      input.transition && isTransitionKey(input.transition)
        ? TRANSITIONS[input.transition].xfade
        : TRANSITIONS.fade.xfade;

    let last = '[v0]';

    for (let index = 1; index < slides.length; index++) {
      const offset = Number((index * (SLIDE_SECONDS - FADE_SECONDS)).toFixed(2));
      const label = `[x${index}]`;

      filters.push(
        `${last}[v${index}]xfade=transition=${transition}:duration=${FADE_SECONDS}:offset=${offset}${label}`,
      );
      last = label;
    }

    // The lower third: a dark band so text stays legible over any photograph, then the
    // name, where it is, and what to do next.
    const overlay: string[] = [
      `drawbox=y=ih-620:w=iw:h=620:color=black@0.55:t=fill`,
      `drawtext=fontfile='${font}':text='${this.escapeDrawText(input.title)}'` +
        `:fontcolor=white:fontsize=76:x=(w-tw)/2:y=h-470`,
    ];

    if (input.subtitle) {
      overlay.push(
        `drawtext=fontfile='${font}':text='${this.escapeDrawText(input.subtitle)}'` +
          `:fontcolor=white@0.85:fontsize=46:x=(w-tw)/2:y=h-360`,
      );
    }

    if (input.callToAction) {
      overlay.push(
        `drawtext=fontfile='${font}':text='${this.escapeDrawText(input.callToAction)}'` +
          `:fontcolor=white:fontsize=44:x=(w-tw)/2:y=h-240` +
          `:box=1:boxcolor=0x2e7d32@0.95:boxborderw=26`,
      );
    }

    if (input.callToActionUrl) {
      // Under the button, in the plain style a URL is usually written, because this is
      // the part someone has to read and type.
      overlay.push(
        `drawtext=fontfile='${font}':text='${this.escapeDrawText(input.callToActionUrl)}'` +
          `:fontcolor=white@0.9:fontsize=34:x=(w-tw)/2:y=h-140`,
      );
    }

    filters.push(`${last}${overlay.join(',')}[outv]`);

    args.push('-filter_complex', filters.join(';'), '-map', '[outv]');

    if (audio) {
      // Trimmed to the video, and faded out so it does not stop mid-note.
      const audioIndex = slides.length;
      args.push(
        '-map',
        `${audioIndex}:a`,
        '-af',
        `afade=t=out:st=${Math.max(duration - 1.5, 0)}:d=1.5,volume=0.8`,
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        '-shortest',
      );
    }

    args.push(
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-r',
      String(FPS),
      '-t',
      String(duration),
      '-preset',
      'medium',
      '-crf',
      '23',
      // Both platforms stream these; moving the index to the front means playback can
      // start before the whole file has arrived.
      '-movflags',
      '+faststart',
      '-y',
      output,
    );

    await this.runFfmpeg(args);
  }

  /**
   * Run ffmpeg and wait.
   *
   * stderr is collected rather than streamed: ffmpeg is verbose, and the only moment the
   * output matters is when it fails, at which point the last lines say why.
   */
  private runFfmpeg(args: string[]): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = spawn(ffmpegPath as string, args, { stdio: ['ignore', 'ignore', 'pipe'] });

      let stderr = '';
      child.stderr?.on('data', chunk => {
        stderr += String(chunk);
        if (stderr.length > 8000) stderr = stderr.slice(-8000);
      });

      child.on('error', error => reject(new BadRequestException(getErrorMessage(error))));

      child.on('close', code => {
        if (code === 0) return resolve();

        this.logger.error(`ffmpeg exited ${code}: ${stderr.slice(-1200)}`);
        reject(new BadRequestException('The video could not be rendered.'));
      });
    });
  }

  /** Hand the finished file to the same storage everything else uses. */
  private async store(buffer: Buffer, title: string): Promise<string> {
    const name = `${createHash('sha1').update(title).digest('hex').slice(0, 8)}-${randomUUID()}.mp4`;

    const stored = await this.mediaService.uploadFile({
      buffer,
      originalname: name,
      mimetype: 'video/mp4',
      size: buffer.length,
    } as Express.Multer.File);

    return stored.url;
  }
}
