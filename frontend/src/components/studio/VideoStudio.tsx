'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui';
import { FORMATS, ProjectSummary, VIDEO_MAX_SIZE, VIDEO_MIN_SIZE, clampVideoDimension, deleteProject, listProjects } from './video/model';

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

const ratioLabel = (w: number, h: number) => {
  if (!w || !h) return '';
  const d = gcd(w, h);
  const rw = w / d;
  const rh = h / d;
  if (rw <= 32 && rh <= 32) return `${rw}:${rh}`;
  return `${(w / h).toFixed(2)}:1`;
};

const FEATURES = [
  ['🎞️', 'Multi-track timeline', 'Video, overlay, text and audio tracks'],
  ['✂️', 'Split, trim, ripple', 'Snapping, shortcuts, undo'],
  ['📝', 'Edit by transcript', 'Delete words, fillers and pauses'],
  ['💬', 'Auto captions', 'Styled, timed, editable'],
  ['🔤', 'Text & titles', 'Presets, your fonts, outlines'],
  ['🎵', 'Music & voice-over', 'Mix volume, fades, record'],
  ['🎨', 'Colour & speed', 'Looks, 0.25×–4×, picture in picture'],
  ['📤', 'Export & post', 'MP4 to library, straight into a post'],
] as const;

const ago = (t: number) => {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
};

