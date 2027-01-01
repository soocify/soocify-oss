'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import api from '@/services/api';
import toast from '@/utils/toast';
import { Button, Checkbox, Dropdown, Spinner, cn } from '@/components/ui';
import { errorText } from '../shared';
import { ExportDialog } from './ExportDialog';
import { Guides, NO_GUIDES, SAFE_ZONE_OPTIONS, anyGuide, loadGuides, storeGuides } from './guides';
import { Inspector } from './Inspector';
import { kindOfMime, probeMedia } from './media';
import {
  Adjust,
  Clip,
  MediaRef,
  Project,
  TEXT_PRESETS,
  Track,
  adjustmentClip,
  clipEnd,
  clipLength,
  cloneClips,
  formatTC,
  linkedIds,
  mediaClip,
  projectDuration,
  textClip,
  uid,
} from './model';
import { AssistantPanel } from './AssistantPanel';
import { addAdjustmentIn } from './ops';
import { AddPayload, AudioPanel, CaptionsPanel, EffectsPanel, MediaPanel, PANELS, PanelId, TextPanel, TranscriptPanel, separateOnAdd } from './Panels';
import { Preview } from './Preview';
import { ActionId, actionFor, useKeymap, withKey } from './shortcuts';
import { ShortcutsDialog } from './ShortcutsDialog';
import { Timeline } from './Timeline';
import { useProject } from './useProject';
import { audioPeaks } from './waveform';

const isTyping = (e: KeyboardEvent) => !!(e.target as HTMLElement)?.closest?.('input,textarea,select,[contenteditable="true"]');

/** Longer than this, a video is assumed to have sound rather than decoded to find out. */
const PROBE_SOUND_UP_TO = 20 * 60;

