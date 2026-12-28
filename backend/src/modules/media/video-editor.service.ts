import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { spawn } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import axios from 'axios';
import { publicFetchOptions } from '../../common/utils/public-fetch';
import { FFMPEG_PATH as ffmpegPath } from '@/common/utils/ffmpeg-path';
import { MediaOwner, MediaService } from './media.service';
import { getErrorMessage } from '../../common/utils';
import {
  AspectKey,
  CropAnchor,
  VIDEO_FORMATS,
  cropExpression,
  isAspectKey,
} from './video-formats';

export interface TrimRequest {
  sourceUrl: string;
  /** Seconds from the start of the source. */
  start?: number;
  end?: number;
}

export interface VariantRequest extends TrimRequest {
  formats: AspectKey[];
  anchor?: CropAnchor;
}

export interface RenderedVariant {
  format: AspectKey;
  ratio: string;
  width: number;
  height: number;
  url: string;
  bytes: number;
}

/**
 * Cutting one upload into the shapes each platform wants.
 *
 * Separate from VideoComposerService on purpose: that one builds a video out of
 * stills and owns a whole look — slide timing, text layer, music bed. This one
 * never invents anything. It takes footage somebody already shot and makes the
 * four or five versions they would otherwise export by hand.
 *
 * The distinction matters for where this runs. Composing re-encodes every frame;
 * trimming on keyframes copies the stream and finishes in about the time it takes
 * to read the file.
 */
@Injectable()
export class VideoEditorService {
  private readonly logger = new Logger(VideoEditorService.name);

  /** Long enough for a two-minute clip on a slow disk, short enough to notice a hang. */
  private static readonly RENDER_TIMEOUT_MS = 180_000;

  /**
   * 23 is visually transparent for social video and roughly half the bytes of 18.
   * Platforms re-encode everything anyway, so anything finer is spent twice over.
   */
  private static readonly CRF = 23;

  constructor(private readonly mediaService: MediaService) {}

  /** The shapes on offer, with the guides the editor draws. */
  formats() {
    return Object.values(VIDEO_FORMATS);
  }

