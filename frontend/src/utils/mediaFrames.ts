/**
 * Client-side visual frame extraction for multimodal AI post composition.
 *
 * Resizes attached images and extracts key frames from attached videos right in the
 * browser before the post is uploaded, keeping payloads compact (~60–120 KB per frame)
 * so AI can "see" the photo or video and write accurate, on-brand captions & hashtags.
 */

// Small on purpose: the model reads tone and subject, and every extra pixel tile is billed as tokens.
const MAX_EDGE = 512;
const JPEG_QUALITY = 0.8;

function drawScaled(source: HTMLImageElement | HTMLVideoElement, w: number, h: number): string | null {
  if (!w || !h) return null;
  const scale = Math.min(1, MAX_EDGE / Math.max(w, h));
  const targetW = Math.max(1, Math.round(w * scale));
  const targetH = Math.max(1, Math.round(h * scale));
  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(source, 0, 0, targetW, targetH);
  return canvas.toDataURL('image/jpeg', JPEG_QUALITY);
}

async function imageFileToDataUrl(file: File): Promise<string | null> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = url;
    });
    return drawScaled(img, img.naturalWidth, img.naturalHeight);
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function videoFileToFrameDataUrls(file: File, maxFrames = 3): Promise<string[]> {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.crossOrigin = 'anonymous';
  video.src = url;

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('video metadata timeout')), 8000);
      video.onloadedmetadata = () => {
        window.clearTimeout(timer);
        resolve();
      };
      video.onerror = () => {
        window.clearTimeout(timer);
        reject(new Error('video load error'));
      };
    });

    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    const fractions =
      duration <= 2 || maxFrames <= 1
        ? [0.25]
        : maxFrames === 2
          ? [0.2, 0.7]
          : [0.15, 0.5, 0.85];

    const frames: string[] = [];
    for (const fraction of fractions) {
      const targetTime = Math.min(Math.max(0.1, duration * fraction), Math.max(0.1, duration - 0.1));
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, 2500);
        const onSeeked = () => {
          window.clearTimeout(timer);
          video.removeEventListener('seeked', onSeeked);
          resolve();
        };
        video.addEventListener('seeked', onSeeked);
        try {
          video.currentTime = duration > 0 ? targetTime : 0;
        } catch {
          window.clearTimeout(timer);
          video.removeEventListener('seeked', onSeeked);
          resolve();
        }
      });

      const frame = drawScaled(video, video.videoWidth, video.videoHeight);
      if (frame) frames.push(frame);
    }

    return frames;
  } catch {
    return [];
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

/**
 * Extracts up to 4 compact JPEG data URLs from pending media files (images or video frames).
 */
export async function extractMediaFramesForAi(
  pendingMedia: Array<{ file: File }>,
): Promise<string[]> {
  if (!pendingMedia.length) return [];

  const firstVideo = pendingMedia.find((item) => item.file.type.startsWith('video/'));
  if (firstVideo) {
    return videoFileToFrameDataUrls(firstVideo.file, 3);
  }

  const images = pendingMedia
    .filter((item) => item.file.type.startsWith('image/'))
    .slice(0, 4);

  const results = await Promise.all(images.map((item) => imageFileToDataUrl(item.file)));
  return results.filter((d): d is string => Boolean(d));
}
