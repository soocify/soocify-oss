/**
 * Edits as pure functions: a project in, a new project out. The editor's undoable
 * actions (useProject) and the AI assistant both use these, so an edit behaves the
 * same however it was asked for, and several can be combined into one undo step.
 */
import { Adjust, Clip, Project, Track, adjustmentClip, clipEnd, clipLength, linkedIds, uid } from './model';

const under = (c: Clip, t: number) => t > c.start + 0.03 && t < clipEnd(c) - 0.03;
const lockedTrack = (p: Project, c: Clip) => !!p.tracks.find((tr) => tr.id === c.trackId)?.locked;

/** Split every clip under `t` (or only `only` and their linked clips). Returns the right halves' ids. */
export function splitIn(p: Project, t: number, only?: string[]): { project: Project; created: string[] } {
  const ids = only ? linkedIds(p.clips, only) : undefined;
  const newLinks = new Map<string, string>();
  const created: string[] = [];
  const clips: Clip[] = [];
  for (const c of p.clips) {
    if (!under(c, t) || lockedTrack(p, c) || (ids && !ids.includes(c.id))) {
      clips.push(c);
      continue;
    }
    const cut = c.in + (t - c.start) * c.speed;
    let link = c.link;
    if (link) {
      if (!newLinks.has(link)) newLinks.set(link, uid());
      link = newLinks.get(link);
    }
    const right: Clip = { ...c, id: uid(), start: t, in: cut, fadeIn: 0, link };
    created.push(right.id);
    clips.push({ ...c, out: cut, fadeOut: 0 }, right);
  }
  return { project: { ...p, clips }, created };
}

/** Remove clips (and the clips linked to them); `ripple` closes the gaps they leave. */
export function removeIn(p: Project, only: string[], ripple = false): Project {
  const ids = linkedIds(p.clips, only);
  let clips = p.clips.filter((c) => !ids.includes(c.id));
  if (ripple) {
    for (const gone of p.clips.filter((c) => ids.includes(c.id))) {
      const len = clipLength(gone);
      clips = clips.map((c) => (c.trackId === gone.trackId && c.start >= clipEnd(gone) - 0.001 ? { ...c, start: Math.max(0, c.start - len) } : c));
    }
  }
  return { ...p, clips };
}

/**
 * Remove source-time ranges from a clip: it is split around them and everything after
 * it on the track moves left to close the gap. A video and its separated sound are cut
 * together, so they stay in sync.
 */
export function cutSourceRangesIn(p: Project, clipId: string, ranges: { start: number; end: number }[]): Project {
  const clip = p.clips.find((c) => c.id === clipId);
  if (!clip) return p;
  const group = [
    clip,
    ...p.clips.filter(
      (c) => c.id !== clip.id && c.link && c.link === clip.link && c.mediaId === clip.mediaId && Math.abs(c.start - clip.start) < 0.01 && Math.abs(c.in - clip.in) < 0.01,
    ),
  ];
  const sorted = ranges
    .map((r) => ({ start: Math.max(clip.in, r.start), end: Math.min(clip.out, r.end) }))
    .filter((r) => r.end - r.start > 0.02)
    .sort((a, b) => a.start - b.start);
  if (!sorted.length) return p;
  const pieceLinks: (string | undefined)[] = [];
  let clips = p.clips.filter((c) => !group.some((g) => g.id === c.id));
  const added: Clip[] = [];
  for (const member of group) {
    const pieces: Clip[] = [];
    let cursor = member.in;
    let at = member.start;
    for (const r of [...sorted, { start: member.out, end: member.out }]) {
      if (r.start - cursor > 0.04) {
        const k = pieces.length;
        if (group.length > 1 && pieceLinks[k] === undefined) pieceLinks[k] = k === 0 ? member.link : uid();
        const piece: Clip = {
          ...member,
          id: k ? uid() : member.id,
          in: cursor,
          out: r.start,
          start: at,
          fadeIn: 0,
          fadeOut: 0,
          link: group.length > 1 ? pieceLinks[k] : member.link,
        };
        pieces.push(piece);
        at += clipLength(piece);
      }
      cursor = Math.max(cursor, r.end);
    }
    const removed = clipLength(member) - (at - member.start);
    const oldEnd = clipEnd(member);
    clips = clips.map((c) => (c.trackId === member.trackId && c.start >= oldEnd - 0.001 ? { ...c, start: Math.max(0, c.start - removed) } : c));
    added.push(...pieces);
  }
  return { ...p, clips: [...clips, ...added] };
}

