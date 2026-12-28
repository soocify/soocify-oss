'use client';

import React, { useEffect, useState } from 'react';
import { Alert, Badge, Button, Select, Textarea } from '@/components/ui';
import {
  ClosedCaption as CaptionIcon,
  Translate as TranslateIcon,
  Whatshot as BurnIcon,
} from '@/components/icons';
import api from '@/services/api';

export interface Cue {
  start: number;
  end: number;
  text: string;
}

interface CaptionsPanelProps {
  /** The finished clip, as rendered. Captions go on this, not on the source. */
  file: File;
  /** Receives the captioned clip, which replaces the one above. */
  onCaptioned: (file: File) => void;
}

/** The languages people actually ask for, plus room to type any other. */
const LANGUAGES = [
  'English',
  'Nepali',
  'Hindi',
  'Spanish',
  'Arabic',
  'French',
  'Portuguese',
  'Indonesian',
];

const formatTime = (seconds: number) => {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
};

/**
 * Captions, in the order they have to happen.
 *
 * Transcribe, correct, then burn in — three steps rather than a button, because
 * the middle one is the point. Transcription gets names, places and prices
 * wrong, and a burned-in caption cannot be edited afterwards; it can only be
 * re-rendered from the source. A one-click version of this feature produces
 * confidently wrong subtitles at scale.
 *
 * It runs on the finished clip rather than the source: the render has already
 * trimmed and re-timed it, so timings taken from the original would drift.
 */
