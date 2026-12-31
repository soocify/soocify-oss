'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/components/ui';
import { Clip, Project, Track, TrackKind, clipEnd, clipLength, fitsTrack, formatTC, linkedIds, projectDuration, uid } from './model';
import type { ProjectApi } from './useProject';
import { PEAKS_PER_SECOND, audioPeaks } from './waveform';

const ROW_H: Record<TrackKind, number> = { video: 58, audio: 50, text: 38 };
const HEADER_W = 176;

const CLIP_COLOURS: Record<string, string> = {
  video: 'bg-indigo-500/85 border-indigo-300/60',
  image: 'bg-sky-500/85 border-sky-300/60',
  audio: 'bg-emerald-600/80 border-emerald-300/60',
  text: 'bg-amber-500/90 border-amber-200/70',
  caption: 'bg-fuchsia-500/80 border-fuchsia-200/60',
  adjustment: 'bg-[repeating-linear-gradient(135deg,rgba(168,85,247,0.75)_0px,rgba(168,85,247,0.75)_8px,rgba(139,92,246,0.85)_8px,rgba(139,92,246,0.85)_16px)] border-violet-200/70',
};

const fits = fitsTrack;

export function Timeline({
  api,
  time,
  playing,
  onSeek,
  selected,
  setSelected,
  pps,
  setPps,
  snapping,
  onDropMedia,
}: {
  api: ProjectApi;
  time: number;
  playing: boolean;
  onSeek: (t: number) => void;
  selected: string[];
  setSelected: (ids: string[]) => void;
  pps: number;
  setPps: (n: number) => void;
  snapping: boolean;
  onDropMedia: (payload: string, trackId: string, start: number) => void;
}) {
  const { project } = api;
  const scroller = useRef<HTMLDivElement>(null);
  const [snapLine, setSnapLine] = useState<number | null>(null);
  const [viewW, setViewW] = useState(800);
  const duration = projectDuration(project);
  const contentW = Math.max(viewW - HEADER_W, (duration + 15) * pps);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Keep the playhead in view while playing.
  useEffect(() => {
    const el = scroller.current;
    if (!el || !playing) return;
    const x = time * pps;
    const visible = el.clientWidth - HEADER_W;
    if (x > el.scrollLeft + visible - 40 || x < el.scrollLeft) el.scrollLeft = Math.max(0, x - 60);
  }, [time, playing, pps]);

  const step = useMemo(() => [0.5, 1, 2, 5, 10, 15, 30, 60, 120].find((s) => s * pps >= 70) || 300, [pps]);

  const timeAt = (clientX: number) => {
    const el = scroller.current!;
    const rect = el.getBoundingClientRect();
    return Math.max(0, (clientX - rect.left - HEADER_W + el.scrollLeft) / pps);
  };

  const scrub = (e: React.PointerEvent) => {
    onSeek(timeAt(e.clientX));
    const move = (ev: PointerEvent) => onSeek(timeAt(ev.clientX));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  /* ---------- Clip dragging and trimming ---------- */

  const startDrag = (e: React.PointerEvent, clip: Clip, mode: 'move' | 'left' | 'right') => {
    e.stopPropagation();
    const track = project.tracks.find((t) => t.id === clip.trackId);
    let ids = selected;
    // Linked clips (a video and its sound) select together; hold ⌥/Alt to take one alone.
    const group = e.altKey ? [clip.id] : linkedIds(project.clips, [clip.id]);
    if (e.shiftKey || e.metaKey || e.ctrlKey) {
      ids = selected.includes(clip.id) ? selected.filter((i) => !group.includes(i)) : Array.from(new Set([...selected, ...group]));
      setSelected(ids);
      return;
    }
    if (e.altKey) {
      // ⌥/Alt: this clip alone, even if it was selected with its partner.
      ids = [clip.id];
      setSelected(ids);
    } else if (!selected.includes(clip.id)) {
      // The clicked clip first: the inspector shows it.
      ids = [clip.id, ...group.filter((i) => i !== clip.id)];
      setSelected(ids);
    } else {
      ids = Array.from(new Set([...selected, ...group]));
    }
    if (track?.locked) return;
    // Partners that are trimmed along with this clip: same source, lined up with it.
    const partners = e.altKey
      ? []
      : project.clips.filter(
          (c) => c.id !== clip.id && c.link && c.link === clip.link && c.mediaId === clip.mediaId && Math.abs(c.start - clip.start) < 0.01 && Math.abs(c.in - clip.in) < 0.01,
        );

    const x0 = e.clientX;
    const originals = new Map(project.clips.filter((c) => ids.includes(c.id)).map((c) => [c.id, { ...c }]));
    const others = project.clips.filter((c) => !ids.includes(c.id));
    const edges = [0, time, ...others.flatMap((c) => [c.start, clipEnd(c)])];
    const threshold = 8 / pps;
    const snap = (t: number) => {
      if (!snapping) return null;
      let best: number | null = null;
      for (const edge of edges) if (Math.abs(edge - t) < threshold && (best === null || Math.abs(edge - t) < Math.abs(best - t))) best = edge;
      return best;
    };
    let moved = false;

    const move = (ev: PointerEvent) => {
      let dt = (ev.clientX - x0) / pps;
      if (Math.abs(ev.clientX - x0) > 2) moved = true;
      if (!moved) return;
      const orig = originals.get(clip.id)!;
      const media = orig.mediaId ? project.media[orig.mediaId] : undefined;
      const limited = orig.kind === 'video' || orig.kind === 'audio';
      let line: number | null = null;

      if (mode === 'move') {
        const s1 = snap(orig.start + dt);
        const s2 = snap(clipEnd(orig) + dt);
        if (s1 !== null) {
          dt = s1 - orig.start;
          line = s1;
        } else if (s2 !== null) {
          dt = s2 - clipEnd(orig);
          line = s2;
        }
        const minStart = Math.min(...Array.from(originals.values()).map((c) => c.start));
        dt = Math.max(dt, -minStart);
        // Moving onto another track of the same kind (single clip only).
        let targetTrack: string | null = null;
        if (originals.size === 1 || (originals.size > 1 && !project.clips.some((c) => originals.has(c.id) && c.id !== clip.id && c.trackId === clip.trackId))) {
          const row = (document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null)?.closest('[data-track]') as HTMLElement | null;
          const tr = row && project.tracks.find((t) => t.id === row.dataset.track);
          if (tr && !tr.locked && fits(orig, tr)) targetTrack = tr.id;
        }
        api.update(
          (p) => ({
            ...p,
            clips: p.clips.map((c) => {
              const o = originals.get(c.id);
              if (!o) return c;
              return { ...c, start: Math.max(0, o.start + dt), trackId: targetTrack && c.id === clip.id ? targetTrack : c.trackId };
            }),
          }),
          { history: false },
        );
      } else if (mode === 'left') {
        let newStart = orig.start + dt;
        const s = snap(newStart);
        if (s !== null) {
          newStart = s;
          line = s;
        }
        const end = clipEnd(orig);
        newStart = Math.min(newStart, end - 0.1);
        if (limited) {
          const newIn = Math.max(0, orig.in + (newStart - orig.start) * orig.speed);
          newStart = orig.start + (newIn - orig.in) / orig.speed;
          api.patchClip(clip.id, { in: newIn, start: Math.max(0, newStart) }, { history: false });
          for (const partner of partners) api.patchClip(partner.id, { in: newIn, start: Math.max(0, newStart) }, { history: false });
        } else {
          newStart = Math.max(0, newStart);
          api.patchClip(clip.id, { start: newStart, in: 0, out: (end - newStart) * orig.speed }, { history: false });
        }
      } else {
        let newEnd = clipEnd(orig) + dt;
        const s = snap(newEnd);
        if (s !== null) {
          newEnd = s;
          line = s;
        }
        let out = orig.in + (newEnd - orig.start) * orig.speed;
        out = Math.max(orig.in + 0.1, out);
        if (limited && media?.duration) out = Math.min(media.duration, out);
        api.patchClip(clip.id, { out }, { history: false });
        for (const partner of partners) api.patchClip(partner.id, { out }, { history: false });
      }
      setSnapLine(line);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setSnapLine(null);
      api.commit();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const toggleTrack = (id: string, key: 'muted' | 'hidden' | 'locked') =>
    api.update((p) => ({ ...p, tracks: p.tracks.map((t) => (t.id === id ? { ...t, [key]: !t[key] } : t)) }));
  const patchTrack = (id: string, patch: Partial<Track>, history = true) =>
    api.update((p) => ({ ...p, tracks: p.tracks.map((t) => (t.id === id ? { ...t, ...patch } : t)) }), history ? undefined : { history: false });

  const addTrack = (kind: TrackKind) =>
    api.update((p) => {
      const count = p.tracks.filter((t) => t.kind === kind).length + 1;
      const track: Track = { id: uid(), kind, name: `${kind === 'video' ? 'V' : kind === 'audio' ? 'A' : 'T'}${count}`, muted: false, hidden: false, locked: false };
      // New visual/text tracks go on top of their kind; audio goes at the bottom, so the
      // picture tracks and the sound tracks stay in their own sections.
      const tracks = [...p.tracks];
      const firstOfKind = tracks.findIndex((t) => t.kind === kind);
      const firstAudio = tracks.findIndex((t) => t.kind === 'audio');
      if (kind === 'audio') tracks.push(track);
      else if (firstOfKind >= 0) tracks.splice(firstOfKind, 0, track);
      else if (kind === 'text') tracks.unshift(track);
      else tracks.splice(firstAudio < 0 ? tracks.length : firstAudio, 0, track);
      return { ...p, tracks };
    });

  const removeTrack = (id: string) =>
    api.update((p) => ({ ...p, tracks: p.tracks.filter((t) => t.id !== id), clips: p.clips.filter((c) => c.trackId !== id) }));

  const ticks: number[] = [];
  for (let t = 0; t <= contentW / pps; t += step) ticks.push(t);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div
        ref={scroller}
        className="relative min-h-0 flex-1 overflow-auto"
        onWheel={(e) => {
          if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            setPps(Math.max(8, Math.min(400, pps * (e.deltaY > 0 ? 0.85 : 1.18))));
          }
        }}
      >
        <div style={{ width: HEADER_W + contentW }} className="relative">
          {/* Ruler */}
          <div className="sticky top-0 z-20 flex h-7 border-b border-border bg-surface">
            <div className="sticky left-0 z-30 flex shrink-0 items-center border-r border-border bg-surface px-3 font-mono text-[11px] text-muted" style={{ width: HEADER_W }}>
              {formatTC(time, project.fps)}
            </div>
            <div className="relative flex-1 cursor-ew-resize select-none" onPointerDown={scrub}>
              {ticks.map((t) => (
                <div key={t} className="absolute top-0 h-full border-l border-border/80" style={{ left: t * pps }}>
                  <span className="ml-1 font-mono text-[10px] text-muted">
                    {Math.floor(t / 60)}:{String(Math.floor(t % 60)).padStart(2, '0')}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Tracks, in two sections: picture (text and video) above, sound below. */}
          {project.tracks.map((track, index) => (
            <React.Fragment key={track.id}>
            {(index === 0 || (track.kind === 'audio') !== (project.tracks[index - 1].kind === 'audio')) && (
              <div className="flex h-5 border-b border-border/70 bg-surface-muted/60">
                <div
                  className={cn(
                    'sticky left-0 z-10 flex shrink-0 items-center gap-1.5 border-r border-border px-2 text-[10px] font-semibold uppercase tracking-wider',
                    track.kind === 'audio' ? 'text-emerald-300' : 'text-indigo-300',
                  )}
                  style={{ width: HEADER_W }}
                >
                  {track.kind === 'audio' ? 'Audio' : 'Video'}
                </div>
              </div>
            )}
            <div className="flex border-b border-border/70" style={{ height: ROW_H[track.kind] }}>
              <div className="group sticky left-0 z-10 flex shrink-0 items-center gap-1 border-r border-border bg-surface px-2" style={{ width: HEADER_W }}>
                <span
                  className={cn(
                    'w-7 rounded px-1 text-center text-[11px] font-bold',
                    track.kind === 'video' ? 'bg-indigo-500/20 text-indigo-300' : track.kind === 'audio' ? 'bg-emerald-500/20 text-emerald-300' : 'bg-amber-500/20 text-amber-300',
                  )}
                >
                  {track.name}
                </span>
                {track.kind !== 'audio' && (
                  <TrackBtn on={track.hidden} title={track.hidden ? 'Show track' : 'Hide track'} onClick={() => toggleTrack(track.id, 'hidden')}>
                    {track.hidden ? '🙈' : '👁'}
                  </TrackBtn>
                )}
                {track.kind !== 'text' && (
                  <TrackBtn on={track.muted} title={track.muted ? 'Unmute track' : 'Mute track'} onClick={() => toggleTrack(track.id, 'muted')}>
                    {track.muted ? '🔇' : '🔊'}
                  </TrackBtn>
                )}
                <TrackBtn on={track.locked} title={track.locked ? 'Unlock track' : 'Lock track'} onClick={() => toggleTrack(track.id, 'locked')}>
                  {track.locked ? '🔒' : '🔓'}
                </TrackBtn>
                {track.kind === 'audio' && (
                  <>
                    <TrackBtn
                      on={track.waveform !== false}
                      title={track.waveform === false ? 'Show waveforms' : 'Hide waveforms'}
                      onClick={() => patchTrack(track.id, { waveform: track.waveform === false })}
                    >
                      〰
                    </TrackBtn>
                    <input
                      type="range"
                      min={0}
                      max={2}
                      step={0.05}
                      value={track.volume ?? 1}
                      onChange={(e) => patchTrack(track.id, { volume: Number(e.target.value) }, false)}
                      onPointerUp={api.commit}
                      onKeyUp={api.commit}
                      aria-label={`${track.name} volume`}
                      title={`Track volume ${Math.round((track.volume ?? 1) * 100)}%`}
                      className="w-10 accent-emerald-400"
                    />
                  </>
                )}
                <button
                  type="button"
                  title="Delete track"
                  className="ml-auto hidden text-[11px] text-muted hover:text-danger group-hover:block"
                  onClick={() => removeTrack(track.id)}
                >
                  ✕
                </button>
              </div>
              <div
                data-track={track.id}
                className={cn('relative flex-1', track.locked && 'bg-[repeating-linear-gradient(45deg,transparent,transparent_6px,rgba(255,255,255,0.03)_6px,rgba(255,255,255,0.03)_12px)]')}
                onPointerDown={(e) => {
                  setSelected([]);
                  scrub(e);
                }}
                onDragOver={(e) => {
                  if (e.dataTransfer.types.includes('application/x-soocify-media')) e.preventDefault();
                }}
                onDrop={(e) => {
                  const payload = e.dataTransfer.getData('application/x-soocify-media');
                  if (payload) {
                    e.preventDefault();
                    onDropMedia(payload, track.id, timeAt(e.clientX));
                  }
                }}
              >
                {project.clips
                  .filter((c) => c.trackId === track.id)
                  .map((clip) => (
                    <ClipBlock
                      key={clip.id}
                      clip={clip}
                      project={project}
                      pps={pps}
                      height={ROW_H[track.kind]}
                      selected={selected.includes(clip.id)}
                      dimmed={track.hidden || track.muted || !!clip.disabled}
                      waveform={track.kind === 'audio' && track.waveform !== false}
                      onPointerDown={startDrag}
                    />
                  ))}
              </div>
            </div>
            </React.Fragment>
          ))}

          <div className="sticky left-0 flex gap-1 p-2" style={{ width: HEADER_W }}>
            {(['video', 'audio', 'text'] as TrackKind[]).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => addTrack(k)}
                className="rounded border border-dashed border-border px-1.5 py-0.5 text-[11px] text-muted hover:border-brand hover:text-text"
                title={`Add a ${k} track`}
              >
                +{k === 'video' ? 'V' : k === 'audio' ? 'A' : 'T'}
              </button>
            ))}
          </div>

          {/* Playhead */}
          <div className="pointer-events-none absolute top-0 bottom-0 z-20" style={{ left: HEADER_W + time * pps }}>
            <div className="absolute top-0 -ml-[6px] h-3 w-3 rotate-45 rounded-sm bg-brand" />
            <div className="h-full w-px bg-brand" />
          </div>
          {snapLine !== null && (
            <div className="pointer-events-none absolute top-0 bottom-0 z-20 w-px bg-cyan-400" style={{ left: HEADER_W + snapLine * pps }} />
          )}
        </div>
      </div>
    </div>
  );
}

