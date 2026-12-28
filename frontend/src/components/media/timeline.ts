import { FFmpeg } from '@/vendor/ffmpeg';
import { fetchFile } from '@ffmpeg/util';
import { getFFmpeg, AudioTrack, CRF } from './videoTrim';
import { lookFor, adjustmentsToFfmpeg } from './looks';
import { TRANSITIONS, TransitionKey } from './transitions';

/**
 * Several clips, joined into one.
 *
 * The thing a single-clip trimmer cannot do at all, and the reason people open
 * a separate editor before they open this one. Everything else in the editor —
 * looks, text, captions, brand — operates on the result of this.
 *
 * Two ways to put two clips together, and the graph uses both:
 *
 *   concat  is a hard cut. No overlap, no re-timing, cheapest of the two.
 *   xfade   overlaps them, so the join costs `duration` seconds of total length
 *           and both clips are decoded across the overlap.
 *
 * Folding left over the clips and picking per gap means a cut between two of
 * them and a wipe between the next two is one graph, not a special case.
 */

export interface TimelineClip {
  file: File;
  /** Seconds into this clip. undefined means from the start / to the end. */
  start?: number;
  end?: number;
  /** Playback rate for this clip alone. */
  speed?: number;
  /** How this clip arrives, i.e. the join with the clip before it. */
  transition?: TransitionKey;
  /** Whether to keep this clip's own sound. */
  muted?: boolean;
}

export interface TimelineOptions {
  /** Output frame ratio. Every clip is cropped to fill it. */
  aspect: number;
  /** Output height. Width follows the ratio. */
  height: number;
  quality?: 'high' | 'balanced' | 'small';
  look?: string;
  adjustments?: { brightness: number; contrast: number; saturation: number };
  /** A bed under the whole thing. */
  audio?: AudioTrack | null;
}

/** Long enough to register, short enough not to eat the shot. */
export const TRANSITION_SECONDS = 0.5;

const FPS = 30;

/**
 * Everything the join needs to know about a clip before the graph is built.
 *
 * Read with a video element rather than asked of ffmpeg: the browser has
 * already decoded the header to show a thumbnail, and probing inside wasm means
 * a second pass over every file.
 */
