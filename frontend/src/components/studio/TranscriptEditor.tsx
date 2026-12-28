'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import api from '@/services/api';
import toast from '@/utils/toast';
import { Alert, Button, EmptyState, Spinner, Switch, cn } from '@/components/ui';
import { LibraryPicker } from './LibraryPicker';
import { errorText, formatTime } from './shared';


interface Word {
  start: number;
  end: number;
  text: string;
}

type Range = { start: number; end: number };

const FILLERS = new Set(['um', 'umm', 'uh', 'uhh', 'uhm', 'erm', 'er', 'ah', 'ahh', 'hmm', 'mm', 'mhm']);
const normalise = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');

/** Spread a cue's text over its time when the provider gave no word timings. */
function wordsFromCues(cues: { start: number; end: number; text: string }[]): Word[] {
  const out: Word[] = [];
  for (const cue of cues) {
    const parts = cue.text.split(/\s+/).filter(Boolean);
    const step = (cue.end - cue.start) / Math.max(1, parts.length);
    parts.forEach((text, i) => out.push({ text, start: cue.start + i * step, end: cue.start + (i + 1) * step }));
  }
  return out;
}

function mergeRanges(ranges: Range[]): Range[] {
  const sorted = ranges.filter((r) => r.end > r.start).sort((a, b) => a.start - b.start);
  const out: Range[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.start <= last.end + 0.01) last.end = Math.max(last.end, r.end);
    else out.push({ ...r });
  }
  return out;
}

