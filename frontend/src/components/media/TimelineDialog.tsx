'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Loading, Modal, ProgressBar } from '@/components/ui';
import {
  Add as AddIcon,
  ArrowBack as BackIcon,
  ArrowForward as ForwardIcon,
  Delete as DeleteIcon,
  MusicNote as MusicIcon,
  PlayCircleOutline as RenderIcon,
  VolumeOff as MuteIcon,
  VolumeUp as UnmuteIcon,
} from '@/components/icons';
import { TRANSITION_LIST, TransitionKey } from './transitions';
import { SPEEDS } from './looks';
import type { TimelineClip } from './timeline';

/** The ratios the platforms accept, matching the single-clip editor's. */
const ASPECTS: { label: string; value: number; hint: string }[] = [
  { label: '9:16', value: 9 / 16, hint: 'Vertical — TikTok, Reels, Shorts' },
  { label: '1:1', value: 1, hint: 'Square — feed posts' },
  { label: '4:5', value: 4 / 5, hint: 'Portrait — best reach on Instagram' },
  { label: '16:9', value: 16 / 9, hint: 'Landscape — YouTube and X' },
];

interface Entry extends TimelineClip {
  id: string;
  /** Source length, needed before the trim handles can be drawn. */
  duration: number;
  poster: string | null;
}

interface TimelineDialogProps {
  open: boolean;
  /** The clips to start from, in the order they were chosen. */
  files: File[];
  onCancel: () => void;
  onDone: (file: File) => void;
}

const formatTime = (seconds: number) => {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
};

/**
 * Several clips, arranged.
 *
 * Deliberately a strip of cards rather than a scrubbing multi-track timeline.
 * The operations that matter on a social edit — order, trim, speed, how each
 * join looks — are all per clip, and a card holds those where a track requires
 * a playhead, zoom levels and drag targets to express the same four things.
 */
