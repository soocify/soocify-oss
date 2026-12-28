'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Alert, Button, Checkbox, Loading, SegmentedControl, Select } from '@/components/ui';
import api from '@/services/api';

export interface TikTokCreatorInfo {
  creatorAvatarUrl?: string;
  creatorUsername?: string;
  creatorNickname?: string;
  privacyLevelOptions: string[];
  commentDisabled: boolean;
  duetDisabled: boolean;
  stitchDisabled: boolean;
  maxVideoPostDurationSec: number;
  isAudited: boolean;
}

export interface TikTokCmlTrack {
  commercialMusicId: string;
  title: string;
  artist: string;
  duration: number;
  thumbnailUrl?: string;
  previewUrl?: string;
  genres: string[];
  rankPosition: string;
  songClipId: string;
  clipDuration: number;
  clipPreviewUrl?: string;
  fullSongClipId?: string;
}

export interface TikTokFormState {
  /** Send to the creator's TikTok inbox to finish in the app, instead of posting. */
  sendAsDraft: boolean;
  privacyLevel: string;
  allowComment: boolean;
  allowDuet: boolean;
  allowStitch: boolean;
  commercialDisclosure: boolean;
  brandOrganicToggle: boolean;
  brandContentToggle: boolean;
  musicSoundId: string;
  /** Photo posts: TikTok adds a recommended track (apps cannot pick one). */
  autoAddMusic: boolean;
  musicTrackTitle: string;
  musicTrackArtist: string;
}

export const INITIAL_TIKTOK_FORM_STATE: TikTokFormState = {
  sendAsDraft: false,
  privacyLevel: '',
  allowComment: false,
  allowDuet: false,
  allowStitch: false,
  commercialDisclosure: false,
  brandOrganicToggle: false,
  brandContentToggle: false,
  musicSoundId: '',
  autoAddMusic: false,
  musicTrackTitle: '',
  musicTrackArtist: '',
};

const CML_GENRES: Array<{ value: string; label: string }> = [
  { value: 'ALL', label: 'All genres' },
  { value: 'POP', label: 'Pop' },
  { value: 'HIP_HOP/RAP', label: 'Hip Hop / Rap' },
  { value: 'ELECTRONIC', label: 'Electronic' },
  { value: 'DANCE_POP', label: 'Dance Pop' },
  { value: 'CHILL_BEATS', label: 'Chill Beats' },
  { value: 'JAZZ', label: 'Jazz' },
  { value: 'BGM', label: 'BGM' },
  { value: 'AMBIENT', label: 'Ambient' },
  { value: 'ROCK', label: 'Rock' },
];

const CML_COUNTRIES: Array<{ value: string; label: string }> = [
  { value: 'US', label: 'United States' },
  { value: 'GB', label: 'United Kingdom' },
  { value: 'CA', label: 'Canada' },
  { value: 'AU', label: 'Australia' },
  { value: 'ALL', label: 'Global' },
];

const CML_DATE_RANGES: Array<{ value: '1DAY' | '7DAY' | '30DAY' | '90DAY'; label: string }> = [
  { value: '1DAY', label: 'Last 24h' },
  { value: '7DAY', label: 'Last 7 days' },
  { value: '30DAY', label: 'Last 30 days' },
  { value: '90DAY', label: 'Last 90 days' },
];

const PRIVACY_LABELS: Record<string, string> = {
  PUBLIC_TO_EVERYONE: 'Public (Everyone)',
  MUTUAL_FOLLOW_FRIENDS: 'Friends (Mutual followers)',
  FOLLOWER_OF_CREATOR: 'Followers',
  SELF_ONLY: 'Only me (Private)',
};

