'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import api from '@/services/api';
import toast from '@/utils/toast';
import { Alert, Button, Modal, Spinner, cn } from '@/components/ui';
import { downloadBlob, errorText, safeObjectUrl } from '../shared';
import { full } from './colour';
import { Project, clipBox, drawText, projectDuration } from './model';

type Quality = 'small' | 'standard' | 'high';

/** Draw a text clip alone and crop it to its pixels, for the server to overlay. */
function textPng(project: Project, clip: Project['clips'][number], s: number) {
  const W = Math.round(project.width * s);
  const H = Math.round(project.height * s);
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(s, s);
  drawText(ctx, clip, project.width, project.height, 1);
  const data = ctx.getImageData(0, 0, W, H).data;
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (data[(y * W + x) * 4 + 3] > 0) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  const crop = document.createElement('canvas');
  crop.width = w;
  crop.height = h;
  crop.getContext('2d')!.drawImage(canvas, x0, y0, w, h, 0, 0, w, h);
  return { png: crop.toDataURL('image/png'), x: x0, y: y0 };
}

export function buildRenderProject(project: Project, scale: number, quality: Quality) {
  const s = scale;
  const W = project.width * s;
  const H = project.height * s;
  const videoTracks = project.tracks.filter((t) => t.kind === 'video').reverse();
  const textTracks = project.tracks.filter((t) => t.kind === 'text' && !t.hidden).reverse();
  const clips: any[] = [];
  for (const c of project.clips) {
    const track = project.tracks.find((t) => t.id === c.trackId);
    if (!track) continue;
    if (c.kind === 'adjustment') {
      if (track.hidden || c.disabled) continue;
      clips.push({
        kind: 'adjustment',
        url: '',
        start: c.start,
        in: c.in,
        out: c.out,
        speed: c.speed,
        fadeIn: c.fadeIn,
        fadeOut: c.fadeOut,
        layer: videoTracks.indexOf(track),
        intensity: c.intensity ?? 1,
        ...full(c.adjust),
      });
      continue;
    }
    if (c.kind === 'text' || !c.mediaId) continue;
    const media = project.media[c.mediaId];
    if (!media) continue;
    if (c.kind === 'audio') {
      if (track.muted || c.muted) continue;
      clips.push({
        kind: 'audio',
        url: media.url,
        start: c.start,
        in: c.in,
        out: c.out,
        speed: c.speed,
        volume: c.volume,
        trackVolume: track.volume ?? 1,
        fadeIn: c.fadeIn,
        fadeOut: c.fadeOut,
      });
      continue;
    }
    if (track.hidden) continue;
    const box = clipBox(c, media, project.width, project.height);
    clips.push({
      kind: c.kind,
      url: media.url,
      start: c.start,
      in: c.in,
      out: c.out,
      speed: c.speed,
      volume: c.volume,
      muted: c.muted || track.muted,
      fadeIn: c.fadeIn,
      fadeOut: c.fadeOut,
      layer: videoTracks.indexOf(track),
      x: (box.cx - box.w / 2) * s,
      y: (box.cy - box.h / 2) * s,
      w: box.w * s,
      h: box.h * s,
      rotation: c.transform.rotation,
      opacity: c.transform.opacity,
      ...full(c.adjust),
    });
  }
  const overlays: any[] = [];
  for (const track of textTracks) {
    for (const c of project.clips) {
      if (c.trackId !== track.id || !c.text) continue;
      const img = textPng(project, c, s);
      if (!img) continue;
      overlays.push({ ...img, start: c.start, end: c.start + (c.out - c.in) / c.speed, fadeIn: c.fadeIn, fadeOut: c.fadeOut });
    }
  }
  return {
    name: project.name,
    width: Math.round(W / 2) * 2,
    height: Math.round(H / 2) * 2,
    fps: project.fps,
    background: project.background,
    duration: projectDuration(project),
    quality,
    clips,
    overlays,
  };
}

