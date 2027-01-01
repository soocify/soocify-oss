'use client';

import React, { useEffect, useRef, useState } from 'react';
import api from '@/services/api';
import toast from '@/utils/toast';
import { Alert, Button, SegmentedControl, Spinner, Switch, cn } from '@/components/ui';
import { isNativeApp } from '@/lib/server';
import { downloadBlob, errorText, formatBytes, saveToLibrary } from './shared';

type Phase = 'setup' | 'countdown' | 'recording' | 'paused' | 'done';
type Corner = 'br' | 'bl' | 'tr' | 'tl';

const UPLOAD_LIMIT = 500 * 1024 * 1024;

function pickMime(): string {
  const candidates = ['video/mp4;codecs=avc1', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  return candidates.find((m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m)) || '';
}

export function ScreenRecorder({ onEditTranscript }: { onEditTranscript: (url: string) => void }) {
  const [phase, setPhase] = useState<Phase>('setup');
  const [systemAudio, setSystemAudio] = useState(true);
  const [mic, setMic] = useState(true);
  const [camera, setCamera] = useState(false);
  const [corner, setCorner] = useState<Corner>('br');
  const [countdown, setCountdown] = useState(3);
  const [elapsed, setElapsed] = useState(0);
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const [micId, setMicId] = useState<string>('');
  const [result, setResult] = useState<{ blob: Blob; url: string; mime: string } | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [savedUrl, setSavedUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamsRef = useRef<MediaStream[]>([]);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const livePreviewRef = useRef<HTMLVideoElement>(null);
  const supported = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getDisplayMedia;

  useEffect(() => {
    navigator.mediaDevices
      ?.enumerateDevices()
      .then((list) => setMics(list.filter((d) => d.kind === 'audioinput')))
      .catch(() => undefined);
    return () => cleanup();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const cleanup = () => {
    streamsRef.current.forEach((s) => s.getTracks().forEach((t) => t.stop()));
    streamsRef.current = [];
    if (timerRef.current) window.clearInterval(timerRef.current);
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    audioCtxRef.current?.close().catch(() => undefined);
    audioCtxRef.current = null;
  };

  const start = async () => {
    setError(null);
    setSavedUrl(null);
    try {
      const display = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: 30 },
        audio: systemAudio,
      });
      streamsRef.current.push(display);
      const micStream = mic
        ? await navigator.mediaDevices.getUserMedia({ audio: micId ? { deviceId: { exact: micId } } : true }).catch(() => {
            toast.error('Microphone was blocked; recording without it.');
            return null;
          })
        : null;
      if (micStream) streamsRef.current.push(micStream);
      const camStream = camera
        ? await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 640 } }).catch(() => {
            toast.error('Camera was blocked; recording without it.');
            return null;
          })
        : null;
      if (camStream) streamsRef.current.push(camStream);

      // Picture: the screen as-is, or the screen with the camera bubble drawn on top.
      let videoTrack = display.getVideoTracks()[0];
      if (camStream) {
        const screenVideo = document.createElement('video');
        screenVideo.srcObject = display;
        screenVideo.muted = true;
        await screenVideo.play();
        const camVideo = document.createElement('video');
        camVideo.srcObject = camStream;
        camVideo.muted = true;
        await camVideo.play();
        const settings = videoTrack.getSettings();
        const canvas = document.createElement('canvas');
        canvas.width = settings.width || screenVideo.videoWidth || 1920;
        canvas.height = settings.height || screenVideo.videoHeight || 1080;
        const ctx = canvas.getContext('2d')!;
        const draw = () => {
          ctx.drawImage(screenVideo, 0, 0, canvas.width, canvas.height);
          const size = Math.round(Math.min(canvas.width, canvas.height) * 0.24);
          const m = Math.round(size * 0.15);
          const x = corner.includes('r') ? canvas.width - size - m : m;
          const y = corner.includes('b') ? canvas.height - size - m : m;
          ctx.save();
          ctx.beginPath();
          ctx.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2);
          ctx.closePath();
          ctx.clip();
          const vw = camVideo.videoWidth || size;
          const vh = camVideo.videoHeight || size;
          const s = Math.min(vw, vh);
          ctx.translate(x + size, y);
          ctx.scale(-1, 1); // mirror, like a selfie camera
          ctx.drawImage(camVideo, (vw - s) / 2, (vh - s) / 2, s, s, 0, 0, size, size);
          ctx.restore();
          ctx.lineWidth = Math.max(4, size * 0.03);
          ctx.strokeStyle = '#ffffff';
          ctx.beginPath();
          ctx.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2);
          ctx.stroke();
          rafRef.current = requestAnimationFrame(draw);
        };
        draw();
        videoTrack = canvas.captureStream(30).getVideoTracks()[0];
      }

      // Sound: mix system audio and the microphone into one track.
      const audioSources = [display, micStream].filter((s): s is MediaStream => !!s && s.getAudioTracks().length > 0);
      let audioTracks: MediaStreamTrack[] = [];
      if (audioSources.length > 1) {
        const ctx = new AudioContext();
        audioCtxRef.current = ctx;
        const dest = ctx.createMediaStreamDestination();
        audioSources.forEach((s) => ctx.createMediaStreamSource(s).connect(dest));
        audioTracks = dest.stream.getAudioTracks();
      } else if (audioSources.length === 1) {
        audioTracks = audioSources[0].getAudioTracks();
      }

      const mixed = new MediaStream([videoTrack, ...audioTracks]);
      if (livePreviewRef.current) {
        livePreviewRef.current.srcObject = mixed;
        livePreviewRef.current.play().catch(() => undefined);
      }

      // Stopping the share from the browser's own bar ends the recording too.
      display.getVideoTracks()[0].addEventListener('ended', () => stop());

      const mime = pickMime();
      const recorder = new MediaRecorder(mixed, mime ? { mimeType: mime, videoBitsPerSecond: 5_000_000 } : undefined);
      chunksRef.current = [];
      recorder.ondataavailable = (e) => e.data.size && chunksRef.current.push(e.data);
      recorder.onstop = () => {
        const type = recorder.mimeType || mime || 'video/webm';
        const blob = new Blob(chunksRef.current, { type: type.split(';')[0] });
        setResult({ blob, url: URL.createObjectURL(blob), mime: type });
        setPhase('done');
        cleanup();
      };
      recorderRef.current = recorder;

      // Countdown so the first second isn't the person reaching for the window.
      setPhase('countdown');
      for (let n = 3; n > 0; n--) {
        setCountdown(n);
        await new Promise((r) => setTimeout(r, 1000));
      }
      recorder.start(1000);
      setElapsed(0);
      setPhase('recording');
      timerRef.current = window.setInterval(() => {
        if (recorderRef.current?.state === 'recording') setElapsed((s) => s + 1);
      }, 1000);
    } catch (err: any) {
      cleanup();
      setPhase('setup');
      if (err?.name !== 'NotAllowedError') setError(errorText(err, 'Could not start recording.'));
    }
  };

  const stop = () => {
    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') rec.stop();
  };

  const togglePause = () => {
    const rec = recorderRef.current;
    if (!rec) return;
    if (rec.state === 'recording') {
      rec.pause();
      setPhase('paused');
    } else if (rec.state === 'paused') {
      rec.resume();
      setPhase('recording');
    }
  };

  const reset = () => {
    if (result) URL.revokeObjectURL(result.url);
    setResult(null);
    setSavedUrl(null);
    setPhase('setup');
  };

  const save = async (asMp4: boolean) => {
    if (!result) return;
    const ext = result.mime.includes('mp4') ? 'mp4' : 'webm';
    setSaving('Uploading…');
    try {
      const original = await saveToLibrary(result.blob, `recording-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${ext}`, 'Recordings');
      let url = original;
      if (asMp4 && ext !== 'mp4') {
        setSaving('Converting to MP4…');
        const res = await api.cutVideo(original, [], 'Recordings');
        url = res.data.url;
        // The WebM was only a step on the way; keep one copy in the library.
        await api.deleteLibraryFile(original).catch(() => undefined);
      }
      setSavedUrl(url);
      toast.success('Recording saved to your library (Recordings)');
    } catch (err) {
      toast.error(errorText(err, 'Could not save the recording.'));
    } finally {
      setSaving(null);
    }
  };

  const mmss = `${String(Math.floor(elapsed / 60)).padStart(2, '0')}:${String(elapsed % 60).padStart(2, '0')}`;

  if (!supported) {
    if (isNativeApp()) {
      return <NativeDesktopScreenRecorder onEditTranscript={onEditTranscript} />;
    }
    return (
      <Alert tone="warning" title="Screen recording isn't available in this browser">
        Use a desktop version of Chrome, Edge, Firefox or Safari. Phones and tablets can&apos;t record the screen from a web page.
      </Alert>
    );
  }

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
      <div className="relative flex aspect-video items-center justify-center overflow-hidden rounded-[14px] border border-border bg-black">
        {phase === 'done' && result ? (
          <video src={result.url} controls className="h-full w-full" />
        ) : (
          <video ref={livePreviewRef} muted playsInline className={cn('h-full w-full object-contain', phase === 'setup' && 'hidden')} />
        )}
        {phase === 'setup' && (
          <div className="flex flex-col items-center gap-2 p-6 text-center text-white/80">
            <span className="text-5xl">⏺</span>
            <p className="text-sm">Record your screen, a window or a browser tab, with your voice and camera.</p>
          </div>
        )}
        {phase === 'countdown' && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/60">
            <span className="text-8xl font-bold text-white">{countdown}</span>
          </div>
        )}
        {(phase === 'recording' || phase === 'paused') && (
          <div className="absolute left-3 top-3 flex items-center gap-2 rounded-full bg-black/70 px-3 py-1 text-sm font-medium text-white">
            <span className={cn('h-2.5 w-2.5 rounded-full bg-red-500', phase === 'recording' && 'animate-pulse')} />
            {phase === 'paused' ? 'Paused' : 'Recording'} · {mmss}
          </div>
        )}
      </div>

      <div className="flex flex-col gap-4 rounded-[14px] border border-border bg-surface p-4">
        {error && (
          <Alert tone="danger" onClose={() => setError(null)}>
            {error}
          </Alert>
        )}

        {phase === 'setup' && (
          <>
            <p className="text-sm font-semibold text-text">Recording options</p>
            <Option label="System / tab audio" hint="Sound from the screen or tab you share (Chrome and Edge)">
              <Switch checked={systemAudio} onChange={setSystemAudio} label="System audio" />
            </Option>
            <Option label="Microphone" hint="Your voice">
              <Switch checked={mic} onChange={setMic} label="Microphone" />
            </Option>
            {mic && mics.length > 1 && (
              <select
                className="h-9 rounded-[10px] border border-border bg-surface px-2.5 text-sm text-text"
                value={micId}
                onChange={(e) => setMicId(e.target.value)}
              >
                <option value="">Default microphone</option>
                {mics.map((m) => (
                  <option key={m.deviceId} value={m.deviceId}>
                    {m.label || 'Microphone'}
                  </option>
                ))}
              </select>
            )}
            <Option label="Camera bubble" hint="Your face in a circle over the recording">
              <Switch checked={camera} onChange={setCamera} label="Camera" />
            </Option>
            {camera && (
              <SegmentedControl<Corner>
                size="sm"
                value={corner}
                onChange={setCorner}
                options={[
                  { value: 'tl', label: '↖ Top left' },
                  { value: 'tr', label: '↗ Top right' },
                  { value: 'bl', label: '↙ Bottom left' },
                  { value: 'br', label: '↘ Bottom right' },
                ]}
              />
            )}
            <Button variant="primary" size="lg" onClick={start} className="mt-2">
              ⏺ Start recording
            </Button>
            <p className="text-[11px] text-muted">Your browser asks which screen, window or tab to share. Nothing is uploaded until you save.</p>
          </>
        )}

        {(phase === 'recording' || phase === 'paused' || phase === 'countdown') && (
          <>
            <p className="text-3xl font-semibold tabular-nums text-text">{mmss}</p>
            <div className="grid grid-cols-2 gap-2">
              <Button onClick={togglePause} disabled={phase === 'countdown'}>
                {phase === 'paused' ? '▶ Resume' : '❚❚ Pause'}
              </Button>
              <Button variant="danger" onClick={stop} disabled={phase === 'countdown'}>
                ■ Stop
              </Button>
            </div>
          </>
        )}

        {phase === 'done' && result && (
          <>
            <p className="text-sm font-semibold text-text">Recording ready · {mmss} · {formatBytes(result.blob.size)}</p>
            {result.blob.size > UPLOAD_LIMIT ? (
              <Alert tone="warning">This recording is over 500 MB, the upload limit. Download it, or record a shorter clip.</Alert>
            ) : savedUrl ? (
              <>
                <Alert tone="success">Saved to your library in “Recordings”.</Alert>
                <Button variant="primary" onClick={() => onEditTranscript(savedUrl)}>
                  ✂️ Edit by transcript
                </Button>
              </>
            ) : (
              <>
                <Button variant="primary" onClick={() => save(true)} disabled={!!saving}>
                  {saving ? <Spinner /> : null}
                  {saving || (result.mime.includes('mp4') ? 'Save to library' : 'Save to library as MP4')}
                </Button>
                {!result.mime.includes('mp4') && (
                  <p className="text-[11px] text-muted">MP4 works on every network. Your browser records WebM, so it is converted on the server.</p>
                )}
              </>
            )}
            <div className="grid grid-cols-2 gap-2">
              <Button onClick={() => downloadBlob(result.blob, `recording.${result.mime.includes('mp4') ? 'mp4' : 'webm'}`)}>Download</Button>
              <Button variant="ghost" onClick={reset}>
                New recording
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function Option({ label, hint, children }: { label: string; hint: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div>
        <p className="text-[13px] font-medium text-text">{label}</p>
        <p className="text-[11px] text-muted">{hint}</p>
      </div>
      {children}
    </div>
  );
}

interface NativeRecordingPayload {
  file_name: string;
  mime_type: string;
  size_bytes: number;
  base64: string;
}

function base64ToBlob(b64: string, mimeType: string): Blob {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

function NativeDesktopScreenRecorder({
  onEditTranscript,
}: {
  onEditTranscript: (url: string) => void;
}) {
  const [includeAudio, setIncludeAudio] = useState(true);
  const [recording, setRecording] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [savedUrl, setSavedUrl] = useState<string | null>(null);
  const [result, setResult] = useState<{
    blob: Blob;
    url: string;
    fileName: string;
    sizeBytes: number;
  } | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
      if (result) URL.revokeObjectURL(result.url);
    };
  }, [result]);

  const invoke = () => {
    const win = window as unknown as {
      __TAURI__?: {
        core?: { invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T> };
      };
    };
    return win.__TAURI__?.core?.invoke;
  };

  const start = async () => {
    const call = invoke();
    if (!call) return;
    setError(null);
    setSavedUrl(null);
    try {
      await call('start_screen_recording', { includeAudio });
      setElapsed(0);
      setRecording(true);
      timerRef.current = window.setInterval(() => setElapsed((n) => n + 1), 1000);
    } catch (err) {
      setError(errorText(err, 'Could not start native screen recording.'));
    }
  };

  const stop = async () => {
    const call = invoke();
    if (!call) return;
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setStopping(true);
    setError(null);
    try {
      const payload = await call<NativeRecordingPayload>('stop_screen_recording');
      const blob = base64ToBlob(payload.base64, payload.mime_type);
      const url = URL.createObjectURL(blob);
      setResult({
        blob,
        url,
        fileName: payload.file_name,
        sizeBytes: payload.size_bytes,
      });
      setRecording(false);
    } catch (err) {
      setRecording(false);
      setError(errorText(err, 'Could not finish screen recording.'));
    } finally {
      setStopping(false);
    }
  };

  const save = async () => {
    if (!result) return;
    setSaving('Uploading to Media Library…');
    try {
      const uploadedUrl = await saveToLibrary(result.blob, result.fileName, 'Recordings');
      setSavedUrl(uploadedUrl);
      toast.success('Recording saved to your library (Recordings)');
    } catch (err) {
      toast.error(errorText(err, 'Could not save recording to library.'));
    } finally {
      setSaving(null);
    }
  };

  const reset = () => {
    if (result) URL.revokeObjectURL(result.url);
    setResult(null);
    setSavedUrl(null);
    setError(null);
  };

  const mmss = `${String(Math.floor(elapsed / 60)).padStart(2, '0')}:${String(elapsed % 60).padStart(2, '0')}`;

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
      <div className="relative flex aspect-video items-center justify-center overflow-hidden rounded-[14px] border border-border bg-black">
        {result ? (
          <video src={result.url} controls className="h-full w-full" />
        ) : (
          <div className="flex flex-col items-center gap-2 p-6 text-center text-white/80">
            <span className="text-5xl">{recording ? '🔴' : '⏺'}</span>
            <p className="text-sm">
              {recording
                ? `Recording your desktop (${mmss})…`
                : 'Native desktop screen recorder. Captures your display straight into Media Studio.'}
            </p>
          </div>
        )}
        {recording && (
          <div className="absolute left-3 top-3 flex items-center gap-2 rounded-full bg-black/75 px-3 py-1 text-sm font-medium text-white">
            <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-red-500" />
            Recording · {mmss}
          </div>
        )}
      </div>

      <div className="flex flex-col gap-4 rounded-[14px] border border-border bg-surface p-4">
        {error && (
          <Alert tone="danger" onClose={() => setError(null)}>
            {error}
          </Alert>
        )}

        {!recording && !result && (
          <>
            <Option label="Microphone audio" hint="Capture default microphone with the screen">
              <Switch checked={includeAudio} onChange={setIncludeAudio} />
            </Option>
            <Button variant="primary" size="lg" onClick={() => void start()}>
              Start native recording
            </Button>
          </>
        )}

        {recording && (
          <Button variant="danger" size="lg" disabled={stopping} onClick={() => void stop()}>
            {stopping ? (
              <span className="inline-flex items-center gap-2">
                <Spinner className="h-3.5 w-3.5" /> Finalizing…
              </span>
            ) : (
              'Stop recording'
            )}
          </Button>
        )}

        {result && !recording && (
          <>
            <div className="text-xs text-text-muted">
              {result.fileName} · {formatBytes(result.sizeBytes)}
            </div>
            {savedUrl ? (
              <div className="flex flex-col gap-2">
                <Alert tone="success">Saved to Media Library (Recordings).</Alert>
                <Button variant="primary" onClick={() => onEditTranscript(savedUrl)}>
                  Open in Transcript Editor
                </Button>
              </div>
            ) : (
              <Button variant="primary" disabled={Boolean(saving)} onClick={() => void save()}>
                {saving || 'Save to Media Library'}
              </Button>
            )}
            <div className="grid grid-cols-2 gap-2">
              <Button onClick={() => downloadBlob(result.blob, result.fileName)}>Download</Button>
              <Button variant="ghost" onClick={reset}>
                New recording
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