export function validateTikTokSettings(
  state: TikTokFormState,
  creatorInfo: TikTokCreatorInfo | null,
): string | null {
  // A draft is finished in the TikTok app, where visibility and the rest are chosen.
  if (state.sendAsDraft) return null;
  if (!state.privacyLevel) {
    return 'Select a TikTok privacy level before publishing or scheduling.';
  }
  if (state.commercialDisclosure && !state.brandOrganicToggle && !state.brandContentToggle) {
    return 'Select "Your Brand" or "Branded Content" when TikTok commercial content disclosure is enabled.';
  }
  if (state.brandContentToggle && state.privacyLevel === 'SELF_ONLY') {
    return 'Branded content on TikTok cannot use "Only me (Private)" visibility.';
  }
  if (creatorInfo && !creatorInfo.privacyLevelOptions.includes(state.privacyLevel)) {
    return 'Selected TikTok privacy level is not permitted for this creator account.';
  }
  return null;
}

export function toTikTokOptionsPayload(state: TikTokFormState, isPhotoPost: boolean) {
  if (state.sendAsDraft) return { sendAsDraft: true };
  return {
    privacyLevel: state.privacyLevel,
    disableComment: !state.allowComment,
    ...(isPhotoPost
      ? // A chosen track turns the photos into a slideshow video on the server.
        state.musicSoundId
        ? { musicSoundId: state.musicSoundId }
        : { autoAddMusic: state.autoAddMusic }
      : {
          disableDuet: !state.allowDuet,
          disableStitch: !state.allowStitch,
          ...(state.musicSoundId ? { musicSoundId: state.musicSoundId } : {}),
        }),
    brandOrganicToggle: state.commercialDisclosure && state.brandOrganicToggle,
    brandContentToggle: state.commercialDisclosure && state.brandContentToggle,
  };
}

interface Props {
  creatorInfo: TikTokCreatorInfo | null;
  loading: boolean;
  value: TikTokFormState;
  onChange: (next: TikTokFormState) => void;
  isPhotoPost: boolean;
}

/**
 * TikTok Content Sharing Guidelines settings panel.
 * Enforces explicit privacy selection (no default), creator-level interaction
 * caps, photo-vs-video interaction rules, and commercial content disclosures.
 */