/** Media Studio's Video editor tab: start a project, or reopen one. */
export function VideoStudio() {
  const router = useRouter();
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [customOpen, setCustomOpen] = useState(false);
  const [customWidth, setCustomWidth] = useState('1920');
  const [customHeight, setCustomHeight] = useState('1080');

  useEffect(() => setProjects(listProjects()), []);

  const parsedW = clampVideoDimension(Number(customWidth), 1920);
  const parsedH = clampVideoDimension(Number(customHeight), 1080);

  const startCustom = (e: React.FormEvent) => {
    e.preventDefault();
    const w = clampVideoDimension(Number(customWidth), 1920);
    const h = clampVideoDimension(Number(customHeight), 1080);
    router.push(`/media/video-editor?width=${w}&height=${h}`);
  };

  return (
    <div className="space-y-8">
      <section>
        <h2 className="mb-1 text-lg font-semibold text-text">New video</h2>
        <p className="mb-4 text-sm text-muted">Pick a format. You can change it later in the project settings.</p>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {FORMATS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => router.push(`/media/video-editor?format=${encodeURIComponent(f.id)}`)}
              className="group flex flex-col items-center gap-3 rounded-2xl border border-border bg-surface p-5 transition hover:-translate-y-0.5 hover:border-brand hover:shadow-lg"
            >
              <div className="flex h-24 items-center justify-center">
                <div
                  className="rounded-md border-2 border-border bg-gradient-to-br from-brand/30 to-indigo-500/30 transition group-hover:border-brand"
                  style={{ height: f.height >= f.width ? 88 : (88 * f.height) / f.width, width: f.width >= f.height ? 88 : (88 * f.width) / f.height }}
                />
              </div>
              <div className="text-center">
                <p className="text-[15px] font-semibold text-text">
                  {f.label} <span className="text-muted">{f.id}</span>
                </p>
                <p className="text-[12px] text-muted">{f.hint}</p>
              </div>
            </button>
          ))}
          <button
            type="button"
            onClick={() => setCustomOpen((v) => !v)}
            aria-expanded={customOpen}
            className={`group flex flex-col items-center gap-3 rounded-2xl border bg-surface p-5 transition hover:-translate-y-0.5 hover:border-brand hover:shadow-lg ${
              customOpen ? 'border-brand ring-1 ring-brand/40' : 'border-border'
            }`}
          >
            <div className="flex h-24 items-center justify-center">
              <div
                className="flex items-center justify-center rounded-md border-2 border-dashed border-border bg-gradient-to-br from-brand/20 to-indigo-500/20 text-xs font-medium text-muted transition group-hover:border-brand group-hover:text-text"
                style={{
                  height: parsedH >= parsedW ? 88 : Math.max(32, (88 * parsedH) / parsedW),
                  width: parsedW >= parsedH ? 88 : Math.max(32, (88 * parsedW) / parsedH),
                }}
              >
                W×H
              </div>
            </div>
            <div className="text-center">
              <p className="text-[15px] font-semibold text-text">
                Custom <span className="text-muted">{ratioLabel(parsedW, parsedH)}</span>
              </p>
              <p className="text-[12px] text-muted">Any width and height</p>
            </div>
          </button>
        </div>

        {customOpen && (
          <form
            onSubmit={startCustom}
            className="mt-3 flex flex-wrap items-end gap-3 rounded-2xl border border-border bg-surface p-4"
          >
            <label className="flex flex-col gap-1 text-[12px] font-medium text-text">
              Width (px)
              <input
                type="number"
                min={VIDEO_MIN_SIZE}
                max={VIDEO_MAX_SIZE}
                step={2}
                value={customWidth}
                onChange={(e) => setCustomWidth(e.target.value)}
                onBlur={() => setCustomWidth(String(clampVideoDimension(Number(customWidth), 1920)))}
                className="h-9 w-28 rounded-lg border border-border bg-surface-muted px-2.5 text-[13px] text-text focus:border-brand focus:outline-none"
              />
            </label>
            <button
              type="button"
              title="Swap width and height"
              aria-label="Swap width and height"
              onClick={() => {
                setCustomWidth(customHeight);
                setCustomHeight(customWidth);
              }}
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-border bg-surface-muted text-sm text-muted transition hover:border-brand hover:text-text"
            >
              ⇄
            </button>
            <label className="flex flex-col gap-1 text-[12px] font-medium text-text">
              Height (px)
              <input
                type="number"
                min={VIDEO_MIN_SIZE}
                max={VIDEO_MAX_SIZE}
                step={2}
                value={customHeight}
                onChange={(e) => setCustomHeight(e.target.value)}
                onBlur={() => setCustomHeight(String(clampVideoDimension(Number(customHeight), 1080)))}
                className="h-9 w-28 rounded-lg border border-border bg-surface-muted px-2.5 text-[13px] text-text focus:border-brand focus:outline-none"
              />
            </label>
            <div className="flex flex-col justify-center pb-1 text-[12px] text-muted">
              <span>
                {parsedW}×{parsedH} px · {ratioLabel(parsedW, parsedH)}
              </span>
              <span className="text-[11px]">
                {VIDEO_MIN_SIZE}–{VIDEO_MAX_SIZE} px (even values)
              </span>
            </div>
            <div className="ml-auto flex items-center gap-2">
              <Button type="button" variant="ghost" onClick={() => setCustomOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary">
                Create video
              </Button>
            </div>
          </form>
        )}
      </section>

      {projects.length > 0 && (
        <section>
          <h2 className="mb-4 text-lg font-semibold text-text">Recent projects</h2>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            {projects.map((p) => (
              <div key={p.id} className="group relative overflow-hidden rounded-xl border border-border bg-surface">
                <button type="button" className="block w-full text-left" onClick={() => router.push(`/media/video-editor?project=${p.id}`)}>
                  <div className="flex aspect-video items-center justify-center bg-black">
                    {p.thumb ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={p.thumb} alt="" className="h-full w-full object-cover opacity-90" />
                    ) : (
                      <span className="text-3xl" aria-hidden>🎬</span>
                    )}
                  </div>
                  <div className="p-2.5">
                    <p className="truncate text-[13px] font-medium text-text">{p.name}</p>
                    <p className="text-[11px] text-muted">
                      {p.width}×{p.height} · {p.duration.toFixed(0)}s · {ago(p.updatedAt)}
                    </p>
                  </div>
                </button>
                <button
                  type="button"
                  aria-label={`Delete ${p.name}`}
                  onClick={() => {
                    if (!window.confirm(`Delete “${p.name}”? Its exported videos stay in your library.`)) return;
                    deleteProject(p.id);
                    setProjects(listProjects());
                  }}
                  className="absolute right-1.5 top-1.5 hidden h-7 w-7 items-center justify-center rounded-full bg-black/70 text-[12px] text-white group-hover:flex"
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="rounded-2xl border border-border bg-surface p-5">
        <h2 className="mb-4 text-[15px] font-semibold text-text">What you can do</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {FEATURES.map(([icon, title, hint]) => (
            <div key={title} className="flex gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand/15 text-lg" aria-hidden>
                {icon}
              </span>
              <div>
                <p className="text-[13px] font-medium text-text">{title}</p>
                <p className="text-[12px] text-muted">{hint}</p>
              </div>
            </div>
          ))}
        </div>
        <div className="mt-5">
          <Button variant="primary" onClick={() => router.push('/media/video-editor?format=9%3A16')}>
            Start a vertical video
          </Button>
        </div>
      </section>
    </div>
  );
}