export function ExportDialog({ open, onClose, project }: { open: boolean; onClose: () => void; project: Project }) {
  const router = useRouter();
  const [res, setRes] = useState<'full' | '720'>('full');
  const [quality, setQuality] = useState<Quality>('standard');
  const [phase, setPhase] = useState<'idle' | 'rendering' | 'done' | 'error'>('idle');
  const [elapsed, setElapsed] = useState(0);
  const [result, setResult] = useState<{ url: string; bytes: number; duration: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const duration = projectDuration(project);
  const short = Math.min(project.width, project.height);
  const scale = res === '720' ? 720 / short : 1;

  useEffect(() => {
    if (phase !== 'rendering') return;
    const start = Date.now();
    const t = setInterval(() => setElapsed((Date.now() - start) / 1000), 500);
    return () => clearInterval(t);
  }, [phase]);

  useEffect(() => {
    if (open && phase !== 'rendering') {
      setPhase('idle');
      setResult(null);
      setError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const render = async () => {
    setPhase('rendering');
    setElapsed(0);
    setError(null);
    try {
      const payload = buildRenderProject(project, scale, quality);
      const r: any = await api.renderVideo(payload);
      setResult(r.data);
      setPhase('done');
    } catch (err) {
      setError(errorText(err, 'The render failed.'));
      setPhase('error');
    }
  };

  const download = async () => {
    if (!result) return;
    try {
      const blob = await (await fetch(await safeObjectUrl(result.url))).blob();
      downloadBlob(blob, `${project.name || 'video'}.mp4`);
    } catch (err) {
      toast.error(errorText(err, 'Download failed.'));
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => phase !== 'rendering' && onClose()}
      title={phase === 'done' ? 'Your video is ready' : 'Export video'}
      size="lg"
      footer={
        phase === 'done' ? (
          <>
            <Button variant="ghost" onClick={onClose}>
              Keep editing
            </Button>
            <Button onClick={download}>Download</Button>
            <Button onClick={() => navigator.clipboard.writeText(result!.url).then(() => toast.success('Link copied'))}>Copy link</Button>
            <Button variant="primary" onClick={() => router.push(`/posts/create?mediaUrl=${encodeURIComponent(result!.url)}`)}>
              Use in a post
            </Button>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose} disabled={phase === 'rendering'}>
              Cancel
            </Button>
            <Button variant="primary" onClick={render} loading={phase === 'rendering'} disabled={!duration}>
              {phase === 'error' ? 'Try again' : 'Export'}
            </Button>
          </>
        )
      }
    >
      {phase === 'done' && result ? (
        <div className="space-y-3">
          <video src={result.url} controls className="max-h-[50vh] w-full rounded-lg bg-black" />
          <Alert tone="success">Saved to your library in “Edited videos” · {(result.bytes / 1024 / 1024).toFixed(1)} MB · {result.duration.toFixed(1)}s</Alert>
        </div>
      ) : phase === 'rendering' ? (
        <div className="flex flex-col items-center gap-3 py-10 text-center">
          <Spinner />
          <p className="text-[14px] font-medium text-text">Rendering your video… {Math.floor(elapsed)}s</p>
          <p className="max-w-sm text-[12px] text-muted">
            This usually takes about as long as the video itself. Keep this window open; the result is saved to your library.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {error && <Alert tone="danger">{error}</Alert>}
          <div className="grid grid-cols-3 gap-3 text-center">
            <Stat label="Length" value={`${duration.toFixed(1)}s`} />
            <Stat label="Size" value={`${Math.round(project.width * scale)}×${Math.round(project.height * scale)}`} />
            <Stat label="Format" value="MP4 · H.264" />
          </div>
          <Choice
            label="Resolution"
            value={res}
            onChange={(v) => setRes(v as 'full' | '720')}
            options={[
              { v: 'full', label: `${short}p`, hint: 'Best for posting' },
              { v: '720', label: '720p', hint: 'Smaller, faster' },
            ]}
          />
          <Choice
            label="Quality"
            value={quality}
            onChange={(v) => setQuality(v as Quality)}
            options={[
              { v: 'small', label: 'Small file', hint: 'Quick to upload' },
              { v: 'standard', label: 'Recommended', hint: 'Balanced' },
              { v: 'high', label: 'Best quality', hint: 'Largest file' },
            ]}
          />
          <p className="text-[12px] text-muted">Captions and text are burned into the video exactly as they look in the preview.</p>
        </div>
      )}
    </Modal>
  );
}

const Stat = ({ label, value }: { label: string; value: string }) => (
  <div className="rounded-lg border border-border bg-surface-muted p-2">
    <p className="text-[11px] text-muted">{label}</p>
    <p className="text-[14px] font-semibold text-text">{value}</p>
  </div>
);

function Choice({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: { v: string; label: string; hint: string }[] }) {
  return (
    <div>
      <p className="mb-1.5 text-[12px] font-medium text-text">{label}</p>
      <div className="grid grid-cols-3 gap-2">
        {options.map((o) => (
          <button
            key={o.v}
            type="button"
            onClick={() => onChange(o.v)}
            className={cn('rounded-lg border px-3 py-2 text-left', value === o.v ? 'border-brand bg-brand/10' : 'border-border hover:border-brand/60')}
          >
            <span className="block text-[13px] font-medium text-text">{o.label}</span>
            <span className="block text-[11px] text-muted">{o.hint}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