export function TranscriptEditor({ initialUrl, onConsumed }: { initialUrl?: string | null; onConsumed?: () => void }) {
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [words, setWords] = useState<Word[]>([]);
  const [removed, setRemoved] = useState<Set<number>>(new Set());
  const [history, setHistory] = useState<Set<number>[]>([]);
  const [duration, setDuration] = useState(0);
  const [current, setCurrent] = useState(0);
  const [selection, setSelection] = useState<{ a: number; b: number } | null>(null);
  const [transcribing, setTranscribing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [result, setResult] = useState<{ url: string; duration: number } | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [cutPauses, setCutPauses] = useState(false);
  const [pauseLimit, setPauseLimit] = useState(0.8);
  const [trimEnds, setTrimEnds] = useState(true);
  const [skipCuts, setSkipCuts] = useState(true);
  const videoRef = useRef<HTMLVideoElement>(null);
  const dragging = useRef(false);
  /** Hand the current video (the exported cut if there is one) to the full editor. */
  const openInVideoEditor = () => {
    const url = result?.url || videoUrl;
    if (!url) return;
    const v = videoRef.current;
    const format = v && v.videoWidth > v.videoHeight ? '16:9' : v && v.videoWidth === v.videoHeight ? '1:1' : '9:16';
    window.location.href = `/media/video-editor?format=${encodeURIComponent(format)}&add=${encodeURIComponent(url)}&name=${encodeURIComponent('Transcript edit')}&mime=video%2Fmp4`;
  };


  useEffect(() => {
    api
      .getCaptionsStatus()
      .then((res) => setAvailable(!!res.data?.available))
      .catch(() => setAvailable(false));
  }, []);

  useEffect(() => {
    if (initialUrl) {
      loadVideo(initialUrl);
      onConsumed?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialUrl]);

  const loadVideo = (url: string) => {
    setVideoUrl(url);
    setWords([]);
    setRemoved(new Set());
    setHistory([]);
    setSelection(null);
    setResult(null);
  };

  const transcribe = async () => {
    if (!videoUrl) return;
    setTranscribing(true);
    try {
      const res = await api.transcribeCaptions(videoUrl);
      const data = res.data || {};
      const list: Word[] = (data.words?.length ? data.words : wordsFromCues(data.cues || [])).map((w: Word) => ({
        start: Number(w.start),
        end: Number(w.end),
        text: String(w.text).trim(),
      }));
      if (!list.length) toast.error('No speech was found in this video.');
      setWords(list.filter((w) => w.text));
      setRemoved(new Set());
      setHistory([]);
    } catch (err) {
      toast.error(errorText(err, 'Transcription failed.'));
    } finally {
      setTranscribing(false);
    }
  };

  const change = (next: Set<number>) => {
    setHistory((h) => [...h.slice(-49), removed]);
    setRemoved(next);
  };

  /** What gets cut: deleted words (bridging the gaps between neighbours), long pauses, and the silent ends. */
  const cutRanges = useMemo((): Range[] => {
    if (!words.length) return [];
    const ranges: Range[] = [];
    words.forEach((w, i) => {
      if (!removed.has(i)) return;
      const prev = words[i - 1];
      const next = words[i + 1];
      // Run the cut up to the next kept word so no half-breath is left behind,
      // but leave a short pad so the kept words do not sound clipped.
      const start = prev && !removed.has(i - 1) ? Math.max(prev.end, w.start - 0.05) : w.start;
      const end = next ? (removed.has(i + 1) ? next.start : Math.min(next.start, w.end + 0.05)) : w.end;
      ranges.push({ start, end });
    });
    if (cutPauses) {
      for (let i = 0; i < words.length - 1; i++) {
        const gap = words[i + 1].start - words[i].end;
        if (gap > pauseLimit) ranges.push({ start: words[i].end + 0.15, end: words[i + 1].start - 0.15 });
      }
    }
    if (trimEnds) {
      const firstKept = words.findIndex((_, i) => !removed.has(i));
      let lastKept = -1;
      words.forEach((_, i) => {
        if (!removed.has(i)) lastKept = i;
      });
      if (firstKept >= 0 && words[firstKept].start > 0.3) ranges.push({ start: 0, end: words[firstKept].start - 0.2 });
      if (lastKept >= 0 && duration && duration - words[lastKept].end > 0.5) ranges.push({ start: words[lastKept].end + 0.3, end: duration });
    }
    return mergeRanges(ranges.map((r) => ({ start: Math.max(0, r.start), end: duration ? Math.min(duration, r.end) : r.end })));
  }, [words, removed, cutPauses, pauseLimit, trimEnds, duration]);

  const keepRanges = useMemo((): Range[] => {
    if (!duration) return [];
    const keep: Range[] = [];
    let cursor = 0;
    for (const c of cutRanges) {
      if (c.start > cursor) keep.push({ start: cursor, end: c.start });
      cursor = Math.max(cursor, c.end);
    }
    if (cursor < duration) keep.push({ start: cursor, end: duration });
    return keep.filter((r) => r.end - r.start > 0.05);
  }, [cutRanges, duration]);

  const newDuration = keepRanges.reduce((s, r) => s + r.end - r.start, 0);

  // Preview the edit: jump over cut ranges while playing.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let raf = 0;
    const tick = () => {
      const t = video.currentTime;
      setCurrent(t);
      if (skipCuts && !video.paused) {
        const cut = cutRanges.find((r) => t >= r.start && t < r.end - 0.02);
        if (cut) video.currentTime = Math.min(cut.end, video.duration || cut.end);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [cutRanges, skipCuts, videoUrl]);

  const selected = useMemo(() => {
    if (!selection) return new Set<number>();
    const lo = Math.min(selection.a, selection.b);
    const hi = Math.max(selection.a, selection.b);
    return new Set(Array.from({ length: hi - lo + 1 }, (_, i) => lo + i));
  }, [selection]);

  const deleteSelection = useCallback(() => {
    if (!selected.size) return;
    const next = new Set(removed);
    const allRemoved = Array.from(selected).every((i) => removed.has(i));
    selected.forEach((i) => (allRemoved ? next.delete(i) : next.add(i)));
    change(next);
    setSelection(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, removed]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, select')) return;
      if ((e.key === 'Backspace' || e.key === 'Delete') && selected.size) {
        e.preventDefault();
        deleteSelection();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && history.length) {
        e.preventDefault();
        setRemoved(history[history.length - 1]);
        setHistory((h) => h.slice(0, -1));
      } else if (e.key === ' ' && videoRef.current && !(e.target as HTMLElement).closest('button')) {
        e.preventDefault();
        if (videoRef.current.paused) videoRef.current.play();
        else videoRef.current.pause();
      }
    };
    window.addEventListener('keydown', onKey);
    const up = () => (dragging.current = false);
    window.addEventListener('pointerup', up);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerup', up);
    };
  }, [selected, deleteSelection, history]);

  const fillerCount = words.filter((w, i) => !removed.has(i) && FILLERS.has(normalise(w.text))).length;
  const pauseCount = words.slice(0, -1).filter((w, i) => words[i + 1].start - w.end > pauseLimit).length;

  const exportVideo = async () => {
    if (!videoUrl) return;
    setExporting(true);
    try {
      const res = await api.cutVideo(videoUrl, cutRanges.length ? keepRanges : [{ start: 0, end: duration }]);
      setResult({ url: res.data.url, duration: res.data.duration });
      toast.success('Edited video saved to your library');
    } catch (err) {
      toast.error(errorText(err, 'Export failed.'));
    } finally {
      setExporting(false);
    }
  };

  const activeIndex = words.findIndex((w) => current >= w.start && current < w.end);

  if (!videoUrl) {
    return (
      <div className="rounded-[14px] border border-border bg-surface">
        <EmptyState
          icon={<span className="text-3xl">✂️</span>}
          title="Edit a video by editing its words"
          description="Pick a video, transcribe it, then delete words, filler sounds and long pauses from the text. The video is cut to match."
          action={
            <Button variant="primary" onClick={() => setPickerOpen(true)}>
              Choose a video
            </Button>
          }
        />
        {available === false && (
          <div className="px-6 pb-6">
            <Alert tone="warning" title="Transcription isn't set up on this server">
              Ask an admin to configure the transcription provider (WHISPER settings) to use this tool.
            </Alert>
          </div>
        )}
        <LibraryPicker open={pickerOpen} kind="video" onClose={() => setPickerOpen(false)} onPick={(a) => loadVideo(a.url)} />
      </div>
    );
  }

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
      <div className="flex flex-col gap-3">
        <div className="overflow-hidden rounded-[14px] border border-border bg-black">
          <video
            ref={videoRef}
            src={videoUrl}
            controls
            className="max-h-[60vh] w-full"
            onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || 0)}
          />
        </div>
        <Timeline duration={duration} cuts={cutRanges} current={current} onSeek={(t) => videoRef.current && (videoRef.current.currentTime = t)} />
        <div className="grid grid-cols-3 gap-2 text-center">
          <Stat label="Original" value={formatTime(duration)} />
          <Stat label="After edit" value={formatTime(newDuration || duration)} accent />
          <Stat label="Cuts" value={String(cutRanges.length)} />
        </div>
        <label className="flex items-center gap-2 text-[13px] text-muted">
          <Switch checked={skipCuts} onChange={setSkipCuts} label="Preview with cuts" /> Preview with cuts (skip removed parts while playing)
        </label>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" onClick={exportVideo} disabled={exporting || !duration}>
            {exporting ? <Spinner /> : null}
            {exporting ? 'Rendering…' : 'Export edited video'}
          </Button>
          <Button variant="ghost" onClick={() => setPickerOpen(true)}>
            Change video
          </Button>
        </div>
        <div className="flex items-center justify-between gap-3 rounded-[14px] border border-brand/40 bg-brand/5 p-3">
          <div>
            <p className="text-[13px] font-semibold text-text">Need more than cutting words?</p>
            <p className="text-[12px] text-muted">Open it in the Video editor for the timeline, captions, text, music, colour and more.</p>
          </div>
          <Button variant="primary" onClick={openInVideoEditor}>
            🎬 Open in Video editor
          </Button>
        </div>
        {result && (
          <div className="rounded-[12px] border border-success/40 bg-success-surface p-3">
            <p className="text-sm font-medium text-text">Done · {formatTime(result.duration)} · saved to your library</p>
            <video src={result.url} controls className="mt-2 max-h-56 w-full rounded-[8px] bg-black" />
          </div>
        )}
      </div>

      <div className="flex min-h-[420px] flex-col rounded-[14px] border border-border bg-surface">
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
          <p className="mr-auto text-sm font-semibold text-text">Transcript</p>
          {words.length > 0 && (
            <>
              <Button
                size="sm"
                disabled={!fillerCount}
                onClick={() => {
                  const next = new Set(removed);
                  words.forEach((w, i) => FILLERS.has(normalise(w.text)) && next.add(i));
                  change(next);
                }}
              >
                Remove {fillerCount} filler{fillerCount === 1 ? '' : 's'}
              </Button>
              <Button size="sm" variant={cutPauses ? 'primary' : 'secondary'} onClick={() => setCutPauses(!cutPauses)}>
                {cutPauses ? '✓ ' : ''}Cut {pauseCount} pause{pauseCount === 1 ? '' : 's'}
              </Button>
              <select
                aria-label="Pause length"
                className="h-8 rounded-[8px] border border-border bg-surface px-2 text-[13px] text-text"
                value={pauseLimit}
                onChange={(e) => setPauseLimit(Number(e.target.value))}
              >
                <option value={0.5}>&gt; 0.5s</option>
                <option value={0.8}>&gt; 0.8s</option>
                <option value={1.2}>&gt; 1.2s</option>
                <option value={2}>&gt; 2s</option>
              </select>
              <label className="flex items-center gap-1.5 text-[12px] text-muted">
                <Switch checked={trimEnds} onChange={setTrimEnds} label="Trim silent ends" /> Trim ends
              </label>
            </>
          )}
        </div>

        {words.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
            <p className="max-w-sm text-[13px] text-muted">
              Transcribe the video to get its words with timings. Transcription uses your server&apos;s speech-to-text provider.
            </p>
            <Button variant="primary" onClick={transcribe} disabled={transcribing || available === false}>
              {transcribing ? <Spinner /> : null}
              {transcribing ? 'Transcribing…' : 'Transcribe video'}
            </Button>
            {available === false && <p className="text-xs text-danger">Transcription isn&apos;t configured on this server.</p>}
          </div>
        ) : (
          <>
            <div className="flex items-center gap-2 border-b border-border bg-surface-muted/50 px-4 py-2 text-[12px] text-muted">
              {selected.size ? (
                <>
                  <span>{selected.size} word{selected.size === 1 ? '' : 's'} selected</span>
                  <Button size="sm" variant="danger" onClick={deleteSelection}>
                    {Array.from(selected).every((i) => removed.has(i)) ? 'Restore' : 'Delete'} (⌫)
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setSelection(null)}>
                    Clear
                  </Button>
                </>
              ) : (
                <span>Click a word to jump there · drag across words to select · ⌫ deletes · ⌘Z undoes · space plays</span>
              )}
              {removed.size > 0 && (
                <button type="button" className="ml-auto text-accent hover:underline" onClick={() => change(new Set())}>
                  Restore all
                </button>
              )}
            </div>
            <div className="max-h-[60vh] flex-1 select-none overflow-y-auto px-4 py-3 text-[15px] leading-8">
              {words.map((w, i) => {
                const isRemoved = removed.has(i);
                const isSel = selected.has(i);
                const isFiller = FILLERS.has(normalise(w.text));
                const gap = i > 0 ? w.start - words[i - 1].end : 0;
                return (
                  <React.Fragment key={i}>
                    {gap > pauseLimit && (
                      <span
                        className={cn(
                          'mx-0.5 inline-block rounded px-1 text-[11px] leading-5',
                          cutPauses ? 'bg-danger-surface text-danger line-through' : 'bg-surface-muted text-subtle',
                        )}
                        title={`${gap.toFixed(1)}s pause`}
                      >
                        ⏸ {gap.toFixed(1)}s
                      </span>
                    )}
                    <span
                      onPointerDown={(e) => {
                        dragging.current = true;
                        if (e.shiftKey && selection) setSelection({ a: selection.a, b: i });
                        else setSelection({ a: i, b: i });
                      }}
                      onPointerEnter={() => dragging.current && setSelection((s) => (s ? { a: s.a, b: i } : { a: i, b: i }))}
                      onClick={() => {
                        if (videoRef.current) videoRef.current.currentTime = w.start;
                      }}
                      className={cn(
                        'cursor-pointer rounded px-[3px] py-0.5 transition-colors',
                        isRemoved && 'text-subtle line-through decoration-danger decoration-2 opacity-60',
                        !isRemoved && isFiller && 'bg-warning-surface text-warning',
                        isSel && 'bg-accent/25 text-text',
                        i === activeIndex && !isSel && 'bg-accent text-accent-text',
                        !isSel && i !== activeIndex && 'hover:bg-surface-muted',
                      )}
                    >
                      {w.text}
                    </span>{' '}
                  </React.Fragment>
                );
              })}
            </div>
          </>
        )}
      </div>

      <LibraryPicker open={pickerOpen} kind="video" onClose={() => setPickerOpen(false)} onPick={(a) => loadVideo(a.url)} />
    </div>
  );
}