  /**
   * One source, several shapes.
   *
   * Rendered in sequence rather than in parallel. Four concurrent encodes on a
   * small machine take the same total time and risk the OOM killer choosing
   * something else on the box to end.
   */
  async renderVariants(request: VariantRequest): Promise<RenderedVariant[]> {
    const formats = (request.formats || []).filter(isAspectKey);

    if (!formats.length) {
      throw new BadRequestException('Choose at least one format to render.');
    }

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'soocify-cut-'));

    try {
      const source = await this.download(request.sourceUrl, workDir);
      const variants: RenderedVariant[] = [];

      for (const key of formats) {
        const format = VIDEO_FORMATS[key];
        const output = path.join(workDir, `${key}.mp4`);

        await this.runFfmpeg([
          ...this.trimArgs(request),
          '-i',
          source,
          '-vf',
          cropExpression(format, request.anchor || 'center'),
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          String(VideoEditorService.CRF),
          '-pix_fmt',
          'yuv420p',
          '-c:a',
          'aac',
          '-b:a',
          '128k',
          // Plays before it has finished downloading, which is the difference
          // between a preview and a wait.
          '-movflags',
          '+faststart',
          '-y',
          output,
        ]);

        const buffer = fs.readFileSync(output);
        const url = await this.store(buffer, `${key}.mp4`, 'video/mp4');

        variants.push({
          format: key,
          ratio: format.ratio,
          width: format.width,
          height: format.height,
          url,
          bytes: buffer.length,
        });

        this.logger.log(`Cut ${key} (${format.ratio}) — ${Math.round(buffer.length / 1024)}KB`);
      }

      return variants;
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }

  /**
   * Trim without re-encoding.
   *
   * `-c copy` cuts at the nearest keyframe, so the result can start up to a second
   * early. That is the trade: an exact cut means re-encoding the whole clip, which
   * on a large upload is minutes of CPU to move a boundary by half a second.
   */
  async trim(request: TrimRequest): Promise<RenderedVariant> {
    if (request.start === undefined && request.end === undefined) {
      throw new BadRequestException('Give a start or an end to trim to.');
    }

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'soocify-trim-'));

    try {
      const source = await this.download(request.sourceUrl, workDir);
      const output = path.join(workDir, 'trimmed.mp4');

      await this.runFfmpeg([
        ...this.trimArgs(request),
        '-i',
        source,
        '-c',
        'copy',
        '-movflags',
        '+faststart',
        '-y',
        output,
      ]);

      const buffer = fs.readFileSync(output);
      const url = await this.store(buffer, 'trimmed.mp4', 'video/mp4');

      return {
        format: 'vertical',
        ratio: 'source',
        width: 0,
        height: 0,
        url,
        bytes: buffer.length,
      };
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }

  /**
   * Keep only the given ranges and join them: what deleting words in a transcript does.
   *
   * Re-encoded rather than stream-copied, because a cut between two words has to
   * land on that exact frame; a keyframe cut would leave the deleted word in.
   * With no ranges it re-encodes the whole clip to H.264 MP4, which is how a
   * browser screen recording (WebM) becomes something every platform accepts.
   */
  async cut(
    sourceUrl: string,
    keep: { start: number; end: number }[],
    owner?: MediaOwner,
  ): Promise<{ url: string; bytes: number; duration: number }> {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'soocify-cut-'));

    try {
      const source = await this.download(sourceUrl, workDir);
      const info = await this.runFfmpegCapturingStderr(['-i', source]);
      const total = await this.duration(source);
      const hasAudio = /Stream #\S+.*Audio:/.test(info);

      const ranges = this.normaliseRanges(keep, total);
      if (keep.length && !ranges.length) {
        throw new BadRequestException('Nothing left to keep: every part of the clip was cut.');
      }

      const output = path.join(workDir, 'cut.mp4');
      const encode = [
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p',
        // Odd dimensions (common in screen recordings) are refused by libx264.
        ...(ranges.length ? [] : ['-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2']),
        ...(hasAudio ? ['-c:a', 'aac', '-b:a', '160k'] : ['-an']),
        '-movflags', '+faststart', '-y', output,
      ];

      if (!ranges.length) {
        await this.runFfmpeg(['-i', source, ...encode]);
      } else {
        const parts: string[] = [];
        const labels: string[] = [];
        ranges.forEach((r, i) => {
          parts.push(
            `[0:v]trim=start=${r.start.toFixed(3)}:end=${r.end.toFixed(3)},setpts=PTS-STARTPTS,scale=trunc(iw/2)*2:trunc(ih/2)*2[v${i}]`,
          );
          if (hasAudio) {
            parts.push(`[0:a]atrim=start=${r.start.toFixed(3)}:end=${r.end.toFixed(3)},asetpts=PTS-STARTPTS[a${i}]`);
            labels.push(`[v${i}][a${i}]`);
          } else {
            labels.push(`[v${i}]`);
          }
        });
        const concat = `${labels.join('')}concat=n=${ranges.length}:v=1:a=${hasAudio ? 1 : 0}[outv]${hasAudio ? '[outa]' : ''}`;
        await this.runFfmpeg([
          '-i', source,
          '-filter_complex', [...parts, concat].join(';'),
          '-map', '[outv]',
          ...(hasAudio ? ['-map', '[outa]'] : []),
          ...encode,
        ]);
      }

      const buffer = fs.readFileSync(output);
      const url = await this.store(buffer, 'edited.mp4', 'video/mp4', owner);
      const duration = ranges.length ? ranges.reduce((sum, r) => sum + (r.end - r.start), 0) : total;
      return { url, bytes: buffer.length, duration };
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }

  /**
   * Render a multi-track timeline project to one MP4.
   *
   * Visual clips (video, image) are scaled into a box, coloured, rotated, faded and
   * laid over a background in layer order; text arrives already drawn by the browser
   * as transparent PNGs (so fonts match the preview exactly); every audible clip is
   * delayed to its place on the timeline and mixed.
   */
  async renderProject(project: RenderProject, owner?: MediaOwner): Promise<{ url: string; bytes: number; duration: number }> {
    const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
    const width = even(Math.min(2160, Number(project?.width) || 1080));
    const height = even(Math.min(3840, Number(project?.height) || 1920));
    const fps = Math.min(60, Math.max(12, Math.round(Number(project?.fps) || 30)));
    // Adjustment layers carry no media: they recolour whatever is composited below them.
    const clips = (Array.isArray(project?.clips) ? project.clips : []).filter((c) => c && (c.url || c.kind === 'adjustment'));
    const overlays = Array.isArray(project?.overlays) ? project.overlays : [];
    if (!clips.length && !overlays.length) throw new BadRequestException('The timeline is empty.');
    if (clips.length > 120) throw new BadRequestException('Too many clips (120 at most).');
    if (overlays.length > 400) throw new BadRequestException('Too many text items (400 at most).');

    const lenOf = (c: RenderClip) => Math.max(0.05, (Number(c.out) - Number(c.in || 0)) / this.speedOf(c));
    const end = Math.max(
      ...clips.map((c) => (Number(c.start) || 0) + lenOf(c)),
      ...overlays.map((o) => Number(o.end) || 0),
      0.1,
    );
    const duration = Math.min(Number(project?.duration) || end, end, 30 * 60);

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'soocify-render-'));
    try {
      const files = new Map<string, { file: string; hasAudio: boolean }>();
      for (const clip of clips) {
        if (!clip.url || files.has(clip.url)) continue;
        const file = await this.download(clip.url, workDir);
        const info = await this.runFfmpegCapturingStderr(['-i', file]);
        files.set(clip.url, { file, hasAudio: /Stream #\S+.*Audio:/.test(info) });
      }

      const args: string[] = [];
      const filters: string[] = [`color=c=${this.hexColour(project?.background)}:s=${width}x${height}:r=${fps}:d=${duration.toFixed(3)}[base]`];
      const audio: string[] = [];
      let input = 0;
      let last = 'base';
      const n = (v: unknown, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);

      const visual = clips
        .map((c, order) => ({ c, order }))
        .filter(({ c }) => c.kind !== 'audio')
        .sort((a, b) => n(a.c.layer) - n(b.c.layer) || a.order - b.order);
      const audible = clips.filter((c) => c.kind === 'audio' || (c.kind === 'video' && !c.muted));

      const inputIndex = new Map<RenderClip, number>();
      for (const clip of clips) {
        if (clip.kind === 'adjustment') continue;
        const src = files.get(clip.url)!;
        const len = lenOf(clip);
        if (clip.kind === 'image') {
          args.push('-loop', '1', '-t', len.toFixed(3), '-i', src.file);
        } else {
          args.push('-ss', n(clip.in).toFixed(3), '-t', (len * this.speedOf(clip)).toFixed(3), '-i', src.file);
        }
        inputIndex.set(clip, input++);
      }

      visual.forEach(({ c }, i) => {
        const len = lenOf(c);
        const start = n(c.start);
        if (c.kind === 'adjustment') {
          // Recolour a copy of everything below, then lay it back over the original
          // for the layer's time range. Intensity and fades blend the two.
          const end = start + len;
          const fi = Math.min(n(c.fadeIn), len / 2);
          const fo = Math.min(n(c.fadeOut), len / 2);
          const intensity = Math.max(0, Math.min(1, n(c.intensity, 1)));
          const colour = this.colourFilters(c);
          if (!colour.length || !intensity) return;
          filters.push(`[${last}]split=2[ja${i}][jb${i}]`);
          filters.push(
            `[jb${i}]${[
              ...colour,
              'format=rgba',
              ...(intensity < 1 ? [`colorchannelmixer=aa=${intensity.toFixed(3)}`] : []),
              ...(fi > 0 ? [`fade=t=in:st=${start.toFixed(3)}:d=${fi.toFixed(3)}:alpha=1`] : []),
              ...(fo > 0 ? [`fade=t=out:st=${(end - fo).toFixed(3)}:d=${fo.toFixed(3)}:alpha=1`] : []),
            ].join(',')}[jc${i}]`,
          );
          filters.push(`[ja${i}][jc${i}]overlay=enable='between(t,${start.toFixed(3)},${end.toFixed(3)})'[b${i}]`);
          last = `b${i}`;
          return;
        }
        const k = inputIndex.get(c)!;
        const w = even(n(c.w, width));
        const h = even(n(c.h, height));
        const cx = n(c.x, 0) + w / 2;
        const cy = n(c.y, 0) + h / 2;
        const fi = Math.min(n(c.fadeIn), len / 2);
        const fo = Math.min(n(c.fadeOut), len / 2);
        const rot = n(c.rotation);
        const chain = [
          `setpts=(PTS-STARTPTS)/${this.speedOf(c)}`,
          `fps=${fps}`,
          `scale=${w}:${h}`,
          ...this.colourFilters(c),
          'format=rgba',
          ...(rot ? [`rotate=${(rot * Math.PI) / 180}:ow=rotw(${(rot * Math.PI) / 180}):oh=roth(${(rot * Math.PI) / 180}):c=none`] : []),
          ...(n(c.opacity, 1) < 1 ? [`colorchannelmixer=aa=${Math.max(0, n(c.opacity, 1)).toFixed(3)}`] : []),
          ...(fi > 0 ? [`fade=t=in:st=0:d=${fi.toFixed(3)}:alpha=1`] : []),
          ...(fo > 0 ? [`fade=t=out:st=${(len - fo).toFixed(3)}:d=${fo.toFixed(3)}:alpha=1`] : []),
          `setpts=PTS+${start.toFixed(3)}/TB`,
        ];
        filters.push(`[${k}:v]${chain.join(',')}[v${i}]`);
        filters.push(
          `[${last}][v${i}]overlay=x='${cx.toFixed(1)}-overlay_w/2':y='${cy.toFixed(1)}-overlay_h/2':enable='between(t,${start.toFixed(3)},${(start + len).toFixed(3)})':eof_action=pass[b${i}]`,
        );
        last = `b${i}`;
      });

      overlays.forEach((o, i) => {
        const match = /^data:image\/png;base64,(.+)$/.exec(String(o.png || ''));
        if (!match) return;
        const file = path.join(workDir, `text-${i}.png`);
        fs.writeFileSync(file, Buffer.from(match[1], 'base64'));
        const start = Math.max(0, n(o.start));
        const len = Math.max(0.05, n(o.end) - start);
        const fi = Math.min(n(o.fadeIn), len / 2);
        const fo = Math.min(n(o.fadeOut), len / 2);
        args.push('-loop', '1', '-t', len.toFixed(3), '-i', file);
        const k = input++;
        const chain = [
          'format=rgba',
          `fps=${fps}`,
          ...(fi > 0 ? [`fade=t=in:st=0:d=${fi.toFixed(3)}:alpha=1`] : []),
          ...(fo > 0 ? [`fade=t=out:st=${(len - fo).toFixed(3)}:d=${fo.toFixed(3)}:alpha=1`] : []),
          `setpts=PTS-STARTPTS+${start.toFixed(3)}/TB`,
        ];
        filters.push(`[${k}:v]${chain.join(',')}[t${i}]`);
        filters.push(
          `[${last}][t${i}]overlay=x=${Math.round(n(o.x))}:y=${Math.round(n(o.y))}:enable='between(t,${start.toFixed(3)},${(start + len).toFixed(3)})':eof_action=pass[o${i}]`,
        );
        last = `o${i}`;
      });
      filters.push(`[${last}]format=yuv420p[outv]`);

      audible.forEach((c, i) => {
        if (!files.get(c.url)?.hasAudio) return;
        const volume = Math.max(0, Math.min(4, n(c.volume, 1) * n(c.trackVolume, 1)));
        if (!volume) return;
        const k = inputIndex.get(c)!;
        const len = lenOf(c);
        const fi = Math.min(n(c.fadeIn), len / 2);
        const fo = Math.min(n(c.fadeOut), len / 2);
        const delay = Math.round(n(c.start) * 1000);
        const chain = [
          'asetpts=PTS-STARTPTS',
          ...this.atempo(this.speedOf(c)),
          `volume=${volume.toFixed(3)}`,
          ...(fi > 0 ? [`afade=t=in:st=0:d=${fi.toFixed(3)}`] : []),
          ...(fo > 0 ? [`afade=t=out:st=${(len - fo).toFixed(3)}:d=${fo.toFixed(3)}`] : []),
          `adelay=${delay}|${delay}`,
          'aformat=sample_rates=48000:channel_layouts=stereo',
        ];
        filters.push(`[${k}:a]${chain.join(',')}[a${i}]`);
        audio.push(`[a${i}]`);
      });
      if (audio.length) {
        filters.push(`${audio.join('')}amix=inputs=${audio.length}:normalize=0:dropout_transition=0,apad,atrim=0:${duration.toFixed(3)}[outa]`);
      }

      const output = path.join(workDir, 'render.mp4');
      await this.runFfmpeg([
        ...args,
        '-filter_complex', filters.join(';'),
        '-map', '[outv]',
        ...(audio.length ? ['-map', '[outa]', '-c:a', 'aac', '-b:a', '192k'] : ['-an']),
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(project?.quality === 'high' ? 18 : project?.quality === 'small' ? 27 : 21),
        '-pix_fmt', 'yuv420p', '-r', String(fps),
        '-t', duration.toFixed(3),
        '-movflags', '+faststart', '-y', output,
      ]);

      const buffer = fs.readFileSync(output);
      const name = `${String(project?.name || 'video').replace(/[^\w\- ]+/g, '').trim().slice(0, 60) || 'video'}.mp4`;
      const url = await this.store(buffer, name, 'video/mp4', owner);
      return { url, bytes: buffer.length, duration };
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }

  /**
   * The colour chain for a clip or adjustment layer. The editor's preview applies the
   * same operations in the same order (see colour.ts in the frontend):
   * eq (brightness, contrast, saturation) → channel gains (temperature, tint) →
   * a tone curve (shadows, highlights).
   */
  private colourFilters(c: RenderClip): string[] {
    const n = (v: unknown, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
    const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
    const out: string[] = [];
    const brightness = clamp(n(c.brightness), -1, 1);
    const contrast = clamp(n(c.contrast, 1), 0, 3);
    const saturation = clamp(n(c.saturation, 1), 0, 3);
    if (brightness || contrast !== 1 || saturation !== 1) {
      out.push(`eq=brightness=${brightness.toFixed(3)}:contrast=${contrast.toFixed(3)}:saturation=${saturation.toFixed(3)}`);
    }
    const g = colourGains(clamp(n(c.temperature), -1, 1), clamp(n(c.tint), -1, 1));
    if (g.r !== 1 || g.g !== 1 || g.b !== 1) {
      out.push(`colorchannelmixer=rr=${g.r.toFixed(4)}:gg=${g.g.toFixed(4)}:bb=${g.b.toFixed(4)}`);
    }
    const curve = toneCurve(clamp(n(c.shadows), -1, 1), clamp(n(c.highlights), -1, 1));
    if (curve) out.push(`curves=all='${curve.map(([x, y]) => `${x}/${y.toFixed(4)}`).join(' ')}'`);
    return out;
  }

  /**
   * Clean up a clip's sound and save it as a new audio file of the same length, so
   * the editor can swap it in without moving anything on the timeline.
   *
   *   denoise  steady background noise (hiss, hum, wind, fans) is reduced; the rest kept
   *   voice    everything outside the speech band is cut and what is left is gated and
   *            levelled, so music and ambience fall well back behind the speaker
   *
   * Both are signal processing (FFT noise reduction, filters, a gate), not a trained
   * source-separation model, so music under speech is reduced rather than removed.
   */
  async enhanceAudio(
    sourceUrl: string,
    mode: 'denoise' | 'voice',
    owner?: MediaOwner,
  ): Promise<{ url: string; duration: number }> {
    if (!sourceUrl) throw new BadRequestException('Give the url of a clip.');
    if (mode !== 'denoise' && mode !== 'voice') throw new BadRequestException('Mode must be denoise or voice.');
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'soocify-audio-'));
    try {
      const source = await this.download(sourceUrl, workDir);
      const info = await this.runFfmpegCapturingStderr(['-i', source]);
      if (!/Stream #\S+.*Audio:/.test(info)) throw new BadRequestException('This clip has no sound to clean up.');
      const chain =
        mode === 'denoise'
          ? ['highpass=f=60', 'afftdn=nr=20:nf=-35:tn=1', 'anlmdn=s=0.0005']
          : [
              'highpass=f=100',
              'lowpass=f=7000',
              'afftdn=nr=28:nf=-30:tn=1',
              'agate=threshold=0.015:ratio=3:attack=5:release=250',
              'acompressor=threshold=0.125:ratio=3:attack=5:release=120',
              'dynaudnorm=f=200:g=15',
            ];
      const output = path.join(workDir, 'clean.m4a');
      await this.runFfmpeg(['-i', source, '-vn', '-af', chain.join(','), '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-y', output]);
      const buffer = fs.readFileSync(output);
      const duration = await this.duration(output);
      const url = await this.store(buffer, mode === 'voice' ? 'voice.m4a' : 'clean.m4a', 'audio/mp4', owner);
      return { url, duration };
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }

  private speedOf(c: RenderClip): number {
    return Math.min(4, Math.max(0.25, Number(c.speed) || 1));
  }

  /** atempo only takes 0.5–2, so larger changes are chained. */
  private atempo(speed: number): string[] {
    const out: string[] = [];
    let s = speed;
    while (s > 2) { out.push('atempo=2'); s /= 2; }
    while (s < 0.5) { out.push('atempo=0.5'); s /= 0.5; }
    if (Math.abs(s - 1) > 0.001) out.push(`atempo=${s.toFixed(4)}`);
    return out;
  }

  private hexColour(value: unknown): string {
    const hex = String(value || '#000000').trim();
    return /^#[0-9a-f]{6}$/i.test(hex) ? `0x${hex.slice(1)}` : '0x000000';
  }

  /** Sort, clamp to the clip, drop slivers and merge overlaps. At most 200 ranges. */
  private normaliseRanges(keep: { start: number; end: number }[], total: number) {
    const limit = total > 0 ? total : Number.POSITIVE_INFINITY;
    const sorted = (Array.isArray(keep) ? keep : [])
      .map((r) => ({ start: Math.max(0, Number(r?.start) || 0), end: Math.min(limit, Number(r?.end) || 0) }))
      .filter((r) => r.end - r.start >= 0.05)
      .sort((a, b) => a.start - b.start);
    const merged: { start: number; end: number }[] = [];
    for (const r of sorted) {
      const last = merged[merged.length - 1];
      if (last && r.start <= last.end + 0.02) last.end = Math.max(last.end, r.end);
      else merged.push({ ...r });
    }
    if (merged.length > 200) throw new BadRequestException('Too many cuts in one clip (200 at most).');
    return merged;
  }

  /**
   * A still to use as the cover.
   *
   * The first frame is the default almost everywhere and is almost always the worst
   * one — a fade-in, a blurred pan, or black. Letting somebody pick the second is
   * the cheapest reach improvement in the whole editor.
   */
  async coverFrame(sourceUrl: string, atSeconds = 0): Promise<{ url: string }> {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'soocify-cover-'));

    try {
      const source = await this.download(sourceUrl, workDir);
      const output = path.join(workDir, 'cover.jpg');

      await this.runFfmpeg([
        // Before -i, so ffmpeg seeks rather than decoding everything up to that point.
        '-ss',
        this.timecode(Math.max(atSeconds, 0)),
        '-i',
        source,
        '-frames:v',
        '1',
        '-q:v',
        '3',
        '-y',
        output,
      ]);

      const buffer = fs.readFileSync(output);
      return { url: await this.store(buffer, 'cover.jpg', 'image/jpeg') };
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }

  /**
   * A strip of stills for the trim handles to sit over.
   *
   * Without these the in and out points are two numbers in a box, and finding the
   * moment a clip should start means scrubbing the whole thing.
   */
  async filmstrip(sourceUrl: string, count = 8): Promise<{ urls: string[] }> {
    const frames = Math.min(Math.max(count, 2), 16);
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'soocify-strip-'));

    try {
      const source = await this.download(sourceUrl, workDir);
      const duration = await this.duration(source);
      const step = duration / frames;

      const urls: string[] = [];

      for (let index = 0; index < frames; index += 1) {
        const output = path.join(workDir, `frame-${index}.jpg`);

        await this.runFfmpeg([
          '-ss',
          this.timecode(index * step),
          '-i',
          source,
          '-frames:v',
          '1',
          // Small on purpose: these are 80px wide in the interface, and a strip of
          // full-size stills is several megabytes to show a scrubber.
          '-vf',
          'scale=160:-2',
          '-q:v',
          '6',
          '-y',
          output,
        ]);

        urls.push(await this.store(fs.readFileSync(output), `frame-${index}.jpg`, 'image/jpeg'));
      }

      return { urls };
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }

  // ---------------------------------------------------------------------------

  private trimArgs(request: TrimRequest): string[] {
    const args: string[] = [];

    // Both before -i: ffmpeg then seeks to the start instead of decoding and
    // discarding everything before it, which on a long upload is most of the work.
    if (request.start !== undefined) args.push('-ss', this.timecode(request.start));
    if (request.end !== undefined) args.push('-to', this.timecode(request.end));

    return args;
  }

  /** ffmpeg accepts seconds, but HH:MM:SS.mmm is what a person reads in a log. */
  private timecode(seconds: number): string {
    const safe = Math.max(seconds, 0);
    const hours = Math.floor(safe / 3600);
    const minutes = Math.floor((safe % 3600) / 60);
    const rest = safe % 60;

    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${rest
      .toFixed(3)
      .padStart(6, '0')}`;
  }

  private async duration(file: string): Promise<number> {
    // ffprobe is not bundled with ffmpeg-static, so the duration comes from ffmpeg's
    // own report on stderr rather than adding a second binary to the image.
    const output = await this.runFfmpegCapturingStderr(['-i', file]);
    const match = output.match(/Duration:\s*(\d+):(\d+):([\d.]+)/);

    if (!match) return 10;

    return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  }

  /** Public so CaptionsService can reuse it: one downloader, one set of rules. */
  async download(source: string, workDir: string): Promise<string> {
    if (!source) throw new BadRequestException('No video to work from.');

    // Never read arbitrary server filesystem paths from caller input (prevents LFI).
    if (!/^https?:\/\//i.test(source)) {
      throw new BadRequestException('Video source must be a valid http(s) URL.');
    }

    const file = path.join(workDir, `source-${randomUUID()}`);

    try {
      const response = await axios.get(source, {
        ...publicFetchOptions(source),
        responseType: 'arraybuffer',
        timeout: 60_000,
        // 500MB would exhaust a small container before ffmpeg ever ran.
        maxContentLength: 200 * 1024 * 1024,
      });

      fs.writeFileSync(file, Buffer.from(response.data));
      return file;
    } catch (error) {
      throw new BadRequestException('Could not read the video source.');
    }
  }

  async store(buffer: Buffer, name: string, mimetype: string, owner?: MediaOwner): Promise<string> {
    const stored = await this.mediaService.uploadFile({
      buffer,
      originalname: owner ? name : `${randomUUID()}-${name}`,
      mimetype,
      size: buffer.length,
    } as Express.Multer.File, owner);

    return stored.url;
  }

  runFfmpeg(args: string[]): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = spawn(ffmpegPath as string, args, { stdio: ['ignore', 'ignore', 'pipe'] });

      let stderr = '';
      child.stderr?.on('data', chunk => {
        stderr += String(chunk);
        if (stderr.length > 8000) stderr = stderr.slice(-8000);
      });

      // A hung encode holds a CPU and a temp directory indefinitely. Killing it is
      // the difference between one failed render and a box that needs restarting.
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new BadRequestException('The render took too long and was stopped.'));
      }, VideoEditorService.RENDER_TIMEOUT_MS);

      child.on('error', error => {
        clearTimeout(timer);
        reject(new BadRequestException(getErrorMessage(error)));
      });

      child.on('close', code => {
        clearTimeout(timer);
        if (code === 0) return resolve();

        this.logger.error(`ffmpeg exited ${code}: ${stderr.slice(-1200)}`);
        reject(new BadRequestException('The video could not be rendered.'));
      });
    });
  }

  /** ffmpeg reports metadata on stderr and exits non-zero with no output file. */
  private runFfmpegCapturingStderr(args: string[]): Promise<string> {
    return new Promise(resolve => {
      const child = spawn(ffmpegPath as string, args, { stdio: ['ignore', 'ignore', 'pipe'] });

      let stderr = '';
      child.stderr?.on('data', chunk => (stderr += String(chunk)));
      child.on('error', () => resolve(''));
      child.on('close', () => resolve(stderr));
    });
  }
}

/** Channel gains for temperature (warm +, cool −) and tint (magenta +, green −). Mirrors colour.ts. */
export function colourGains(temperature: number, tint: number) {
  return {
    r: Math.max(0, 1 + 0.25 * temperature + 0.06 * tint),
    g: Math.max(0, 1 - 0.18 * tint),
    b: Math.max(0, 1 - 0.25 * temperature + 0.06 * tint),
  };
}

/** Tone-curve points for shadows/highlights (−1 … 1), or null when flat. Mirrors colour.ts. */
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

export interface RenderClip {
  kind: 'video' | 'image' | 'audio' | 'adjustment';
  /** Empty for adjustment layers. */
  url: string;
  start: number;
  in: number;
  out: number;
  speed?: number;
  /** The audio track's volume, multiplied into the clip's. */
  trackVolume?: number;
  volume?: number;
  muted?: boolean;
  fadeIn?: number;
  fadeOut?: number;
  layer?: number;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  rotation?: number;
  opacity?: number;
  brightness?: number;
  contrast?: number;
  saturation?: number;
  temperature?: number;
  tint?: number;
  shadows?: number;
  highlights?: number;
  /** Adjustment layers: how strongly they apply, 0 … 1. */
  intensity?: number;
}

export interface RenderOverlay {
  png: string;
  x: number;
  y: number;
  start: number;
  end: number;
  fadeIn?: number;
  fadeOut?: number;
}

export interface RenderProject {
  name?: string;
  width: number;
  height: number;
  fps?: number;
  background?: string;
  duration?: number;
  quality?: 'high' | 'standard' | 'small';
  clips: RenderClip[];
  overlays?: RenderOverlay[];
}