/**
 * Cut the part of each clip before (or after) `t` and close the gap on its track.
 * Applies to the clips in `only` under `t`, or to every clip under it.
 */
export function trimIn(p: Project, t: number, side: 'before' | 'after', only?: string[]): { project: Project; changed: boolean } {
  const ok = (c: Clip) => under(c, t) && !lockedTrack(p, c);
  let targets = p.clips.filter((c) => ok(c) && (!only?.length || only.includes(c.id))).map((c) => c.id);
  if (!targets.length && only?.length) targets = p.clips.filter(ok).map((c) => c.id);
  targets = linkedIds(p.clips, targets).filter((id) => ok(p.clips.find((x) => x.id === id)!));
  if (!targets.length) return { project: p, changed: false };
  let clips = p.clips;
  for (const id of targets) {
    const c = clips.find((x) => x.id === id);
    if (!c) continue;
    const oldEnd = clipEnd(c);
    const removed = side === 'before' ? t - c.start : oldEnd - t;
    const trimmed: Clip =
      side === 'before' ? { ...c, in: c.in + (t - c.start) * c.speed, fadeIn: 0 } : { ...c, out: c.in + (t - c.start) * c.speed, fadeOut: 0 };
    clips = clips.map((x) => {
      if (x.id === id) return trimmed;
      if (x.trackId === c.trackId && x.start >= oldEnd - 0.001) return { ...x, start: Math.max(0, x.start - removed) };
      return x;
    });
  }
  return { project: { ...p, clips }, changed: true };
}

/** The separated sound of a video clip, if it has one. */
export const soundOf = (p: Project, video: Clip) =>
  video.link ? p.clips.find((c) => c.link === video.link && c.kind === 'audio' && c.mediaId === video.mediaId) : undefined;

/** Move a video clip's sound onto an audio track as its own clip, linked to the video. */
export function separateAudioIn(p: Project, videoId: string): { project: Project; audioId: string | null } {
  const v = p.clips.find((c) => c.id === videoId);
  if (!v || v.kind !== 'video' || !v.mediaId || soundOf(p, v)) return { project: p, audioId: null };
  const link = v.link || uid();
  let tracks = p.tracks;
  const free = (tr: Track) =>
    tr.kind === 'audio' && !tr.locked && !p.clips.some((c) => c.trackId === tr.id && c.start < clipEnd(v) - 0.01 && clipEnd(c) > v.start + 0.01);
  let track = tracks.find(free);
  if (!track) {
    track = { id: uid(), kind: 'audio', name: `A${tracks.filter((tr) => tr.kind === 'audio').length + 1}`, muted: false, hidden: false, locked: false };
    tracks = [...tracks, track];
  }
  const audio: Clip = { ...v, id: uid(), trackId: track.id, kind: 'audio', link, transform: { ...v.transform }, adjust: { ...v.adjust } };
  // The video keeps its picture only; its sound now plays from the audio clip.
  const clips = p.clips.map((c) => (c.id === v.id ? { ...c, link, muted: true } : c));
  return { project: { ...p, tracks, clips: [...clips, audio] }, audioId: audio.id };
}

/** An adjustment layer over start … end, on the top video track or a new one above it. */
export function addAdjustmentIn(p: Project, start: number, end: number, adjust?: Partial<Adjust>, label = 'Adjustment'): { project: Project; id: string } {
  let tracks = p.tracks;
  const topVideo = tracks.find((t) => t.kind === 'video' && !t.locked);
  const busy = (tr: Track) => p.clips.some((c) => c.trackId === tr.id && c.start < end - 0.01 && clipEnd(c) > start + 0.01);
  let track = topVideo && !busy(topVideo) ? topVideo : undefined;
  if (!track) {
    track = { id: uid(), kind: 'video', name: `V${tracks.filter((t) => t.kind === 'video').length + 1}`, muted: false, hidden: false, locked: false };
    const firstVideo = tracks.findIndex((t) => t.kind === 'video');
    const at = firstVideo < 0 ? tracks.findIndex((t) => t.kind === 'audio') : firstVideo;
    tracks = [...tracks];
    tracks.splice(at < 0 ? tracks.length : at, 0, track);
  }
  const clip = adjustmentClip(track.id, start, Math.max(0.5, end - start), adjust, label);
  return { project: { ...p, tracks, clips: [...p.clips, clip] }, id: clip.id };
}
