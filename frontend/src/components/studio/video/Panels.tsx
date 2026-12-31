'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import api from '@/services/api';
import toast from '@/utils/toast';
import { Button, Skeleton, Spinner, cn } from '@/components/ui';
import { errorText, useLibrary } from '../shared';
import {
  CAPTION_STYLES,
  Clip,
  MediaRef,
  Project,
  TEXT_PRESETS,
  Track,
  clipEnd,
  textClip,
  uid,
} from './model';
import type { Adjust } from './model';
import { CAPTION_LANGUAGES, alignScript, captionsIn, transcribeMedia } from './captionScript';
import { ColourControls } from './ColourControls';
import type { ProjectApi } from './useProject';

export type PanelId = 'ai' | 'media' | 'text' | 'audio' | 'effects' | 'captions' | 'transcript';

export const PANELS: { id: PanelId; icon: string; label: string }[] = [
  { id: 'ai', icon: '✨', label: 'AI' },
  { id: 'media', icon: '🎬', label: 'Media' },
  { id: 'text', icon: '🔤', label: 'Text' },
  { id: 'audio', icon: '🎵', label: 'Audio' },
  { id: 'effects', icon: '🎨', label: 'Effects' },
  { id: 'captions', icon: '💬', label: 'Captions' },
  { id: 'transcript', icon: '📝', label: 'Transcript' },
];

export interface AddPayload {
  url: string;
  name: string;
  mime: string | null;
}

const FILLERS = new Set(['um', 'umm', 'uh', 'uhh', 'uhm', 'erm', 'er', 'ah', 'ahh', 'hmm', 'mm', 'mhm']);
const normalise = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');

type Word = { start: number; end: number; text: string };

/* ---------- Media ---------- */

const SEPARATE_KEY = 'soocify.videoSeparateAudio.v1';
/** Whether a video's sound goes onto its own audio track when the video is added. Default on. */
export const separateOnAdd = () => {
  try {
    return localStorage.getItem(SEPARATE_KEY) !== 'off';
  } catch {
    return true;
  }
};