export function TikTokPostSettings({
  creatorInfo,
  loading,
  value,
  onChange,
  isPhotoPost,
}: Props) {
  const [cmlOpen, setCmlOpen] = useState(false);
  const [cmlGenre, setCmlGenre] = useState('ALL');
  const [cmlCountry, setCmlCountry] = useState('US');
  const [cmlDateRange, setCmlDateRange] = useState<'1DAY' | '7DAY' | '30DAY' | '90DAY'>('7DAY');
  const [cmlTracks, setCmlTracks] = useState<TikTokCmlTrack[]>([]);
  const [cmlLoading, setCmlLoading] = useState(false);
  const [cmlError, setCmlError] = useState<string | null>(null);
  const [playingClipId, setPlayingClipId] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    if (!cmlOpen) return;
    let cancelled = false;
    setCmlLoading(true);
    setCmlError(null);
    api
      .getTikTokCommercialMusic({
        genre: cmlGenre,
        countryCode: cmlCountry,
        dateRange: cmlDateRange,
      })
      .then((res) => {
        if (!cancelled) setCmlTracks(res.data?.data ?? res.data ?? []);
      })
      .catch((err: any) => {
        if (!cancelled) {
          setCmlTracks([]);
          setCmlError(err?.response?.data?.message || 'Could not load TikTok Commercial Music tracks.');
        }
      })
      .finally(() => {
        if (!cancelled) setCmlLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [cmlOpen, cmlGenre, cmlCountry, cmlDateRange]);

  useEffect(() => {
    return () => {
      audioRef.current?.pause();
    };
  }, []);

  const togglePreview = (track: TikTokCmlTrack) => {
    const url = track.clipPreviewUrl || track.previewUrl;
    if (!url) return;
    if (playingClipId === track.songClipId) {
      audioRef.current?.pause();
      setPlayingClipId(null);
      return;
    }
    audioRef.current?.pause();
    const audio = new Audio(url);
    audio.onended = () => setPlayingClipId(null);
    audio.play().catch(() => setPlayingClipId(null));
    audioRef.current = audio;
    setPlayingClipId(track.songClipId);
  };

  const privacyOptions = (creatorInfo?.privacyLevelOptions || ['SELF_ONLY']).map((opt) => ({
    value: opt,
    label: PRIVACY_LABELS[opt] || opt,
    disabled: value.commercialDisclosure && value.brandContentToggle && opt === 'SELF_ONLY',
  }));

  const handleBrandContentChange = (checked: boolean) => {
    const next: TikTokFormState = {
      ...value,
      brandContentToggle: checked,
      // Branded content cannot be private per TikTok guidelines.
      privacyLevel: checked && value.privacyLevel === 'SELF_ONLY' ? '' : value.privacyLevel,
    };
    onChange(next);
  };

  return (
    <div className="mb-4 rounded-xl border border-border bg-surface-subtle/50 p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div>
          <p className="text-sm font-semibold text-text">TikTok Publishing Settings</p>
          {creatorInfo?.creatorNickname || creatorInfo?.creatorUsername ? (
            <p className="text-xs text-text-muted">
              Posting as{' '}
              <span className="font-medium text-text">
                {creatorInfo.creatorNickname || creatorInfo.creatorUsername}
              </span>
              {creatorInfo.creatorUsername ? ` (@${creatorInfo.creatorUsername})` : ''}
              {' · '}Max video duration: {Math.round(creatorInfo.maxVideoPostDurationSec / 60)} min
            </p>
          ) : null}
        </div>
        {loading && <Loading label="Loading TikTok settings…" />}
      </div>

      {creatorInfo && !creatorInfo.isAudited && (
        <Alert tone="info" className="mb-3 text-xs">
          This TikTok app is pending audit approval, so posts are restricted to{' '}
          <strong>Only me (Private)</strong> until TikTok approves Direct Post.
        </Alert>
      )}

      {/* Post now, or send to the TikTok app as a draft (video.upload) */}
      <div className="mb-3">
        <label className="mb-1 block text-xs font-medium text-text">How to send it</label>
        <SegmentedControl
          size="sm"
          value={value.sendAsDraft ? 'draft' : 'post'}
          onChange={(mode) => onChange({ ...value, sendAsDraft: mode === 'draft' })}
          options={[
            { value: 'post', label: 'Post to profile' },
            { value: 'draft', label: 'Send to TikTok as a draft' },
          ]}
        />
      </div>

      {value.sendAsDraft ? (
        <div className="rounded-lg bg-surface-muted/60 p-2.5 text-xs text-text-muted">
          <p>
            Soocify uploads the {isPhotoPost ? 'photos' : 'video'} to your TikTok inbox. You&apos;ll get a
            notification in the TikTok app: open it to add sounds or effects, choose who can see it, and post.
          </p>
          <p className="mt-1">Nothing is public until you post it from TikTok.</p>
        </div>
      ) : (
      <>
      {/* Privacy Level — intentionally no pre-selected default */}
      <div className="mb-3">
        <label className="mb-1 block text-xs font-medium text-text">
          Who can view this post <span className="text-danger">*</span>
        </label>
        <Select
          value={value.privacyLevel}
          onChange={(e) => onChange({ ...value, privacyLevel: e.target.value })}
        >
          <option value="">Select privacy level…</option>
          {privacyOptions.map((opt) => (
            <option key={opt.value} value={opt.value} disabled={opt.disabled}>
              {opt.label}
              {opt.disabled ? ' (Unavailable for Branded Content)' : ''}
            </option>
          ))}
        </Select>
      </div>

      {/* Interaction settings — unchecked by default */}
      <div className="mb-3">
        <p className="mb-1.5 text-xs font-medium text-text">Allow users to</p>
        <div className="flex flex-wrap gap-4">
          <Checkbox
            checked={value.allowComment && !creatorInfo?.commentDisabled}
            disabled={Boolean(creatorInfo?.commentDisabled)}
            onChange={(checked) => onChange({ ...value, allowComment: checked })}
            label={
              creatorInfo?.commentDisabled ? 'Comment (disabled in TikTok settings)' : 'Comment'
            }
          />
          {!isPhotoPost && (
            <>
              <Checkbox
                checked={value.allowDuet && !creatorInfo?.duetDisabled}
                disabled={Boolean(creatorInfo?.duetDisabled)}
                onChange={(checked) => onChange({ ...value, allowDuet: checked })}
                label={creatorInfo?.duetDisabled ? 'Duet (disabled in TikTok settings)' : 'Duet'}
              />
              <Checkbox
                checked={value.allowStitch && !creatorInfo?.stitchDisabled}
                disabled={Boolean(creatorInfo?.stitchDisabled)}
                onChange={(checked) => onChange({ ...value, allowStitch: checked })}
                label={
                  creatorInfo?.stitchDisabled ? 'Stitch (disabled in TikTok settings)' : 'Stitch'
                }
              />
            </>
          )}
        </div>
      </div>

      {/* Photo posts: TikTok's API cannot attach a chosen track, only add one itself. */}
      {isPhotoPost && !value.musicSoundId && (
        <div className="mb-3 border-t border-border pt-3">
          <Checkbox
            checked={value.autoAddMusic}
            onChange={(checked) => onChange({ ...value, autoAddMusic: checked })}
            label="Add music automatically"
          />
          <p className="ml-7 text-xs text-text-muted">
            TikTok picks a track that suits your photos. Or choose one yourself below.
          </p>
        </div>
      )}

      {/* Commercial Music Library (discovery.cml.read). On photos, a chosen track
          makes the server post them as a slideshow video, since TikTok photo posts
          cannot carry a chosen track. */}
      {(
        <div className="mb-3 border-t border-border pt-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="text-xs font-medium text-text">TikTok Commercial Music (optional)</p>
              <p className="text-xs text-text-muted">
                {isPhotoPost
                  ? 'Pick a trending track. Your photos will be posted as a slideshow video (3 seconds each) with it.'
                  : "Attach a pre-cleared trending track from TikTok's Commercial Music Library."}
              </p>
            </div>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setCmlOpen((prev) => !prev)}
            >
              {cmlOpen ? 'Hide library' : value.musicSoundId ? 'Change track' : 'Browse music'}
            </Button>
          </div>

          {value.musicSoundId && (
            <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-brand/40 bg-brand/5 px-3 py-2 text-xs">
              <div className="min-w-0">
                <p className="truncate font-medium text-text">{value.musicTrackTitle}</p>
                <p className="truncate text-text-muted">
                  {value.musicTrackArtist} · Clip ID: {value.musicSoundId}
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  onChange({
                    ...value,
                    musicSoundId: '',
                    musicTrackTitle: '',
                    musicTrackArtist: '',
                  })
                }
                className="shrink-0 text-xs font-medium text-danger hover:underline"
              >
                Remove
              </button>
            </div>
          )}

          {cmlOpen && (
            <div className="mt-2 space-y-2 rounded-lg border border-border bg-surface p-3">
              <div className="grid grid-cols-3 gap-2">
                <Select value={cmlGenre} onChange={(e) => setCmlGenre(e.target.value)}>
                  {CML_GENRES.map((g) => (
                    <option key={g.value} value={g.value}>
                      {g.label}
                    </option>
                  ))}
                </Select>
                <Select value={cmlCountry} onChange={(e) => setCmlCountry(e.target.value)}>
                  {CML_COUNTRIES.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </Select>
                <Select
                  value={cmlDateRange}
                  onChange={(e) =>
                    setCmlDateRange(e.target.value as '1DAY' | '7DAY' | '30DAY' | '90DAY')
                  }
                >
                  {CML_DATE_RANGES.map((d) => (
                    <option key={d.value} value={d.value}>
                      {d.label}
                    </option>
                  ))}
                </Select>
              </div>

              {cmlLoading && <Loading label="Loading trending TikTok tracks…" />}
              {cmlError && <Alert tone="danger" className="text-xs">{cmlError}</Alert>}

              {!cmlLoading && !cmlError && (
                <div className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
                  {cmlTracks.slice(0, 25).map((track) => {
                    const isSelected = value.musicSoundId === track.songClipId;
                    const isPlaying = playingClipId === track.songClipId;
                    return (
                      <div
                        key={`${track.commercialMusicId}-${track.songClipId}`}
                        className="flex items-center justify-between gap-2 rounded-md border border-border px-2.5 py-1.5 text-xs"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          {track.thumbnailUrl && (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={track.thumbnailUrl}
                              alt={track.title}
                              className="h-8 w-8 shrink-0 rounded object-cover"
                            />
                          )}
                          <div className="min-w-0">
                            <p className="truncate font-medium text-text">
                              #{track.rankPosition} {track.title}
                            </p>
                            <p className="truncate text-text-muted">
                              {track.artist} · {track.clipDuration}s
                            </p>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {(track.clipPreviewUrl || track.previewUrl) && (
                            <button
                              type="button"
                              onClick={() => togglePreview(track)}
                              className="rounded border border-border px-2 py-1 text-[11px] font-medium text-text hover:bg-surface-muted"
                            >
                              {isPlaying ? 'Pause' : 'Play'}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              audioRef.current?.pause();
                              setPlayingClipId(null);
                              onChange({
                                ...value,
                                musicSoundId: track.songClipId,
                                autoAddMusic: false,
                                musicTrackTitle: track.title,
                                musicTrackArtist: track.artist,
                              });
                              setCmlOpen(false);
                            }}
                            className={`rounded px-2 py-1 text-[11px] font-medium ${
                              isSelected
                                ? 'bg-brand text-white'
                                : 'bg-brand/15 text-brand hover:bg-brand/25'
                            }`}
                          >
                            {isSelected ? 'Selected' : 'Use'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                  {cmlTracks.length === 0 && (
                    <p className="py-3 text-center text-xs text-text-muted">
                      No trending tracks found for this filter.
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Commercial Content Disclosure */}
      <div className="mb-3 border-t border-border pt-3">
        <Checkbox
          checked={value.commercialDisclosure}
          onChange={(checked) =>
            onChange({
              ...value,
              commercialDisclosure: checked,
              ...(checked ? {} : { brandOrganicToggle: false, brandContentToggle: false }),
            })
          }
          label="Disclose commercial content"
        />
        <p className="ml-7 text-xs text-text-muted">
          Turn on if this post promotes yourself, a brand, a product, or a third party.
        </p>

        {value.commercialDisclosure && (
          <div className="ml-7 mt-2 space-y-2 rounded-lg border border-border bg-surface p-3">
            <Checkbox
              checked={value.brandOrganicToggle}
              onChange={(checked) => onChange({ ...value, brandOrganicToggle: checked })}
              label="Your Brand — You are promoting yourself or your own business"
            />
            <Checkbox
              checked={value.brandContentToggle}
              onChange={handleBrandContentChange}
              label="Branded Content — You are promoting another brand or a third party"
            />
            {!value.brandOrganicToggle && !value.brandContentToggle && (
              <p className="text-xs text-danger">
                You need to indicate if your content promotes yourself, a third party, or both.
              </p>
            )}
          </div>
        )}
      </div>

      {/* Mandatory Music Usage & Branded Content Confirmation */}
      <div className="rounded-lg bg-surface-muted/60 p-2.5 text-xs text-text-muted">
        {value.commercialDisclosure && value.brandContentToggle ? (
          <p>
            By posting, you agree to TikTok&apos;s <strong>Branded Content Policy</strong> and{' '}
            <strong>Music Usage Confirmation</strong>.
          </p>
        ) : (
          <p>
            By posting, you agree to TikTok&apos;s <strong>Music Usage Confirmation</strong>.
          </p>
        )}
        <p className="mt-1">
          After publishing, it may take a few minutes for your content to process and appear on
          your TikTok profile.
        </p>
      </div>
      </>
      )}
    </div>
  );
}
