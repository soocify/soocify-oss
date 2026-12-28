'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Cropper, { Area } from 'react-easy-crop';
import {
  Alert,
  Badge,
  Button,
  IconButton,
  Input,
  Loading,
  Modal,
  ProgressBar,
  Switch,
  Textarea,
} from '@/components/ui';
import {
  RotateRight as RotateIcon,
  RestartAlt as ResetIcon,
  MusicNote as MusicIcon,
  VolumeOff as VolumeOffIcon,
  VolumeUp as VolumeUpIcon,
  TextFields as TextIcon,
  ArrowBack as BackIcon,
  AutoAwesome as AutoIcon,
  Palette as BrandIcon,
  EmojiEmotions as StickerIcon,
  Bookmarks as TemplateIcon,
  GridGoldenratio as GuidesIcon,
  PlayCircleOutline as PreviewIcon,
  ChevronRight as ChevronRightIcon,
} from '@/components/icons';
import {
  DEFAULT_ADJUSTMENTS,
  ImageAdjustments,
  adjustmentsToFilter,
  renderCroppedImage,
} from './imageCanvas';
import { LOOKS, lookFor, MOTIONS, MotionKey, SPEEDS } from './looks';
import { sampleFilmstrip, pickCoverFrame } from './filmstrip';
import CaptionsPanel from './CaptionsPanel';
import TrackSearchDialog from './TrackSearchDialog';
import { BrandKit, LOGO_POSITIONS, LogoPosition, brandLogo, hasBrandKit } from './brandKit';
import api from '@/services/api';
import {
  TextLayer,
  StickerLayer,
  newTextLayer,
  newStickerLayer,
  TEXT_COLORS,
  BACKGROUNDS,
  FONTS,
  ANIMATIONS,
} from './overlays';
import StickerCanvas from './StickerCanvas';
import TextLayerCanvas from './TextLayerCanvas';

/**
 * A shape the backend knows about, and the region each platform's own interface
 * covers. Fetched rather than duplicated here: the crop that ffmpeg performs and
 * the guides drawn over the preview have to come from the same numbers, or the
 * guides are decoration.
 */
interface VideoFormat {
  key: string;
  label: string;
  ratio: string;
  usedFor: string[];
  safeArea: { top: number; bottom: number; left: number; right: number };
}

/**
 * The groups of controls, in the order an edit is normally made.
 *
 * Named for the job rather than for the filter: somebody looking for slow
 * motion is thinking about the cut, not about `setpts`. "Finish" holds the two
 * things decided last — how it is branded and how it is exported — which is
 * also why the render button sits beside it.
 */
/**
 * The editor's tab row. When there are more tabs than fit, the right edge fades out
 * under an arrow that scrolls them into view — a bare overflowing row gives no sign
 * that anything is hidden until someone happens to drag it.
 */