export default function CaptionsPanel({ file, onCaptioned }: CaptionsPanelProps) {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [cues, setCues] = useState<Cue[] | null>(null);
  const [language, setLanguage] = useState('');
  const [busy, setBusy] = useState<'transcribe' | 'translate' | 'burn' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Style, kept deliberately small: four decisions, not a panel of forty.
  const [position, setPosition] = useState<'bottom' | 'middle'>('bottom');
  const [box, setBox] = useState(false);
  const [uppercase, setUppercase] = useState(false);
  // Per-word timings, which only the karaoke style needs — and which some
  // transcription servers do not return at all.
  const [words, setWords] = useState<Cue[]>([]);
  const [karaoke, setKaraoke] = useState(false);

  /**
   * The clip's URL on the server.
   *
   * Captions are rendered server-side, so the file has to be somewhere the
   * server can read. Uploaded once and reused across transcribe and burn —
   * uploading the same clip twice for two calls is the kind of waste that only
   * shows up on a slow connection.
   */
  const [uploadedUrl, setUploadedUrl] = useState<string | null>(null);

  useEffect(() => {
    api
      .getCaptionsStatus()
      .then((response) => setAvailable(Boolean(response.data?.available)))
      .catch(() => setAvailable(false));
  }, []);

  // A different clip invalidates everything about the last one.
  useEffect(() => {
    setCues(null);
    setWords([]);
    setUploadedUrl(null);
    setError(null);
    setNotice(null);
  }, [file]);

  const ensureUploaded = async (): Promise<string> => {
    if (uploadedUrl) return uploadedUrl;
    const response = await api.uploadMedia(file);
    const url = response.data.url || response.data.fileUrl;
    if (!url) throw new Error('The clip could not be uploaded for captioning.');
    setUploadedUrl(url);
    return url;
  };

  const transcribe = async () => {
    setBusy('transcribe');
    setError(null);
    setNotice(null);
    try {
      const url = await ensureUploaded();
      const response = await api.transcribeCaptions(url);
      const found: Cue[] = response.data?.cues || [];
      setCues(found);
      setWords(response.data?.words || []);
      setNotice(
        found.length
          ? `${found.length} lines. Read them before burning them in — names and prices are what it gets wrong.`
          : 'No speech was found in that clip.',
      );
    } catch (err: any) {
      setError(err.response?.data?.message || 'That clip could not be transcribed.');
    } finally {
      setBusy(null);
    }
  };

  const translate = async () => {
    if (!cues?.length || !language) return;
    setBusy('translate');
    setError(null);
    try {
      const response = await api.translateCaptions(cues, language);
      setCues(response.data?.cues || cues);
      setNotice(`Translated into ${language}. The timings are unchanged.`);
    } catch (err: any) {
      setError(err.response?.data?.message || 'That could not be translated.');
    } finally {
      setBusy(null);
    }
  };

  const burn = async () => {
    if (!cues?.length) return;
    setBusy('burn');
    setError(null);
    try {
      const url = await ensureUploaded();
      const response = await api.burnCaptions(
        url,
        cues,
        { position, box, uppercase, karaoke: karaoke && words.length > 0 },
        words,
      );
      const captionedUrl = response.data?.url;
      if (!captionedUrl) throw new Error('No captioned clip came back.');

      // Back into a File so the rest of the editor keeps working the way it
      // does for every other edit — one kind of result, not two.
      const blob = await api.fetchMediaBlob(captionedUrl);
      onCaptioned(
        new File([blob.data], file.name.replace(/\.[^.]+$/, '') + '-captioned.mp4', {
          type: 'video/mp4',
        }),
      );
    } catch (err: any) {
      setError(err.response?.data?.message || 'The captions could not be burned in.');
    } finally {
      setBusy(null);
    }
  };

  if (available === null) return null;

  if (!available) {
    return (
      <div className="mt-6 border-t border-border pt-4">
        <div className="flex items-center gap-2">
          <CaptionIcon fontSize="small" className="text-subtle" />
          <p className="text-xs text-text-muted">
            Captions are not set up on this server. They need a transcription service —
            OpenAI, or a Whisper server of your own.
          </p>
        </div>
      </div>
    );
  }

  /** The small style toggles: on is a filled pill, off is an outline. */
  const toggle = (on: boolean) =>
    `rounded-lg border px-3 py-1.5 text-[13px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
      on
        ? 'border-accent bg-accent text-accent-text'
        : 'border-border text-text hover:bg-surface-muted'
    }`;

  return (
    <div className="mt-6 border-t border-border pt-4">
      <div className="mb-2 flex items-center gap-2">
        <CaptionIcon fontSize="small" className="text-muted" />
        <p className="flex-1 text-sm font-semibold text-text">Captions</p>
        {!cues && (
          <Button size="sm" disabled={busy !== null} loading={busy === 'transcribe'} onClick={transcribe}>
            {busy === 'transcribe' ? 'Listening…' : 'Transcribe'}
          </Button>
        )}
      </div>

      {error && (
        <Alert tone="danger" className="mb-4">
          {error}
        </Alert>
      )}
      {notice && !error && (
        <Alert tone="info" className="mb-4">
          {notice}
        </Alert>
      )}

      {busy === 'transcribe' && (
        <div className="mb-4 h-1 overflow-hidden rounded bg-surface-sunken">
          <div className="h-full w-1/3 animate-[loader_1.2s_ease-in-out_infinite] bg-accent" />
        </div>
      )}

      {!cues && (
        <p className="text-xs text-text-muted">
          Most of the audience watches with the sound off, and no platform reads a
          subtitle file on an API upload — so captions have to be part of the picture.
          This transcribes the speech, you correct it, then it is burned in.
        </p>
      )}

      {cues && cues.length > 0 && (
        <>
          <div className="mb-4 flex max-h-[260px] flex-col gap-2 overflow-y-auto pr-1">
            {cues.map((cue, index) => (
              <div key={index} className="flex items-start gap-2">
                <Badge className="mt-1.5 min-w-[56px] justify-center tabular-nums">
                  {formatTime(cue.start)}
                </Badge>
                <Textarea
                  fieldClassName="flex-1"
                  rows={1}
                  value={cue.text}
                  disabled={busy !== null}
                  onChange={(e) =>
                    setCues((prev) =>
                      (prev || []).map((existing, i) =>
                        i === index ? { ...existing, text: e.target.value } : existing,
                      ),
                    )
                  }
                />
              </div>
            ))}
          </div>

          <div className="mb-4 flex flex-wrap gap-2">
            <div className="inline-flex rounded-lg border border-border p-0.5">
              <button
                type="button"
                onClick={() => setPosition('bottom')}
                title="Clear of the platform's own caption block"
                className={`rounded-md px-3 py-1 text-[13px] font-medium transition-colors ${
                  position === 'bottom' ? 'bg-surface-sunken text-text' : 'text-muted hover:text-text'
                }`}
              >
                Low
              </button>
              <button
                type="button"
                onClick={() => setPosition('middle')}
                title="Where TikTok captions usually sit"
                className={`rounded-md px-3 py-1 text-[13px] font-medium transition-colors ${
                  position === 'middle' ? 'bg-surface-sunken text-text' : 'text-muted hover:text-text'
                }`}
              >
                Middle
              </button>
            </div>

            <button
              type="button"
              aria-pressed={box}
              onClick={() => setBox((on) => !on)}
              title="A plate behind the words, for footage too busy for an outline"
              className={toggle(box)}
            >
              Plate
            </button>

            <button
              type="button"
              aria-pressed={uppercase}
              onClick={() => setUppercase((on) => !on)}
              className={toggle(uppercase)}
            >
              CAPS
            </button>

            <button
              type="button"
              aria-pressed={karaoke}
              disabled={words.length === 0}
              onClick={() => setKaraoke((on) => !on)}
              title={
                words.length === 0
                  ? 'This transcription came back without word timings, so words cannot be lit individually'
                  : 'Lights each word as it is spoken — the TikTok look'
              }
              className={toggle(karaoke)}
            >
              Karaoke
            </button>
          </div>

          <div className="flex flex-wrap items-end gap-2">
            <Select
              label="Translate into"
              fieldClassName="min-w-[180px]"
              value={language}
              disabled={busy !== null}
              onChange={(e) => setLanguage(e.target.value)}
            >
              <option value="">Leave as spoken</option>
              {LANGUAGES.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </Select>

            <Button
              size="sm"
              icon={<TranslateIcon fontSize="small" />}
              loading={busy === 'translate'}
              disabled={!language || busy !== null}
              onClick={translate}
            >
              Translate
            </Button>

            <div className="flex-1" />

            <Button
              variant="primary"
              size="sm"
              icon={<BurnIcon fontSize="small" />}
              loading={busy === 'burn'}
              disabled={busy !== null}
              onClick={burn}
            >
              {busy === 'burn' ? 'Rendering…' : 'Burn in'}
            </Button>
          </div>

          <p className="mt-3 text-xs text-text-muted">
            Burning in is permanent — the words become part of the picture. Read them
            through first; there is no editing them afterwards, only rendering again.
          </p>
        </>
      )}
    </div>
  );
}
