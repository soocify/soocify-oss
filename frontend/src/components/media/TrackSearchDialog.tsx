'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Alert, Badge, Button, IconButton, Input, Modal } from '@/components/ui';
import {
  PlayArrow as PlayIcon,
  Pause as PauseIcon,
  Search as SearchIcon,
} from '@/components/icons';
import api from '@/services/api';

export interface StockTrack {
  provider: string;
  id: string;
  title: string;
  artist: string;
  url: string;
  durationSeconds?: number;
  license: string;
  licenseUrl?: string;
  attribution?: string;
  sourceUrl?: string;
}

interface TrackSearchDialogProps {
  open: boolean;
  onClose: () => void;
  /** Receives the chosen track as a File, ready to mux. */
  onChoose: (file: File, track: StockTrack) => void;
}

/**
 * Searching for music from inside the editor.
 *
 * The catalogues here are the ones that actually license this use. The sound
 * trending on TikTok is not among them and cannot be: no platform exposes its
 * trending audio through an API, and audio published through their APIs has to
 * already be in the file. Saying so in the dialog is better than letting
 * somebody search for it and conclude the search is broken.
 */
export default function TrackSearchDialog({ open, onClose, onChoose }: TrackSearchDialogProps) {
  const [providers, setProviders] = useState<
    { provider: string; configured: boolean; label: string; note: string }[]
  >([]);
  const [provider, setProvider] = useState('openverse');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<StockTrack[]>([]);
  const [searching, setSearching] = useState(false);
  const [choosing, setChoosing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);

  // One element for every preview: two tracks playing at once is nobody's
  // intention, and stopping the previous one is easier than tracking several.
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    if (!open) return;
    api
      .getAudioProviders()
      .then((response) => {
        const list = response.data?.data ?? response.data ?? [];
        setProviders(list);
        const first = list.find((item: any) => item.configured);
        if (first) setProvider(first.provider);
      })
      .catch(() => undefined);
  }, [open]);

  // Nothing should still be playing behind a closed dialog.
  useEffect(() => {
    if (open) return;
    audioRef.current?.pause();
    setPlaying(null);
  }, [open]);

  const search = async () => {
    if (!query.trim()) return;
    setSearching(true);
    setError(null);
    try {
      const response = await api.searchAudio(provider, query.trim());
      const found = response.data?.data ?? response.data ?? [];
      setResults(found);
      if (!found.length) setError('Nothing matched. Try a mood — "upbeat", "calm", "cinematic".');
    } catch (err: any) {
      setError(err.response?.data?.message || 'That search could not be run.');
    } finally {
      setSearching(false);
    }
  };

  const preview = (track: StockTrack) => {
    if (playing === track.id) {
      audioRef.current?.pause();
      setPlaying(null);
      return;
    }

    audioRef.current?.pause();
    const audio = new Audio(track.url);
    audio.volume = 0.8;
    audio.addEventListener('ended', () => setPlaying(null));
    // An unreachable file is common in a CC index — say so rather than leaving
    // a play button that does nothing.
    audio.addEventListener('error', () => {
      setPlaying(null);
      setError('That file could not be played. It may have moved.');
    });
    audio.play().catch(() => undefined);
    audioRef.current = audio;
    setPlaying(track.id);
  };

  const choose = async (track: StockTrack) => {
    setChoosing(track.id);
    setError(null);
    try {
      // Imported through the backend first: it stores the track with its licence
      // against the organization, and hands back a URL on our own storage that
      // the browser is allowed to read.
      const imported = await api.importAudio(track.provider, track as any);
      const url = imported.data?.url || imported.data?.data?.url;
      if (!url) throw new Error('No stored track came back.');

      const blob = await api.fetchMediaBlob(url);
      const file = new File([blob.data], `${track.title}.mp3`, {
        type: blob.data.type || 'audio/mpeg',
      });

      audioRef.current?.pause();
      setPlaying(null);
      onChoose(file, track);
    } catch (err: any) {
      setError(err.response?.data?.message || 'That track could not be added.');
    } finally {
      setChoosing(null);
    }
  };

  const formatDuration = (seconds?: number) => {
    if (!seconds) return null;
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="md"
      title="Find a track"
      footer={<Button onClick={onClose}>Close</Button>}
    >
      {providers.length > 1 && (
        <div className="mb-4 inline-flex rounded-[10px] border border-border bg-surface p-0.5">
          {providers.map((option) => (
            <button
              key={option.provider}
              type="button"
              disabled={!option.configured}
              onClick={() => setProvider(option.provider)}
              title={option.configured ? option.note : 'Not configured on this server'}
              className={`rounded-[8px] px-3 py-1.5 text-[13px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                option.provider === provider
                  ? 'bg-surface-sunken text-text'
                  : 'text-muted hover:text-text'
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
      )}

      <div className="mb-4 flex items-end gap-2">
        <Input
          fieldClassName="flex-1"
          placeholder="A mood works better than a song title — upbeat, calm, cinematic"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && search()}
        />
        <Button
          variant="primary"
          onClick={search}
          disabled={!query.trim()}
          loading={searching}
          icon={<SearchIcon fontSize="small" />}
        >
          Search
        </Button>
      </div>

      {error && (
        <Alert tone="info" className="mb-4">
          {error}
        </Alert>
      )}

      {results.length === 0 && !searching && !error && (
        <p className="text-xs text-text-muted">
          These catalogues license the use. The sound trending on TikTok is not among
          them — no platform lets an API attach its trending audio, so for those the
          only route is to schedule a reminder and add the sound in the app.
        </p>
      )}

      <div className="flex flex-col gap-2">
        {results.map((track) => (
          <div
            key={`${track.provider}-${track.id}`}
            className="flex items-center gap-3 rounded-xl border border-border p-3"
          >
            <IconButton
              label={playing === track.id ? 'Pause preview' : 'Play preview'}
              onClick={() => preview(track)}
            >
              {playing === track.id ? <PauseIcon fontSize="small" /> : <PlayIcon fontSize="small" />}
            </IconButton>

            <div className="min-w-0 flex-1">
              <p className="truncate text-sm text-text" title={track.title}>
                {track.title}
              </p>
              <p className="truncate text-xs text-text-muted">
                {track.artist}
                {formatDuration(track.durationSeconds)
                  ? ` · ${formatDuration(track.durationSeconds)}`
                  : ''}
              </p>
            </div>

            {/* The licence is shown at the point of choosing, which is the
                only moment it can change the decision. NC forbids commercial
                use, which is what almost every account here is doing. */}
            <span
              title={
                track.license?.includes('NC')
                  ? 'Non-commercial only — not for a business account'
                  : track.license
              }
            >
              <Badge tone={track.license?.includes('NC') ? 'warning' : 'neutral'}>
                {track.license || 'Unknown'}
              </Badge>
            </span>

            <Button size="sm" disabled={choosing !== null} onClick={() => choose(track)}>
              {choosing === track.id ? 'Adding…' : 'Use'}
            </Button>
          </div>
        ))}
      </div>
    </Modal>
  );
}