function TabBar({ children }: { children: React.ReactNode }) {
  const row = useRef<HTMLDivElement | null>(null);
  const [more, setMore] = useState(false);

  const measure = useCallback(() => {
    const el = row.current;
    if (el) setMore(el.scrollWidth - el.clientWidth - el.scrollLeft > 4);
  }, []);

  useEffect(() => {
    measure();
    const el = row.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [measure, children]);

  return (
    <div className="relative mb-4">
      <div ref={row} onScroll={measure} className="flex gap-4 overflow-x-auto border-b border-border [scrollbar-width:none]">
        {children}
      </div>
      {more && (
        <button
          type="button"
          aria-label="Show more tabs"
          onClick={() => row.current?.scrollBy({ left: 160, behavior: 'smooth' })}
          className="absolute inset-y-0 right-0 flex w-12 items-center justify-end bg-gradient-to-l from-surface via-surface/90 to-transparent pr-1 text-text-muted hover:text-text"
        >
          <ChevronRightIcon fontSize="small" />
        </button>
      )}
    </div>
  );
}

type TabKey = 'cut' | 'frame' | 'look' | 'text' | 'audio' | 'finish';

const VIDEO_TABS: { key: TabKey; label: string }[] = [
  { key: 'cut', label: 'Edit' },
  { key: 'frame', label: 'Aspect ratio' },
  { key: 'look', label: 'Filters' },
  { key: 'text', label: 'Overlay' },
  { key: 'audio', label: 'Audio' },
  { key: 'finish', label: 'Finish' },
];

/** A still has no cut and no audio, so those tabs would open on nothing. */
const IMAGE_TABS: { key: TabKey; label: string }[] = [
  { key: 'frame', label: 'Crop' },
  { key: 'look', label: 'Filters' },
  { key: 'text', label: 'Overlay' },
  { key: 'cut', label: 'Animate' },
];

/** The ratios the platforms actually accept, rather than arbitrary numbers. */
const ASPECTS: { label: string; value: number | undefined; hint: string }[] = [
  { label: 'Original', value: undefined, hint: 'Leave as it is' },
  { label: '1:1', value: 1, hint: 'Square — feed posts' },
  { label: '4:5', value: 4 / 5, hint: 'Portrait — best reach on Instagram' },
  { label: '9:16', value: 9 / 16, hint: 'Vertical — stories and reels' },
  { label: '16:9', value: 16 / 9, hint: 'Landscape — YouTube and X' },
];

interface MediaEditorDialogProps {
  open: boolean;
  file: File | null;
  onCancel: () => void;
  /** Receives the edited file, and for video the chosen cover frame. */
  onSave: (file: File, cover?: File, coverAtSec?: number) => void;
  /**
   * The image shapes the destination accepts, as [min, max] width/height — e.g.
   * Instagram's [0.8, 1.91]. Crop choices outside it are not offered, and a photo
   * outside it opens already cropped to the nearest allowed shape.
   */
  aspectRange?: [number, number];
  /** The panel to open on (video: cut, frame, look, text, audio, finish). */
  initialTab?: 'cut' | 'frame' | 'look' | 'text' | 'audio' | 'finish';
}

/** A labelled single-value slider — the shape every control here wants. */
const Range = ({
  label,
  value,
  min,
  max,
  step = 1,
  disabled,
  onChange,
}: {
  label: React.ReactNode;
  value: number;
  min: number;
  max: number;
  step?: number;
  disabled?: boolean;
  onChange: (value: number) => void;
}) => (
  <label className="block">
    <span className="block text-xs text-text-muted">{label}</span>
    <input
      type="range"
      value={value}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      onChange={(event) => onChange(Number(event.target.value))}
      className="w-full accent-[var(--accent)]"
    />
  </label>
);

/**
 * A span: one track with a handle at each end and the kept part filled in.
 *
 * Each handle is its own slider for the keyboard and for screen readers (arrow keys
 * nudge it, Shift for bigger steps, Home and End jump to the limits), and a pointer
 * drags it directly. They cannot cross: there is always at least one `step` between.
 */
/** Handle width in px, matching its `size-5`. */
const HANDLE = 20;

const Span = ({
  from,
  to,
  min,
  max,
  step = 0.1,
  disabled,
  onChange,
}: {
  from: number;
  to: number;
  min: number;
  max: number;
  step?: number;
  disabled?: boolean;
  onChange: (from: number, to: number) => void;
}) => {
  const track = useRef<HTMLDivElement | null>(null);
  const length = max - min || 1;
  const percent = (value: number) => Math.min(100, Math.max(0, ((value - min) / length) * 100));
  const snap = (value: number) => Math.round(value / step) * step;
  /**
   * Where a handle's left edge goes. Centring it on the value would push the end
   * handles half their width outside the track, and an overflow-scrolling parent
   * counts that as content — a sideways scrollbar on the whole panel.
   */
  const at = (value: number) => `calc(${percent(value)}% - ${(percent(value) / 100) * HANDLE}px)`;

  /** Move one end, never past the other one. */
  const set = (end: 'from' | 'to', value: number) => {
    if (end === 'from') onChange(Math.max(min, Math.min(snap(value), to - step)), to);
    else onChange(from, Math.min(max, Math.max(snap(value), from + step)));
  };

  const handle = (end: 'from' | 'to') => {
    const value = end === 'from' ? from : to;
    return (
      <div
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={end === 'from' ? 'Start' : 'End'}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={Number(value.toFixed(1))}
        aria-disabled={disabled}
        onPointerDown={(event) => {
          if (disabled) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          if (disabled || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
          const box = track.current?.getBoundingClientRect();
          if (!box || box.width === 0) return;
          // The handle's centre travels the track minus one handle width, so it stays
          // inside the box at both ends.
          const ratio = (event.clientX - box.left - HANDLE / 2) / Math.max(1, box.width - HANDLE);
          set(end, min + Math.min(1, Math.max(0, ratio)) * length);
        }}
        onKeyDown={(event) => {
          if (disabled) return;
          const jump = (event.shiftKey ? 10 : 1) * Math.max(step, length / 100);
          const next =
            event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? value - jump
            : event.key === 'ArrowRight' || event.key === 'ArrowUp' ? value + jump
            : event.key === 'Home' ? min
            : event.key === 'End' ? max
            : null;
          if (next === null) return;
          event.preventDefault();
          set(end, next);
        }}
        className={`absolute top-1/2 z-10 size-5 -translate-y-1/2 touch-none rounded-full border-2 border-white bg-[var(--accent)] shadow ${
          disabled ? 'opacity-50' : 'cursor-grab active:cursor-grabbing'
        }`}
        style={{ left: at(value) }}
      />
    );
  };

  return (
    <div ref={track} className="relative h-7 select-none">
      <div className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-border" />
      <div
        className="absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-[var(--accent)]"
        style={{ left: `calc(${at(from)} + ${HANDLE / 2}px)`, right: `calc(100% - ${at(to)} - ${HANDLE / 2}px)` }}
      />
      {handle('from')}
      {handle('to')}
    </div>
  );
};

/**
 * A sentence for whatever the wasm encoder threw.
 *
 * The core is fetched from a CDN on first use and runs in the page, so the
 * failures worth telling apart are: it never loaded, the browser cannot run it,
 * the clip was too big for memory, or ffmpeg itself rejected the file.
 */
function describeTrimFailure(err: unknown): string {
  const text =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : (err as { message?: string })?.message || '';

  const lower = text.toLowerCase();

  if (!text) {
    return 'The video editor could not start. It is downloaded the first time you use it, so check your connection and try again.';
  }
  if (lower.includes('fetch') || lower.includes('network') || lower.includes('load')) {
    return `The video editor could not be downloaded: ${text}`;
  }
  if (lower.includes('memory') || lower.includes('allocat')) {
    return 'This clip is too large to edit in the browser. Try a shorter selection or a smaller file.';
  }
  if (lower.includes('sharedarraybuffer') || lower.includes('cross-origin')) {
    return 'This browser will not run the video editor on this page. Try Chrome, or a normal (non-incognito) window.';
  }
  return `Could not trim that video: ${text}`;
}

export default function MediaEditorDialog({
  open,
  file,
  onCancel,
  onSave,
  aspectRange,
  initialTab,
}: MediaEditorDialogProps) {
  const isVideo = !!file?.type.startsWith('video/');
  const fits = (ratio: number | null | undefined) =>
    !aspectRange || (ratio != null && ratio >= aspectRange[0] - 0.01 && ratio <= aspectRange[1] + 0.01);

  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);

  // Image state
  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [aspect, setAspect] = useState<number | undefined>(undefined);
  const [croppedArea, setCroppedArea] = useState<Area | null>(null);
  // The image's own ratio, so "Original" really means original — react-easy-crop
  // falls back to 4:3 when no aspect is given, which would crop the frame.
  const [naturalAspect, setNaturalAspect] = useState<number | null>(null);
  // The video's own ratio, and the cropper's crop rectangle. Text is positioned
  // as a fraction of the exported frame, so the overlay has to sit exactly over
  // that frame — not over a letterboxed element box.
  const [videoNaturalAspect, setVideoNaturalAspect] = useState<number | null>(null);
  const [cropSize, setCropSize] = useState<{ width: number; height: number } | null>(null);
  const [adjustments, setAdjustments] = useState<ImageAdjustments>(DEFAULT_ADJUSTMENTS);

  // A photo the destination would refuse starts on the nearest shape it accepts
  // (and returns there after Reset), rather than on an "Original" that cannot publish.
  useEffect(() => {
    if (isVideo || !aspectRange || naturalAspect === null) return;
    if (aspect === undefined && !fits(naturalAspect)) {
      setAspect(naturalAspect < aspectRange[0] ? 4 / 5 : 16 / 9);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aspectRange, naturalAspect, aspect, isVideo]);

  // Video state
  const [duration, setDuration] = useState(0);
  const [range, setRange] = useState<[number, number]>([0, 0]);
  const [music, setMusic] = useState<File | null>(null);
  const [musicMode, setMusicMode] = useState<'mix' | 'replace'>('mix');
  const [musicVolume, setMusicVolume] = useState(0.6);
  const [originalVolume, setOriginalVolume] = useState(1);
  const [videoAspect, setVideoAspect] = useState<number | undefined>(undefined);
  const [maxHeight, setMaxHeight] = useState<number | undefined>(1080);
  const [quality, setQuality] = useState<'high' | 'balanced' | 'small'>('balanced');
  const [coverAt, setCoverAt] = useState(0);

  // Grade, shared by both media types.
  const [look, setLook] = useState('none');

  // Still-to-video. Off by default: someone who opened a photo to crop it should
  // get a photo back.
  const [asVideo, setAsVideo] = useState(false);
  const [clipSeconds, setClipSeconds] = useState(6);
  const [motion, setMotion] = useState<MotionKey>('in');
  // A single still, reused as the swatch behind every look so the strip shows
  // the actual media rather than nine abstract colour chips.
  const [lookThumb, setLookThumb] = useState<string | null>(null);
  // Where the preview is playing, in seconds from the start of the trim — the
  // same zero the layer timings are measured from.
  const [playhead, setPlayhead] = useState(0);
  const [strip, setStrip] = useState<string[]>([]);
  const [pickingCover, setPickingCover] = useState(false);
  // While the cover slider is being used, the preview parks on that frame and says so, so
  // it is clear which still will be the thumbnail. Playing the video ends it.
  const [coverPreview, setCoverPreview] = useState(false);
  const previewVideo = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const element = previewVideo.current;
    if (!coverPreview || !element) return;
    element.pause();
    element.currentTime = coverAt;
  }, [coverPreview, coverAt]);
  // Guides are on by default: the whole reason to show them is that people do
  // not know the platform covers that part of the frame.
  const [showGuides, setShowGuides] = useState(true);
  const [formats, setFormats] = useState<VideoFormat[]>([]);
  // Trim-only exports can skip the re-encode entirely, at the cost of the cut
  // snapping to a keyframe.
  const [fastCut, setFastCut] = useState(false);

  // The client's look. Fetched rather than passed in, so every place that opens
  // the editor gets it without having to remember to.
  const [kit, setKit] = useState<BrandKit | null>(null);
  const [logoPosition, setLogoPosition] = useState<LogoPosition>('none');
  const [outro, setOutro] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [holdFirst, setHoldFirst] = useState(0);
  const [stickers, setStickers] = useState<StickerLayer[]>([]);
  const [selectedStickerId, setSelectedStickerId] = useState<string | null>(null);

  // Green screen. Off unless someone turns it on: keying footage that was not
  // shot against a screen destroys it.
  const [chromaOn, setChromaOn] = useState(false);
  const [chromaColor, setChromaColor] = useState('#00b140');
  const [chromaSimilarity, setChromaSimilarity] = useState(0.15);
  const [chromaBlend, setChromaBlend] = useState(0.1);
  const [chromaBackground, setChromaBackground] = useState<File | null>(null);
  const [chromaPlate, setChromaPlate] = useState('#111111');

  const [templates, setTemplates] = useState<
    { id: string; name: string; settings: Record<string, any> }[]
  >([]);
  const [templateMenu, setTemplateMenu] = useState<HTMLElement | null>(null);
  const [savingTemplate, setSavingTemplate] = useState(false);

  /**
   * Which group of controls is showing.
   *
   * Everything used to be one column of fifteen sections, which meant the only
   * way to find the speed control was to have already known it was between the
   * frame buttons and the cover frame. Grouping costs a click and makes the
   * whole set legible at a glance — and the tab labels say what someone is
   * trying to do rather than what the control is called.
   */
  const [tab, setTab] = useState<TabKey>('cut');
  const [findingTrack, setFindingTrack] = useState(false);

  /**
   * The rendered result, held back for review.
   *
   * Everything above is an approximation: CSS filters are not ffmpeg's, the
   * crop is drawn as an outline rather than applied, and the camera move on a
   * still has no preview at all. Handing the file straight to the post means
   * the first time anyone sees the real output is after it has published.
   */
  const [result, setResult] = useState<{ file: File; cover?: File; coverAtSec?: number; url: string } | null>(null);

  // Text layers, shared by both media types.
  const [layers, setLayers] = useState<TextLayer[]>([]);
  const [selectedLayerId, setSelectedLayerId] = useState<string | null>(null);
  const selectedLayer = layers.find((layer) => layer.id === selectedLayerId) || null;
  const selectedSticker = stickers.find((sticker) => sticker.id === selectedStickerId) || null;

  const updateSticker = (id: string, patch: Partial<StickerLayer>) =>
    setStickers((prev) =>
      prev.map((sticker) => (sticker.id === id ? { ...sticker, ...patch } : sticker)),
    );

  const updateLayer = (id: string, patch: Partial<TextLayer>) =>
    setLayers((prev) => prev.map((layer) => (layer.id === id ? { ...layer, ...patch } : layer)));

  // One object URL per file, revoked when it changes or the dialog closes.
  useEffect(() => {
    if (!file) {
      setObjectUrl(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setObjectUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  // Reset every control when a different file is opened, or a previous edit's
  // rotation would silently apply to the next image.
  useEffect(() => {
    setCrop({ x: 0, y: 0 });
    setZoom(1);
    setRotation(0);
    setAspect(undefined);
    setCroppedArea(null);
    setNaturalAspect(null);
    setVideoNaturalAspect(null);
    setCropSize(null);
    setAdjustments(DEFAULT_ADJUSTMENTS);
    setDuration(0);
    setRange([0, 0]);
    setMusic(null);
    setMusicMode('mix');
    setMusicVolume(0.6);
    setOriginalVolume(1);
    setVideoAspect(undefined);
    setMaxHeight(1080);
    setQuality('balanced');
    setCoverAt(0);
    setLook('none');
    setAsVideo(false);
    setClipSeconds(6);
    setMotion('in');
    setLookThumb(null);
    setPlayhead(0);
    setStrip([]);
    setPickingCover(false);
    setFastCut(false);
    setSpeed(1);
    setHoldFirst(0);
    // Each sticker holds an object URL, so dropping them has to release them.
    setStickers((previous) => {
      previous.forEach((sticker) => URL.revokeObjectURL(sticker.url));
      return [];
    });
    setSelectedStickerId(null);
    setChromaOn(false);
    setChromaBackground(null);
    // Back to the first tab: a new file is a new edit, and opening on whatever
    // panel the last one finished in is disorienting.
    setTab(initialTab ?? (file?.type.startsWith('video/') ? 'cut' : 'frame'));
    setResult(null);
    setLayers([]);
    setSelectedLayerId(null);
    setError(null);
    setProgress(null);
  }, [file]);

  // The same families ffmpeg burns in, so the preview is not a different typeface.
  useEffect(() => {
    if (!open) return;
    const id = 'soocify-overlay-fonts';
    if (document.getElementById(id)) return;
    const families = FONTS.filter((f) => f.googleFamily)
      .map((f) => `family=${f.googleFamily}`)
      .join('&');
    const link = document.createElement('link');
    link.id = id;
    link.rel = 'stylesheet';
    link.href = `https://fonts.googleapis.com/css2?${families}&display=swap`;
    document.head.appendChild(link);
  }, [open]);

  /**
   * The swatch behind every look.
   *
   * An image is its own. A video needs a frame drawn to a canvas, and it has to
   * be a decoded one — metadata arrives before any picture does, and drawing at
   * that point silently yields nine black squares. Seeking and waiting for
   * `seeked` is what guarantees there is something on the element to copy.
   */
  useEffect(() => {
    if (!objectUrl) {
      setLookThumb(null);
      return;
    }
    if (!isVideo) {
      setLookThumb(objectUrl);
      return;
    }

    setLookThumb(null);
    let cancelled = false;

    // Off-DOM, so seeking for the swatch does not move the preview the user is
    // scrubbing.
    const video = document.createElement('video');
    video.src = objectUrl;
    video.muted = true;
    video.preload = 'auto';

    const capture = () => {
      if (cancelled) return;
      // Small on purpose: nine copies are on screen at once, each with its own
      // filter for the browser to composite.
      const width = 160;
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = Math.max(1, Math.round((width * video.videoHeight) / video.videoWidth));
      try {
        canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height);
        setLookThumb(canvas.toDataURL('image/jpeg', 0.7));
      } catch {
        // A frame that will not draw just means the strip shows no preview.
      }
    };

    const onLoaded = () => {
      // Not frame zero: the first frame of a clip is often black or a fade-in,
      // which makes every look in the strip look identical.
      video.currentTime = Math.min(0.5, Math.max(0, video.duration / 2));
    };

    video.addEventListener('loadeddata', onLoaded, { once: true });
    video.addEventListener('seeked', capture, { once: true });

    return () => {
      cancelled = true;
      video.removeAttribute('src');
      video.load();
    };
  }, [objectUrl, isVideo]);

  // The result's object URL outlives the render, so it is revoked when the
  // result is replaced or dropped rather than at the end of the render.
  useEffect(() => {
    if (!result) return;
    return () => URL.revokeObjectURL(result.url);
  }, [result]);

  // Fetched once per open. A failure just means no guides — they are an aid,
  // and a dialog that refuses to edit because a lookup failed is worse.
  useEffect(() => {
    if (!open) return;
    api
      .getVideoTemplates()
      .then((response) => setTemplates(response.data?.data ?? response.data ?? []))
      .catch(() => undefined);
  }, [open]);

  useEffect(() => {
    if (!open || kit) return;
    let cancelled = false;
    api
      .getBranding()
      .then((response) => {
        const loaded: BrandKit | null = response.data?.data ?? response.data ?? null;
        if (cancelled || !loaded) return;
        setKit(loaded);
        // The stored corner is the default for a render, not a lock: someone
        // may want it off on one clip without changing the client's kit.
        setLogoPosition((loaded.videoLogoPosition as LogoPosition) || 'none');
        setOutro(Boolean(loaded.videoOutroEnabled));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open, kit]);

  useEffect(() => {
    if (!open || formats.length) return;
    let cancelled = false;
    api
      .getVideoFormats()
      .then((response) => {
        if (!cancelled) setFormats(response.data?.data ?? response.data ?? []);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open, formats.length]);

  // Decoding ten frames competes with the preview for the same decoder, so the
  // strip is sampled from its own element and only for video.
  useEffect(() => {
    if (!objectUrl || !isVideo) {
      setStrip([]);
      return;
    }
    const controller = new AbortController();
    sampleFilmstrip(objectUrl, 10, controller.signal)
      .then(({ frames }) => {
        if (!controller.signal.aborted) setStrip(frames);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [objectUrl, isVideo]);

  const onCropComplete = useCallback((_: Area, areaPixels: Area) => {
    setCroppedArea(areaPixels);
  }, []);

  const filter = useMemo(() => {
    const grade = lookFor(look).css;
    const manual = adjustmentsToFilter(adjustments);
    // Same order as the export chain, so the preview is not a different picture.
    return grade === 'none' ? manual : `${grade} ${manual}`;
  }, [look, adjustments]);

  /**
   * Where the chosen aspect actually crops, as percentages of the preview box.
   * Without this the frame buttons change nothing on screen and the result is a
   * surprise — and the text would be placed against the uncropped frame.
   */
  const videoCrop = useMemo(() => {
    if (!videoAspect || !videoNaturalAspect) return null;
    if (videoNaturalAspect >= videoAspect) {
      // Source is wider than the target: bars left and right.
      const width = videoAspect / videoNaturalAspect;
      return { width: width * 100, height: 100, left: ((1 - width) / 2) * 100, top: 0 };
    }
    const height = videoNaturalAspect / videoAspect;
    return { width: 100, height: height * 100, left: 0, top: ((1 - height) / 2) * 100 };
  }, [videoAspect, videoNaturalAspect]);

  const handleSaveImage = async () => {
    if (!file || !objectUrl || !croppedArea) return;
    setWorking(true);
    setError(null);
    try {
      // The crop, rotation and grade are baked in first either way. For a clip
      // that still is then what the camera move happens to, which keeps one
      // rendering path for the look instead of two that can drift apart.
      const edited = await renderCroppedImage(
        objectUrl,
        croppedArea,
        rotation,
        adjustments,
        file.name,
        asVideo ? [] : layers,
        look,
      );

      if (!asVideo) {
        setResult({ file: edited, url: URL.createObjectURL(edited) });
        return;
      }

      setProgress(0);
      const { imageToVideo } = await import('./videoTrim');
      const clip = await imageToVideo(
        edited,
        {
          seconds: clipSeconds,
          motion,
          aspect: aspect ?? naturalAspect ?? 1,
          maxHeight: 1080,
          quality,
          // The grade is already in the still; only the text is left to burn in.
          layers,
          brand: kit ? { kit, logoPosition, outro } : null,
        },
        setProgress,
        music ? { file: music, volume: musicVolume, mode: 'replace', originalVolume: 0 } : null,
      );

      // The still doubles as the poster — it is the first frame of the clip.
      setResult({ file: clip, cover: edited, coverAtSec: 0, url: URL.createObjectURL(clip) });
    } catch (err: any) {
      setError(err?.message || 'Could not save that edit.');
    } finally {
      setWorking(false);
      setProgress(null);
    }
  };

  const handleSaveVideo = async () => {
    if (!file) return;
    const [start, end] = range;
    if (end - start < 0.5) {
      setError('Select at least half a second of video.');
      return;
    }

    setWorking(true);
    setError(null);
    setProgress(0);
    try {
      // Imported here so the ~25MB wasm core is only fetched when someone
      // actually trims something.
      const { trimVideo } = await import('./videoTrim');
      const edited = await trimVideo(
        file,
        start,
        end,
        setProgress,
        music
          ? { file: music, volume: musicVolume, mode: musicMode, originalVolume }
          : null,
        {
          aspect: videoAspect,
          maxHeight,
          quality,
          layers,
          look,
          adjustments,
          allowCopy: fastCut && canFastCut,
          brand: kit ? { kit, logoPosition, outro } : null,
          speed,
          holdFirstFrame: holdFirst,
          stickers,
          chroma: chromaOn
            ? {
                color: chromaColor,
                similarity: chromaSimilarity,
                blend: chromaBlend,
                backgroundFile: chromaBackground,
                backgroundColor: chromaPlate,
              }
            : null,
        },
      );

      // The chosen frame travels with the clip as its poster.
      let cover: File | undefined;
      try {
        const { captureFrame } = await import('./videoTrim');
        cover = await captureFrame(file, coverAt);
      } catch {
        // A missing poster is not worth failing the edit over.
      }

      // Where that frame sits in the *published* video, which is shorter and re-timed:
      // the held opening, then the kept section at its speed.
      const coverAtSec = Math.max(0, holdFirst + (coverAt - start) / speed);
      setResult({ file: edited, cover, coverAtSec, url: URL.createObjectURL(edited) });
    } catch (err: any) {
      // Say what actually went wrong.
      //
      // ffmpeg.wasm throws plenty that is not an Error — a bare string, an
      // ExitStatus object, a DOMException from the core fetch — so `err.message`
      // is often empty and the generic fallback was all anyone ever saw. That
      // left "Could not trim that video" standing for a CDN that did not answer,
      // a codec the build cannot read and a clip too large for memory alike.
      console.error('[video] trim failed', err);
      setError(describeTrimFailure(err));
    } finally {
      setWorking(false);
      setProgress(null);
    }
  };


  /**
   * The grade picker.
   *
   * Shown as the media itself under each filter rather than as a list of names:
   * "Fade" and "Film" mean nothing until you see what they do to this picture.
   */
  const lookStrip = useMemo(
    () => (
      <div>
        <p className="mb-2 text-sm font-semibold text-text">Filters</p>
        <div className="flex gap-2 overflow-x-auto pb-2">
          {LOOKS.map((option) => (
            <button
              key={option.key}
              type="button"
              onClick={() => setLook(option.key)}
              className={`w-18 shrink-0 rounded-lg border-2 p-1 ${
                look === option.key ? 'border-brand' : 'border-transparent'
              }`}
              style={{ width: 72 }}
            >
              <span
                className="block h-12 overflow-hidden rounded bg-black bg-cover bg-center"
                // The thumbnail and the look's own filter are both data.
                style={{
                  backgroundImage: lookThumb ? `url(${lookThumb})` : 'none',
                  filter: option.css,
                }}
              />
              <span
                className={`mt-1 block text-center text-xs ${
                  look === option.key ? 'text-brand' : 'text-text-muted'
                }`}
              >
                {option.label}
              </span>
            </button>
          ))}
        </div>
      </div>
    ),
    [look, lookThumb],
  );

  /**
   * The safe area of the shape being exported.
   *
   * Matched on ratio rather than on a key, because the buttons above are chosen
   * by ratio and the backend's names ('vertical', 'portrait') are not what the
   * buttons say.
   */
  const safeArea = useMemo(() => {
    if (!videoAspect || !formats.length) return null;
    const match = formats.find((format) => {
      const [w, h] = format.ratio.split(':').map(Number);
      return w && h && Math.abs(w / h - videoAspect) < 0.01;
    });
    return match ?? null;
  }, [videoAspect, formats]);

  /** Nothing but a trim was asked for, so the streams can simply be copied. */
  const canFastCut = useMemo(
    () =>
      isVideo &&
      !videoAspect &&
      maxHeight === undefined &&
      look === 'none' &&
      adjustments.brightness === 100 &&
      adjustments.contrast === 100 &&
      adjustments.saturation === 100 &&
      !music &&
      logoPosition === 'none' &&
      !outro &&
      speed === 1 &&
      holdFirst === 0 &&
      stickers.length === 0 &&
      !chromaOn &&
      !layers.some((layer) => layer.text.trim()),
    [
      isVideo,
      videoAspect,
      maxHeight,
      look,
      adjustments,
      music,
      layers,
      logoPosition,
      outro,
      speed,
      holdFirst,
      stickers,
      chromaOn,
    ],
  );

  /** Length of what is actually being exported — the trim, or the still's clip. */
  const clipLength = isVideo ? Math.max(0, range[1] - range[0]) : clipSeconds;

  useEffect(() => {
    if (!canFastCut) setFastCut(false);
  }, [canFastCut]);


  /**
   * The brand panel.
   *
   * Shown wherever the output is a video, and only when the client's kit has
   * something in it — an empty panel offering to apply nothing is worse than no
   * panel, and it is the kind of thing an agency's client sees over a shoulder.
   */
  const brandPanel = useMemo(() => (hasBrandKit(kit) && kit ? (
    <div className="mt-6 border-t border-border pt-4">
      <div className="mb-2 flex items-center gap-2">
        <BrandIcon fontSize="small" className="text-muted" />
        <p className="flex-1 text-sm font-semibold text-text">
          {kit.productName ? `${kit.productName} brand` : 'Brand'}
        </p>
      </div>

      {brandLogo(kit) && (
        <>
          <div className="mb-2 flex items-center gap-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={brandLogo(kit) as string}
              alt=""
              // Most video logos are white, which is invisible on a pale panel.
              className="h-7 max-w-[120px] rounded bg-black/35 object-contain p-1"
            />
            <div className="inline-flex rounded-[10px] border border-border p-0.5">
              {LOGO_POSITIONS.map((option) => (
                <button
                  key={option.key}
                  type="button"
                  onClick={() => setLogoPosition(option.key as LogoPosition)}
                  className={`rounded-md px-2.5 py-1 text-[13px] font-medium transition-colors ${
                    logoPosition === option.key
                      ? 'bg-surface-sunken text-text'
                      : 'text-muted hover:text-text'
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
          <p className="mb-4 text-xs text-text-muted">
            Held for the whole clip. The bottom corners sit higher than they look —
            that is where TikTok&apos;s buttons and caption block go.
          </p>
        </>
      )}

      {kit.videoOutroEnabled && (
        <div className="flex items-start gap-2">
          <Switch label="End card" checked={outro} disabled={working} onChange={setOutro} />
          <div>
            <p className="text-sm text-text">
              End card{kit.videoCta ? ` — “${kit.videoCta}”` : ''}
            </p>
            <p className="text-xs text-text-muted">
              Holds the last frame for {Number(kit.videoOutroSeconds) || 2}s and puts the
              call to action on it. Adds that long to the clip.
            </p>
          </div>
        </div>
      )}

      <p className="mt-4 text-xs text-text-muted">
        Set in Branding. Changing it there changes the next render, not this one —
        nothing is baked into the file until you press render.
      </p>
    </div>
  ) : null),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [kit, logoPosition, outro, working]);


  /**
   * The editor's state, as a template holds it.
   *
   * Everything that is a setting, and nothing that is this particular file —
   * no trim, no cover frame, no stickers, because those describe one clip and a
   * template is meant to outlive it.
   */
  const currentSettings = () => ({
    aspect: isVideo ? videoAspect : aspect,
    maxHeight,
    quality,
    look,
    adjustments,
    speed,
    holdFirst,
    logoPosition,
    outro,
    // Style only. The words belong to whatever was being captioned.
    textStyle: selectedLayer
      ? {
          font: selectedLayer.font,
          color: selectedLayer.color,
          background: selectedLayer.background,
          size: selectedLayer.size,
          align: selectedLayer.align,
          outline: selectedLayer.outline,
          animation: selectedLayer.animation,
        }
      : null,
  });

  /**
   * Field by field, skipping anything the saved template does not carry.
   *
   * A template saved before a control existed has no value for it, and applying
   * `undefined` would reset that control rather than leave it alone.
   */
  const applyTemplate = (settings: Record<string, any>) => {
    if (settings.aspect !== undefined) {
      if (isVideo) setVideoAspect(settings.aspect ?? undefined);
      else setAspect(settings.aspect ?? undefined);
    }
    if (settings.maxHeight !== undefined) setMaxHeight(settings.maxHeight ?? undefined);
    if (settings.quality) setQuality(settings.quality);
    if (settings.look) setLook(settings.look);
    if (settings.adjustments) setAdjustments(settings.adjustments);
    if (settings.speed) setSpeed(settings.speed);
    if (settings.holdFirst !== undefined) setHoldFirst(settings.holdFirst);
    if (settings.logoPosition) setLogoPosition(settings.logoPosition);
    if (settings.outro !== undefined) setOutro(Boolean(settings.outro));

    // Applied to every caption, which is the point of a template: one look
    // across a client's output rather than per-layer decisions.
    if (settings.textStyle) {
      setLayers((prev) => prev.map((layer) => ({ ...layer, ...settings.textStyle })));
    }

    setTemplateMenu(null);
  };

  const saveTemplate = async () => {
    const name = window.prompt('Name this template');
    if (!name?.trim()) return;

    setSavingTemplate(true);
    try {
      const response = await api.createVideoTemplate({
        name: name.trim(),
        settings: currentSettings(),
      });
      const created = response.data?.data ?? response.data;
      if (created) setTemplates((prev) => [created, ...prev]);
    } catch {
      setError('That template could not be saved.');
    } finally {
      setSavingTemplate(false);
    }
  };


  /**
   * The preview, in its own column.
   *
   * Separated from the controls because the two are read differently: the
   * controls are a long list somebody works down, and the preview is the thing
   * they are watching while they do it. Stacked, every adjustment below the
   * fold meant scrolling up to see what it did — which is the difference
   * between adjusting something and guessing at it.
   *
   * Memoised on what it actually draws. Without this the whole preview tree —
   * video element included — was rebuilt on every playhead tick, which is four
   * or five times a second while the clip plays.
   */
  const previewPane = useMemo(
    () =>
      !objectUrl ? null : isVideo ? (
        <div
          // --ph is the preview's height: a third of the screen on a phone, so the
          // controls under it stay in view, and the full 380px beside them on a wide one.
          className="relative mx-auto max-h-[var(--ph)] max-w-full leading-none [--ph:min(380px,30vh)] md:[--ph:380px]"
          // The video's own ratio, so an overlay at 50% really is the middle of
          // the frame rather than the middle of a letterboxed element.
          style={{
            aspectRatio: videoNaturalAspect ? String(videoNaturalAspect) : '16 / 9',
            width: videoNaturalAspect ? `calc(var(--ph) * ${videoNaturalAspect})` : '100%',
          }}
        >
          <video
            ref={previewVideo}
            src={objectUrl}
            controls
            onPlay={() => setCoverPreview(false)}
            onTimeUpdate={(e) => setPlayhead(e.currentTarget.currentTime - range[0])}
            onLoadedMetadata={(e) => {
              const element = e.currentTarget;
              setDuration(element.duration);
              setRange([0, element.duration]);
              if (element.videoWidth && element.videoHeight) {
                setVideoNaturalAspect(element.videoWidth / element.videoHeight);
              }
            }}
            className="block size-full rounded-xl bg-black object-contain"
            style={{ filter }}
          />

          {coverPreview && (
            <span className="pointer-events-none absolute left-2 top-2 z-10 rounded-full bg-brand px-2.5 py-1 text-[11px] font-semibold text-white shadow">
              Cover frame · {Math.floor(coverAt / 60)}:{String(Math.floor(coverAt % 60)).padStart(2, '0')}
            </span>
          )}

          {/* Everything outside the crop is dimmed, so the kept region reads
              at a glance. */}
          {videoCrop && (
            <div
              className="pointer-events-none absolute inset-0"
              style={{
                boxShadow: 'inset 0 0 0 9999px rgba(0,0,0,.55)',
                clipPath: `polygon(
                  0 0, 100% 0, 100% 100%, 0 100%, 0 0,
                  ${videoCrop.left}% ${videoCrop.top}%,
                  ${videoCrop.left}% ${videoCrop.top + videoCrop.height}%,
                  ${videoCrop.left + videoCrop.width}% ${videoCrop.top + videoCrop.height}%,
                  ${videoCrop.left + videoCrop.width}% ${videoCrop.top}%,
                  ${videoCrop.left}% ${videoCrop.top}%
                )`,
              }}
            />
          )}

          {/* Text is placed inside the crop, because that is the frame that
              gets exported. */}
          <div
            // Without this the overlay (which covers the whole frame) swallowed every click
            // meant for the video's own controls, so play could not be pressed. The sticker
            // and text layers take pointer events themselves.
            className="pointer-events-none absolute"
            style={{
              left: `${videoCrop?.left ?? 0}%`,
              top: `${videoCrop?.top ?? 0}%`,
              width: `${videoCrop?.width ?? 100}%`,
              height: `${videoCrop?.height ?? 100}%`,
              outline: videoCrop ? '1px solid rgba(255,255,255,.6)' : 'none',
            }}
          >
            {/* Drawn inside the crop, because that is the frame the platform
                will show — guides over the uncropped source would point at the
                wrong part of the picture. */}
            {showGuides && safeArea && (
              <div className="pointer-events-none absolute inset-0">
                {(
                  [
                    { edge: 'top', value: safeArea.safeArea.top },
                    { edge: 'bottom', value: safeArea.safeArea.bottom },
                    { edge: 'left', value: safeArea.safeArea.left },
                    { edge: 'right', value: safeArea.safeArea.right },
                  ] as const
                ).map(({ edge, value }) => (
                  <div
                    key={edge}
                    className="absolute border-dashed"
                    style={{
                      background: 'rgba(240,104,42,.16)',
                      borderColor: 'rgba(240,104,42,.7)',
                      ...(edge === 'top' && {
                        top: 0,
                        left: 0,
                        right: 0,
                        height: `${value * 100}%`,
                        borderBottomWidth: 1,
                      }),
                      ...(edge === 'bottom' && {
                        bottom: 0,
                        left: 0,
                        right: 0,
                        height: `${value * 100}%`,
                        borderTopWidth: 1,
                      }),
                      ...(edge === 'left' && {
                        top: 0,
                        bottom: 0,
                        left: 0,
                        width: `${value * 100}%`,
                        borderRightWidth: 1,
                      }),
                      ...(edge === 'right' && {
                        top: 0,
                        bottom: 0,
                        right: 0,
                        width: `${value * 100}%`,
                        borderLeftWidth: 1,
                      }),
                    }}
                  />
                ))}
              </div>
            )}

            <StickerCanvas
              stickers={stickers}
              selectedId={selectedStickerId}
              onSelect={setSelectedStickerId}
              onMove={(id, x, y) => updateSticker(id, { x, y })}
              onResize={(id, width) => updateSticker(id, { width })}
              currentTime={playhead}
            />

            <TextLayerCanvas
              layers={layers}
              selectedId={selectedLayerId}
              onSelect={setSelectedLayerId}
              onMove={(id, x, y) => updateLayer(id, { x, y })}
              onResize={(id, size, width) => updateLayer(id, { size, width })}
              currentTime={playhead}
              clipSeconds={clipLength}
            />
          </div>
        </div>
      ) : (
        <div className="relative h-[360px] overflow-hidden rounded-xl bg-black">
          <Cropper
            image={objectUrl}
            crop={crop}
            zoom={zoom}
            rotation={rotation}
            aspect={aspect ?? naturalAspect ?? 1}
            onMediaLoaded={({ naturalWidth, naturalHeight }) =>
              setNaturalAspect(naturalWidth / naturalHeight)
            }
            onCropChange={setCrop}
            onZoomChange={setZoom}
            onRotationChange={setRotation}
            onCropComplete={onCropComplete}
            onCropSizeChange={setCropSize}
            style={{ mediaStyle: { filter } }}
          />
          {/* Sits over the crop rectangle only: that is the region exported,
              so a layer at 50% lands in the middle of the result. */}
          <div
            className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2"
            style={{
              width: cropSize ? `${cropSize.width}px` : '100%',
              height: cropSize ? `${cropSize.height}px` : '100%',
            }}
          >
            <div className="pointer-events-auto absolute inset-0">
              <TextLayerCanvas
                layers={layers}
                selectedId={selectedLayerId}
                onSelect={setSelectedLayerId}
                onMove={(id, x, y) => updateLayer(id, { x, y })}
                onResize={(id, size, width) => updateLayer(id, { size, width })}
              />
            </div>
          </div>
        </div>
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      objectUrl,
      isVideo,
      filter,
      videoNaturalAspect,
      videoCrop,
      showGuides,
      safeArea,
      stickers,
      selectedStickerId,
      layers,
      selectedLayerId,
      playhead,
      clipLength,
      crop,
      zoom,
      rotation,
      aspect,
      naturalAspect,
      cropSize,
      range,
      coverPreview,
      coverAt,
    ],
  );

  const formatTime = (seconds: number) => {
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  /** One segmented-control button. Used by every row of choices below. */
  const seg = (active: boolean) =>
    `rounded-md px-3 py-1 text-[13px] font-medium transition-colors disabled:opacity-40 ${
      active ? 'bg-surface-sunken text-text' : 'text-muted hover:text-text'
    }`;

  /** A standalone on/off pill — bold, italic, outline, safe area. */
  const pill = (active: boolean) =>
    `rounded-lg border px-2.5 py-1 text-[13px] font-medium transition-colors ${
      active ? 'border-accent bg-accent text-accent-text' : 'border-border text-text hover:bg-surface-muted'
    }`;

  const SECTION = 'mt-6 border-t border-border pt-4';

  return (
    <Modal
      open={open}
      onClose={working ? () => undefined : onCancel}
      size="lg"
      title={
        <span className="flex flex-wrap items-center gap-2">
          <span className="flex-1">
            {result
              ? 'Preview'
              : isVideo
                ? 'Edit video'
                : asVideo
                  ? 'Photo to video'
                  : 'Edit image'}
          </span>

          {/* Templates live in the title bar rather than in a panel: they apply
              to everything below, so putting them beside any one section would
              suggest they only affect that one. */}
          {!result && objectUrl && (
            <span className="flex items-center gap-2">
              {templates.length > 0 && (
                <select
                  value=""
                  disabled={working}
                  onChange={(event) => {
                    const chosen = templates.find((one) => one.id === event.target.value);
                    if (chosen) applyTemplate(chosen.settings || {});
                  }}
                  className="rounded-lg border border-border bg-surface px-2 py-1 text-[13px] text-text"
                  aria-label="Apply a template"
                >
                  <option value="">Template…</option>
                  {templates.map((template) => (
                    <option key={template.id} value={template.id}>
                      {template.name}
                    </option>
                  ))}
                </select>
              )}
              <Button size="sm" onClick={saveTemplate} disabled={working || savingTemplate}>
                {savingTemplate ? 'Saving…' : 'Save as template'}
              </Button>
            </span>
          )}
        </span>
      }
      footer={
        result ? (
          <>
            <Button onClick={onCancel}>Cancel</Button>
            {/* Drops the render, keeps every setting: the usual reason to come
                back is one slider, not a fresh start. */}
            <Button icon={<BackIcon fontSize="small" />} onClick={() => setResult(null)}>
              Back to editing
            </Button>
            <Button variant="primary" onClick={() => onSave(result.file, result.cover, result.coverAtSec)}>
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
              onClick={isVideo ? handleSaveVideo : handleSaveImage}
              loading={working}
              disabled={!objectUrl || (!isVideo && !croppedArea)}
              icon={<PreviewIcon fontSize="small" />}
            >
              {working ? 'Working…' : 'Render preview'}
            </Button>
          </>
        )
      }
    >
      {/* The dialog scrolls in one place — the controls column — rather than as
          a whole, so the preview stays put while the controls move. */}
      <div className="flex flex-col gap-6 md:flex-row">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {objectUrl && !result && (
            <TabBar>
              {(isVideo ? VIDEO_TABS : IMAGE_TABS).map((option) => (
                <button
                  key={option.key}
                  type="button"
                  onClick={() => setTab(option.key as TabKey)}
                  className={`-mb-px whitespace-nowrap border-b-2 px-1 py-2 text-sm font-medium transition-colors ${
                    tab === option.key
                      ? 'border-brand text-brand'
                      : 'border-transparent text-text-muted hover:text-text'
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </TabBar>
          )}

          <div className="min-w-0 flex-1 overflow-y-auto md:max-h-[70vh] md:pr-2">
            {error && (
              <Alert tone="danger" className="mb-4">
                {error}
              </Alert>
            )}

            {result ? (
              <div>
                <div className="flex max-h-[420px] justify-center overflow-hidden rounded-xl bg-black">
                  {result.file.type.startsWith('video/') ? (
                    // No filter here, deliberately. This is the encoded file, and
                    // anything applied on top would be a second grade over one
                    // that is already baked in.
                    <video
                      src={result.url}
                      controls
                      autoPlay
                      loop
                      className="block max-h-[420px] max-w-full"
                    />
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={result.url}
                      alt="The edited image"
                      className="block max-h-[420px] max-w-full"
                    />
                  )}
                </div>

                <div className="mt-4 flex flex-wrap gap-2">
                  <Badge>{result.file.type.startsWith('video/') ? 'MP4' : 'JPEG'}</Badge>
                  <Badge>{(result.file.size / 1024 / 1024).toFixed(1)} MB</Badge>
                  {result.cover && <Badge>Thumbnail included</Badge>}
                </div>

                <p className="mt-3 text-xs text-text-muted">
                  This is the finished file, exactly as it will publish. Go back if anything is
                  off — the render is thrown away, not the settings.
                </p>

                {/* Captions belong here rather than on the edit step: they are timed
                    against the finished clip, and the trim and speed above have
                    already moved every moment in it. */}
                {result.file.type.startsWith('video/') && (
                  <CaptionsPanel
                    file={result.file}
                    onCaptioned={(captioned) => {
                      // The old object URL is revoked by the effect that watches
                      // `result`, so it is not revoked here as well.
                      setResult({
                        file: captioned,
                        cover: result.cover,
                        url: URL.createObjectURL(captioned),
                      });
                    }}
                  />
                )}
              </div>
            ) : !objectUrl ? (
              <div className="flex justify-center py-12">
                <Loading />
              </div>
            ) : isVideo ? (
              <div>
                {tab === 'cut' && (
                  <>
                    <p className="mb-2 mt-6 text-sm font-semibold text-text">
                      Trim — {formatTime(range[0])} to {formatTime(range[1])} (
                      {formatTime(Math.max(0, range[1] - range[0]))} long)
                    </p>

                    {strip.length > 0 && (
                      <div className="relative mb-2">
                        <div className="flex h-12 overflow-hidden rounded">
                          {strip.map((frame, index) => (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              key={index}
                              src={frame}
                              alt=""
                              className="block h-full min-w-0 flex-1 object-cover"
                            />
                          ))}
                        </div>

                        {/* The discarded ends, dimmed. Two numbers under a bare
                            slider do not tell you what you are cutting off. */}
                        {duration > 0 && (
                          <>
                            <div
                              className="pointer-events-none absolute inset-y-0 left-0 bg-black/65"
                              style={{ width: `${(range[0] / duration) * 100}%` }}
                            />
                            <div
                              className="pointer-events-none absolute inset-y-0 right-0 bg-black/65"
                              style={{ width: `${((duration - range[1]) / duration) * 100}%` }}
                            />
                            {/* Where the video has actually reached. */}
                            <div
                              className="pointer-events-none absolute inset-y-0 w-0.5 bg-white"
                              style={{
                                left: `${Math.min(
                                  100,
                                  Math.max(0, ((playhead + range[0]) / duration) * 100),
                                )}%`,
                                boxShadow: '0 0 4px rgba(0,0,0,.8)',
                              }}
                            />
                          </>
                        )}
                      </div>
                    )}

                    <Span
                      from={range[0]}
                      to={range[1]}
                      min={0}
                      max={duration || 0}
                      disabled={!duration || working}
                      onChange={(from, to) => {
                        setRange([from, to]);
                        // A cover outside the kept section would capture a
                        // discarded frame.
                        setCoverAt((at) => Math.min(Math.max(at, from), to));
                      }}
                    />

                    <p className="mb-2 mt-6 text-sm font-semibold text-text">Speed</p>
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="inline-flex rounded-[10px] border border-border p-0.5">
                        {SPEEDS.map((option) => (
                          <button
                            key={option.value}
                            type="button"
                            title={option.hint}
                            onClick={() => setSpeed(option.value)}
                            className={seg(speed === option.value)}
                          >
                            {option.label}
                          </button>
                        ))}
                      </div>
                      <span className="text-xs text-text-muted">
                        {speed === 1
                          ? `${formatTime(clipLength)} long.`
                          : `${formatTime(clipLength / speed + holdFirst)} long at ${speed}×. Sound is pitch-corrected, not chipmunked.`}
                      </span>
                    </div>

                    <div className="mt-4 flex items-start gap-2">
                      <Switch
                        label="Hold the first frame"
                        checked={holdFirst > 0}
                        disabled={working}
                        onChange={(checked) => setHoldFirst(checked ? 1 : 0)}
                      />
                      <div>
                        <p className="text-sm text-text">Hold the first frame</p>
                        <p className="text-xs text-text-muted">
                          Freezes the opening for a second before the motion starts, so a
                          scroll-stopping first frame has a moment to be read.
                        </p>
                      </div>
                    </div>

                    <p className="mb-2 mt-6 text-sm font-semibold text-text">
                      Cover frame — {formatTime(coverAt)}
                    </p>
                    <Range
                      label=""
                      value={coverAt}
                      min={range[0]}
                      max={range[1] || 0}
                      step={0.1}
                      disabled={!duration || working}
                      onChange={(value) => {
                        setCoverAt(value);
                        setCoverPreview(true);
                      }}
                    />
                    <div className="mt-1 flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        icon={<AutoIcon fontSize="small" />}
                        loading={pickingCover}
                        disabled={!objectUrl || !duration || working}
                        onClick={async () => {
                          if (!objectUrl) return;
                          setPickingCover(true);
                          try {
                            setCoverAt(await pickCoverFrame(objectUrl, range[0], range[1]));
                            setCoverPreview(true);
                          } catch {
                            // Leaves whatever was chosen by hand.
                          } finally {
                            setPickingCover(false);
                          }
                        }}
                      >
                        Pick the best frame
                      </Button>
                      <span className="text-xs text-text-muted">
                        The still used as the post&apos;s thumbnail. A black or blurred cover
                        costs more reach than any filter wins back, so this finds the frame
                        with the most in it. Used as the cover on Instagram Reels and
                        YouTube, and on TikTok when it posts directly (a TikTok draft lets
                        you choose in the app).
                      </span>
                    </div>
                  </>
                )}

                {tab === 'frame' && (
                  <>
                    <p className="mb-2 text-sm font-semibold text-text">Aspect ratio</p>
                    <div className="mb-4 inline-flex rounded-[10px] border border-border p-0.5">
                      {ASPECTS.map((option) => (
                        <button
                          key={option.label}
                          type="button"
                          title={option.hint}
                          onClick={() => setVideoAspect(option.value ?? undefined)}
                          className={seg((videoAspect ?? undefined) === (option.value ?? undefined))}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                    <p className="text-xs text-text-muted">
                      Crops from the centre. Vertical (9:16) is what Reels, TikTok and Shorts
                      expect.
                    </p>

                    {safeArea && (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          aria-pressed={showGuides}
                          onClick={() => setShowGuides((on) => !on)}
                          className={`${pill(showGuides)} inline-flex items-center gap-1`}
                        >
                          <GuidesIcon fontSize="small" />
                          Safe area
                        </button>
                        <span className="text-xs text-text-muted">
                          The shaded bands are where {safeArea.usedFor.join(', ')} put their own
                          buttons and captions. Keep anything that has to be read out of them.
                        </span>
                      </div>
                    )}
                  </>
                )}

                {tab === 'look' && (
                  <>
                    <div className="mt-6">{lookStrip}</div>

                    <div className="mt-4 flex flex-col gap-6 sm:flex-row">
                      {(['brightness', 'contrast', 'saturation'] as const).map((key) => (
                        <div key={key} className="flex-1">
                          <Range
                            label={<span className="capitalize">{key}</span>}
                            value={adjustments[key]}
                            min={50}
                            max={150}
                            disabled={working}
                            onChange={(value) =>
                              setAdjustments((prev) => ({ ...prev, [key]: value }))
                            }
                          />
                        </div>
                      ))}
                    </div>
                  </>
                )}

                {tab === 'audio' && (
                  <>
                    <p className="mb-2 mt-6 text-sm font-semibold text-text">Music</p>

                    {!music ? (
                      <label className="inline-flex cursor-pointer items-center gap-2 rounded-[8px] border border-border bg-surface px-3 py-1.5 text-[13px] font-medium text-text transition-colors hover:bg-surface-muted">
                        <MusicIcon fontSize="small" />
                        Add a track
                        <input
                          type="file"
                          hidden
                          accept="audio/*"
                          onChange={(e) => {
                            const chosen = e.target.files?.[0];
                            if (chosen) setMusic(chosen);
                            e.target.value = '';
                          }}
                        />
                      </label>
                    ) : (
                      <div>
                        <div className="mb-4 flex items-center gap-2">
                          <MusicIcon fontSize="small" className="text-muted" />
                          <p className="flex-1 truncate text-sm text-text" title={music.name}>
                            {music.name}
                          </p>
                          <Button size="sm" variant="ghost" onClick={() => setMusic(null)}>
                            Remove
                          </Button>
                        </div>

                        <div className="mb-4 flex flex-wrap items-center gap-2">
                          <div className="inline-flex rounded-[10px] border border-border p-0.5">
                            {(
                              [
                                ['mix', 'Mix with original'],
                                ['replace', 'Replace original'],
                              ] as const
                            ).map(([value, label]) => (
                              <button
                                key={value}
                                type="button"
                                onClick={() => setMusicMode(value)}
                                className={seg(musicMode === value)}
                              >
                                {label}
                              </button>
                            ))}
                          </div>
                          <Button
                            size="sm"
                            icon={
                              originalVolume === 0 ? (
                                <VolumeOffIcon fontSize="small" />
                              ) : (
                                <VolumeUpIcon fontSize="small" />
                              )
                            }
                            onClick={() => setOriginalVolume((v) => (v === 0 ? 1 : 0))}
                          >
                            {originalVolume === 0 ? 'Original muted' : 'Mute original'}
                          </Button>
                        </div>

                        <div className="flex flex-col gap-6 sm:flex-row">
                          <div className="flex-1">
                            <Range
                              label={`Music volume — ${Math.round(musicVolume * 100)}%`}
                              value={musicVolume}
                              min={0}
                              max={1.5}
                              step={0.05}
                              onChange={setMusicVolume}
                            />
                          </div>
                          {musicMode === 'mix' && (
                            <div className="flex-1">
                              <Range
                                label={`Original audio — ${Math.round(originalVolume * 100)}%`}
                                value={originalVolume}
                                min={0}
                                max={1.5}
                                step={0.05}
                                onChange={setOriginalVolume}
                              />
                            </div>
                          )}
                        </div>

                        <p className="text-xs text-text-muted">
                          The track is cut to the length of the trimmed clip.
                        </p>
                      </div>
                    )}
                  </>
                )}

                {tab === 'finish' && (
                  <>
                    <p className="mb-2 mt-6 text-sm font-semibold text-text">Export</p>
                    <div className="mb-2 flex flex-wrap gap-2">
                      <div className="inline-flex rounded-[10px] border border-border p-0.5">
                        {(
                          [
                            [undefined, 'Original'],
                            [1080, '1080p'],
                            [720, '720p'],
                          ] as [number | undefined, string][]
                        ).map(([value, label]) => (
                          <button
                            key={label}
                            type="button"
                            onClick={() => setMaxHeight(value)}
                            className={seg(maxHeight === value)}
                          >
                            {label}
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
                            className={seg(quality === value)}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <p className="text-xs text-text-muted">
                      Smaller uploads publish faster and are rejected less often. Processing runs
                      in your browser, so a long clip at high quality takes a while.
                    </p>

                    {canFastCut && (
                      <div className="mt-3 flex items-start gap-2">
                        <Switch
                          label="Fast cut — no re-encode"
                          checked={fastCut}
                          disabled={working}
                          onChange={setFastCut}
                        />
                        <div>
                          <p className="text-sm text-text">Fast cut — no re-encode</p>
                          <p className="text-xs text-text-muted">
                            Seconds instead of minutes, and the picture is untouched. The cut
                            moves to the nearest keyframe, so the clip can start up to a second
                            or two earlier than the handle. Available while the only change is
                            the trim.
                          </p>
                        </div>
                      </div>
                    )}

                    {brandPanel}
                  </>
                )}
              </div>
            ) : (
              <div>
                {tab === 'frame' && (
                  <div className="mt-4 flex flex-wrap gap-2">
                    <div className="inline-flex rounded-[10px] border border-border p-0.5">
                      {ASPECTS.filter((option) =>
                        fits(option.value === undefined ? naturalAspect : option.value),
                      ).map((option) => (
                        <button
                          key={option.label}
                          type="button"
                          title={option.hint}
                          onClick={() => setAspect(option.value ?? undefined)}
                          className={seg((aspect ?? undefined) === (option.value ?? undefined))}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>

                    <Button
                      size="sm"
                      icon={<RotateIcon fontSize="small" />}
                      onClick={() => setRotation((r) => (r + 90) % 360)}
                    >
                      Rotate
                    </Button>
                    <Button
                      size="sm"
                      icon={<ResetIcon fontSize="small" />}
                      onClick={() => {
                        setRotation(0);
                        setZoom(1);
                        setCrop({ x: 0, y: 0 });
                        setAdjustments(DEFAULT_ADJUSTMENTS);
                      }}
                    >
                      Reset
                    </Button>
                  </div>
                )}

                {tab === 'look' && (
                  <>
                    <div className="mt-4">{lookStrip}</div>

                    <div className="mt-4 flex flex-col gap-6 sm:flex-row">
                      <div className="flex-1">
                        <Range
                          label="Zoom"
                          value={zoom}
                          min={1}
                          max={3}
                          step={0.01}
                          onChange={setZoom}
                        />
                      </div>
                      {(['brightness', 'contrast', 'saturation'] as const).map((key) => (
                        <div key={key} className="flex-1">
                          <Range
                            label={<span className="capitalize">{key}</span>}
                            value={adjustments[key]}
                            min={50}
                            max={150}
                            onChange={(value) =>
                              setAdjustments((prev) => ({ ...prev, [key]: value }))
                            }
                          />
                        </div>
                      ))}
                    </div>
                  </>
                )}

                {tab === 'cut' && (
                  <div className={SECTION}>
                    <div className="mb-2 flex items-center gap-2">
                      <p className="flex-1 text-sm font-semibold text-text">
                        Turn it into a video
                      </p>
                      <Switch
                        label="Turn it into a video"
                        checked={asVideo}
                        disabled={working}
                        onChange={setAsVideo}
                      />
                    </div>
                    <p className="text-xs text-text-muted">
                      A photo posted as a short clip goes out as a Reel, a TikTok or a Short,
                      which a photo cannot. A still frame reads as a broken video, so it is
                      given a slow camera move.
                    </p>

                    {asVideo && (
                      <div className="mt-4">
                        <p className="text-xs text-text-muted">Movement</p>
                        <div className="mb-4 mt-1 inline-flex flex-wrap rounded-[10px] border border-border p-0.5">
                          {MOTIONS.map((option) => (
                            <button
                              key={option.key}
                              type="button"
                              title={option.hint}
                              onClick={() => setMotion(option.key as MotionKey)}
                              className={seg(motion === option.key)}
                            >
                              {option.label}
                            </button>
                          ))}
                        </div>

                        <Range
                          label={`Length — ${clipSeconds}s`}
                          value={clipSeconds}
                          min={3}
                          max={30}
                          disabled={working}
                          onChange={setClipSeconds}
                        />

                        {!music ? (
                          <div className="mt-2 flex items-center gap-2">
                            <label className="inline-flex cursor-pointer items-center gap-2 rounded-[8px] border border-border bg-surface px-3 py-1.5 text-[13px] font-medium text-text transition-colors hover:bg-surface-muted">
                              <MusicIcon fontSize="small" />
                              Add a track
                              <input
                                type="file"
                                hidden
                                accept="audio/*"
                                onChange={(e) => {
                                  const chosen = e.target.files?.[0];
                                  if (chosen) setMusic(chosen);
                                  e.target.value = '';
                                }}
                              />
                            </label>
                            <Button size="sm" onClick={() => setFindingTrack(true)}>
                              Find one online
                            </Button>
                          </div>
                        ) : (
                          <div className="mt-2 flex items-center gap-2">
                            <MusicIcon fontSize="small" className="text-muted" />
                            <p className="flex-1 truncate text-sm text-text" title={music.name}>
                              {music.name}
                            </p>
                            <Button size="sm" variant="ghost" onClick={() => setMusic(null)}>
                              Remove
                            </Button>
                          </div>
                        )}

                        {brandPanel}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {progress !== null && (
              <div className="mt-4">
                <p className="text-xs text-text-muted">
                  Processing — this runs in your browser and can take a while on long clips.
                </p>
                <ProgressBar value={Math.round(progress * 100)} />
              </div>
            )}

            {/* Green screen. Video only, and deliberately named for the thing it
                does rather than for "background removal" — it keys one colour, and
                on footage that was not shot against a screen it will ruin the
                subject along with the background. */}
            {objectUrl && !result && isVideo && tab === 'look' && (
              <div className={SECTION}>
                <div className="mb-2 flex items-center gap-2">
                  <p className="flex-1 text-sm font-semibold text-text">Green screen</p>
                  <Switch
                    label="Green screen"
                    checked={chromaOn}
                    disabled={working}
                    onChange={setChromaOn}
                  />
                </div>

                {!chromaOn ? (
                  <p className="text-xs text-text-muted">
                    Removes one colour and puts something else behind it. It needs footage
                    actually shot against a screen — it keys a colour, it does not find the
                    person in the shot.
                  </p>
                ) : (
                  <div>
                    <div className="mb-4 flex flex-wrap items-center gap-2">
                      <span className="text-xs text-text-muted">Colour to remove</span>
                      <input
                        type="color"
                        aria-label="Colour to remove"
                        value={chromaColor}
                        onChange={(e) => setChromaColor(e.target.value)}
                        className="size-8 cursor-pointer border-0 bg-transparent p-0"
                      />
                      <span className="text-xs text-text-muted">
                        Pick it off the screen in your clip, not from memory — studio green is
                        rarely the green the camera recorded.
                      </span>
                    </div>

                    <div className="mb-4 flex flex-col gap-6 sm:flex-row">
                      <div className="flex-1">
                        <Range
                          label="How much counts as background"
                          value={chromaSimilarity}
                          min={0.02}
                          max={0.5}
                          step={0.01}
                          disabled={working}
                          onChange={setChromaSimilarity}
                        />
                        <p className="text-xs text-text-muted">
                          Too low leaves a green fringe; too high eats the subject.
                        </p>
                      </div>
                      <div className="flex-1">
                        <Range
                          label="Edge softness"
                          value={chromaBlend}
                          min={0}
                          max={0.5}
                          step={0.01}
                          disabled={working}
                          onChange={setChromaBlend}
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {!chromaBackground ? (
                        <>
                          <label className="inline-flex cursor-pointer items-center rounded-[8px] border border-border bg-surface px-3 py-1.5 text-[13px] font-medium text-text transition-colors hover:bg-surface-muted">
                            Background image
                            <input
                              type="file"
                              hidden
                              accept="image/*"
                              onChange={(e) => {
                                const chosen = e.target.files?.[0];
                                if (chosen) setChromaBackground(chosen);
                                e.target.value = '';
                              }}
                            />
                          </label>
                          <span className="text-xs text-text-muted">or a flat colour</span>
                          <input
                            type="color"
                            aria-label="Background colour"
                            value={chromaPlate}
                            onChange={(e) => setChromaPlate(e.target.value)}
                            className="size-8 cursor-pointer border-0 bg-transparent p-0"
                          />
                        </>
                      ) : (
                        <>
                          <p className="max-w-[240px] truncate text-sm text-text">
                            {chromaBackground.name}
                          </p>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setChromaBackground(null)}
                          >
                            Remove
                          </Button>
                        </>
                      )}
                    </div>

                    <p className="mt-3 text-xs text-text-muted">
                      The preview above does not show the key — it is done at render. Check it
                      on the preview step before using it.
                    </p>
                  </div>
                )}
              </div>
            )}

            {/* Stickers — a picture over the frame. Video only: on a still they
                would be a second image to composite, which is what an image editor
                is for. */}
            {objectUrl && !result && isVideo && tab === 'text' && (
              <div className={SECTION}>
                <div className="mb-3 flex items-center gap-2">
                  <p className="flex-1 text-sm font-semibold text-text">Stickers</p>
                  <label className="inline-flex cursor-pointer items-center gap-2 rounded-[8px] border border-border bg-surface px-3 py-1.5 text-[13px] font-medium text-text transition-colors hover:bg-surface-muted">
                    <StickerIcon fontSize="small" />
                    Add a picture
                    <input
                      type="file"
                      hidden
                      accept="image/*"
                      onChange={(e) => {
                        const chosen = e.target.files?.[0];
                        if (chosen) {
                          const sticker = newStickerLayer(chosen, stickers.length);
                          setStickers((prev) => [...prev, sticker]);
                          setSelectedStickerId(sticker.id);
                        }
                        e.target.value = '';
                      }}
                    />
                  </label>
                </div>

                {stickers.length === 0 ? (
                  <p className="text-xs text-text-muted">
                    A logo, a price tag, a screenshot, an arrow. Drag it on the preview to place
                    it, and drag the handle to size it. A transparent PNG works best.
                  </p>
                ) : (
                  <>
                    <div className="mb-4 flex flex-wrap gap-2">
                      {stickers.map((sticker, index) => (
                        <span key={sticker.id} className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setSelectedStickerId(sticker.id)}
                            className={pill(sticker.id === selectedStickerId)}
                          >
                            {sticker.file.name.slice(0, 18) || `Sticker ${index + 1}`}
                          </button>
                          <IconButton
                            label="Remove sticker"
                            className="h-5 w-5"
                            onClick={() => {
                              URL.revokeObjectURL(sticker.url);
                              setStickers((prev) =>
                                prev.filter((item) => item.id !== sticker.id),
                              );
                              if (selectedStickerId === sticker.id) setSelectedStickerId(null);
                            }}
                          >
                            <span aria-hidden>×</span>
                          </IconButton>
                        </span>
                      ))}
                    </div>

                    {selectedSticker && (
                      <div>
                        <div className="mb-4 flex flex-wrap gap-x-6 gap-y-3">
                          <div className="min-w-[140px] flex-1">
                            <Range
                              label="Size"
                              value={selectedSticker.width}
                              min={0.05}
                              max={1}
                              step={0.01}
                              disabled={working}
                              onChange={(value) =>
                                updateSticker(selectedSticker.id, { width: value })
                              }
                            />
                          </div>
                          <div className="min-w-[140px] flex-1">
                            <Range
                              label="Strength"
                              value={selectedSticker.opacity}
                              min={0.1}
                              max={1}
                              step={0.05}
                              disabled={working}
                              onChange={(value) =>
                                updateSticker(selectedSticker.id, { opacity: value })
                              }
                            />
                          </div>
                        </div>

                        {clipLength > 0 && (
                          <>
                            <div className="mb-1 flex items-center gap-2">
                              <span className="flex-1 text-xs text-text-muted">
                                {selectedSticker.start === undefined &&
                                selectedSticker.end === undefined
                                  ? 'On screen the whole time'
                                  : `On screen ${formatTime(
                                      selectedSticker.start ?? 0,
                                    )} – ${formatTime(selectedSticker.end ?? clipLength)}`}
                              </span>
                              {(selectedSticker.start !== undefined ||
                                selectedSticker.end !== undefined) && (
                                <Button
                                  size="sm"
                                  onClick={() =>
                                    updateSticker(selectedSticker.id, {
                                      start: undefined,
                                      end: undefined,
                                    })
                                  }
                                >
                                  Whole clip
                                </Button>
                              )}
                            </div>
                            <Span
                              from={selectedSticker.start ?? 0}
                              to={selectedSticker.end ?? clipLength}
                              min={0}
                              max={clipLength}
                              disabled={working}
                              onChange={(from, to) =>
                                updateSticker(selectedSticker.id, { start: from, end: to })
                              }
                            />
                          </>
                        )}

                        {/* Motion: two states, interpolated. Enough for the things
                            social video actually does — something drifts across, or
                            settles, or slides off — without a keyframe graph. */}
                        <div className="mt-4 flex items-start gap-2">
                          <Switch
                            label="Make it move"
                            checked={Boolean(selectedSticker.to)}
                            disabled={working}
                            onChange={(checked) =>
                              updateSticker(selectedSticker.id, {
                                to: checked
                                  ? // Starts where the sticker already is, so turning
                                    // it on changes nothing until something is moved.
                                    { x: selectedSticker.x, y: selectedSticker.y }
                                  : undefined,
                              })
                            }
                          />
                          <div>
                            <p className="text-sm text-text">Make it move</p>
                            <p className="text-xs text-text-muted">
                              Travels from where it sits now to where you set below, across the
                              time it is on screen.
                            </p>
                          </div>
                        </div>

                        {selectedSticker.to && (
                          <div className="mt-2 flex flex-col gap-6 sm:flex-row">
                            <div className="flex-1">
                              <Range
                                label="Ends left–right"
                                value={selectedSticker.to.x ?? selectedSticker.x}
                                min={0}
                                max={1}
                                step={0.01}
                                disabled={working}
                                onChange={(value) =>
                                  updateSticker(selectedSticker.id, {
                                    to: { ...selectedSticker.to, x: value },
                                  })
                                }
                              />
                            </div>
                            <div className="flex-1">
                              <Range
                                label="Ends up–down"
                                value={selectedSticker.to.y ?? selectedSticker.y}
                                min={0}
                                max={1}
                                step={0.01}
                                disabled={working}
                                onChange={(value) =>
                                  updateSticker(selectedSticker.id, {
                                    to: { ...selectedSticker.to, y: value },
                                  })
                                }
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {/* Text layers — same controls for image and video. */}
            {objectUrl && !result && tab === 'text' && (
              <div className={SECTION}>
                <div className="mb-3 flex items-center gap-2">
                  <p className="flex-1 text-sm font-semibold text-text">Text</p>
                  <Button
                    size="sm"
                    icon={<TextIcon fontSize="small" />}
                    onClick={() => {
                      const base = newTextLayer(layers.length);
                      // Applied here rather than in newTextLayer: the defaults belong
                      // to the client, and the model should not have to know one
                      // exists.
                      const layer = {
                        ...base,
                        font: kit?.videoFont || base.font,
                        color: kit?.videoTextColor || base.color,
                        background: kit?.videoCaptionBackground || base.background,
                      };
                      setLayers((prev) => [...prev, layer]);
                      setSelectedLayerId(layer.id);
                    }}
                  >
                    Add text
                  </Button>
                </div>

                {layers.length === 0 ? (
                  <p className="text-xs text-text-muted">
                    Add a caption, a price, a call to action. Drag it on the preview to place
                    it.
                  </p>
                ) : (
                  <>
                    <div className="mb-4 flex flex-wrap gap-2">
                      {layers.map((layer, index) => (
                        <span key={layer.id} className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setSelectedLayerId(layer.id)}
                            className={pill(layer.id === selectedLayerId)}
                          >
                            {layer.text.split('\n')[0].slice(0, 18) || `Text ${index + 1}`}
                          </button>
                          <IconButton
                            label="Remove text"
                            className="h-5 w-5"
                            onClick={() => {
                              setLayers((prev) => prev.filter((item) => item.id !== layer.id));
                              if (selectedLayerId === layer.id) setSelectedLayerId(null);
                            }}
                          >
                            <span aria-hidden>×</span>
                          </IconButton>
                        </span>
                      ))}
                    </div>

                    {selectedLayer && (
                      <div>
                        <Textarea
                          label="Text"
                          rows={2}
                          fieldClassName="mb-4"
                          value={selectedLayer.text}
                          onChange={(e) =>
                            updateLayer(selectedLayer.id, { text: e.target.value })
                          }
                        />

                        <div className="mb-4 flex flex-wrap gap-2">
                          {FONTS.map((option) => (
                            <button
                              key={option.key}
                              type="button"
                              onClick={() => updateLayer(selectedLayer.id, { font: option.key })}
                              className={pill(selectedLayer.font === option.key)}
                              // The face is the point of the button.
                              style={{ fontFamily: option.css }}
                            >
                              {option.label}
                            </button>
                          ))}
                        </div>

                        <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-3">
                          <div className="min-w-[140px] flex-1">
                            <Range
                              label="Width"
                              value={selectedLayer.width}
                              min={0.1}
                              max={1}
                              step={0.01}
                              onChange={(value) =>
                                updateLayer(selectedLayer.id, { width: value })
                              }
                            />
                          </div>
                          <div className="min-w-[140px] flex-1">
                            <Range
                              label="Size"
                              value={selectedLayer.size}
                              min={0.03}
                              max={0.25}
                              step={0.005}
                              onChange={(value) => updateLayer(selectedLayer.id, { size: value })}
                            />
                          </div>
                          <div className="inline-flex rounded-[10px] border border-border p-0.5">
                            {(
                              [
                                ['left', 'Left'],
                                ['center', 'Centre'],
                                ['right', 'Right'],
                              ] as const
                            ).map(([value, label]) => (
                              <button
                                key={value}
                                type="button"
                                onClick={() => updateLayer(selectedLayer.id, { align: value })}
                                className={seg(selectedLayer.align === value)}
                              >
                                {label}
                              </button>
                            ))}
                          </div>
                          <div className="flex flex-wrap gap-1">
                            <button
                              type="button"
                              onClick={() =>
                                updateLayer(selectedLayer.id, { bold: !selectedLayer.bold })
                              }
                              className={`${pill(Boolean(selectedLayer.bold))} font-bold`}
                            >
                              B
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                updateLayer(selectedLayer.id, { italic: !selectedLayer.italic })
                              }
                              className={`${pill(Boolean(selectedLayer.italic))} italic`}
                            >
                              I
                            </button>
                            <button
                              type="button"
                              title="Dark outline, so light text stays readable on a busy photo"
                              onClick={() =>
                                updateLayer(selectedLayer.id, { outline: !selectedLayer.outline })
                              }
                              className={pill(Boolean(selectedLayer.outline))}
                            >
                              Outline
                            </button>
                            <button
                              type="button"
                              title="A soft drop shadow — reads on footage too light for an outline to help"
                              onClick={() =>
                                updateLayer(selectedLayer.id, { shadow: !selectedLayer.shadow })
                              }
                              className={pill(Boolean(selectedLayer.shadow))}
                            >
                              Shadow
                            </button>
                          </div>
                        </div>

                        <div className="flex flex-wrap gap-6">
                          <div>
                            <p className="text-xs text-text-muted">Colour</p>
                            <div className="mt-1 flex gap-1">
                              {TEXT_COLORS.map((color) => (
                                <button
                                  key={color}
                                  type="button"
                                  aria-label={`Text colour ${color}`}
                                  onClick={() => updateLayer(selectedLayer.id, { color })}
                                  className="size-[22px] rounded-full border-2"
                                  // The swatch is the colour it sets.
                                  style={{
                                    background: color,
                                    borderColor:
                                      selectedLayer.color === color
                                        ? 'var(--brand)'
                                        : 'var(--border)',
                                  }}
                                />
                              ))}
                            </div>
                          </div>

                          <div>
                            <p className="text-xs text-text-muted">Background</p>
                            <div className="mt-1 flex gap-1">
                              {BACKGROUNDS.map((background) => (
                                <button
                                  key={background}
                                  type="button"
                                  aria-label={`Text background ${background}`}
                                  onClick={() => updateLayer(selectedLayer.id, { background })}
                                  className="size-[22px] rounded-full border-2"
                                  style={{
                                    background:
                                      background === 'none' ? 'transparent' : background,
                                    backgroundImage:
                                      background === 'none'
                                        ? 'linear-gradient(45deg, transparent 45%, #f44 45%, #f44 55%, transparent 55%)'
                                        : 'none',
                                    borderColor:
                                      selectedLayer.background === background
                                        ? 'var(--brand)'
                                        : 'var(--border)',
                                  }}
                                />
                              ))}
                            </div>
                          </div>
                        </div>

                        {/* Timing and animation. Shown for anything that ends up as
                            a video — including a still being turned into one, where
                            a caption that arrives a second in is the whole point. */}
                        {(isVideo || asVideo) && clipLength > 0 && (
                          <div className={SECTION}>
                            <p className="text-xs text-text-muted">Movement</p>
                            <div className="mb-4 mt-1 flex flex-wrap gap-2">
                              {ANIMATIONS.map((option) => (
                                <button
                                  key={option.key}
                                  type="button"
                                  title={option.hint}
                                  onClick={() =>
                                    updateLayer(selectedLayer.id, { animation: option.key })
                                  }
                                  className={pill(selectedLayer.animation === option.key)}
                                >
                                  {option.label}
                                </button>
                              ))}
                            </div>

                            <div className="mb-1 flex items-center gap-2">
                              <span className="flex-1 text-xs text-text-muted">
                                {selectedLayer.start === undefined &&
                                selectedLayer.end === undefined
                                  ? 'On screen the whole time'
                                  : `On screen ${formatTime(
                                      selectedLayer.start ?? 0,
                                    )} – ${formatTime(selectedLayer.end ?? clipLength)}`}
                              </span>
                              {(selectedLayer.start !== undefined ||
                                selectedLayer.end !== undefined) && (
                                <Button
                                  size="sm"
                                  onClick={() =>
                                    updateLayer(selectedLayer.id, {
                                      start: undefined,
                                      end: undefined,
                                    })
                                  }
                                >
                                  Whole clip
                                </Button>
                              )}
                            </div>
                            <Span
                              from={selectedLayer.start ?? 0}
                              to={selectedLayer.end ?? clipLength}
                              min={0}
                              max={clipLength}
                              disabled={working}
                              onChange={(from, to) =>
                                updateLayer(selectedLayer.id, { start: from, end: to })
                              }
                            />
                            <p className="text-xs text-text-muted">
                              Drag the ends to choose when this text shows. Play the preview
                              above to watch it come and go.
                            </p>
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
        </div>

        {/* The preview column. Ordered first on a narrow screen: on a phone the
            picture belongs above the controls, not below all of them. Pinned to the
            top there too, so the sliders scroll underneath it instead of being pushed
            below the video. */}
        {previewPane && !result && (
          <div className="sticky top-0 z-10 order-first w-full shrink-0 self-start bg-surface pb-2 md:order-none md:w-[380px] md:pb-0">
            {previewPane}

            <p className="mt-3 text-xs text-text-muted">
              Live, but an approximation — the crop is drawn rather than applied, and a green
              screen only happens at render. Render the preview to see the finished file.
            </p>

            {progress !== null && (
              <div className="mt-4">
                <ProgressBar value={Math.round(progress * 100)} />
              </div>
            )}
          </div>
        )}
      </div>

      <TrackSearchDialog
        open={findingTrack}
        onClose={() => setFindingTrack(false)}
        onChoose={(file) => {
          setMusic(file);
          setFindingTrack(false);
        }}
      />
    </Modal>
  );
}