function TrackBtn({ on, title, onClick, children }: { on: boolean; title: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={on}
      onClick={onClick}
      className={cn('flex h-6 w-6 items-center justify-center rounded text-[12px] hover:bg-surface-muted', on ? 'opacity-100' : 'opacity-50 hover:opacity-100')}
    >
      {children}
    </button>
  );
}

const ClipBlock = React.memo(function ClipBlock({
  clip,
  project,
  pps,
  height,
  selected,
  dimmed,
  waveform,
  onPointerDown,
}: {
  clip: Clip;
  project: Project;
  pps: number;
  height: number;
  selected: boolean;
  dimmed: boolean;
  waveform: boolean;
  onPointerDown: (e: React.PointerEvent, clip: Clip, mode: 'move' | 'left' | 'right') => void;
}) {
  const media = clip.mediaId ? project.media[clip.mediaId] : undefined;
  const width = Math.max(4, clipLength(clip) * pps);
  const colour = CLIP_COLOURS[clip.caption ? 'caption' : clip.kind];
  const label = clip.kind === 'adjustment' ? clip.label || 'Adjustment' : clip.text ? clip.text.content : clip.label || media?.name || clip.kind;
  return (
    <div
      className={cn(
        'absolute top-1 bottom-1 cursor-grab overflow-hidden rounded-md border text-white shadow-sm active:cursor-grabbing',
        colour,
        selected && 'ring-2 ring-white ring-offset-1 ring-offset-black',
        dimmed && 'opacity-40',
      )}
      style={{
        left: clip.start * pps,
        width,
        backgroundImage: clip.kind === 'video' || clip.kind === 'image' ? (media?.thumb ? `url(${media.thumb})` : undefined) : undefined,
        backgroundSize: 'auto 100%',
        backgroundRepeat: 'repeat-x',
        backgroundBlendMode: 'soft-light',
      }}
      onPointerDown={(e) => onPointerDown(e, clip, 'move')}
      title={label}
    >
      {clip.kind === 'audio' && waveform && media && <Waveform url={media.url} clip={clip} width={width} />}
      {clip.fadeIn > 0 && <div className="absolute inset-y-0 left-0 bg-gradient-to-r from-black/50 to-transparent" style={{ width: clip.fadeIn * pps }} />}
      {clip.fadeOut > 0 && <div className="absolute inset-y-0 right-0 bg-gradient-to-l from-black/50 to-transparent" style={{ width: clip.fadeOut * pps }} />}
      <div className="relative flex items-center gap-1 truncate px-2 pt-0.5 text-[11px] font-medium drop-shadow" style={{ lineHeight: height > 40 ? '16px' : '28px' }}>
        {clip.link && <span title="Linked: moves with its video or sound (⌥-drag to move alone)">🔗</span>}
        {clip.kind === 'adjustment' && <span aria-hidden>◐</span>}
        {clip.disabled && <span className="rounded bg-black/40 px-1">off</span>}
        {clip.speed !== 1 && <span className="rounded bg-black/40 px-1">{clip.speed}×</span>}
        {clip.muted && <span>🔇</span>}
        <span className="truncate">{label}</span>
      </div>
      <div className="absolute inset-y-0 left-0 w-2 cursor-ew-resize hover:bg-white/40" onPointerDown={(e) => onPointerDown(e, clip, 'left')} />
      <div className="absolute inset-y-0 right-0 w-2 cursor-ew-resize hover:bg-white/40" onPointerDown={(e) => onPointerDown(e, clip, 'right')} />
    </div>
  );
});