export default function TimelineDialog({ open, files, onCancel, onDone }: TimelineDialogProps) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [aspect, setAspect] = useState(9 / 16);
  const [quality, setQuality] = useState<'high' | 'balanced' | 'small'>('balanced');
  const [music, setMusic] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [working, setWorking] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ file: File; url: string } | null>(null);

  /** Reads each clip's length and grabs a frame for its card. */
  const load = useCallback(async (incoming: File[]): Promise<Entry[]> => {
    const { clipDuration } = await import('./timeline');

    return Promise.all(
      incoming.map(async (file, index) => {
        const duration = await clipDuration(file).catch(() => 0);
        return {
          id: `${file.name}-${index}-${Math.random().toString(36).slice(2)}`,
          file,
          duration,
          start: 0,
          end: duration,
          speed: 1,
          // The first clip has nothing before it, so it has no join.
          transition: (index === 0 ? undefined : 'cut') as TransitionKey | undefined,
          muted: false,
          poster: await posterFor(file).catch(() => null),
        };
      }),
    );
  }, []);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    setError(null);
    setResult(null);
    load(files)
      .then(setEntries)
      .catch(() => setError('Those clips could not be read.'))
      .finally(() => setLoading(false));
  }, [open, files, load]);

  useEffect(() => {
    if (!result) return;
    return () => URL.revokeObjectURL(result.url);
  }, [result]);

  const update = (id: string, patch: Partial<Entry>) =>
    setEntries(prev => prev.map(entry => (entry.id === id ? { ...entry, ...patch } : entry)));

  const move = (index: number, by: number) =>
    setEntries(prev => {
      const next = [...prev];
      const target = index + by;
      if (target < 0 || target >= next.length) return prev;
      [next[index], next[target]] = [next[target], next[index]];
      // The first clip cannot have a join, and whatever moved into second place
      // now needs one.
      return next.map((entry, i) => ({
        ...entry,
        transition: i === 0 ? undefined : entry.transition ?? 'cut',
      }));
    });

  const addClips = async (incoming: File[]) => {
    if (!incoming.length) return;
    setLoading(true);
    try {
      const loaded = await load(incoming);
      setEntries(prev => [
        ...prev,
        ...loaded.map(entry => ({ ...entry, transition: 'cut' as TransitionKey })),
      ]);
    } finally {
      setLoading(false);
    }
  };

  const total = entries.reduce((sum, entry, index) => {
    const length = Math.max(0, (entry.end ?? entry.duration) - (entry.start ?? 0)) /
      (entry.speed || 1);
    const overlap =
      index > 0 && entry.transition && entry.transition !== 'cut' ? 0.5 : 0;
    return sum + length - overlap;
  }, 0);

  const render = async () => {
    setWorking(true);
    setError(null);
    setProgress(0);
    try {
      const { renderTimeline } = await import('./timeline');
      const file = await renderTimeline(
        entries.map(entry => ({
          file: entry.file,
          start: entry.start,
          end: entry.end,
          speed: entry.speed,
          transition: entry.transition,
          muted: entry.muted,
        })),
        {
          aspect,
          height: 1080,
          quality,
          audio: music
            ? { file: music, volume: 0.8, mode: 'replace', originalVolume: 0 }
            : null,
        },
        setProgress,
      );
      setResult({ file, url: URL.createObjectURL(file) });
    } catch (err: any) {
      setError(err?.message || 'Those clips could not be joined.');
    } finally {
      setWorking(false);
      setProgress(null);
    }
  };

  /** One segmented-control button, shared by the aspect, quality and speed rows. */
  const segment = (active: boolean) =>
    `rounded-md px-3 py-1 text-[13px] font-medium transition-colors disabled:opacity-40 ${
      active ? 'bg-surface-sunken text-text' : 'text-muted hover:text-text'
    }`;

  return (
    <Modal
      open={open}
      onClose={working ? () => undefined : onCancel}
      size="lg"
      title={result ? 'Preview' : 'Arrange clips'}
      footer={
        result ? (
          <>
            <Button onClick={onCancel}>Cancel</Button>
            <Button icon={<BackIcon fontSize="small" />} onClick={() => setResult(null)}>
              Back to clips
            </Button>
            <Button variant="primary" onClick={() => onDone(result.file)}>
              Use this
            </Button>
          </>
        ) : (
          <>
            <Button onClick={onCancel} disabled={working}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={entries.length < 2}
              loading={working}
              icon={<RenderIcon fontSize="small" />}
              onClick={render}
            >
              {working ? 'Joining…' : 'Join and preview'}
            </Button>
          </>
        )
      }
    >
      {error && (
        <Alert tone="danger" className="mb-4">
          {error}
        </Alert>
      )}

      {result ? (
        <div>
          <div className="flex justify-center overflow-hidden rounded-xl bg-black">
            <video
              src={result.url}
              controls
              autoPlay
              loop
              className="block max-h-[440px] max-w-full"
            />
          </div>
          <div className="mt-4 flex gap-2">
            <Badge>{entries.length} clips</Badge>
            <Badge>{formatTime(total)}</Badge>
            <Badge>{(result.file.size / 1024 / 1024).toFixed(1)} MB</Badge>
          </div>
          <p className="mt-3 text-xs text-text-muted">
            The joined sequence. Take it back to the editor to grade it, caption it or
            add text — it is one clip now.
          </p>
        </div>
      ) : loading ? (
        <div className="flex justify-center py-12">
          <Loading />
        </div>
      ) : (
        <div>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-[10px] border border-border p-0.5">
              {ASPECTS.map((option) => (
                <button
                  key={option.label}
                  type="button"
                  title={option.hint}
                  onClick={() => setAspect(option.value)}
                  className={segment(aspect === option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>

            <div className="inline-flex rounded-[10px] border border-border p-0.5">
              {(
                [
                  ['high', 'High'],
                  ['balanced', 'Balanced'],
                  ['small', 'Small file'],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setQuality(value)}
                  className={segment(quality === value)}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex-1" />

            <Badge>
              {entries.length} clips · {formatTime(total)}
            </Badge>
          </div>

          <p className="mb-4 text-xs text-text-muted">
            Every clip is cropped from the centre to fill the frame above. Clips from
            different phones are matched to one size, rate and pixel format before they
            are joined — mismatched clips cannot be joined at all.
          </p>

          <div className="flex flex-col gap-3">
            {entries.map((entry, index) => (
              <React.Fragment key={entry.id}>
                {index > 0 && (
                  <div className="flex justify-center">
                    {/* The join, as a plain select: a menu anchored to a button
                        needed an anchor element in state to say the same thing. */}
                    <select
                      value={entry.transition ?? 'cut'}
                      disabled={working}
                      onChange={(event) =>
                        update(entry.id, { transition: event.target.value as TransitionKey })
                      }
                      className="rounded-lg border border-dashed border-border bg-surface px-3 py-1 text-[13px] text-text"
                    >
                      {TRANSITION_LIST.map((option) => (
                        <option key={option.key} value={option.key} title={option.hint}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="flex gap-4 rounded-xl border border-border p-3">
                  <div
                    className="size-[84px] shrink-0 rounded bg-black bg-cover bg-center"
                    // The poster is a data URL taken from the clip itself.
                    style={
                      entry.poster ? { backgroundImage: `url(${entry.poster})` } : undefined
                    }
                  />

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <p className="flex-1 truncate text-sm text-text" title={entry.file.name}>
                        {index + 1}. {entry.file.name}
                      </p>

                      <button
                        type="button"
                        aria-pressed={Boolean(entry.muted)}
                        disabled={working}
                        onClick={() => update(entry.id, { muted: !entry.muted })}
                        title={entry.muted ? 'Silent' : 'Keeps its own sound'}
                        className={`rounded-lg border px-2 py-1 transition-colors disabled:opacity-40 ${
                          entry.muted
                            ? 'border-accent bg-accent text-accent-text'
                            : 'border-border text-text hover:bg-surface-muted'
                        }`}
                      >
                        {entry.muted ? (
                          <MuteIcon fontSize="small" />
                        ) : (
                          <UnmuteIcon fontSize="small" />
                        )}
                      </button>

                      <Button
                        size="sm"
                        disabled={working || index === 0}
                        onClick={() => move(index, -1)}
                      >
                        <BackIcon fontSize="small" />
                      </Button>
                      <Button
                        size="sm"
                        disabled={working || index === entries.length - 1}
                        onClick={() => move(index, 1)}
                      >
                        <ForwardIcon fontSize="small" />
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        disabled={working || entries.length <= 2}
                        onClick={() =>
                          setEntries((prev) =>
                            prev
                              .filter((existing) => existing.id !== entry.id)
                              .map((existing, i) => ({
                                ...existing,
                                transition: i === 0 ? undefined : existing.transition ?? 'cut',
                              })),
                          )
                        }
                        title={
                          entries.length <= 2
                            ? 'Two clips is the fewest there is anything to join'
                            : 'Remove'
                        }
                      >
                        <DeleteIcon fontSize="small" />
                      </Button>
                    </div>

                    <p className="text-xs text-text-muted">
                      {formatTime(entry.start ?? 0)} – {formatTime(entry.end ?? entry.duration)} of{' '}
                      {formatTime(entry.duration)}
                    </p>

                    {/* Two range inputs rather than one two-thumb slider: each end
                        is its own control, which is also what a keyboard expects. */}
                    <div className="flex items-center gap-2">
                      <input
                        type="range"
                        aria-label="Trim start"
                        min={0}
                        max={entry.duration || 0}
                        step={0.1}
                        value={entry.start ?? 0}
                        disabled={working || !entry.duration}
                        onChange={(event) => {
                          const start = Math.min(
                            Number(event.target.value),
                            (entry.end ?? entry.duration) - 0.1,
                          );
                          update(entry.id, { start });
                        }}
                        className="w-full accent-[var(--accent)]"
                      />
                      <input
                        type="range"
                        aria-label="Trim end"
                        min={0}
                        max={entry.duration || 0}
                        step={0.1}
                        value={entry.end ?? entry.duration}
                        disabled={working || !entry.duration}
                        onChange={(event) => {
                          const end = Math.max(
                            Number(event.target.value),
                            (entry.start ?? 0) + 0.1,
                          );
                          update(entry.id, { end });
                        }}
                        className="w-full accent-[var(--accent)]"
                      />
                    </div>

                    <div className="mt-2 inline-flex rounded-[10px] border border-border p-0.5">
                      {SPEEDS.map((option) => (
                        <button
                          key={option.value}
                          type="button"
                          title={option.hint}
                          disabled={working}
                          onClick={() => update(entry.id, { speed: option.value })}
                          className={segment((entry.speed ?? 1) === option.value)}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </React.Fragment>
            ))}
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-3">
            <label
              className={`inline-flex cursor-pointer items-center gap-2 rounded-[10px] border border-border bg-surface px-3 py-1.5 text-[13px] font-medium text-text transition-colors hover:bg-surface-muted ${
                working ? 'pointer-events-none opacity-50' : ''
              }`}
            >
              <AddIcon fontSize="small" />
              Add a clip
              <input
                type="file"
                hidden
                multiple
                accept="video/*"
                onChange={(event) => {
                  addClips(Array.from(event.target.files || []));
                  event.target.value = '';
                }}
              />
            </label>

            {!music ? (
              <label
                className={`inline-flex cursor-pointer items-center gap-2 rounded-[10px] border border-border bg-surface px-3 py-1.5 text-[13px] font-medium text-text transition-colors hover:bg-surface-muted ${
                  working ? 'pointer-events-none opacity-50' : ''
                }`}
              >
                <MusicIcon fontSize="small" />
                Add a track
                <input
                  type="file"
                  hidden
                  accept="audio/*"
                  onChange={(event) => {
                    const chosen = event.target.files?.[0];
                    if (chosen) setMusic(chosen);
                    event.target.value = '';
                  }}
                />
              </label>
            ) : (
              <div className="flex items-center gap-2">
                <MusicIcon fontSize="small" className="text-muted" />
                <p className="max-w-[260px] truncate text-sm text-text" title={music.name}>
                  {music.name}
                </p>
                <Button size="sm" variant="ghost" onClick={() => setMusic(null)}>
                  Remove
                </Button>
              </div>
            )}
          </div>

          {music && (
            <p className="mt-2 text-xs text-text-muted">
              A track replaces the clips&apos; own sound. Keep a clip&apos;s audio by muting the
              others instead.
            </p>
          )}

          {progress !== null && (
            <div className="mt-4">
              <p className="text-xs text-text-muted">
                Joining — this runs in your browser, and every clip is re-encoded.
              </p>
              <ProgressBar value={Math.round(progress * 100)} />
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

/** A frame from the middle of a clip, for its card. */
async function posterFor(file: File): Promise<string | null> {
  const url = URL.createObjectURL(file);
  try {
    const video = document.createElement('video');
    video.src = url;
    video.muted = true;

    await new Promise<void>((resolve, reject) => {
      video.addEventListener('loadeddata', () => resolve(), { once: true });
      video.addEventListener('error', () => reject(new Error('unreadable')), { once: true });
    });

    await new Promise<void>(resolve => {
      video.addEventListener('seeked', () => resolve(), { once: true });
      video.currentTime = Math.min(1, Math.max(0, video.duration / 2));
    });

    const canvas = document.createElement('canvas');
    canvas.width = 168;
    canvas.height = Math.max(1, Math.round((168 * video.videoHeight) / video.videoWidth));
    canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height);

    return canvas.toDataURL('image/jpeg', 0.6);
  } finally {
    URL.revokeObjectURL(url);
  }
}
