/**
 * Captions from your own script: the transcription supplies the timing, the script
 * supplies the words. Speech recognition gets names, slang and less common languages
 * wrong; a script someone wrote does not, so each script word takes the time of the
 * spoken word it lines up with.
 */

import api from '@/services/api';
import { CAPTION_STYLES, Clip, MediaRef, Project, Track, textClip, uid } from './model';

export type TimedWord = { start: number; end: number; text: string };

/** Transcribe a clip's speech into timed words (source-time seconds). */
export async function transcribeMedia(media: MediaRef, language = ''): Promise<TimedWord[]> {
  const res: any = await api.transcribeCaptions(media.url, language || undefined);
  const data = res.data || {};
  let words: TimedWord[] = Array.isArray(data.words) ? data.words : [];
  if (!words.length && Array.isArray(data.cues)) {
    words = data.cues.flatMap((cue: TimedWord) => {
      const parts = String(cue.text || '').split(/\s+/).filter(Boolean);
      const step = (cue.end - cue.start) / Math.max(1, parts.length);
      return parts.map((text, i) => ({ start: cue.start + i * step, end: cue.start + (i + 1) * step, text }));
    });
  }
  if (!words.length) throw new Error('No speech was found in this clip.');
  return words;
}

/** The Captions text track, created at the top if there is none. */
export function captionTrack(p: Project): { tracks: Track[]; id: string } {
  const existing = p.tracks.find((t) => t.kind === 'text' && t.name === 'Captions');
  if (existing) return { tracks: p.tracks, id: existing.id };
  const track: Track = { id: uid(), kind: 'text', name: 'Captions', muted: false, hidden: false, locked: false };
  return { tracks: [track, ...p.tracks], id: track.id };
}

/**
 * Timed caption clips for every clip of `mediaId` (so cuts and speed changes are
 * respected), replacing the captions already on the Captions track.
 */
export function captionsIn(p: Project, mediaId: string, words: TimedWord[], perCaption = 3, styleId = CAPTION_STYLES[0].id): Project {
  const preset = CAPTION_STYLES.find((s) => s.id === styleId) || CAPTION_STYLES[0];
  const { tracks, id } = captionTrack(p);
  const clips: Clip[] = [];
  // A video and its separated sound are one source: caption it once, from the sound.
  const hasSound = (v: Clip) => !!v.link && p.clips.some((c) => c.link === v.link && c.kind === 'audio' && c.mediaId === v.mediaId);
  for (const source of p.clips.filter((c) => c.mediaId === mediaId && !(c.kind === 'video' && hasSound(c)))) {
    const inside = words.filter((w) => w.start >= source.in - 0.01 && w.end <= source.out + 0.05);
    for (let i = 0; i < inside.length; ) {
      const group: TimedWord[] = [];
      while (i < inside.length && group.length < perCaption) {
        group.push(inside[i]);
        i++;
        if (/[.!?]$/.test(group[group.length - 1].text)) break;
        if (i < inside.length && inside[i].start - inside[i - 1].end > 0.6) break;
      }
      const start = source.start + (group[0].start - source.in) / source.speed;
      const end = source.start + (Math.min(group[group.length - 1].end, source.out) - source.in) / source.speed;
      if (end - start < 0.05) continue;
      const clip = textClip(id, Math.max(0, start), null, group.map((w) => w.text).join(' '));
      clip.out = end - start;
      clip.caption = true;
      clip.transform.y = 0.78;
      clip.text = { ...clip.text!, ...preset.style, maxWidth: 0.8 };
      clips.push(clip);
    }
  }
  const kept = p.clips.filter((c) => !(c.caption && c.trackId === id));
  return { ...p, tracks, clips: [...kept, ...clips] };
}

const norm = (t: string) => t.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '');

/** Edit distance between two short words, as a 0 … 1 dissimilarity. */
function distance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a || !b) return 1;
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length] / Math.max(a.length, b.length);
}

/**
 * Give each word of `script` a time from `spoken`, by aligning the two word lists
 * (fewest substitutions, insertions and deletions, with similar words cheap to
 * substitute). Script words with no spoken partner are spread between their neighbours.
 */
export function alignScript(spoken: TimedWord[], script: string): TimedWord[] {
  const words = script.split(/\s+/).filter(Boolean);
  if (!words.length || !spoken.length) return [];
  const a = words.map(norm);
  const b = spoken.map((w) => norm(w.text));
  const n = a.length;
  const m = b.length;
  if (n * m > 9_000_000) throw new Error('That script is too long to line up in one go. Split the video or the script.');
  const W = m + 1;
  const cost = new Float32Array((n + 1) * W);
  const move = new Uint8Array((n + 1) * W); // 1 diagonal, 2 skip script word, 3 skip spoken word
  for (let i = 1; i <= n; i++) {
    cost[i * W] = i;
    move[i * W] = 2;
  }
  for (let j = 1; j <= m; j++) {
    cost[j] = j;
    move[j] = 3;
  }
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const diag = cost[(i - 1) * W + j - 1] + distance(a[i - 1], b[j - 1]) * 1.2;
      const up = cost[(i - 1) * W + j] + 1;
      const left = cost[i * W + j - 1] + 1;
      let best = diag;
      let dir = 1;
      if (up < best) {
        best = up;
        dir = 2;
      }
      if (left < best) {
        best = left;
        dir = 3;
      }
      cost[i * W + j] = best;
      move[i * W + j] = dir;
    }
  }
  const matched: (TimedWord | null)[] = new Array(n).fill(null);
  for (let i = n, j = m; i > 0 || j > 0; ) {
    const dir = move[i * W + j];
    if (dir === 1) {
      matched[i - 1] = spoken[j - 1];
      i--;
      j--;
    } else if (dir === 2) i--;
    else j--;
  }
  // Spread unmatched script words evenly between the matched words around them.
  const out: TimedWord[] = [];
  let i = 0;
  while (i < n) {
    if (matched[i]) {
      out.push({ start: matched[i]!.start, end: matched[i]!.end, text: words[i] });
      i++;
      continue;
    }
    let k = i;
    while (k < n && !matched[k]) k++;
    const from = i > 0 ? matched[i - 1]!.end : spoken[0].start;
    const to = k < n ? matched[k]!.start : spoken[spoken.length - 1].end;
    // Words past the end of the speech still need time on screen to be read.
    const span = Math.max((k === n ? 0.35 : 0.05) * (k - i), to - from);
    const step = span / (k - i);
    for (let x = i; x < k; x++) out.push({ start: from + (x - i) * step, end: from + (x - i + 1) * step, text: words[x] });
    i = k;
  }
  return out;
}

/** Languages offered for transcription (ISO 639-1); '' lets the server detect it. */
export const CAPTION_LANGUAGES: { code: string; label: string }[] = [
  { code: '', label: 'Detect automatically' },
  { code: 'en', label: 'English' },
  { code: 'ne', label: 'Nepali' },
  { code: 'hi', label: 'Hindi' },
  { code: 'ar', label: 'Arabic' },
  { code: 'ko', label: 'Korean' },
  { code: 'ja', label: 'Japanese' },
  { code: 'zh', label: 'Chinese' },
  { code: 'es', label: 'Spanish' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'ru', label: 'Russian' },
  { code: 'tr', label: 'Turkish' },
  { code: 'id', label: 'Indonesian' },
  { code: 'ur', label: 'Urdu' },
  { code: 'bn', label: 'Bengali' },
  { code: 'th', label: 'Thai' },
  { code: 'vi', label: 'Vietnamese' },
];
