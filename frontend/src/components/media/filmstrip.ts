/**
 * Frames sampled from a clip, for the strip under the trim handles.
 *
 * Two numbers over a bare slider tell you nothing about where a cut lands. A row
 * of frames is the difference between trimming by eye and trimming by guesswork,
 * and it is the one part of a timeline editor worth having without the timeline.
 *
 * Sampled in the browser rather than asked of the server: the file is already
 * here, and uploading it to get pictures of it back would be slower than
 * decoding it.
 */

export interface Filmstrip {
  /** Data URLs, evenly spaced across the clip. */
  frames: string[];
  duration: number;
}

const FRAME_WIDTH = 96;

/**
 * Seeks through the clip grabbing frames.
 *
 * Sequential on purpose. A video element has one playhead, so overlapping seeks
 * do not overlap — they cancel, and the frames come back wrong or not at all.
 */
export async function sampleFilmstrip(
  url: string,
  count = 10,
  signal?: AbortSignal,
): Promise<Filmstrip> {
  const video = document.createElement('video');
  video.src = url;
  video.muted = true;
  video.preload = 'auto';

  await new Promise<void>((resolve, reject) => {
    video.addEventListener('loadeddata', () => resolve(), { once: true });
    video.addEventListener('error', () => reject(new Error('Could not read that video.')), {
      once: true,
    });
  });

  const duration = video.duration || 0;
  if (!duration || !video.videoWidth) return { frames: [], duration };

  const canvas = document.createElement('canvas');
  canvas.width = FRAME_WIDTH;
  canvas.height = Math.max(1, Math.round((FRAME_WIDTH * video.videoHeight) / video.videoWidth));
  const ctx = canvas.getContext('2d');
  if (!ctx) return { frames: [], duration };

  const frames: string[] = [];

  for (let index = 0; index < count; index += 1) {
    if (signal?.aborted) break;

    // Sampled at the middle of each slice rather than at its edge: the first
    // frame of a clip is often a black fade-in, which would make the strip open
    // on an empty square.
    const at = (duration * (index + 0.5)) / count;

    try {
      await seek(video, at);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      frames.push(canvas.toDataURL('image/jpeg', 0.6));
    } catch {
      // A frame that will not decode leaves a gap rather than failing the strip.
      break;
    }
  }

  video.removeAttribute('src');
  video.load();

  return { frames, duration };
}

function seek(video: HTMLVideoElement, to: number): Promise<void> {
  return new Promise((resolve, reject) => {
    // Some files never fire `seeked` on the very last frame; a timeout keeps one
    // bad seek from hanging the whole strip.
    const timer = window.setTimeout(() => reject(new Error('seek timed out')), 3000);
    video.addEventListener(
      'seeked',
      () => {
        window.clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
    video.currentTime = Math.min(to, Math.max(0, video.duration - 0.05));
  });
}

/**
 * The frame most worth using as a cover.
 *
 * Scored on the spread of luminance — a flat frame is a fade, a blur or a wall,
 * and a black one costs more reach than any filter wins back. Cheap enough to
 * run over a dozen samples while someone is still choosing a crop.
 */
export async function pickCoverFrame(
  url: string,
  from: number,
  to: number,
  samples = 12,
): Promise<number> {
  const video = document.createElement('video');
  video.src = url;
  video.muted = true;
  video.preload = 'auto';

  await new Promise<void>((resolve, reject) => {
    video.addEventListener('loadeddata', () => resolve(), { once: true });
    video.addEventListener('error', () => reject(new Error('Could not read that video.')), {
      once: true,
    });
  });

  // Small: this is a statistic, not a picture, and a 64px frame gives the same
  // answer as a full one for a fraction of the decode.
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = Math.max(
    1,
    Math.round((64 * (video.videoHeight || 1)) / (video.videoWidth || 1)),
  );
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return from;

  let best = from;
  let bestScore = -1;

  for (let index = 0; index < samples; index += 1) {
    const at = from + ((to - from) * (index + 0.5)) / samples;
    try {
      await seek(video, at);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const score = contrast(ctx.getImageData(0, 0, canvas.width, canvas.height));
      if (score > bestScore) {
        bestScore = score;
        best = at;
      }
    } catch {
      break;
    }
  }

  video.removeAttribute('src');
  video.load();

  return best;
}

/** Standard deviation of luminance, 0–255. */
function contrast(image: ImageData): number {
  const { data } = image;
  let sum = 0;
  let sumSquares = 0;
  const pixels = data.length / 4;

  for (let i = 0; i < data.length; i += 4) {
    // Rec. 601 luma: the eye weights green far above blue, and an unweighted
    // average rates a green frame and a blue one as equally bright.
    const luma = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    sum += luma;
    sumSquares += luma * luma;
  }

  const mean = sum / pixels;
  return Math.sqrt(Math.max(0, sumSquares / pixels - mean * mean));
}