export function VideoEditorApp({ initial, addUrl }: { initial: Project; addUrl?: { url: string; name: string; mime: string | null } | null }) {
  const projectApi = useProject(initial);
  const { project, update, undo, redo, splitAt, removeClips } = projectApi;
  const keymap = useKeymap();
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  /** Shuttle speed: 1 normal, 2/4/8 faster (L), negative backwards (J). */
  const [rate, setRate] = useState(1);
  const [selected, setSelected] = useState<string[]>([]);
  const [panel, setPanel] = useState<PanelId>('media');
  const [pps, setPps] = useState(60);
  const [snapping, setSnapping] = useState(true);
  const [uploading, setUploading] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [timelineH, setTimelineH] = useState(300);
  const [guides, setGuidesState] = useState<Guides>(NO_GUIDES);
  const lastGuides = useRef<Guides | null>(null);
  const [clipboard, setClipboard] = useState<Clip[]>([]);
  const [aiFocus, setAiFocus] = useState(0);
  const uploadInput = useRef<HTMLInputElement>(null);
  const duration = projectDuration(project);
  const addedInitial = useRef(false);
  const vertical = project.height > project.width;

  useEffect(() => setGuidesState(loadGuides()), []);
  const setGuides = (g: Guides) => {
    setGuidesState(g);
    storeGuides(g);
  };

  const seek = useCallback((t: number) => setTime(Math.max(0, t)), []);
  const onEnded = useCallback(() => {
    setPlaying(false);
    setRate(1);
  }, []);

  /* ---------- Adding media ---------- */

  const ensureMedia = async (payload: AddPayload): Promise<MediaRef | null> => {
    const existing = Object.values(project.media).find((m) => m.url === payload.url);
    if (existing) return existing;
    const kind = kindOfMime(payload.mime, payload.name);
    if (!kind) {
      toast.error('That file type cannot go on the timeline.');
      return null;
    }
    return probeMedia(payload.url, payload.name, kind);
  };

  const placeClip = (media: MediaRef, trackId?: string, at?: number, separateSound = false) => {
    const kind = media.kind === 'audio' ? 'audio' : 'video';
    const id = uid();
    const ids = [id];
    update((p) => {
      let tracks = p.tracks;
      let track = trackId ? tracks.find((t) => t.id === trackId && t.kind === kind) : undefined;
      // Default: the bottom video track (V1) or the first audio track.
      if (!track) {
        const ofKind = tracks.filter((t) => t.kind === kind && !t.locked);
        track = kind === 'video' ? ofKind[ofKind.length - 1] : ofKind[0];
      }
      if (!track) {
        track = { id: uid(), kind, name: kind === 'video' ? 'V1' : 'A1', muted: false, hidden: false, locked: false } as Track;
        tracks = kind === 'audio' ? [...tracks, track] : [...tracks.filter((t) => t.kind !== 'audio'), track, ...tracks.filter((t) => t.kind === 'audio')];
      }
      let start = at ?? time;
      const clip = mediaClip(media, track.id, start);
      const len = clipLength(clip);
      const onTrack = p.clips.filter((c) => c.trackId === track!.id);
      const overlaps = onTrack.some((c) => start < clipEnd(c) - 0.01 && start + len > c.start + 0.01);
      // Clicking + with something already there appends instead of stacking.
      if (overlaps && at === undefined) start = onTrack.reduce((m, c) => Math.max(m, clipEnd(c)), 0);
      clip.start = start;
      clip.id = id;
      const added: Clip[] = [clip];
      if (separateSound && media.kind === 'video') {
        // The sound goes on its own audio track, linked so the two still move together.
        const free = (tr: Track) =>
          tr.kind === 'audio' && !tr.locked && !p.clips.some((c) => c.trackId === tr.id && c.start < start + len - 0.01 && clipEnd(c) > start + 0.01);
        let audioTrack = tracks.find(free);
        if (!audioTrack) {
          audioTrack = { id: uid(), kind: 'audio', name: `A${tracks.filter((t) => t.kind === 'audio').length + 1}`, muted: false, hidden: false, locked: false };
          tracks = [...tracks, audioTrack];
        }
        const link = uid();
        clip.link = link;
        clip.muted = true;
        const audio: Clip = { ...clip, id: uid(), kind: 'audio', trackId: audioTrack.id, muted: false, transform: { ...clip.transform }, adjust: { ...clip.adjust } };
        ids.push(audio.id);
        added.push(audio);
      }
      return { ...p, tracks, media: { ...p.media, [media.id]: media }, clips: [...p.clips, ...added] };
    });
    setSelected(ids);
  };

  const addMedia = async (payload: AddPayload, trackId?: string, at?: number) => {
    try {
      setUploading('Preparing clip…');
      const media = await ensureMedia(payload);
      if (!media) return;
      let separate = false;
      if (media.kind === 'video' && separateOnAdd()) {
        separate = media.duration > PROBE_SOUND_UP_TO || !!(await audioPeaks(media.url));
      }
      placeClip(media, trackId, at, separate);
    } catch (err) {
      toast.error(errorText(err, 'Could not add that clip.'));
    } finally {
      setUploading(null);
    }
  };

  const uploadFiles = async (files: File[]) => {
    for (const file of files) {
      try {
        setUploading(`Uploading ${file.name}… 0%`);
        const res: any = await api.uploadToLibrary(file, file.name, 'Video projects', (f) =>
          setUploading(`Uploading ${file.name}… ${Math.round(f * 100)}%`),
        );
        const url = res.data?.url;
        if (!url) throw new Error('The upload finished without a URL.');
        await addMedia({ url, name: file.name, mime: file.type });
      } catch (err) {
        toast.error(errorText(err, `Could not upload ${file.name}.`));
      }
    }
    setUploading(null);
  };

  useEffect(() => {
    if (addUrl && !addedInitial.current) {
      addedInitial.current = true;
      addMedia(addUrl, undefined, 0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addUrl]);

  const addText = (preset: (typeof TEXT_PRESETS)[number]) => {
    const id = uid();
    update((p) => {
      let tracks = p.tracks;
      let track = tracks.find((t) => t.kind === 'text' && !t.locked && t.name !== 'Captions');
      if (!track) {
        track = { id: uid(), kind: 'text', name: 'T1', muted: false, hidden: false, locked: false };
        tracks = [track, ...tracks];
      }
      const clip = { ...textClip(track.id, time, preset), id };
      return { ...p, tracks, clips: [...p.clips, clip] };
    });
    setSelected([id]);
  };

  /** An adjustment layer over the selected clips' time, or 5 s from the playhead. */
  const addAdjustment = (adjust?: Adjust, label?: string) => {
    const picked = project.clips.filter((c) => selected.includes(c.id) && c.kind !== 'audio');
    const start = picked.length ? Math.min(...picked.map((c) => c.start)) : time;
    const end = picked.length ? Math.max(...picked.map(clipEnd)) : start + 5;
    const { project: next, id } = addAdjustmentIn(project, start, end, adjust, label || 'Adjustment');
    update(() => next);
    setSelected([id]);
    setPanel('effects');
  };

  /* ---------- Editing actions ---------- */

  const unlockedUnder = (t: number) =>
    project.clips.filter((c) => t > c.start + 0.03 && t < clipEnd(c) - 0.03 && !project.tracks.find((tr) => tr.id === c.trackId)?.locked);
  const canCut = unlockedUnder(time).length > 0;
  const head = project.clips.find((c) => c.id === selected[0]);
  const canSeparate = !!head && head.kind === 'video' && !(head.link && project.clips.some((c) => c.link === head.link && c.kind === 'audio'));
  const pickedClips = project.clips.filter((c) => selected.includes(c.id));
  const anyLinked = pickedClips.some((c) => c.link);
  const canLink = pickedClips.length >= 2 && pickedClips.some((c) => c.kind === 'audio') && pickedClips.every((c) => c.kind === 'video' || c.kind === 'audio');

  const split = () => {
    const ids = selected.length ? selected : undefined;
    const created = splitAt(time, ids);
    if (created.length) setSelected(created);
  };

  const trim = (side: 'before' | 'after') => {
    if (!projectApi.trimAt(time, side, selected)) toast.info('Put the playhead over a clip first.');
    else if (side === 'before') {
      // The trimmed clip now starts where the cut part began; follow it.
      const clip = unlockedUnder(time).find((c) => !selected.length || selected.includes(c.id));
      if (clip) setTime(clip.start);
    }
  };

  const duplicate = () => {
    if (!selected.length) return;
    const source = project.clips.filter((c) => linkedIds(project.clips, selected).includes(c.id));
    // Each copy goes right after its own original; a linked pair keeps its offset.
    const copies = source.length ? cloneClips(source) : [];
    const firstEnd = new Map<string, number>();
    for (const c of source) if (c.link) firstEnd.set(c.link, Math.max(firstEnd.get(c.link) ?? 0, clipEnd(c)));
    copies.forEach((copy, i) => {
      const orig = source[i];
      const groupEnd = orig.link ? firstEnd.get(orig.link)! : clipEnd(orig);
      const groupStart = orig.link ? Math.min(...source.filter((c) => c.link === orig.link).map((c) => c.start)) : orig.start;
      copy.start = groupEnd + (orig.start - groupStart);
    });
    update((p) => ({ ...p, clips: [...p.clips, ...copies] }));
    setSelected(copies.map((c) => c.id));
  };

  const copy = () => {
    if (!selected.length) return;
    const ids = linkedIds(project.clips, selected);
    setClipboard(project.clips.filter((c) => ids.includes(c.id)).map((c) => ({ ...c, transform: { ...c.transform }, adjust: { ...c.adjust }, text: c.text ? { ...c.text } : undefined })));
    toast.info(`${ids.length} clip${ids.length === 1 ? '' : 's'} copied.`);
  };

  const paste = () => {
    if (!clipboard.length) return;
    const ids = projectApi.pasteClips(clipboard, time);
    setSelected(ids);
  };

  const remove = (ripple = false) => {
    if (!selected.length) return;
    removeClips(selected, ripple);
    setSelected([]);
  };

  const separate = () => {
    if (!head || !canSeparate) return;
    const audioId = projectApi.separateAudio(head.id);
    if (audioId) {
      setSelected([head.id, audioId]);
      toast.success('Sound moved to its own audio track, linked to the video. Unlink to move them apart.');
    }
  };

  const toggleLink = () => {
    if (anyLinked) {
      projectApi.unlinkClips(selected);
      toast.info('Unlinked: picture and sound now move on their own.');
    } else if (canLink) {
      const moved = projectApi.linkClips(selected);
      toast.success(moved ? 'Linked, and the sound is back in sync with the picture.' : 'Linked: they now move together.');
    }
  };

  /* ---------- Playback ---------- */

  const togglePlay = () => {
    if (playing) {
      setPlaying(false);
      setRate(1);
      return;
    }
    if (time >= duration - 0.01) setTime(0);
    setRate(1);
    setPlaying(true);
  };

  /** J and L: start playing that way, or go faster if already going that way. */
  const shuttle = (dir: 1 | -1) => {
    if (!duration) return;
    if (playing && Math.sign(rate) === dir) {
      setRate((r) => Math.max(-8, Math.min(8, r * 2)));
      return;
    }
    if (dir > 0 && time >= duration - 0.01) setTime(0);
    if (dir < 0 && time <= 0.01) return;
    setRate(dir);
    setPlaying(true);
  };

  const toggleGuides = () => {
    if (anyGuide(guides)) {
      lastGuides.current = guides;
      setGuides(NO_GUIDES);
    } else {
      setGuides(lastGuides.current || { ...NO_GUIDES, thirds: true, safe: vertical ? 'tiktok' : 'generic' });
    }
  };

  /* ---------- Keyboard ---------- */

  const run = (action: ActionId, shift = false) => {
    const frame = 1 / project.fps;
    const step = (dt: number) => {
      setPlaying(false);
      setRate(1);
      setTime((t) => Math.max(0, Math.min(duration, t + dt)));
    };
    const actions: Record<ActionId, () => void> = {
      playPause: togglePlay,
      pause: () => {
        setPlaying(false);
        setRate(1);
      },
      forward: () => shuttle(1),
      backward: () => shuttle(-1),
      split,
      trimBefore: () => trim('before'),
      trimAfter: () => trim('after'),
      delete: () => remove(shift),
      rippleDelete: () => remove(true),
      duplicate,
      copy,
      paste,
      selectAll: () => setSelected(project.clips.map((c) => c.id)),
      undo,
      redo,
      separateAudio: separate,
      toggleLink,
      addAdjustment: () => addAdjustment(),
      askAI: () => {
        setPanel('ai');
        setAiFocus((n) => n + 1);
      },
      frameBack: () => step(-frame),
      frameForward: () => step(frame),
      secondBack: () => step(-1),
      secondForward: () => step(1),
      toStart: () => setTime(0),
      toEnd: () => setTime(duration),
      deselect: () => setSelected([]),
      zoomIn: () => setPps((v) => Math.min(400, v * 1.25)),
      zoomOut: () => setPps((v) => Math.max(8, v / 1.25)),
      guides: toggleGuides,
      shortcuts: () => setShortcutsOpen(true),
    };
    actions[action]();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e) || shortcutsOpen || exportOpen) return;
      const action = actionFor(e);
      if (!action) return;
      e.preventDefault();
      run(action, e.shiftKey);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const hint = (id: ActionId, label: string) => withKey(label, keymap[id]);

  const fitTimeline = () => {
    const w = (typeof window !== 'undefined' ? window.innerWidth : 1200) - 220;
    setPps(Math.max(8, Math.min(400, w / Math.max(5, duration + 2))));
  };

  const startResize = (e: React.PointerEvent) => {
    const y0 = e.clientY;
    const h0 = timelineH;
    const move = (ev: PointerEvent) => setTimelineH(Math.max(160, Math.min(window.innerHeight - 260, h0 - (ev.clientY - y0))));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  return (
    <div className="fixed inset-0 z-[45] bg-[var(--surface-sunken,#0d0e11)] text-text">
      {/* Desktop-only notice for small viewports */}
      <div className="flex h-full flex-col items-center justify-center p-6 text-center lg:hidden">
        <div className="max-w-sm space-y-4 rounded-2xl border border-border bg-surface p-6 shadow-lg">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-brand/15 text-2xl" aria-hidden>
            🖥️
          </div>
          <div className="space-y-1.5">
            <h2 className="text-base font-semibold text-text">Larger screen required</h2>
            <p className="text-[13px] text-muted">
              The video editor is designed for desktop screens (at least 1024px wide). Widen your browser window or
              switch to a desktop device to continue editing.
            </p>
          </div>
          <Link
            href="/media?tab=video"
            className="inline-flex h-9 items-center justify-center rounded-lg border border-border bg-surface-muted px-4 text-[13px] font-medium text-text hover:border-brand"
          >
            ← Back to Media
          </Link>
        </div>
      </div>

      <div className="hidden h-full flex-col lg:flex">
      {/* Header */}
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-border bg-surface px-3">
        <Link href="/media?tab=video" className="flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[13px] text-muted hover:bg-surface-muted hover:text-text">
          ← Media
        </Link>
        <div className="h-5 w-px shrink-0 bg-border" />
        <input
          value={project.name}
          onChange={(e) => update((p) => ({ ...p, name: e.target.value }), { history: false })}
          onBlur={projectApi.commit}
          aria-label="Project name"
          className="h-8 w-56 shrink-0 rounded-md border border-transparent bg-transparent px-2 text-[14px] font-semibold text-text hover:border-border focus:border-brand focus:outline-none"
        />
        <span className="shrink-0 whitespace-nowrap text-[11px] text-muted">{projectApi.saved === 'saving' ? 'Saving…' : '✓ Saved'}</span>
        <div className="mx-auto" />
        <button
          type="button"
          title={hint('shortcuts', 'Keyboard shortcuts')}
          onClick={() => setShortcutsOpen(true)}
          className="h-8 shrink-0 whitespace-nowrap rounded-md px-2 text-[12px] text-muted hover:bg-surface-muted hover:text-text"
        >
          Shortcuts
        </button>
        <span className="shrink-0 whitespace-nowrap text-[12px] text-muted">
          {project.width}×{project.height} · {project.fps} fps
        </span>
        <Button variant="primary" onClick={() => setExportOpen(true)} disabled={!duration}>
          Export
        </Button>
      </header>

      {/* Workspace */}
      <div className="flex min-h-0 flex-1">
        {/* Rail */}
        <nav className="flex w-16 shrink-0 flex-col items-center gap-1 border-r border-border bg-surface py-2">
          {PANELS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setPanel(p.id)}
              className={cn(
                'flex w-14 flex-col items-center gap-0.5 rounded-lg py-2 text-[10px]',
                panel === p.id ? 'bg-brand/15 text-text' : 'text-muted hover:bg-surface-muted hover:text-text',
              )}
            >
              <span className="text-[18px]" aria-hidden>
                {p.icon}
              </span>
              {p.label}
            </button>
          ))}
        </nav>

        {/* Panel */}
        <aside className="flex w-[290px] shrink-0 flex-col border-r border-border bg-surface">
          <h3 className="border-b border-border px-3 py-2.5 text-[13px] font-semibold">{PANELS.find((p) => p.id === panel)?.label}</h3>
          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            {panel === 'ai' && <AssistantPanel projectApi={projectApi} selected={selected} time={time} setSelected={setSelected} focusKey={aiFocus} />}
            {panel === 'media' && <MediaPanel onAdd={(p) => addMedia(p)} onUpload={uploadFiles} uploading={uploading} />}
            {panel === 'text' && <TextPanel onAdd={addText} />}
            {panel === 'audio' && <AudioPanel onAdd={(p) => addMedia(p)} onUpload={uploadFiles} />}
            {panel === 'effects' && <EffectsPanel projectApi={projectApi} selected={selected} time={time} onAddAdjustment={addAdjustment} />}
            {panel === 'captions' && <CaptionsPanel projectApi={projectApi} selected={selected} />}
            {panel === 'transcript' && <TranscriptPanel projectApi={projectApi} selected={selected} time={time} onSeek={seek} />}
          </div>
        </aside>

        {/* Preview */}
        <main className="flex min-w-[520px] flex-1 flex-col overflow-hidden">
          <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4">
            <Preview
              project={project}
              time={time}
              playing={playing}
              rate={rate}
              overlay={guides}
              onTime={setTime}
              onEnded={onEnded}
              selected={selected}
              onSelect={(id) => setSelected(id ? linkedIds(project.clips, [id]) : [])}
              onTransform={(id, patch) =>
                projectApi.patchClip(id, (c) => ({ transform: { ...c.transform, ...patch } }), { history: false })
              }
              onTransformEnd={projectApi.commit}
            />
            {!project.clips.length && (
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
                <span className="text-4xl" aria-hidden>🎬</span>
                <p className="text-[14px] font-medium text-text">Add media to start</p>
                <p className="max-w-[220px] text-[12px] text-muted">Upload or pick clips on the left, then drag them onto the timeline.</p>
                <Button
                  variant="primary"
                  className="pointer-events-auto"
                  onClick={() => {
                    setPanel('media');
                    uploadInput.current?.click();
                  }}
                >
                  Add media
                </Button>
              </div>
            )}
          </div>
          <div className="flex h-11 shrink-0 items-center justify-center gap-2 border-t border-border bg-surface px-3">
            <IconBtn label={hint('toStart', 'Go to start')} onClick={() => setTime(0)}>⏮</IconBtn>
            <IconBtn label={hint('backward', 'Play backward · again for faster')} onClick={() => shuttle(-1)} disabled={!duration}>◀◀</IconBtn>
            <button
              type="button"
              aria-label={hint('playPause', playing ? 'Pause' : 'Play')}
              title={hint('playPause', playing ? 'Pause' : 'Play')}
              onClick={togglePlay}
              disabled={!duration}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-brand text-[15px] text-white shadow disabled:opacity-40"
            >
              {playing ? '❚❚' : '▶'}
            </button>
            <IconBtn label={hint('forward', 'Play forward · again for faster')} onClick={() => shuttle(1)} disabled={!duration}>▶▶</IconBtn>
            <IconBtn label={hint('toEnd', 'Go to end')} onClick={() => setTime(duration)}>⏭</IconBtn>
            {playing && rate !== 1 && (
              <span className="rounded bg-brand/20 px-1.5 font-mono text-[11px] text-text">{rate > 0 ? `${rate}×` : `◀ ${-rate}×`}</span>
            )}
            <span className="ml-2 shrink-0 whitespace-nowrap font-mono text-[12px] text-muted">
              <span className="text-text">{formatTC(time, project.fps)}</span> / {formatTC(duration, project.fps)}
            </span>
            <div className="ml-auto">
              <Dropdown
                align="right"
                trigger={({ toggle, open }) => (
                  <button
                    type="button"
                    onClick={toggle}
                    title={hint('guides', 'Safe zones and grids')}
                    className={cn(
                      'h-7 rounded-md px-2 text-[12px]',
                      anyGuide(guides) || open ? 'bg-brand/15 text-text' : 'text-muted hover:bg-surface-muted hover:text-text',
                    )}
                  >
                    ▦ Guides
                  </button>
                )}
              >
                <div className="w-64 space-y-3 p-3" onClick={(e) => e.stopPropagation()}>
                  <div>
                    <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">Safe zone</p>
                    <div className="space-y-1">
                      {SAFE_ZONE_OPTIONS.map((o) => {
                        const off = !!o.verticalOnly && !vertical;
                        return (
                          <label key={o.id} className={cn('flex items-center gap-2 text-[13px] text-text', off && 'opacity-40')}>
                            <input
                              type="radio"
                              name="safe-zone"
                              checked={guides.safe === o.id}
                              disabled={off}
                              onChange={() => setGuides({ ...guides, safe: o.id })}
                              className="accent-brand"
                            />
                            {o.label}
                            {off && <span className="text-[10px] text-muted">(9:16 only)</span>}
                          </label>
                        );
                      })}
                    </div>
                  </div>
                  <div>
                    <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">Grids</p>
                    <div className="flex flex-col gap-1">
                      <Checkbox checked={guides.thirds} onChange={(v) => setGuides({ ...guides, thirds: v })} label="Rule of thirds (3 × 3)" />
                      <Checkbox checked={guides.golden} onChange={(v) => setGuides({ ...guides, golden: v })} label="Golden ratio" />
                      <Checkbox checked={guides.grid} onChange={(v) => setGuides({ ...guides, grid: v })} label="Square grid" />
                      <Checkbox checked={guides.diagonals} onChange={(v) => setGuides({ ...guides, diagonals: v })} label="Diagonals" />
                      <Checkbox checked={guides.centre} onChange={(v) => setGuides({ ...guides, centre: v })} label="Centre mark" />
                    </div>
                  </div>
                  <p className="text-[11px] text-muted">Guides show in the preview only; they are never exported.</p>
                </div>
              </Dropdown>
            </div>
          </div>
        </main>

        {/* Inspector */}
        <aside className="w-[290px] shrink-0 overflow-y-auto border-l border-border bg-surface">
          <h3 className="border-b border-border px-3 py-2.5 text-[13px] font-semibold">Inspector</h3>
          <Inspector
            projectApi={projectApi}
            selected={selected}
            time={time}
            onSplit={split}
            onDuplicate={duplicate}
            onDelete={() => remove(false)}
            onShowShortcuts={() => setShortcutsOpen(true)}
            onAskAI={() => {
              setPanel('ai');
              setAiFocus((n) => n + 1);
            }}
          />
        </aside>
      </div>

      {/* Timeline */}
      <div className="h-1.5 shrink-0 cursor-row-resize bg-border/40 hover:bg-brand/60" onPointerDown={startResize} title="Drag to resize the timeline" />
      <section className="flex shrink-0 flex-col border-t border-border bg-surface" style={{ height: timelineH }}>
        <div className="flex h-10 shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border px-2">
          <ToolBtn label={hint('undo', 'Undo')} onClick={undo} disabled={!projectApi.canUndo} icon="↶" text="Undo" />
          <ToolBtn label={hint('redo', 'Redo')} onClick={redo} disabled={!projectApi.canRedo} icon="↷" text="Redo" />
          <Divider />
          <ToolBtn
            label="Add media: upload video, images or audio"
            onClick={() => {
              setPanel('media');
              uploadInput.current?.click();
            }}
            icon="＋"
            text="Add media"
          />
          <input
            ref={uploadInput}
            type="file"
            multiple
            hidden
            accept="video/*,image/*,audio/*"
            onChange={(e) => {
              const files = Array.from(e.target.files || []);
              e.target.value = '';
              if (files.length) uploadFiles(files);
            }}
          />
          <Divider />
          <ToolBtn label={hint('split', 'Split at playhead')} onClick={split} disabled={!canCut} icon="✂" text="Split" />
          <ToolBtn label={hint('trimBefore', 'Cut clip before playhead')} onClick={() => trim('before')} disabled={!canCut} icon="⇤" text="Cut before" />
          <ToolBtn label={hint('trimAfter', 'Cut clip after playhead')} onClick={() => trim('after')} disabled={!canCut} icon="⇥" text="Cut after" />
          <ToolBtn label={hint('delete', 'Delete')} onClick={() => remove(false)} disabled={!selected.length} icon="🗑" text="Delete" />
          <ToolBtn label={hint('rippleDelete', 'Delete and close the gap')} onClick={() => remove(true)} disabled={!selected.length} icon="⌫" text="Ripple" />
          <Divider />
          <ToolBtn label={hint('duplicate', 'Duplicate')} onClick={duplicate} disabled={!selected.length} icon="⧉" text="Duplicate" />
          <ToolBtn label={hint('copy', 'Copy')} onClick={copy} disabled={!selected.length} icon="⎘" text="Copy" />
          <ToolBtn label={hint('paste', 'Paste at playhead')} onClick={paste} disabled={!clipboard.length} icon="📋" text="Paste" />
          <Divider />
          <ToolBtn label={hint('separateAudio', 'Separate audio from video')} onClick={separate} disabled={!canSeparate} icon="⇣" text="Separate audio" />
          <ToolBtn
            label={hint('toggleLink', anyLinked ? 'Unlink audio and video' : 'Link audio and video (select both)')}
            onClick={toggleLink}
            disabled={!anyLinked && !canLink}
            icon={anyLinked ? '⛓' : '🔗'}
            text={anyLinked ? 'Unlink' : 'Link'}
          />
          <ToolBtn label={hint('addAdjustment', 'Add adjustment layer')} onClick={() => addAdjustment()} icon="◐" text="Adjustment" />
          <Divider />
          <ToolBtn label="Snap to edges and playhead" onClick={() => setSnapping((v) => !v)} active={snapping} icon="🧲" text="Snap" />
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <IconBtn label={hint('zoomOut', 'Zoom out')} onClick={() => setPps((v) => Math.max(8, v / 1.25))}>−</IconBtn>
            <input
              type="range"
              min={8}
              max={400}
              value={pps}
              onChange={(e) => setPps(Number(e.target.value))}
              aria-label="Timeline zoom"
              className="w-24 accent-brand"
            />
            <IconBtn label={hint('zoomIn', 'Zoom in')} onClick={() => setPps((v) => Math.min(400, v * 1.25))}>+</IconBtn>
            <button type="button" title="Fit the whole video" onClick={fitTimeline} className="h-7 rounded-md px-2 text-[12px] text-muted hover:bg-surface-muted hover:text-text">
              Fit
            </button>
          </div>
        </div>
        <div className="min-h-0 flex-1">
          <Timeline
            api={projectApi}
            time={time}
            playing={playing}
            onSeek={(t) => setTime(t)}
            selected={selected}
            setSelected={setSelected}
            pps={pps}
            setPps={setPps}
            snapping={snapping}
            onDropMedia={(payload, trackId, start) => {
              try {
                addMedia(JSON.parse(payload), trackId, start);
              } catch {
                /* not ours */
              }
            }}
          />
        </div>
      </section>

      {uploading && (
        <div className="pointer-events-none fixed bottom-4 left-1/2 z-[46] flex -translate-x-1/2 items-center gap-2 rounded-full bg-black/80 px-4 py-2 text-[12px] text-white shadow-lg">
          <Spinner /> {uploading}
        </div>
      )}

      <ExportDialog open={exportOpen} onClose={() => setExportOpen(false)} project={project} />
      <ShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
      </div>
    </div>
  );
}

function IconBtn({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className="flex h-8 min-w-8 items-center justify-center rounded-md px-1.5 text-[13px] text-muted hover:bg-surface-muted hover:text-text disabled:opacity-30"
    >
      {children}
    </button>
  );
}

const Divider = () => <div className="mx-1 h-5 w-px shrink-0 bg-border" />;

/** A toolbar button: icon always, its name on wide screens, the shortcut in the tooltip. */
function ToolBtn({
  label,
  onClick,
  disabled,
  active,
  icon,
  text,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  active?: boolean;
  icon: string;
  text: string;
}) {
  return (
    <button
      type="button"
      title={disabled ? `${label} — not available now` : label}
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-[12px] disabled:cursor-not-allowed disabled:opacity-35',
        active ? 'bg-brand/15 text-text' : 'text-muted hover:bg-surface-muted hover:text-text',
      )}
    >
      <span aria-hidden>{icon}</span>
      <span className="whitespace-nowrap">{text}</span>
    </button>
  );
}
