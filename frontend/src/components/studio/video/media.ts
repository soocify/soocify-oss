import { safeObjectUrl } from '../shared';
import type { MediaRef } from './model';
import { uid } from './model';

/** Read duration, size and a thumbnail for a media URL. */
export async function probeMedia(url: string, name: string, kind: MediaRef['kind']): Promise<MediaRef> {
  const src = await safeObjectUrl(url);
  const ref: MediaRef = { id: uid(), url, name, kind, duration: 0, width: 0, height: 0 };

  if (kind === 'image') {
    const img = new Image();
    img.src = src;
    await img.decode().catch(() => undefined);
    ref.width = img.naturalWidth || 1080;
    ref.height = img.naturalHeight || 1080;
    ref.duration = 4;
    ref.thumb = thumbFrom(img, ref.width, ref.height);
    return ref;
  }

  const el = document.createElement(kind === 'audio' ? 'audio' : 'video') as HTMLVideoElement;
  el.preload = 'auto';
  el.muted = true;
  el.src = src;
  await new Promise<void>((resolve) => {
    el.onloadedmetadata = () => resolve();
    el.onerror = () => resolve();
    setTimeout(resolve, 15000);
  });
  ref.duration = Number.isFinite(el.duration) ? el.duration : 0;
  if (kind === 'video') {
    ref.width = el.videoWidth || 1080;
    ref.height = el.videoHeight || 1920;
    try {
      el.currentTime = Math.min(0.5, (ref.duration || 1) / 3);
      await new Promise<void>((resolve) => {
        el.onseeked = () => resolve();
        setTimeout(resolve, 4000);
      });
      ref.thumb = thumbFrom(el, ref.width, ref.height);
    } catch {
      /* no thumbnail */
    }
  }
  return ref;
}

function thumbFrom(source: CanvasImageSource, w: number, h: number): string | undefined {
  try {
    const canvas = document.createElement('canvas');
    canvas.height = 72;
    canvas.width = Math.max(1, Math.round((72 * w) / Math.max(1, h)));
    canvas.getContext('2d')!.drawImage(source, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.6);
  } catch {
    return undefined;
  }
}

export const kindOfMime = (mime: string | null | undefined, name = ''): MediaRef['kind'] | null => {
  const m = (mime || '').toLowerCase();
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('audio/')) return 'audio';
  if (/\.(mp4|mov|webm|m4v)$/i.test(name)) return 'video';
  if (/\.(png|jpe?g|gif|webp)$/i.test(name)) return 'image';
  if (/\.(mp3|wav|m4a|aac|ogg)$/i.test(name)) return 'audio';
  return null;
};
