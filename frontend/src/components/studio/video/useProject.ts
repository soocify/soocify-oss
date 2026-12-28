'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Clip, Project, Track, cloneClips, fitsTrack, linkedIds, saveProject, uid } from './model';
import { cutSourceRangesIn, removeIn, separateAudioIn, splitIn, trimIn } from './ops';

/**
 * Project state with undo/redo and autosave.
 *
 * `update` changes the project; pass `{ history: false }` while a drag is in
 * progress and call `commit()` when it ends, so one gesture is one undo step.
 */
export function useProject(initial: Project) {
  const [project, setProject] = useState<Project>(initial);
  const past = useRef<Project[]>([]);
  const future = useRef<Project[]>([]);
  const gestureStart = useRef<Project | null>(null);
  const [, force] = useState(0);
  const [saved, setSaved] = useState<'saved' | 'saving'>('saved');
  const projectRef = useRef(project);
  projectRef.current = project;

  const update = useCallback((fn: (p: Project) => Project, opts: { history?: boolean } = {}) => {
    setProject((prev) => {
      const next = { ...fn(prev), updatedAt: Date.now() };
      if (opts.history === false) {
        if (!gestureStart.current) gestureStart.current = prev;
      } else {
        past.current.push(prev);
        if (past.current.length > 100) past.current.shift();
        future.current = [];
      }
      return next;
    });
    force((n) => n + 1);
  }, []);

  const commit = useCallback(() => {
    if (gestureStart.current) {
      past.current.push(gestureStart.current);
      future.current = [];
      gestureStart.current = null;
      force((n) => n + 1);
    }
  }, []);

  const undo = useCallback(() => {
    const prev = past.current.pop();
    if (!prev) return;
    setProject((cur) => {
      future.current.push(cur);
      return prev;
    });
    force((n) => n + 1);
  }, []);

  const redo = useCallback(() => {
    const next = future.current.pop();
    if (!next) return;
    setProject((cur) => {
      past.current.push(cur);
      return next;
    });
    force((n) => n + 1);
  }, []);

  // Autosave, debounced.
  useEffect(() => {
    setSaved('saving');
    const t = setTimeout(() => {
      try {
        saveProject(project);
      } catch {
        /* storage full: keep editing; export still works */
      }
      setSaved('saved');
    }, 700);
    return () => clearTimeout(t);
  }, [project]);

  /* ---------- Clip operations ---------- */

  const patchClip = useCallback(
    (id: string, patch: Partial<Clip> | ((c: Clip) => Partial<Clip>), opts?: { history?: boolean }) =>
      update(
        (p) => ({
          ...p,
          clips: p.clips.map((c) => (c.id === id ? { ...c, ...(typeof patch === 'function' ? patch(c) : patch) } : c)),
        }),
        opts,
      ),
    [update],
  );

  /** Split every clip under the playhead (or only `ids`). Returns the ids of the right halves. */
  const splitAt = useCallback(
    (t: number, only?: string[]) => {
      const { project: next, created } = splitIn(projectRef.current, t, only);
      if (created.length) update(() => next);
      return created;
    },
    [update],
  );

  const removeClips = useCallback((only: string[], ripple = false) => update((p) => removeIn(p, only, ripple)), [update]);

  /** Remove source-time ranges from a clip (transcript editing), closing the gap. */
  const cutSourceRanges = useCallback(
    (clipId: string, ranges: { start: number; end: number }[]) => update((p) => cutSourceRangesIn(p, clipId, ranges)),
    [update],
  );

  /** Cut the part of each clip before (or after) the playhead and close the gap on its track. */
  const trimAt = useCallback(
    (t: number, side: 'before' | 'after', only?: string[]) => {
      const { project: next, changed } = trimIn(projectRef.current, t, side, only);
      if (changed) update(() => next);
      return changed;
    },
    [update],
  );

  /** Move a video clip's sound onto its own audio track, linked to the video. Returns the audio clip's id. */
  const separateAudio = useCallback(
    (videoId: string) => {
      const { project: next, audioId } = separateAudioIn(projectRef.current, videoId);
      if (audioId) update(() => next);
      return audioId;
    },
    [update],
  );

  /** Undo the link between clips: each moves and trims on its own from now on. */
  const unlinkClips = useCallback(
    (ids: string[]) =>
      update((p) => {
        const all = linkedIds(p.clips, ids);
        return { ...p, clips: p.clips.map((c) => (all.includes(c.id) ? { ...c, link: undefined } : c)) };
      }),
    [update],
  );

  /**
   * Link clips so they edit together. A video and an audio clip of the same source
   * are put back in sync: the sound moves so each moment lines up with its picture.
   * Returns whether anything moved.
   */
  const linkClips = useCallback(
    (ids: string[]) => {
      const p0 = projectRef.current;
      const picked = p0.clips.filter((c) => ids.includes(c.id));
      if (picked.length < 2) return false;
      const video = picked.find((c) => c.kind === 'video');
      const syncedStart = (c: Clip) => video!.start + (c.in - video!.in) / video!.speed;
      const resyncs = (c: Clip) => !!video && c.kind === 'audio' && c.mediaId === video.mediaId;
      const moved = picked.some((c) => resyncs(c) && (Math.abs(syncedStart(c) - c.start) > 0.001 || c.speed !== video!.speed));
      const link = uid();
      update((p) => ({
        ...p,
        clips: p.clips.map((c) => {
          if (!ids.includes(c.id)) return c;
          if (resyncs(c)) return { ...c, link, speed: video!.speed, start: Math.max(0, syncedStart(c)) };
          return { ...c, link };
        }),
      }));
      return moved;
    },
    [update],
  );

  /** Paste copies of clips with the earliest at `at`, on the same tracks where possible. */
  const pasteClips = useCallback(
    (source: Clip[], at: number) => {
      if (!source.length) return [];
      const first = Math.min(...source.map((c) => c.start));
      const copies = cloneClips(source, at - first);
      update((p) => {
        let tracks = p.tracks;
        const placed = copies.map((c) => {
          const own = tracks.find((tr) => tr.id === c.trackId && !tr.locked);
          if (own) return c;
          let tr = tracks.find((x) => fitsTrack(c, x) && !x.locked);
          if (!tr) {
            const kind = c.kind === 'audio' ? 'audio' : c.kind === 'text' ? 'text' : 'video';
            tr = { id: uid(), kind, name: kind === 'audio' ? 'A1' : kind === 'text' ? 'T1' : 'V1', muted: false, hidden: false, locked: false };
            tracks = kind === 'audio' ? [...tracks, tr] : [tr, ...tracks];
          }
          return { ...c, trackId: tr.id };
        });
        return { ...p, tracks, clips: [...p.clips, ...placed] };
      });
      return copies.map((c) => c.id);
    },
    [update],
  );

  return {
    project,
    trimAt,
    separateAudio,
    unlinkClips,
    linkClips,
    pasteClips,
    update,
    commit,
    undo,
    redo,
    canUndo: past.current.length > 0,
    canRedo: future.current.length > 0,
    saved,
    patchClip,
    splitAt,
    removeClips,
    cutSourceRanges,
  };
}

export type ProjectApi = ReturnType<typeof useProject>;
