/**
 * Audio peaks for timeline waveforms, decoded once per media file and kept in memory.
 *
 * Decoded at a low sample rate: a waveform only needs the loudness envelope, and a
 * ten-minute clip then takes a few MB instead of hundreds.
 */
import { safeObjectUrl } from '../shared';

export const PEAKS_PER_SECOND = 50;
const cache = new Map<string, Promise<Float32Array | null>>();

/** Peak loudness (0 … 1) per 1/50 s of the source, or null when it has no sound. */
export function audioPeaks(url: string): Promise<Float32Array | null> {
  let pending = cache.get(url);
  if (!pending) {
    pending = decode(url).catch(() => null);
    cache.set(url, pending);
  }
  return pending;
}

async function decode(url: string): Promise<Float32Array | null> {
  if (typeof OfflineAudioContext === 'undefined') return null;
  const src = await safeObjectUrl(url);
  const data = await (await fetch(src)).arrayBuffer();
  const ctx = new OfflineAudioContext(1, 1, 8000);
  const audio = await ctx.decodeAudioData(data);
  const step = Math.max(1, Math.floor(audio.sampleRate / PEAKS_PER_SECOND));
  const count = Math.ceil(audio.length / step);
  const peaks = new Float32Array(count);
  const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
  let loudest = 0;
  for (let i = 0; i < count; i++) {
    let max = 0;
    for (const ch of channels) {
      for (let j = i * step, end = Math.min(ch.length, j + step); j < end; j++) {
        const v = Math.abs(ch[j]);
        if (v > max) max = v;
      }
    }
    peaks[i] = max;
    if (max > loudest) loudest = max;
  }
  // Silence (a video with an empty audio track) counts as no sound.
  if (loudest < 0.002) return null;
  for (let i = 0; i < count; i++) peaks[i] = Math.min(1, peaks[i] / loudest);
  return peaks;
}
