'use client';

import React, { useRef, useState } from 'react';
import api from '@/services/api';
import toast from '@/utils/toast';
import { Button, cn } from '@/components/ui';
import { errorText } from '../shared';
import { LOOKS, Look, autoEnhance, deleteLook, framePixels, full, isNeutral, matchImage, saveLook, savedLooks, thumbFilter } from './colour';
import { Adjust, Clip, Project, clipEnd } from './model';

/** The picture a colour setting is judged against: the clip itself, or what an adjustment layer covers. */
export function frameSourceFor(project: Project, target: Clip | null, time: number): { url: string; kind: 'video' | 'image'; at: number } | null {
  const visible = (c: Clip) => (c.kind === 'video' || c.kind === 'image') && !!c.mediaId;
  let clip: Clip | undefined = target && visible(target) ? target : undefined;
  if (!clip) {
    const from = target ? target.start : 0;
    const to = target ? clipEnd(target) : Number.POSITIVE_INFINITY;
    const at = time >= from && time < to ? time : from;
    const order = project.tracks.filter((t) => t.kind === 'video').map((t) => t.id);
    // The topmost visible clip under that moment.
    clip = project.clips
      .filter((c) => visible(c) && at >= c.start && at < clipEnd(c))
      .sort((a, b) => order.indexOf(a.trackId) - order.indexOf(b.trackId))[0];
    if (!clip) return null;
    const media = project.media[clip.mediaId!];
    return media ? { url: media.url, kind: clip.kind as 'video' | 'image', at: clip.in + (at - clip.start) * clip.speed } : null;
  }
  const media = project.media[clip.mediaId!];
  if (!media) return null;
  const inside = time >= clip.start && time < clipEnd(clip);
  const at = inside ? clip.in + (time - clip.start) * clip.speed : (clip.in + clip.out) / 2;
  return { url: media.url, kind: clip.kind as 'video' | 'image', at };
}

function Slider({
  label,
  value,
  min,
  max,
  centre,
  onChange,
  onDone,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  centre: number;
  onChange: (v: number) => void;
  onDone: () => void;
}) {
  return (
    <label className="block">
      <span className="flex justify-between text-[12px] text-text">
        {label}
        <button
          type="button"
          className="font-mono text-[11px] text-muted hover:text-text"
          title="Reset"
          onClick={(e) => {
            e.preventDefault();
            onChange(centre);
            onDone();
          }}
        >
          {(value - centre >= 0 ? '+' : '') + (value - centre).toFixed(2)}
        </button>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={0.01}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        onPointerUp={onDone}
        onKeyUp={onDone}
        onDoubleClick={() => {
          onChange(centre);
          onDone();
        }}
        className="mt-1 w-full accent-brand"
      />
    </label>
  );
}

/**
 * Colour for one target (a clip or an adjustment layer). With no target, choosing a
 * look or describing one creates an adjustment layer through `onCreate`.
 */