function Stat({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div className="rounded-[10px] border border-border bg-surface px-2 py-2">
      <p className="text-[11px] text-subtle">{label}</p>
      <p className={cn('text-sm font-semibold tabular-nums', accent ? 'text-accent' : 'text-text')}>{value}</p>
    </div>
  );
}

function Timeline({ duration, cuts, current, onSeek }: { duration: number; cuts: Range[]; current: number; onSeek: (t: number) => void }) {
  if (!duration) return null;
  return (
    <div
      className="relative h-8 cursor-pointer overflow-hidden rounded-[8px] border border-border bg-accent/15"
      onClick={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        onSeek(((e.clientX - rect.left) / rect.width) * duration);
      }}
      title="Orange is kept, striped red is cut"
    >
      {cuts.map((c, i) => (
        <div
          key={i}
          className="absolute inset-y-0 bg-[repeating-linear-gradient(45deg,rgba(220,38,38,.55)_0_4px,rgba(220,38,38,.25)_4px_8px)]"
          style={{ left: `${(c.start / duration) * 100}%`, width: `${((c.end - c.start) / duration) * 100}%` }}
        />
      ))}
      <div className="absolute inset-y-0 w-0.5 bg-text" style={{ left: `${(current / duration) * 100}%` }} />
    </div>
  );
}
