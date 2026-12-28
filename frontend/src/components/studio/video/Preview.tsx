'use client';

import React, { useEffect, useRef } from 'react';
import { safeObjectUrl } from '../shared';
import { canvasFilter } from './colour';
import { Guides, NO_GUIDES, drawGuides } from './guides';
import { Clip, Project, clipBox, clipEnd, drawText, fadeAt, projectDuration } from './model';

type MediaEl = HTMLVideoElement | HTMLAudioElement | HTMLImageElement;

interface Box {
  id: string;
  cx: number;
  cy: number;
  w: number;
  h: number;
  rotation: number;
}

/**
 * The live preview: composites the timeline on a canvas at the playhead, keeps one
 * media element per clip in sync with it, and lets the selected clip be moved and
 * scaled directly in the frame.
 *
 * `rate` is the shuttle speed (J/K/L): 1 is normal, 2/4/8 faster, negative plays
 * backwards. Media elements only play forwards, so backwards the frames are sought.
 */
export function Preview({
  project,
  time,
  playing,
  rate = 1,
  overlay = NO_GUIDES,
  onTime,
  onEnded,
  selected,
  onSelect,
  onTransform,
  onTransformEnd,
}: {
  project: Project;
  time: number;
  playing: boolean;
  rate?: number;
  overlay?: Guides;
  onTime: (t: number) => void;
  onEnded: () => void;
  selected: string[];
  onSelect: (id: string | null) => void;
  onTransform: (id: string, patch: { x?: number; y?: number; scale?: number }) => void;
  onTransformEnd: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const els = useRef(new Map<string, MediaEl>());
  const state = useRef({ project, time, playing, rate, overlay, selected, onTime, onEnded });
  const scratch = useRef<HTMLCanvasElement | null>(null);
  const boxes = useRef<Box[]>([]);
  const guides = useRef<{ v: boolean; h: boolean }>({ v: false, h: false });
  const clock = useRef<{ t0: number; wall: number } | null>(null);
  state.current = { project, time, playing, rate, overlay, selected, onTime, onEnded };

  // Keep one element per media clip.
  useEffect(() => {
    const map = els.current;
    const wanted = new Set<string>();
    for (const clip of project.clips) {
      if (!clip.mediaId || clip.kind === 'text' || clip.kind === 'adjustment') continue;
      const media = project.media[clip.mediaId];
      if (!media) continue;
      const key = clip.kind === 'image' ? `img:${media.id}` : clip.id;
      wanted.add(key);
      if (map.has(key)) continue;
      const el: MediaEl =
        clip.kind === 'image' ? new Image() : clip.kind === 'audio' ? new Audio() : document.createElement('video');
      if (el instanceof HTMLMediaElement) {
        el.preload = 'auto';
        (el as HTMLVideoElement).playsInline = true;
      }
      el.crossOrigin = 'anonymous';
      map.set(key, el);
      safeObjectUrl(media.url)
        .then((src) => {
          el.src = src;
        })
        .catch(() => undefined);
    }
    for (const [key, el] of Array.from(map.entries())) {
      if (!wanted.has(key)) {
        if (el instanceof HTMLMediaElement) el.pause();
        map.delete(key);
      }
    }
  }, [project.clips, project.media]);

  // Start/stop the clock (and restart it when the shuttle speed changes).
  useEffect(() => {
    clock.current = playing ? { t0: state.current.time, wall: performance.now() } : null;
    if (!playing || rate < 0) for (const el of Array.from(els.current.values())) if (el instanceof HTMLMediaElement) el.pause();
  }, [playing, rate]);

  // A seek while playing restarts the clock from the new time.
  useEffect(() => {
    const c = clock.current;
    if (!c) return;
    const now = c.t0 + (state.current.rate * (performance.now() - c.wall)) / 1000;
    if (Math.abs(now - time) > 0.15 * Math.max(1, Math.abs(state.current.rate))) clock.current = { t0: time, wall: performance.now() };
  }, [time]);

  // Render loop.
  useEffect(() => {
    let raf = 0;
    let lastReported = -1;
    const frame = () => {
      raf = requestAnimationFrame(frame);
      const { project: p, playing: isPlaying, rate: speed, selected: sel } = state.current;
      let t = state.current.time;
      if (isPlaying && clock.current) {
        t = clock.current.t0 + (speed * (performance.now() - clock.current.wall)) / 1000;
        const end = projectDuration(p);
        if (t >= end) {
          t = end;
          state.current.onEnded();
        } else if (t <= 0 && speed < 0) {
          t = 0;
          state.current.onEnded();
        }
        if (Math.abs(t - lastReported) > 1 / 60) {
          lastReported = t;
          state.current.onTime(t);
        }
      }
      sync(p, t, isPlaying && speed > 0, speed);
      draw(p, t, sel);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(
    () => () => {
      for (const el of Array.from(els.current.values())) if (el instanceof HTMLMediaElement) el.pause();
    },
    [],
  );

  const trackOf = (p: Project, c: Clip) => p.tracks.find((tr) => tr.id === c.trackId);

  function sync(p: Project, t: number, isPlaying: boolean, speed: number) {
    for (const c of p.clips) {
      if (c.kind !== 'video' && c.kind !== 'audio') continue;
      const el = els.current.get(c.id) as HTMLMediaElement | undefined;
      if (!el || !el.src) continue;
      const track = trackOf(p, c);
      const active = t >= c.start && t < clipEnd(c);
      if (!active) {
        if (!el.paused) el.pause();
        continue;
      }
      const desired = c.in + (t - c.start) * c.speed;
      const drift = Math.abs(el.currentTime - desired);
      if (drift > (isPlaying ? 0.3 : 0.04) && el.readyState >= 1) el.currentTime = desired;
      const playbackRate = Math.min(16, c.speed * (speed > 0 ? speed : 1));
      if (el.playbackRate !== playbackRate) el.playbackRate = playbackRate;
      el.muted = c.muted || !!track?.muted;
      el.volume = Math.max(0, Math.min(1, c.volume * (c.kind === 'audio' ? (track?.volume ?? 1) : 1) * fadeAt(c, t)));
      if (isPlaying && el.paused) el.play().catch(() => undefined);
      if (!isPlaying && !el.paused) el.pause();
    }
  }

  function draw(p: Project, t: number, sel: string[]) {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const q = Math.min(1, 1280 / Math.max(p.width, p.height));
    const cw = Math.round(p.width * q);
    const ch = Math.round(p.height * q);
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(q, 0, 0, q, 0, 0);
    ctx.fillStyle = p.background;
    ctx.fillRect(0, 0, p.width, p.height);
    const drawn: Box[] = [];

    const ordered = (kind: 'video' | 'text') => p.tracks.filter((tr) => tr.kind === kind && !tr.hidden).reverse();
    for (const track of ordered('video')) {
      for (const c of p.clips) {
        if (c.trackId !== track.id || t < c.start || t >= clipEnd(c)) continue;
        if (c.kind === 'adjustment') {
          if (!c.disabled) applyAdjustment(ctx, canvas, c, t);
          continue;
        }
        const media = c.mediaId ? p.media[c.mediaId] : undefined;
        const el = els.current.get(c.kind === 'image' ? `img:${c.mediaId}` : c.id);
        const box = clipBox(c, media, p.width, p.height);
        drawn.push({ id: c.id, ...box, rotation: c.transform.rotation });
        if (!el) continue;
        const ready = el instanceof HTMLImageElement ? el.complete && el.naturalWidth > 0 : (el as HTMLVideoElement).readyState >= 2;
        if (!ready) continue;
        ctx.save();
        ctx.globalAlpha = c.transform.opacity * fadeAt(c, t);
        ctx.filter = canvasFilter(c.adjust);
        ctx.translate(box.cx, box.cy);
        ctx.rotate((c.transform.rotation * Math.PI) / 180);
        ctx.drawImage(el as CanvasImageSource, -box.w / 2, -box.h / 2, box.w, box.h);
        ctx.restore();
      }
    }
    for (const track of ordered('text')) {
      for (const c of p.clips) {
        if (c.trackId !== track.id || !c.text || t < c.start || t >= clipEnd(c)) continue;
        const box = drawText(ctx, c, p.width, p.height, fadeAt(c, t));
        drawn.push({ id: c.id, ...box, rotation: c.transform.rotation });
      }
    }
    boxes.current = drawn;

    // Selection and guides (preview only).
    for (const b of drawn) {
      if (!sel.includes(b.id)) continue;
      ctx.save();
      ctx.translate(b.cx, b.cy);
      ctx.rotate((b.rotation * Math.PI) / 180);
      ctx.strokeStyle = '#F97316';
      ctx.lineWidth = 3 / q;
      ctx.setLineDash([12 / q, 8 / q]);
      ctx.strokeRect(-b.w / 2, -b.h / 2, b.w, b.h);
      ctx.setLineDash([]);
      ctx.fillStyle = '#FFFFFF';
      const hs = 14 / q;
      for (const [x, y] of [
        [-1, -1],
        [1, -1],
        [-1, 1],
        [1, 1],
      ])
        ctx.fillRect((x * b.w) / 2 - hs / 2, (y * b.h) / 2 - hs / 2, hs, hs);
      ctx.restore();
    }
    drawGuides(ctx, p.width, p.height, q, state.current.overlay);
    if (guides.current.v || guides.current.h) {
      ctx.save();
      ctx.strokeStyle = '#22D3EE';
      ctx.lineWidth = 2 / q;
      if (guides.current.v) {
        ctx.beginPath();
        ctx.moveTo(p.width / 2, 0);
        ctx.lineTo(p.width / 2, p.height);
        ctx.stroke();
      }
      if (guides.current.h) {
        ctx.beginPath();
        ctx.moveTo(0, p.height / 2);
        ctx.lineTo(p.width, p.height / 2);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  /** Recolour everything drawn so far (the tracks below the layer), blended by intensity and fades. */
  function applyAdjustment(ctx: CanvasRenderingContext2D, canvas: HTMLCanvasElement, c: Clip, t: number) {
    const filter = canvasFilter(c.adjust);
    const alpha = Math.max(0, Math.min(1, c.intensity ?? 1)) * fadeAt(c, t);
    if (filter === 'none' || alpha <= 0) return;
    const copy = (scratch.current ??= document.createElement('canvas'));
    if (copy.width !== canvas.width || copy.height !== canvas.height) {
      copy.width = canvas.width;
      copy.height = canvas.height;
    }
    const cctx = copy.getContext('2d')!;
    cctx.clearRect(0, 0, copy.width, copy.height);
    cctx.drawImage(canvas, 0, 0);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.filter = filter;
    ctx.globalAlpha = alpha;
    ctx.drawImage(copy, 0, 0);
    ctx.restore();
  }

  /* ---------- Direct manipulation ---------- */

  const toProject = (e: React.PointerEvent) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    const p = state.current.project;
    return { x: ((e.clientX - rect.left) / rect.width) * p.width, y: ((e.clientY - rect.top) / rect.height) * p.height, scale: p.width / rect.width };
  };

  const onPointerDown = (e: React.PointerEvent) => {
    const pt = toProject(e);
    const p = state.current.project;
    const inside = (b: Box, slack = 0) => {
      const a = (-b.rotation * Math.PI) / 180;
      const dx = pt.x - b.cx;
      const dy = pt.y - b.cy;
      const lx = dx * Math.cos(a) - dy * Math.sin(a);
      const ly = dx * Math.sin(a) + dy * Math.cos(a);
      return Math.abs(lx) <= b.w / 2 + slack && Math.abs(ly) <= b.h / 2 + slack;
    };
    // Prefer the already-selected clip (so its corners can be grabbed), then the topmost.
    const selectedBox = boxes.current.find((b) => state.current.selected.includes(b.id) && inside(b, 20 * pt.scale));
    const hit = selectedBox || [...boxes.current].reverse().find((b) => inside(b));
    if (!hit) {
      onSelect(null);
      return;
    }
    const clip = p.clips.find((c) => c.id === hit.id);
    const track = clip && p.tracks.find((tr) => tr.id === clip.trackId);
    onSelect(hit.id);
    if (!clip || track?.locked) return;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    const startDist = Math.hypot(pt.x - hit.cx, pt.y - hit.cy);
    const nearCorner = startDist > Math.hypot(hit.w / 2, hit.h / 2) - 30 * pt.scale;
    const start = { x: pt.x, y: pt.y, tx: clip.transform.x, ty: clip.transform.y, scale: clip.transform.scale };

    const move = (ev: PointerEvent) => {
      const rect = canvasRef.current!.getBoundingClientRect();
      const x = ((ev.clientX - rect.left) / rect.width) * p.width;
      const y = ((ev.clientY - rect.top) / rect.height) * p.height;
      if (nearCorner) {
        const d = Math.hypot(x - hit.cx, y - hit.cy);
        onTransform(hit.id, { scale: Math.max(0.05, Math.min(8, (start.scale * d) / Math.max(1, startDist))) });
        return;
      }
      let nx = start.tx + (x - start.x) / p.width;
      let ny = start.ty + (y - start.y) / p.height;
      const snapV = Math.abs(nx - 0.5) < 0.015;
      const snapH = Math.abs(ny - 0.5) < 0.015;
      if (snapV) nx = 0.5;
      if (snapH) ny = 0.5;
      guides.current = { v: snapV, h: snapH };
      onTransform(hit.id, { x: nx, y: ny });
    };
    const up = () => {
      guides.current = { v: false, h: false };
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      onTransformEnd();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  return (
    <canvas
      ref={canvasRef}
      onPointerDown={onPointerDown}
      className="block h-full max-h-full w-auto max-w-full rounded-md bg-black shadow-2xl"
      style={{ aspectRatio: `${project.width} / ${project.height}` }}
    />
  );
}