export function ColourControls({
  project,
  target,
  time,
  thumb,
  onChange,
  onCommit,
  onCreate,
}: {
  project: Project;
  target: Clip | null;
  time: number;
  thumb?: string;
  onChange: (adjust: Adjust, live?: boolean) => void;
  onCommit: () => void;
  onCreate?: (adjust: Adjust, label: string) => void;
}) {
  const [saved, setSaved] = useState<Look[]>(() => (typeof window === 'undefined' ? [] : savedLooks()));
  const [busy, setBusy] = useState<string | null>(null);
  const [prompt, setPrompt] = useState('');
  const [naming, setNaming] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const a = full(target?.adjust);
  // Previews of the looks on a real frame when there is one.
  thumb ??= (target?.mediaId && project.media[target.mediaId]?.thumb) || Object.values(project.media).find((m) => m.thumb)?.thumb;

  const apply = (adjust: Adjust, label: string) => {
    if (target) onChange(adjust);
    else onCreate?.(adjust, label);
  };

  const frame = async () => {
    const src = frameSourceFor(project, target, time);
    if (!src) throw new Error('Put a video or image under the playhead first.');
    return framePixels(src.url, src.kind, src.at);
  };

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (err) {
      toast.error(errorText(err, 'That did not work.'));
    } finally {
      setBusy(null);
    }
  };

  const enhance = () =>
    run('auto', async () => {
      apply(await autoEnhance(await frame()), 'Auto enhance');
      toast.success('Exposure, contrast and white balance corrected. Fine-tune with the sliders.');
    });

  const match = (file: File) =>
    run('match', async () => {
      apply(await matchImage(await frame(), file), 'Matched look');
      toast.success(`Colours matched to ${file.name}.`);
    });

  const describe = () =>
    run('describe', async () => {
      const res: any = await api.colourLook(prompt.trim());
      const { name, ...adjust } = res.data || {};
      apply(full(adjust), name || 'Custom look');
      toast.success(`Applied “${name || 'Custom look'}”.`);
    });

  const looks = [...saved, ...LOOKS];
  const set = (key: keyof Adjust, v: number, live = true) => onChange({ ...a, [key]: v }, live);

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-1.5">
        {looks.map((l) => (
          <div key={l.id} className="group relative">
            <button
              type="button"
              onClick={() => apply(l.adjust, l.label)}
              title={target ? `Apply ${l.label}` : `Add an adjustment layer with ${l.label}`}
              className="w-full overflow-hidden rounded-md border border-border text-[11px] text-muted hover:border-brand"
            >
              <span
                className="block h-8 bg-cover bg-center"
                style={{ backgroundImage: thumb ? `url(${thumb})` : 'linear-gradient(135deg,#f97316,#6366f1)', filter: thumbFilter(l.adjust) }}
              />
              <span className="block truncate px-0.5">{l.label}</span>
            </button>
            {l.id.startsWith('saved-') && (
              <button
                type="button"
                aria-label={`Delete saved look ${l.label}`}
                onClick={() => setSaved(deleteLook(l.id))}
                className="absolute -right-1 -top-1 hidden h-4 w-4 rounded-full bg-black/80 text-[10px] text-white group-hover:block"
              >
                ×
              </button>
            )}
          </div>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-1.5">
        <Button size="sm" onClick={enhance} loading={busy === 'auto'} title="Fix exposure, contrast and white balance from the frame">
          ✨ Auto enhance
        </Button>
        <Button size="sm" onClick={() => fileRef.current?.click()} loading={busy === 'match'} title="Copy the colours of a photo or still">
          🖼 Match image
        </Button>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) match(file);
          }}
        />
      </div>

      <div className="flex gap-1.5">
        <input
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && prompt.trim() && describe()}
          placeholder="Describe a look: warm golden hour…"
          aria-label="Describe a look"
          className="h-8 min-w-0 flex-1 rounded-md border border-border bg-surface-muted px-2 text-[12px] text-text"
        />
        <Button size="sm" onClick={describe} loading={busy === 'describe'} disabled={!prompt.trim()} title="AI turns the description into colour settings">
          AI
        </Button>
      </div>

      {target && (
        <>
          <Slider label="Brightness" value={a.brightness} min={-0.5} max={0.5} centre={0} onChange={(v) => set('brightness', v)} onDone={onCommit} />
          <Slider label="Contrast" value={a.contrast} min={0.3} max={2} centre={1} onChange={(v) => set('contrast', v)} onDone={onCommit} />
          <Slider label="Saturation" value={a.saturation} min={0} max={3} centre={1} onChange={(v) => set('saturation', v)} onDone={onCommit} />
          <Slider label="Temperature" value={a.temperature} min={-1} max={1} centre={0} onChange={(v) => set('temperature', v)} onDone={onCommit} />
          <Slider label="Tint" value={a.tint} min={-1} max={1} centre={0} onChange={(v) => set('tint', v)} onDone={onCommit} />
          <Slider label="Highlights" value={a.highlights} min={-1} max={1} centre={0} onChange={(v) => set('highlights', v)} onDone={onCommit} />
          <Slider label="Shadows" value={a.shadows} min={-1} max={1} centre={0} onChange={(v) => set('shadows', v)} onDone={onCommit} />
          {naming === null ? (
            <div className="flex gap-1.5">
              <Button size="sm" variant="ghost" onClick={() => onChange(full({}))} disabled={isNeutral(a)}>
                Reset
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setNaming('')} disabled={isNeutral(a)} title="Keep this look to use again">
                ☆ Save look
              </Button>
            </div>
          ) : (
            <form
              className="flex gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                setSaved(saveLook(naming, a));
                setNaming(null);
                toast.success('Look saved. It is at the start of the list.');
              }}
            >
              <input
                autoFocus
                value={naming}
                onChange={(e) => setNaming(e.target.value)}
                placeholder="Name this look"
                aria-label="Look name"
                className="h-8 min-w-0 flex-1 rounded-md border border-border bg-surface-muted px-2 text-[12px] text-text"
              />
              <Button size="sm" type="submit">
                Save
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setNaming(null)}>
                ✕
              </Button>
            </form>
          )}
        </>
      )}
    </div>
  );
}
