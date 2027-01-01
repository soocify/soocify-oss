'use client';

import React, { useState } from 'react';
import api from '@/services/api';
import toast from '@/utils/toast';
import { Button, Switch, cn } from '@/components/ui';
import { BUILT_IN_FONTS, errorText, useLibraryFonts } from '../shared';
import { ColourControls } from './ColourControls';
import { Clip, FORMATS, MediaRef, Transform, VIDEO_MAX_SIZE, VIDEO_MIN_SIZE, clampVideoDimension, clipLength, linkedIds, uid } from './model';
import { formatCombo, useKeymap, withKey } from './shortcuts';
import type { ProjectApi } from './useProject';

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border-b border-border px-3 py-3">
      <h4 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted">{title}</h4>
      <div className="space-y-2.5">{children}</div>
    </section>
  );
}

function Slider({
  label,
  value,
  min,
  max,
  step = 0.01,
  format,
  onChange,
  onDone,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  format?: (v: number) => string;
  onChange: (v: number) => void;
  onDone: () => void;
}) {
  return (
    <label className="block">
      <span className="flex justify-between text-[12px] text-text">
        {label}
        <span className="font-mono text-[11px] text-muted">{format ? format(value) : value.toFixed(2)}</span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        onPointerUp={onDone}
        onKeyUp={onDone}
        className="mt-1 w-full accent-brand"
      />
    </label>
  );
}