export async function clipDuration(file: File): Promise<number> {
  const url = URL.createObjectURL(file);
  try {
    const video = document.createElement('video');
    video.src = url;
    video.preload = 'metadata';
    await new Promise<void>((resolve, reject) => {
      video.addEventListener('loadedmetadata', () => resolve(), { once: true });
      video.addEventListener('error', () => reject(new Error('Could not read that clip.')), {
        once: true,
      });
    });
    return video.duration || 0;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** The finished length, accounting for trims, speeds and overlapping joins. */
export function timelineLength(clips: TimelineClip[], durations: number[]): number {
  let total = 0;

  clips.forEach((clip, index) => {
    const source = durations[index] || 0;
    const start = clip.start ?? 0;
    const end = clip.end ?? source;
    const speed = clip.speed && clip.speed > 0 ? clip.speed : 1;

    total += Math.max(0, end - start) / speed;

    // An overlapping join gives back the time the two clips share.
    if (index > 0 && clip.transition && clip.transition !== 'cut') {
      total -= TRANSITION_SECONDS;
    }
  });

  return Math.max(0, total);
}

export async function renderTimeline(
  clips: TimelineClip[],
  options: TimelineOptions,
  onProgress?: (ratio: number) => void,
): Promise<File> {
  if (clips.length < 2) {
    throw new Error('A timeline needs at least two clips.');
  }
  if (clips.length > 12) {
    // Not an ffmpeg limit — a memory one. Every clip in an xfade chain is
    // decoded in the same wasm heap, and a browser tab has a fixed amount.
    throw new Error('Twelve clips is the most this can join in one pass.');
  }

  const instance = await getFFmpeg(onProgress);

  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  const height = even(options.height);
  const width = even(height * options.aspect);

  const names: string[] = [];
  const durations: number[] = [];

  for (const [index, clip] of clips.entries()) {
    const extension = (clip.file.name.match(/\.([^.]+)$/)?.[1] || 'mp4').toLowerCase();
    const name = `clip-${index}.${extension}`;
    await instance.writeFile(name, await fetchFile(clip.file));
    names.push(name);
    durations.push(await clipDuration(clip.file));
  }

  const bedName = options.audio
    ? `bed.${(options.audio.file.name.match(/\.([^.]+)$/)?.[1] || 'mp3').toLowerCase()}`
    : null;
  if (options.audio && bedName) {
    await instance.writeFile(bedName, await fetchFile(options.audio.file));
  }

  const graph: string[] = [];
  const lengths: number[] = [];

  /*
   * Normalising every clip to the same shape before anything is joined.
   *
   * concat and xfade both refuse inputs that disagree on dimensions, pixel
   * format, frame rate or sample aspect — and clips from two phones disagree on
   * all four. `setsar=1` is the one people forget: two 1080×1920 clips with
   * different sample aspect ratios are, as far as the filter is concerned, two
   * different sizes.
   */
  clips.forEach((clip, index) => {
    const source = durations[index] || 0;
    const start = clip.start ?? 0;
    const end = clip.end ?? source;
    const speed = clip.speed && clip.speed > 0 ? clip.speed : 1;
    lengths.push(Math.max(0, end - start) / speed);

    const video = [
      `trim=start=${start.toFixed(3)}:end=${end.toFixed(3)}`,
      // Timestamps have to restart at zero after a trim, or the join places the
      // clip wherever it sat in its own source.
      'setpts=PTS-STARTPTS',
      ...(speed === 1 ? [] : [`setpts=${(1 / speed).toFixed(6)}*PTS`]),
      `scale=${width}:${height}:force_original_aspect_ratio=increase`,
      `crop=${width}:${height}`,
      `fps=${FPS}`,
      'setsar=1',
      'format=yuv420p',
    ];

    graph.push(`[${index}:v]${video.join(',')}[v${index}]`);

    /*
     * Audio, always produced — even for a clip that has none.
     *
     * A graph that takes [n:a] from a silent clip fails outright, and phone
     * screen recordings and exported renders frequently have no audio stream.
     * Rather than branching the whole graph on it, every clip contributes a
     * track: its own, or silence of the same length. The join then has one
     * shape regardless of what was handed to it.
     */
    if (clip.muted) {
      graph.push(
        `anullsrc=channel_layout=stereo:sample_rate=44100,` +
          `atrim=duration=${lengths[index].toFixed(3)},asetpts=PTS-STARTPTS[a${index}]`,
      );
    } else {
      graph.push(
        `[${index}:a]atrim=start=${start.toFixed(3)}:end=${end.toFixed(3)},` +
          `asetpts=PTS-STARTPTS,aresample=44100,aformat=channel_layouts=stereo[a${index}]`,
      );
    }
  });

  // Fold the clips together, one join at a time.
  let videoLabel = '[v0]';
  let audioLabel = '[a0]';
  let elapsed = lengths[0];

  for (let index = 1; index < clips.length; index += 1) {
    const transition = clips[index].transition ?? 'cut';
    const nextVideo = `[vj${index}]`;
    const nextAudio = `[aj${index}]`;

    if (transition === 'cut' || !TRANSITIONS[transition]) {
      graph.push(`${videoLabel}[v${index}]concat=n=2:v=1:a=0${nextVideo}`);
      graph.push(`${audioLabel}[a${index}]concat=n=2:v=0:a=1${nextAudio}`);
      elapsed += lengths[index];
    } else {
      // The overlap starts this far before the end of what has been joined so
      // far — not at a fixed multiple of clip length, because the clips are
      // different lengths.
      const offset = Math.max(0, elapsed - TRANSITION_SECONDS);

      graph.push(
        `${videoLabel}[v${index}]xfade=transition=${TRANSITIONS[transition].xfade}:` +
          `duration=${TRANSITION_SECONDS}:offset=${offset.toFixed(3)}${nextVideo}`,
      );
      // The sound crossfades with the picture. A hard audio cut under a
      // dissolving image is the single most obvious sign of an automated join.
      graph.push(
        `${audioLabel}[a${index}]acrossfade=d=${TRANSITION_SECONDS}:c1=tri:c2=tri${nextAudio}`,
      );
      elapsed += lengths[index] - TRANSITION_SECONDS;
    }

    videoLabel = nextVideo;
    audioLabel = nextAudio;
  }

  // The grade goes on the joined result, so every clip is graded the same. Doing
  // it per clip would apply the look before the crossfades and make each join a
  // fade between two slightly different versions of the same grade.
  const colour: string[] = [];
  const look = lookFor(options.look ?? 'none');
  if (look.ffmpeg) colour.push(look.ffmpeg);
  if (options.adjustments) {
    const eq = adjustmentsToFfmpeg(options.adjustments);
    if (eq) colour.push(eq);
  }

  if (colour.length) {
    graph.push(`${videoLabel}${colour.join(',')}[vout]`);
    videoLabel = '[vout]';
  }

  // A bed replaces the clips' own sound rather than mixing under it: with music
  // chosen for a whole sequence, the handling noise from six phone clips
  // underneath it is not atmosphere.
  if (options.audio && bedName) {
    const bedIndex = clips.length;
    graph.push(`[${bedIndex}:a]volume=${options.audio.volume.toFixed(2)}[bed]`);

    if (options.audio.mode === 'mix') {
      graph.push(
        `${audioLabel}volume=${options.audio.originalVolume.toFixed(2)}[orig]`,
        `[orig][bed]amix=inputs=2:duration=first:dropout_transition=0[aout]`,
      );
    } else {
      graph.push(`[bed]anull[aout]`);
    }
    audioLabel = '[aout]';
  }

  const output = 'timeline.mp4';

  await instance.exec([
    ...names.flatMap((name) => ['-i', name]),
    ...(bedName ? ['-i', bedName] : []),
    '-filter_complex', graph.join(';'),
    '-map', videoLabel,
    '-map', audioLabel,
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-crf', CRF[options.quality ?? 'balanced'],
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-b:a', '160k',
    // Cut to the picture: a bed longer than the sequence would otherwise leave
    // seconds of music over nothing.
    '-shortest',
    '-movflags', '+faststart',
    output,
  ]);

  const data = await instance.readFile(output);

  for (const name of names) await instance.deleteFile(name).catch(() => undefined);
  if (bedName) await instance.deleteFile(bedName).catch(() => undefined);
  await instance.deleteFile(output).catch(() => undefined);

  const bytes = data as Uint8Array;
  const blob = new Blob([bytes.slice().buffer], { type: 'video/mp4' });
  return new File([blob], 'sequence.mp4', { type: 'video/mp4' });
}