export function MediaPanel({
  onAdd,
  onUpload,
  uploading,
}: {
  onAdd: (p: AddPayload) => void;
  onUpload: (files: File[]) => void;
  uploading: string | null;
}) {
  const [separate, setSeparate] = useState(true);
  useEffect(() => setSeparate(separateOnAdd()), []);
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<'video' | 'image'>('video');
  const { assets, loading, reload } = useLibrary({ q: q || undefined, kind });
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!uploading) reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uploading]);

  return (
    <div className="flex h-full flex-col gap-3">
      <button
        type="button"
        onClick={() => input.current?.click()}
        className="flex flex-col items-center gap-1 rounded-lg border-2 border-dashed border-border py-4 text-center hover:border-brand"
      >
        {uploading ? (
          <span className="flex items-center gap-2 text-[12px] text-muted">
            <Spinner /> {uploading}
          </span>
        ) : (
          <>
            <span className="text-[13px] font-medium text-text">⬆ Upload media</span>
            <span className="text-[11px] text-muted">Video, images or audio · up to 500 MB</span>
          </>
        )}
      </button>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        accept="video/*,image/*,audio/*"
        onChange={(e) => {
          const files = Array.from(e.target.files || []);
          e.target.value = '';
          if (files.length) onUpload(files);
        }}
      />
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Search your library"
        className="h-8 rounded-md border border-border bg-surface-muted px-2.5 text-[12px] text-text outline-none focus:border-brand"
      />
      <div className="flex gap-1 rounded-md bg-surface-muted p-0.5">
        {(['video', 'image'] as const).map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => setKind(k)}
            className={cn('flex-1 rounded px-2 py-1 text-[12px]', kind === k ? 'bg-surface text-text shadow-sm' : 'text-muted')}
          >
            {k === 'video' ? 'Videos' : 'Images'}
          </button>
        ))}
      </div>
      <label className="flex items-center gap-2 text-[11px] text-muted">
        <input
          type="checkbox"
          checked={separate}
          onChange={(e) => {
            setSeparate(e.target.checked);
            try {
              localStorage.setItem(SEPARATE_KEY, e.target.checked ? 'on' : 'off');
            } catch {
              /* fine */
            }
          }}
          className="accent-brand"
        />
        Put a video&apos;s sound on its own audio track (linked)
      </label>
      <p className="text-[11px] text-muted">Drag onto the timeline, or press + to add at the playhead.</p>
      <div className="grid min-h-0 flex-1 grid-cols-2 auto-rows-max content-start gap-2 overflow-y-auto pr-1">
        {loading &&
          Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="aspect-video w-full" rounded="md" />
          ))}
        {!loading && !assets.length && <p className="col-span-2 text-[12px] text-muted">Nothing here yet. Upload something above.</p>}
        {assets.map((a) => {
          const payload: AddPayload = { url: a.url, name: a.name || 'Clip', mime: a.mimeType };
          return (
            <div
              key={a.id}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData('application/x-soocify-media', JSON.stringify(payload));
                e.dataTransfer.effectAllowed = 'copy';
              }}
              className="group relative aspect-video w-full min-w-0 cursor-grab overflow-hidden rounded-md border border-border bg-black"
              title={a.name || ''}
            >
              {kind === 'video' ? (
                <video src={a.url} muted preload="metadata" className="absolute inset-0 h-full w-full object-cover" />
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={a.url} alt="" className="absolute inset-0 h-full w-full object-cover" />
              )}
              <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/80 px-1.5 pb-1 pt-3 text-[10px] text-white">{a.name}</span>
              <button
                type="button"
                aria-label={`Add ${a.name || 'clip'}`}
                onClick={() => onAdd(payload)}
                className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full bg-brand text-[14px] font-bold text-white opacity-0 shadow group-hover:opacity-100"
              >
                +
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ---------- Text ---------- */

export function TextPanel({ onAdd }: { onAdd: (preset: (typeof TEXT_PRESETS)[number]) => void }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-[11px] text-muted">Click a style to add it at the playhead. Edit the words in the Inspector, or drag it in the preview.</p>
      <div className="grid grid-cols-2 gap-2">
        {TEXT_PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => onAdd(p)}
            className="flex h-20 flex-col items-center justify-center gap-1 rounded-lg border border-border bg-neutral-900 px-2 hover:border-brand"
          >
            <span
              className="max-w-full truncate"
              style={{
                fontWeight: p.style.weight,
                fontFamily: p.style.font || 'Inter, system-ui, sans-serif',
                color: p.style.color || '#fff',
                background: p.style.background || undefined,
                padding: p.style.background ? '1px 6px' : undefined,
                borderRadius: 4,
                fontSize: Math.min(20, (p.style.size || 60) / 4),
                textTransform: p.style.uppercase ? 'uppercase' : undefined,
                WebkitTextStroke: p.style.stroke ? '1px #000' : undefined,
                textShadow: p.style.shadow ? `0 0 8px ${p.style.color === '#22D3EE' ? '#22D3EE' : 'rgba(0,0,0,0.6)'}` : undefined,
              }}
            >
              {p.sample}
            </span>
            <span className="text-[10px] text-neutral-400">{p.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/* ---------- Audio ---------- */

interface MusicTrack {
  id: string;
  title: string;
  artist: string | null;
  url: string;
  mood: string | null;
  durationSeconds: number | null;
  license: string;
}

export function AudioPanel({ onAdd, onUpload }: { onAdd: (p: AddPayload) => void; onUpload: (files: File[]) => void }) {
  const [tracks, setTracks] = useState<MusicTrack[]>([]);
  const [loading, setLoading] = useState(true);
  const [playing, setPlaying] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const { assets, reload } = useLibrary({ kind: 'audio' });
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [recording, setRecording] = useState<{ rec: MediaRecorder; started: number } | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [providers, setProviders] = useState<{ provider: string; label: string; configured: boolean }[]>([]);
  const [provider, setProvider] = useState('openverse');
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<any[]>([]);
  const [searching, setSearching] = useState(false);
  const [importing, setImporting] = useState<string | null>(null);

  useEffect(() => {
    api
      .getAudioProviders()
      .then((res: any) => setProviders((Array.isArray(res.data) ? res.data : []).filter((p: any) => p.configured)))
      .catch(() => setProviders([]));
  }, []);

  const search = async (q: string) => {
    if (!q.trim()) return;
    setQuery(q);
    setSearching(true);
    try {
      const res: any = await api.searchAudio(provider, q.trim());
      setFound(Array.isArray(res.data) ? res.data : []);
    } catch (err) {
      toast.error(errorText(err, 'Search failed.'));
    } finally {
      setSearching(false);
    }
  };

  /** Copy a found track into the library (so it keeps working), then add it. */
  const addFound = async (track: any) => {
    setImporting(track.id);
    try {
      const res: any = await api.importAudio(provider, track);
      const url = res.data?.url || track.url;
      onAdd({ url, name: track.title || 'Music', mime: 'audio/mpeg' });
    } catch (err) {
      toast.error(errorText(err, 'Could not add that track.'));
    } finally {
      setImporting(null);
    }
  };

  useEffect(() => {
    api
      .getMusicTracks()
      .then((res: any) => setTracks(Array.isArray(res.data) ? res.data : []))
      .catch(() => setTracks([]))
      .finally(() => setLoading(false));
    return () => audio.current?.pause();
  }, []);

  useEffect(() => {
    if (!recording) return;
    const t = setInterval(() => setElapsed((Date.now() - recording.started) / 1000), 200);
    return () => clearInterval(t);
  }, [recording]);

  const preview = (t: { id: string; url: string }) => {
    if (playing === t.id) {
      audio.current?.pause();
      setPlaying(null);
      return;
    }
    audio.current?.pause();
    audio.current = new Audio(t.url);
    audio.current.play().catch(() => undefined);
    audio.current.onended = () => setPlaying(null);
    setPlaying(t.id);
  };

  const startVoiceover = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
        const ext = blob.type.includes('mp4') ? 'm4a' : 'webm';
        onUpload([new File([blob], `Voice-over ${new Date().toLocaleTimeString()}.${ext}`, { type: blob.type })]);
      };
      rec.start();
      setElapsed(0);
      setRecording({ rec, started: Date.now() });
    } catch (err) {
      toast.error(errorText(err, 'Microphone access was refused.'));
    }
  };

  const saveRename = async (id: string, currentTitle: string) => {
    const next = draftName.trim();
    setEditingId(null);
    if (!next || next === currentTitle) return;
    try {
      await api.updateLibraryAssets({ ids: [id], name: next });
      reload();
    } catch (err) {
      toast.error(errorText(err, 'Could not rename audio.'));
    }
  };

  const Row = ({
    id,
    title,
    sub,
    url,
    mime,
    editable,
  }: {
    id: string;
    title: string;
    sub?: string;
    url: string;
    mime: string | null;
    editable?: boolean;
  }) => (
    <div className="group flex items-center gap-2 rounded-md border border-border px-2 py-1.5">
      <button
        type="button"
        aria-label={playing === id ? 'Stop preview' : 'Play preview'}
        onClick={() => preview({ id, url })}
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-surface-muted text-[12px]"
      >
        {playing === id ? '■' : '▶'}
      </button>
      {editable && editingId === id ? (
        <input
          autoFocus
          value={draftName}
          onChange={(e) => setDraftName(e.target.value)}
          onBlur={() => void saveRename(id, title)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void saveRename(id, title);
            else if (e.key === 'Escape') setEditingId(null);
          }}
          aria-label="Audio name"
          className="h-7 min-w-0 flex-1 rounded border border-brand bg-surface-muted px-1.5 text-[12px] text-text outline-none"
        />
      ) : (
        <div
          className="min-w-0 flex-1 cursor-grab"
          draggable
          onDragStart={(e) => e.dataTransfer.setData('application/x-soocify-media', JSON.stringify({ url, name: title, mime: mime || 'audio/mpeg' }))}
        >
          <p className="truncate text-[12px] font-medium text-text">{title}</p>
          {sub && <p className="truncate text-[10px] text-muted">{sub}</p>}
        </div>
      )}
      {editable && editingId !== id && (
        <button
          type="button"
          title="Rename audio"
          aria-label={`Rename ${title}`}
          onClick={() => {
            setEditingId(id);
            setDraftName(title);
          }}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-[12px] text-muted opacity-0 transition hover:bg-surface-muted hover:text-text group-hover:opacity-100 focus:opacity-100"
        >
          ✎
        </button>
      )}
      <button
        type="button"
        aria-label={`Add ${title}`}
        onClick={() => onAdd({ url, name: title, mime: mime || 'audio/mpeg' })}
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand text-[13px] font-bold text-white"
      >
        +
      </button>
    </div>
  );

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="grid grid-cols-2 gap-2">
        {recording ? (
          <Button
            variant="danger"
            onClick={() => {
              recording.rec.stop();
              setRecording(null);
            }}
          >
            ■ Stop {Math.floor(elapsed)}s
          </Button>
        ) : (
          <Button onClick={startVoiceover}>🎙 Voice-over</Button>
        )}
        <Button onClick={() => input.current?.click()}>⬆ Upload</Button>
      </div>
      <input
        ref={input}
        type="file"
        accept="audio/*"
        multiple
        hidden
        onChange={(e) => {
          const files = Array.from(e.target.files || []);
          e.target.value = '';
          if (files.length) onUpload(files);
        }}
      />
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
        {providers.length > 0 && (
          <section className="space-y-1.5">
            <h4 className="text-[11px] font-semibold uppercase tracking-wide text-muted">Find free music & sounds</h4>
            <form
              className="flex gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                search(query);
              }}
            >
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="e.g. upbeat, whoosh, rain"
                className="h-8 min-w-0 flex-1 rounded-md border border-border bg-surface-muted px-2 text-[12px] text-text"
              />
              {providers.length > 1 && (
                <select
                  value={provider}
                  onChange={(e) => setProvider(e.target.value)}
                  aria-label="Catalogue"
                  className="h-8 rounded-md border border-border bg-surface-muted px-1 text-[11px] text-text"
                >
                  {providers.map((p) => (
                    <option key={p.provider} value={p.provider}>
                      {p.label}
                    </option>
                  ))}
                </select>
              )}
              <Button size="sm" type="submit" loading={searching}>
                Search
              </Button>
            </form>
            <div className="flex flex-wrap gap-1">
              {['Upbeat', 'Calm', 'Cinematic', 'Lo-fi', 'Corporate', 'Whoosh', 'Applause'].map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => search(m)}
                  className="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted hover:border-brand hover:text-text"
                >
                  {m}
                </button>
              ))}
            </div>
            {found.map((t) => (
              <div key={t.id} className="flex items-center gap-2 rounded-md border border-border px-2 py-1.5">
                <button
                  type="button"
                  aria-label={playing === `f-${t.id}` ? 'Stop preview' : 'Play preview'}
                  onClick={() => preview({ id: `f-${t.id}`, url: t.url })}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-surface-muted text-[12px]"
                >
                  {playing === `f-${t.id}` ? '■' : '▶'}
                </button>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[12px] font-medium text-text">{t.title}</p>
                  <p className="truncate text-[10px] text-muted">
                    {[t.artist, t.durationSeconds ? `${Math.round(t.durationSeconds)}s` : null, t.license].filter(Boolean).join(' · ')}
                  </p>
                </div>
                <button
                  type="button"
                  aria-label={`Add ${t.title}`}
                  disabled={!!importing}
                  onClick={() => addFound(t)}
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand text-[13px] font-bold text-white disabled:opacity-50"
                >
                  {importing === t.id ? '…' : '+'}
                </button>
              </div>
            ))}
            {found.length > 0 && <p className="text-[10px] text-muted">Check each licence: some need credit or forbid commercial use.</p>}
          </section>
        )}
        {assets.length > 0 && (
          <section className="space-y-1.5">
            <h4 className="text-[11px] font-semibold uppercase tracking-wide text-muted">Your audio</h4>
            {assets.map((a) => (
              <Row key={a.id} id={a.id} title={a.name || 'Audio'} url={a.url} mime={a.mimeType} editable />
            ))}
          </section>
        )}
        <section className="space-y-1.5">
          <h4 className="text-[11px] font-semibold uppercase tracking-wide text-muted">Music</h4>
          {loading && (
            <div className="space-y-1.5">
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-9 w-full" rounded="md" />
              ))}
            </div>
          )}
          {!loading && !tracks.length && <p className="text-[12px] text-muted">No music in the library yet.</p>}
          {tracks.map((t) => (
            <Row
              key={t.id}
              id={t.id}
              title={t.title}
              sub={[t.artist, t.mood, t.license].filter(Boolean).join(' · ')}
              url={t.url}
              mime="audio/mpeg"
            />
          ))}
        </section>
      </div>
    </div>
  );
}