function Chips<T extends string | number>({ options, value, onChange }: { options: { v: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="flex flex-wrap gap-1">
      {options.map((o) => (
        <button
          key={String(o.v)}
          type="button"
          onClick={() => onChange(o.v)}
          className={cn('rounded-md border px-2 py-1 text-[11px]', value === o.v ? 'border-brand bg-brand/15 text-text' : 'border-border text-muted hover:text-text')}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

const Colour = ({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) => (
  <label className="flex items-center justify-between text-[12px] text-text">
    {label}
    <input type="color" value={/^#[0-9a-f]{6}$/i.test(value) ? value : '#000000'} onChange={(e) => onChange(e.target.value)} className="h-7 w-10 cursor-pointer rounded border border-border bg-transparent" />
  </label>
);

export function Inspector({
  projectApi,
  selected,
  time,
  onSplit,
  onDuplicate,
  onDelete,
  onShowShortcuts,
  onAskAI,
}: {
  projectApi: ProjectApi;
  selected: string[];
  time: number;
  onSplit: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onShowShortcuts: () => void;
  onAskAI?: () => void;
}) {
  const { project, update, patchClip, commit } = projectApi;
  const fonts = useLibraryFonts();
  const keymap = useKeymap();
  const [cleaning, setCleaning] = useState<'denoise' | 'voice' | null>(null);
  // A linked pair counts as one selection: the inspector shows the clip that was clicked.
  const oneGroup = selected.length > 1 && linkedIds(project.clips, [selected[0]]).length === selected.length && selected.every((id) => linkedIds(project.clips, [selected[0]]).includes(id));
  const clip = selected.length === 1 || oneGroup ? project.clips.find((c) => c.id === selected[0]) : undefined;

  if (selected.length > 1 && !oneGroup) {
    const picked = project.clips.filter((c) => selected.includes(c.id));
    const canLink = picked.length >= 2 && picked.every((c) => c.kind === 'video' || c.kind === 'audio') && picked.some((c) => c.kind === 'audio');
    return (
      <div className="space-y-2 p-3">
        <p className="text-[13px] text-text">{selected.length} clips selected</p>
        {canLink && (
          <Button
            fullWidth
            title={withKey('Link clips', keymap.toggleLink)}
            onClick={() => {
              const moved = projectApi.linkClips(selected);
              toast.success(moved ? 'Linked, and the sound is back in sync with the picture.' : 'Linked: they now move together.');
            }}
          >
            🔗 Link clips
          </Button>
        )}
        <Button variant="danger" fullWidth onClick={onDelete}>
          Delete selected
        </Button>
      </div>
    );
  }

  if (!clip) {
    const format = FORMATS.find((f) => f.width === project.width && f.height === project.height);
    return (
      <div>
        <Section title="Project">
          <label className="block text-[12px] text-text">
            Name
            <input
              value={project.name}
              onChange={(e) => update((p) => ({ ...p, name: e.target.value }), { history: false })}
              onBlur={commit}
              className="mt-1 h-8 w-full rounded-md border border-border bg-surface-muted px-2 text-[12px] text-text"
            />
          </label>
          <span className="block text-[12px] text-text">Format</span>
          <div className="grid grid-cols-2 gap-1.5">
            {FORMATS.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => update((p) => ({ ...p, width: f.width, height: f.height }))}
                className={cn('rounded-md border px-2 py-1.5 text-left', format?.id === f.id ? 'border-brand bg-brand/10' : 'border-border hover:border-brand/60')}
              >
                <span className="block text-[12px] font-medium text-text">{f.id} {f.label}</span>
                <span className="block text-[10px] text-muted">{f.hint}</span>
              </button>
            ))}
          </div>
          <div className="space-y-1">
            <span className="block text-[12px] text-text">
              Custom size (px) {!format && <span className="text-brand">· active</span>}
            </span>
            <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-1.5">
              <input
                type="number"
                aria-label="Width in pixels"
                min={VIDEO_MIN_SIZE}
                max={VIDEO_MAX_SIZE}
                step={2}
                value={project.width}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (Number.isFinite(n) && n > 0) update((p) => ({ ...p, width: Math.round(n) }), { history: false });
                }}
                onBlur={() => {
                  update((p) => ({ ...p, width: clampVideoDimension(p.width, 1080) }));
                  commit();
                }}
                className="h-8 w-full rounded-md border border-border bg-surface-muted px-2 text-[12px] text-text"
              />
              <button
                type="button"
                title="Swap width and height"
                aria-label="Swap width and height"
                onClick={() => update((p) => ({ ...p, width: p.height, height: p.width }))}
                className="flex h-8 w-7 items-center justify-center rounded-md border border-border bg-surface-muted text-[11px] text-muted hover:border-brand hover:text-text"
              >
                ⇄
              </button>
              <input
                type="number"
                aria-label="Height in pixels"
                min={VIDEO_MIN_SIZE}
                max={VIDEO_MAX_SIZE}
                step={2}
                value={project.height}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (Number.isFinite(n) && n > 0) update((p) => ({ ...p, height: Math.round(n) }), { history: false });
                }}
                onBlur={() => {
                  update((p) => ({ ...p, height: clampVideoDimension(p.height, 1920) }));
                  commit();
                }}
                className="h-8 w-full rounded-md border border-border bg-surface-muted px-2 text-[12px] text-text"
              />
            </div>
          </div>
          <Colour label="Background" value={project.background} onChange={(v) => update((p) => ({ ...p, background: v }))} />
          <span className="block text-[12px] text-text">Frame rate</span>
          <Chips options={[24, 25, 30, 60].map((v) => ({ v, label: `${v} fps` }))} value={project.fps} onChange={(v) => update((p) => ({ ...p, fps: v }))} />
        </Section>
        <div className="space-y-2 p-3 text-[12px] text-muted">
          <p className="flex items-center justify-between font-medium text-text">
            Shortcuts
            <button type="button" onClick={onShowShortcuts} className="text-[11px] font-normal text-brand hover:underline">
              All shortcuts · customise
            </button>
          </p>
          {(
            [
              ['playPause', 'Play / pause'],
              ['backward', 'Backward · K pause · L forward'],
              ['split', 'Split at playhead'],
              ['trimBefore', 'Cut before playhead'],
              ['trimAfter', 'Cut after playhead'],
              ['copy', 'Copy clip'],
              ['paste', 'Paste at playhead'],
              ['duplicate', 'Duplicate'],
              ['undo', 'Undo'],
            ] as const
          ).map(([id, text]) => (
            <p key={id} className="flex items-center justify-between gap-2">
              <kbd className="shrink-0 rounded border border-border bg-surface-muted px-1.5 font-mono text-[11px] text-text">
                {keymap[id][0] ? formatCombo(keymap[id][0]) : '—'}
              </kbd>
              <span className="text-right">{text}</span>
            </p>
          ))}
        </div>
      </div>
    );
  }

  const set = (patch: Partial<Clip>, live = false) => patchClip(clip.id, patch, live ? { history: false } : undefined);
  const setT = (patch: Partial<Transform>, live = true) => set({ transform: { ...clip.transform, ...patch } }, live);
  const setText = (patch: Partial<NonNullable<Clip['text']>>, live = false) => set({ text: { ...clip.text!, ...patch } }, live);
  const visual = clip.kind !== 'audio' && clip.kind !== 'adjustment';
  const audible = clip.kind === 'video' || clip.kind === 'audio';
  const media = clip.mediaId ? project.media[clip.mediaId] : undefined;
  const inside = time > clip.start && time < clip.start + clipLength(clip);
  const partners = clip.link ? project.clips.filter((c) => c.link === clip.link && c.id !== clip.id) : [];
  const hasSeparateSound = clip.kind === 'video' && partners.some((c) => c.kind === 'audio');

  /** Replace the sound with a cleaned-up copy; a video's sound is separated first. */
  const clean = async (mode: 'denoise' | 'voice') => {
    let audioId: string | null = clip.kind === 'audio' ? clip.id : partners.find((c) => c.kind === 'audio')?.id || null;
    if (!audioId && clip.kind === 'video') audioId = projectApi.separateAudio(clip.id);
    // separateAudio's update has not rendered yet: read the source from this clip.
    const sourceMedia = clip.kind === 'audio' ? media : clip.mediaId ? project.media[clip.mediaId] : undefined;
    const audio = project.clips.find((c) => c.id === audioId);
    const original = audio?.originalMediaId ? project.media[audio.originalMediaId] : sourceMedia;
    if (!audioId || !original) return;
    setCleaning(mode);
    try {
      const res: any = await api.enhanceAudio(original.url, mode);
      const ref: MediaRef = {
        id: uid(),
        url: res.data.url,
        name: `${original.name} · ${mode === 'voice' ? 'voice' : 'clean'}`,
        kind: 'audio',
        duration: Number(res.data.duration) || original.duration,
        width: 0,
        height: 0,
      };
      const id = audioId;
      update((p) => ({
        ...p,
        media: { ...p.media, [ref.id]: ref },
        clips: p.clips.map((c) => (c.id === id ? { ...c, mediaId: ref.id, originalMediaId: c.originalMediaId || original.id } : c)),
      }));
      toast.success(mode === 'voice' ? 'Voice brought forward; background reduced.' : 'Background noise reduced.');
    } catch (err) {
      toast.error(errorText(err, 'Could not clean up the sound.'));
    } finally {
      setCleaning(null);
    }
  };
  const soundClip = clip.kind === 'audio' ? clip : partners.find((c) => c.kind === 'audio');
  const fontOptions = [...fonts.map((f) => f.family), ...BUILT_IN_FONTS.map((f: any) => (typeof f === 'string' ? f : f.family || f.value))].filter(Boolean);

  return (
    <div>
      <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
        <span className="rounded bg-surface-muted px-1.5 py-0.5 text-[10px] font-bold uppercase text-muted">{clip.caption ? 'caption' : clip.kind}</span>
        {clip.kind === 'audio' ? (
          <input
            value={clip.label ?? media?.name ?? ''}
            onChange={(e) => set({ label: e.target.value }, true)}
            onBlur={(e) => {
              const trimmed = e.target.value.trim();
              set({ label: trimmed || undefined });
              commit();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            }}
            aria-label="Audio clip name"
            placeholder={media?.name || 'Audio'}
            className="min-w-0 flex-1 rounded border border-transparent bg-transparent px-1.5 py-0.5 text-[13px] font-medium text-text hover:border-border focus:border-brand focus:bg-surface-muted focus:outline-none"
          />
        ) : (
          <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-text">{clip.kind === 'adjustment' ? clip.label || 'Adjustment' : clip.text?.content || media?.name}</span>
        )}
        {clip.link && <span title={`Linked with ${partners.length} clip(s)`}>🔗</span>}
      </div>
      <div className="flex gap-1.5 border-b border-border px-3 py-2">
        <Button size="sm" onClick={onSplit} disabled={!inside} title={withKey('Split at playhead', keymap.split)}>✂ Split</Button>
        <Button size="sm" onClick={onDuplicate} title={withKey('Duplicate', keymap.duplicate)}>⧉ Duplicate</Button>
        <Button size="sm" variant="danger" onClick={onDelete} title={withKey('Delete', keymap.delete)}>Delete</Button>
      </div>
      {onAskAI && (
        <div className="border-b border-border px-3 py-2">
          <Button size="sm" fullWidth onClick={onAskAI} title={withKey('Ask AI to edit this clip', keymap.askAI)}>
            ✨ Ask AI to edit this clip
          </Button>
        </div>
      )}

      {clip.kind === 'adjustment' && (
        <Section title="Adjustment layer">
          <label className="block text-[12px] text-text">
            Name
            <input
              value={clip.label || ''}
              onChange={(e) => set({ label: e.target.value }, true)}
              onBlur={commit}
              placeholder="Adjustment"
              className="mt-1 h-8 w-full rounded-md border border-border bg-surface-muted px-2 text-[12px] text-text"
            />
          </label>
          <div className="flex items-center justify-between text-[12px] text-text">
            {clip.disabled ? 'Off: clips below show unchanged' : 'On'}
            <Switch checked={!clip.disabled} onChange={(on) => set({ disabled: !on })} label="Adjustment layer enabled" />
          </div>
          <Slider
            label="Intensity"
            value={clip.intensity ?? 1}
            min={0}
            max={1}
            format={(v) => `${Math.round(v * 100)}%`}
            onChange={(v) => set({ intensity: v }, true)}
            onDone={commit}
          />
          <p className="text-[11px] text-muted">
            Recolours every video track below it while it is on the timeline; text stays as it is. Stretch or move it to change when it applies.
            Several layers stack from the bottom up.
          </p>
          <ColourControls
            project={project}
            target={clip}
            time={time}
            onChange={(adjust, live) => set({ adjust }, live)}
            onCommit={commit}
          />
        </Section>
      )}

      {clip.text && (
        <Section title="Text">
          <textarea
            value={clip.text.content}
            onChange={(e) => setText({ content: e.target.value }, true)}
            onBlur={commit}
            rows={3}
            className="w-full rounded-md border border-border bg-surface-muted p-2 text-[13px] text-text"
          />
          <select
            value={clip.text.font}
            onChange={(e) => setText({ font: e.target.value })}
            className="h-8 w-full rounded-md border border-border bg-surface-muted px-2 text-[12px] text-text"
          >
            <option value="Inter, system-ui, sans-serif">Inter</option>
            {fontOptions.map((f) => (
              <option key={f} value={f}>
                {f.split(',')[0].replace(/"/g, '')}
              </option>
            ))}
          </select>
          <Slider label="Size" value={clip.text.size} min={16} max={240} step={1} format={(v) => `${v}px`} onChange={(v) => setText({ size: v }, true)} onDone={commit} />
          <Chips
            options={[400, 500, 600, 700, 800, 900].map((v) => ({ v, label: String(v) }))}
            value={clip.text.weight}
            onChange={(v) => setText({ weight: v })}
          />
          <Colour label="Colour" value={clip.text.color} onChange={(v) => setText({ color: v })} />
          <div className="flex items-center justify-between text-[12px] text-text">
            Background
            <div className="flex items-center gap-1.5">
              <button type="button" onClick={() => setText({ background: '' })} className={cn('rounded border px-1.5 text-[11px]', !clip.text.background ? 'border-brand' : 'border-border text-muted')}>
                None
              </button>
              <input
                type="color"
                value={/^#[0-9a-f]{6}$/i.test(clip.text.background) ? clip.text.background : '#000000'}
                onChange={(e) => setText({ background: e.target.value })}
                className="h-7 w-10 cursor-pointer rounded border border-border bg-transparent"
              />
            </div>
          </div>
          <Slider label="Outline" value={clip.text.stroke} min={0} max={24} step={1} format={(v) => `${v}px`} onChange={(v) => setText({ stroke: v }, true)} onDone={commit} />
          {clip.text.stroke > 0 && <Colour label="Outline colour" value={clip.text.strokeColor} onChange={(v) => setText({ strokeColor: v })} />}
          <Chips
            options={[
              { v: 'left', label: 'Left' },
              { v: 'center', label: 'Centre' },
              { v: 'right', label: 'Right' },
            ]}
            value={clip.text.align}
            onChange={(v) => setText({ align: v as 'left' | 'center' | 'right' })}
          />
          <div className="flex gap-1.5">
            <Chips options={[{ v: 'on', label: 'CAPS' }]} value={clip.text.uppercase ? 'on' : 'off'} onChange={() => setText({ uppercase: !clip.text!.uppercase })} />
            <Chips options={[{ v: 'on', label: 'Shadow' }]} value={clip.text.shadow ? 'on' : 'off'} onChange={() => setText({ shadow: !clip.text!.shadow })} />
          </div>
          <Slider label="Box width" value={clip.text.maxWidth} min={0.2} max={1} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setText({ maxWidth: v }, true)} onDone={commit} />
        </Section>
      )}

      {visual && (
        <Section title="Position">
          {clip.kind !== 'text' && (
            <Chips
              options={[
                { v: 'contain', label: 'Fit' },
                { v: 'cover', label: 'Fill frame' },
              ]}
              value={clip.fit}
              onChange={(v) => set({ fit: v as Clip['fit'], transform: { ...clip.transform, x: 0.5, y: 0.5, scale: 1 } })}
            />
          )}
          <Slider label="Scale" value={clip.transform.scale} min={0.05} max={4} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setT({ scale: v })} onDone={commit} />
          <Slider label="X" value={clip.transform.x} min={-0.5} max={1.5} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setT({ x: v })} onDone={commit} />
          <Slider label="Y" value={clip.transform.y} min={-0.5} max={1.5} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setT({ y: v })} onDone={commit} />
          <Slider label="Rotation" value={clip.transform.rotation} min={-180} max={180} step={1} format={(v) => `${v}°`} onChange={(v) => setT({ rotation: v })} onDone={commit} />
          <Slider label="Opacity" value={clip.transform.opacity} min={0} max={1} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setT({ opacity: v })} onDone={commit} />
          <Button size="sm" variant="ghost" onClick={() => set({ transform: { ...clip.transform, x: 0.5, y: clip.text ? clip.transform.y : 0.5, scale: 1, rotation: 0 } })}>
            Reset position
          </Button>
        </Section>
      )}

      {(clip.kind === 'video' || clip.kind === 'image') && (
        <Section title="Colour">
          <ColourControls
            project={project}
            target={clip}
            time={time}
            thumb={media?.thumb}
            onChange={(adjust, live) => set({ adjust }, live)}
            onCommit={commit}
          />
        </Section>
      )}

      {audible && (
        <Section title="Audio">
          <Slider label="Volume" value={clip.volume} min={0} max={2} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => set({ volume: v }, true)} onDone={commit} />
          {!hasSeparateSound && (
            <Chips options={[{ v: 'on', label: clip.muted ? '🔇 Muted' : '🔊 Mute clip' }]} value={clip.muted ? 'on' : 'off'} onChange={() => set({ muted: !clip.muted })} />
          )}
          {hasSeparateSound && <p className="text-[11px] text-muted">This video&apos;s sound is on its own audio clip. Select it to change its volume.</p>}
          <div className="flex flex-wrap gap-1.5">
            {clip.kind === 'video' && !hasSeparateSound && (
              <Button size="sm" onClick={() => projectApi.separateAudio(clip.id)} title={withKey('Separate audio onto an audio track', keymap.separateAudio)}>
                ⇣ Separate audio
              </Button>
            )}
            {clip.link && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  projectApi.unlinkClips([clip.id]);
                  toast.info('Unlinked: picture and sound now move on their own. Select both and Link to rejoin them.');
                }}
                title={withKey('Unlink', keymap.toggleLink)}
              >
                ⛓ Unlink
              </Button>
            )}
          </div>
          <span className="block pt-1 text-[11px] font-semibold uppercase tracking-wide text-muted">Clean up sound</span>
          <div className="grid grid-cols-2 gap-1.5">
            <Button size="sm" onClick={() => clean('denoise')} loading={cleaning === 'denoise'} disabled={!!cleaning} title="Reduce hiss, hum, wind and other steady background noise">
              Reduce noise
            </Button>
            <Button size="sm" onClick={() => clean('voice')} loading={cleaning === 'voice'} disabled={!!cleaning} title="Keep the speaker; push music and ambience back">
              Isolate voice
            </Button>
          </div>
          {soundClip?.originalMediaId && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => patchClip(soundClip.id, { mediaId: soundClip.originalMediaId, originalMediaId: undefined })}
            >
              Restore original sound
            </Button>
          )}
          <p className="text-[11px] text-muted">Cleaning makes a new copy of the sound; the original stays in your library.</p>
        </Section>
      )}

      <Section title="Timing">
        {(clip.kind === 'video' || clip.kind === 'audio') && (
          <>
            <span className="block text-[12px] text-text">Speed</span>
            <Chips
              options={[0.25, 0.5, 1, 1.5, 2, 4].map((v) => ({ v, label: `${v}×` }))}
              value={clip.speed}
              onChange={(v) => set({ speed: v })}
            />
          </>
        )}
        <Slider label="Fade in" value={clip.fadeIn} min={0} max={Math.min(3, clipLength(clip) / 2)} format={(v) => `${v.toFixed(1)}s`} onChange={(v) => set({ fadeIn: v }, true)} onDone={commit} />
        <Slider label="Fade out" value={clip.fadeOut} min={0} max={Math.min(3, clipLength(clip) / 2)} format={(v) => `${v.toFixed(1)}s`} onChange={(v) => set({ fadeOut: v }, true)} onDone={commit} />
        <p className="text-[11px] text-muted">
          Starts {clip.start.toFixed(2)}s · lasts {clipLength(clip).toFixed(2)}s
        </p>
      </Section>
    </div>
  );
}