/** The clip's stretch of its source's loudness, drawn to the clip's width. */
function Waveform({ url, clip, width }: { url: string; clip: Clip; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [peaks, setPeaks] = useState<Float32Array | null | undefined>(undefined);

  useEffect(() => {
    let live = true;
    audioPeaks(url).then((p) => live && setPeaks(p));
    return () => {
      live = false;
    };
  }, [url]);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !peaks) return;
    const w = Math.max(1, Math.min(8000, Math.round(width)));
    const h = canvas.clientHeight || 32;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    const from = clip.in * PEAKS_PER_SECOND;
    const span = (clip.out - clip.in) * PEAKS_PER_SECOND;
    const gain = Math.min(1.5, clip.volume || 0);
    for (let x = 0; x < w; x++) {
      const a = Math.floor(from + (x / w) * span);
      const b = Math.max(a + 1, Math.floor(from + ((x + 1) / w) * span));
      let max = 0;
      for (let i = a; i < b && i < peaks.length; i++) if (peaks[i] > max) max = peaks[i];
      const bar = Math.max(1, Math.min(1, max * gain) * (h - 2));
      ctx.fillRect(x, h - bar, 1, bar);
    }
  }, [peaks, width, clip.in, clip.out, clip.volume]);

  if (peaks === null) {
    return <span className="absolute bottom-1 right-2 text-[10px] text-white/70">no sound</span>;
  }
  return <canvas ref={ref} className="pointer-events-none absolute inset-x-0 bottom-0 h-[62%] w-full" style={{ width }} />;
}