/* ---------- Transcription helper ---------- */

const useWords = (projectApi: ProjectApi, media: MediaRef | undefined) => {
  const [busy, setBusy] = useState(false);
  /** `language` undefined: whatever was transcribed before. */
  const run = async (language?: string) => {
    if (!media) return null;
    if (media.words?.length && (language === undefined || (media.wordsLang || '') === language)) return media.words;
    setBusy(true);
    try {
      const words = await transcribeMedia(media, language || '');
      projectApi.update((p) => ({ ...p, media: { ...p.media, [media.id]: { ...p.media[media.id], words, wordsLang: language || '' } } }));
      return words;
    } catch (err) {
      toast.error(errorText(err, 'Transcription failed.'));
      return null;
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
};

function ClipChooser({ project, value, onChange }: { project: Project; value: string | null; onChange: (id: string) => void }) {
  const videos = project.clips.filter((c) => (c.kind === 'video' || c.kind === 'audio') && c.mediaId);
  const byMedia = new Map<string, Clip>();
  for (const c of videos) if (!byMedia.has(c.mediaId!)) byMedia.set(c.mediaId!, c);
  const options = Array.from(byMedia.values());
  if (!options.length) return <p className="text-[12px] text-muted">Add a video or voice clip to the timeline first.</p>;
  return (
    <select
      value={value || ''}
      onChange={(e) => onChange(e.target.value)}
      className="h-8 w-full rounded-md border border-border bg-surface-muted px-2 text-[12px] text-text"
    >
      {options.map((c) => (
        <option key={c.mediaId} value={c.mediaId}>
          {project.media[c.mediaId!]?.name || 'Clip'}
        </option>
      ))}
    </select>
  );
}

/** Timeline time of a source-time moment of `mediaId`, through whichever clip holds it. */
function timelineTimeOf(project: Project, mediaId: string, t: number): number | null {
  const clip = project.clips.find((c) => c.mediaId === mediaId && t >= c.in && t < c.out);
  return clip ? clip.start + (t - clip.in) / clip.speed : null;
}

/* ---------- Effects ---------- */

export function EffectsPanel({
  projectApi,
  selected,
  time,
  onAddAdjustment,
}: {
  projectApi: ProjectApi;
  selected: string[];
  time: number;
  onAddAdjustment: (adjust?: Adjust, label?: string) => void;
}) {
  const { project } = projectApi;
  const target = project.clips.find((c) => c.id === selected[0] && (c.kind === 'video' || c.kind === 'image' || c.kind === 'adjustment')) || null;
  const media = target?.mediaId ? project.media[target.mediaId] : undefined;
  return (
    <div className="flex flex-col gap-3">
      <Button variant="primary" onClick={() => onAddAdjustment()}>
        ◐ Add adjustment layer
      </Button>
      <p className="text-[11px] text-muted">
        An adjustment layer colours every video clip below it for as long as it runs, without changing the clips. Stretch or move it on the timeline to choose when.
      </p>
      <h4 className="text-[11px] font-semibold uppercase tracking-wide text-muted">
        {target ? `Colour · ${target.kind === 'adjustment' ? target.label || 'Adjustment' : media?.name || 'clip'}` : 'Looks'}
      </h4>
      {!target && <p className="-mt-2 text-[11px] text-muted">Pick a look to add it as a new adjustment layer, or select a clip to colour just that clip.</p>}
      <ColourControls
        project={project}
        target={target}
        time={time}
        thumb={media?.thumb}
        onChange={(adjust, live) => target && projectApi.patchClip(target.id, { adjust }, live ? { history: false } : undefined)}
        onCommit={projectApi.commit}
        onCreate={(adjust, label) => onAddAdjustment(adjust, label)}
      />
    </div>
  );
}

/* ---------- Captions ---------- */

export function CaptionsPanel({ projectApi, selected }: { projectApi: ProjectApi; selected: string[] }) {
  const { project } = projectApi;
  const firstSelected = project.clips.find((c) => selected.includes(c.id) && c.mediaId && c.kind !== 'image');
  const [mediaId, setMediaId] = useState<string | null>(firstSelected?.mediaId || null);
  const fallback = project.clips.find((c) => (c.kind === 'video' || c.kind === 'audio') && c.mediaId)?.mediaId || null;
  const media = project.media[mediaId || fallback || ''];
  const { busy, run } = useWords(projectApi, media);
  const [perCaption, setPerCaption] = useState(3);
  const [style, setStyle] = useState(CAPTION_STYLES[0].id);
  const [language, setLanguage] = useState(media?.wordsLang || '');
  const [script, setScript] = useState('');
  const captionCount = project.clips.filter((c) => c.caption).length;


  const generate = async () => {
    if (!media) return;
    const spoken = await run(language);
    if (!spoken) return;
    let words: Word[] = spoken;
    if (script.trim()) {
      try {
        words = alignScript(spoken, script);
      } catch (err) {
        toast.error(errorText(err, 'Could not line the script up with the speech.'));
        return;
      }
    }
    projectApi.update((p) => captionsIn(p, media.id, words, perCaption, style));
    toast.success('Captions added. Click any caption to edit its words.');
  };

  const restyle = (styleId: string) => {
    setStyle(styleId);
    const preset = CAPTION_STYLES.find((s) => s.id === styleId)!;
    if (!captionCount) return;
    projectApi.update((p) => ({ ...p, clips: p.clips.map((c) => (c.caption ? { ...c, text: { ...c.text!, ...preset.style } } : c)) }));
  };

  const firstCaption = project.clips.find((c) => c.caption);

  return (
    <div className="flex flex-col gap-3">
      <p className="text-[11px] text-muted">Transcribes the speech and places timed captions on their own track.</p>
      <label className="text-[11px] font-semibold uppercase tracking-wide text-muted">From</label>
      <ClipChooser project={project} value={mediaId || fallback} onChange={setMediaId} />
      <label className="text-[11px] font-semibold uppercase tracking-wide text-muted">Spoken language</label>
      <select
        value={language}
        onChange={(e) => setLanguage(e.target.value)}
        className="h-8 w-full rounded-md border border-border bg-surface-muted px-2 text-[12px] text-text"
      >
        {CAPTION_LANGUAGES.map((l) => (
          <option key={l.code} value={l.code}>
            {l.label}
          </option>
        ))}
      </select>
      <label className="text-[11px] font-semibold uppercase tracking-wide text-muted">Your script (optional)</label>
      <textarea
        value={script}
        onChange={(e) => setScript(e.target.value)}
        rows={4}
        placeholder="Paste the dialogue, scene by scene. The words are timed to the speech, with your spelling of names and terms."
        className="w-full rounded-md border border-border bg-surface-muted p-2 text-[12px] text-text"
      />
      <label className="text-[11px] font-semibold uppercase tracking-wide text-muted">Words per caption</label>
      <div className="flex gap-1 rounded-md bg-surface-muted p-0.5">
        {[1, 3, 5, 8].map((n) => (
          <button
            key={n}
            type="button"
            onClick={() => setPerCaption(n)}
            className={cn('flex-1 rounded py-1 text-[12px]', perCaption === n ? 'bg-surface text-text shadow-sm' : 'text-muted')}
          >
            {n === 1 ? 'One' : n}
          </button>
        ))}
      </div>
      <label className="text-[11px] font-semibold uppercase tracking-wide text-muted">Style</label>
      <div className="grid grid-cols-2 gap-2">
        {CAPTION_STYLES.map((s) => (
          <button
            key={s.id}
            type="button"
            onClick={() => restyle(s.id)}
            className={cn('flex h-14 items-center justify-center rounded-lg border bg-neutral-800 px-1', style === s.id ? 'border-brand ring-1 ring-brand' : 'border-border')}
          >
            <span
              style={{
                fontWeight: s.style.weight,
                color: s.style.color,
                background: s.style.background || undefined,
                padding: s.style.background ? '1px 6px' : undefined,
                borderRadius: 4,
                textTransform: s.style.uppercase ? 'uppercase' : undefined,
                WebkitTextStroke: s.style.stroke ? '0.6px #000' : undefined,
                fontSize: 13,
              }}
            >
              {s.label}
            </span>
          </button>
        ))}
      </div>
      <Button variant="primary" onClick={generate} loading={busy} disabled={!media}>
        {captionCount ? 'Regenerate captions' : 'Generate captions'}
      </Button>
      {captionCount > 0 && firstCaption && (
        <>
          <label className="text-[11px] font-semibold uppercase tracking-wide text-muted">Position · {Math.round(firstCaption.transform.y * 100)}%</label>
          <input
            type="range"
            min={0.1}
            max={0.92}
            step={0.01}
            value={firstCaption.transform.y}
            onChange={(e) => {
              const y = Number(e.target.value);
              projectApi.update(
                (p) => ({ ...p, clips: p.clips.map((c) => (c.caption ? { ...c, transform: { ...c.transform, y } } : c)) }),
                { history: false },
              );
            }}
            onPointerUp={projectApi.commit}
            className="accent-brand"
          />
          <Button variant="ghost" onClick={() => projectApi.update((p) => ({ ...p, clips: p.clips.filter((c) => !c.caption) }))}>
            Remove all {captionCount} captions
          </Button>
        </>
      )}
    </div>
  );
}

/* ---------- Transcript ---------- */

export function TranscriptPanel({
  projectApi,
  selected,
  time,
  onSeek,
}: {
  projectApi: ProjectApi;
  selected: string[];
  time: number;
  onSeek: (t: number) => void;
}) {
  const { project } = projectApi;
  const firstSelected = project.clips.find((c) => selected.includes(c.id) && c.mediaId && c.kind !== 'image');
  const [mediaId, setMediaId] = useState<string | null>(firstSelected?.mediaId || null);
  const fallback = project.clips.find((c) => (c.kind === 'video' || c.kind === 'audio') && c.mediaId)?.mediaId || null;
  const id = mediaId || fallback || '';
  const media = project.media[id];
  const { busy, run } = useWords(projectApi, media);
  const [sel, setSel] = useState<{ a: number; b: number } | null>(null);
  const [pause, setPause] = useState(0.8);
  const dragging = useRef(false);
  const words = media?.words || [];

  const kept = useMemo(
    () => words.map((w) => project.clips.some((c) => c.mediaId === id && (w.start + w.end) / 2 >= c.in && (w.start + w.end) / 2 < c.out)),
    [words, project.clips, id],
  );

  /** Cut source ranges out of every clip of this media. */
  const cutRanges = (ranges: { start: number; end: number }[]) => {
    if (!ranges.length) return;
    const all = project.clips.filter((c) => c.mediaId === id);
    // A separated sound is cut along with its video (cutSourceRanges handles the pair).
    const clips = all.filter((c) => !(c.kind === 'audio' && c.link && all.some((v) => v.kind === 'video' && v.link === c.link)));
    for (const clip of clips) {
      const inside = ranges.filter((r) => r.end > clip.in && r.start < clip.out);
      if (inside.length) projectApi.cutSourceRanges(clip.id, inside);
    }
    setSel(null);
  };

  const deleteSelection = () => {
    if (!sel) return;
    const lo = Math.min(sel.a, sel.b);
    const hi = Math.max(sel.a, sel.b);
    const end = words[hi + 1] ? Math.min(words[hi + 1].start, words[hi].end + 0.15) : words[hi].end + 0.1;
    const start = words[lo - 1] ? Math.max(words[lo - 1].end, words[lo].start - 0.05) : Math.max(0, words[lo].start - 0.05);
    cutRanges([{ start, end }]);
  };

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.key === 'Backspace' || e.key === 'Delete') && sel) {
        const target = e.target as HTMLElement;
        if (target.closest('input,textarea,select,[contenteditable]')) return;
        e.preventDefault();
        e.stopPropagation();
        deleteSelection();
      }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  });

  const fillers = words.map((w, i) => ({ w, i })).filter(({ w, i }) => kept[i] && FILLERS.has(normalise(w.text)));
  const pauses: { start: number; end: number }[] = [];
  for (let i = 1; i < words.length; i++) {
    const gap = words[i].start - words[i - 1].end;
    if (gap > pause && kept[i] && kept[i - 1]) pauses.push({ start: words[i - 1].end + 0.12, end: words[i].start - 0.12 });
  }

  const currentSource = (() => {
    const clip = project.clips.find((c) => c.mediaId === id && time >= c.start && time < clipEnd(c));
    return clip ? clip.in + (time - clip.start) * clip.speed : -1;
  })();

  return (
    <div className="flex h-full flex-col gap-3">
      <p className="text-[11px] text-muted">Edit the video by editing its words: select words and press ⌫ to cut them. Undo with ⌘Z.</p>
      <ClipChooser project={project} value={id || null} onChange={(v) => { setMediaId(v); setSel(null); }} />
      {media && !words.length && (
        <Button variant="primary" onClick={() => run()} loading={busy}>
          Transcribe
        </Button>
      )}
      {words.length > 0 && (
        <>
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" disabled={!fillers.length} onClick={() => cutRanges(fillers.map(({ w }) => ({ start: w.start - 0.03, end: w.end + 0.03 })))}>
              Remove {fillers.length} fillers
            </Button>
            <Button size="sm" disabled={!pauses.length} onClick={() => cutRanges(pauses)}>
              Cut {pauses.length} pauses
            </Button>
            <select
              value={pause}
              onChange={(e) => setPause(Number(e.target.value))}
              className="h-8 rounded-md border border-border bg-surface-muted px-1 text-[12px] text-text"
              aria-label="Pause length"
            >
              {[0.5, 0.8, 1.2, 2].map((v) => (
                <option key={v} value={v}>
                  &gt; {v}s
                </option>
              ))}
            </select>
            {sel && (
              <Button size="sm" variant="danger" onClick={deleteSelection}>
                Cut selection
              </Button>
            )}
          </div>
          <div
            className="min-h-0 flex-1 select-none overflow-y-auto rounded-md border border-border bg-surface-muted p-2 text-[13px] leading-7"
            onPointerUp={() => (dragging.current = false)}
            onPointerLeave={() => (dragging.current = false)}
          >
            {words.map((w, i) => {
              const inSel = sel && i >= Math.min(sel.a, sel.b) && i <= Math.max(sel.a, sel.b);
              const now = currentSource >= w.start && currentSource < w.end;
              return (
                <span
                  key={i}
                  onPointerDown={(e) => {
                    if (!kept[i]) return;
                    dragging.current = true;
                    setSel(e.shiftKey && sel ? { a: sel.a, b: i } : { a: i, b: i });
                    const t = timelineTimeOf(project, id, w.start + 0.01);
                    if (t !== null) onSeek(t);
                  }}
                  onPointerEnter={() => dragging.current && kept[i] && setSel((s) => (s ? { a: s.a, b: i } : s))}
                  className={cn(
                    'cursor-pointer rounded px-0.5',
                    !kept[i] && 'cursor-default text-muted line-through opacity-50',
                    kept[i] && FILLERS.has(normalise(w.text)) && 'bg-amber-500/20 text-amber-200',
                    inSel && 'bg-brand text-white',
                    now && !inSel && 'underline decoration-brand decoration-2 underline-offset-4',
                  )}
                >
                  {w.text}{' '}
                </span>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
