/**
 * Named looks — a colour grade applied to a clip or a still.
 *
 * Each one has to exist twice: as a CSS filter for the live preview, and as an
 * ffmpeg filter chain for the export. They are written side by side here rather
 * than derived from one another, because the two systems do not agree on what a
 * given number means — CSS brightness is a multiplier around 1, ffmpeg's `eq`
 * brightness is an offset around 0 — and a look that previews differently from
 * what it exports is worse than no look at all.
 */

export interface Look {
  key: string;
  label: string;
  /** For the preview element. */
  css: string;
  /** For ffmpeg's -vf. Empty for the untouched look. */
  ffmpeg: string;
}

export const LOOKS: Look[] = [
  { key: 'none', label: 'None', css: 'none', ffmpeg: '' },
  {
    key: 'vivid',
    label: 'Vivid',
    css: 'contrast(115%) saturate(135%)',
    ffmpeg: 'eq=contrast=1.15:saturation=1.35',
  },
  {
    key: 'warm',
    label: 'Warm',
    css: 'sepia(18%) saturate(120%) hue-rotate(-8deg)',
    ffmpeg: 'colorbalance=rs=0.08:gs=0.02:bs=-0.06,eq=saturation=1.1',
  },
  {
    key: 'cool',
    label: 'Cool',
    css: 'saturate(105%) hue-rotate(10deg) brightness(102%)',
    ffmpeg: 'colorbalance=rs=-0.06:bs=0.09,eq=brightness=0.02',
  },
  {
    key: 'film',
    label: 'Film',
    css: 'contrast(110%) saturate(90%) brightness(102%)',
    // The vignette is what makes this read as film rather than as "slightly
    // less saturated".
    ffmpeg: 'eq=contrast=1.1:saturation=0.9:gamma=1.05,vignette=PI/5',
  },
  {
    key: 'fade',
    label: 'Fade',
    css: 'contrast(88%) brightness(106%) saturate(85%)',
    ffmpeg: 'eq=contrast=0.88:brightness=0.06:saturation=0.85',
  },
  {
    key: 'mono',
    label: 'Mono',
    css: 'grayscale(100%) contrast(110%)',
    ffmpeg: 'hue=s=0,eq=contrast=1.1',
  },
  {
    key: 'noir',
    label: 'Noir',
    css: 'grayscale(100%) contrast(135%) brightness(95%)',
    ffmpeg: 'hue=s=0,eq=contrast=1.35:brightness=-0.05,vignette=PI/4',
  },
  {
    key: 'sepia',
    label: 'Sepia',
    css: 'sepia(75%) contrast(105%)',
    ffmpeg:
      'colorchannelmixer=.393:.769:.189:0:.349:.686:.168:0:.272:.534:.131,eq=contrast=1.05',
  },
];

export function lookFor(key: string): Look {
  return LOOKS.find((look) => look.key === key) || LOOKS[0];
}

/**
 * The `eq` filter for the manual sliders.
 *
 * CSS percentages come in (100 = unchanged) because that is what the preview
 * uses; ffmpeg wants contrast and saturation as multipliers and brightness as an
 * offset in -1..1. Returns an empty string when nothing was moved, so the chain
 * stays as short as possible.
 */
export function adjustmentsToFfmpeg(adjustments: {
  brightness: number;
  contrast: number;
  saturation: number;
}): string {
  const parts: string[] = [];
  if (adjustments.brightness !== 100) {
    parts.push(`brightness=${((adjustments.brightness - 100) / 100).toFixed(3)}`);
  }
  if (adjustments.contrast !== 100) parts.push(`contrast=${(adjustments.contrast / 100).toFixed(3)}`);
  if (adjustments.saturation !== 100) {
    parts.push(`saturation=${(adjustments.saturation / 100).toFixed(3)}`);
  }
  return parts.length ? `eq=${parts.join(':')}` : '';
}

/** Ken Burns directions for a still that is being turned into a clip. */
export const MOTIONS = [
  { key: 'none', label: 'Hold', hint: 'No movement' },
  { key: 'in', label: 'Zoom in', hint: 'Pushes slowly towards the centre' },
  { key: 'out', label: 'Zoom out', hint: 'Pulls slowly back' },
  { key: 'left', label: 'Pan left', hint: 'Drifts across the frame' },
  { key: 'right', label: 'Pan right', hint: 'Drifts across the frame' },
  { key: 'up', label: 'Pan up', hint: 'Drifts up the frame' },
] as const;

export type MotionKey = (typeof MOTIONS)[number]['key'];

/**
 * The three speed changes people actually use.
 *
 * Kept as a list rather than a slider because the useful values are not evenly
 * spaced — half and double read as deliberate, 0.83× reads as a mistake — and
 * because audio only survives certain ratios cleanly.
 */
export const SPEEDS = [
  { value: 0.5, label: 'Half speed', hint: 'Slow motion' },
  { value: 1, label: 'Normal', hint: 'As filmed' },
  { value: 2, label: 'Double', hint: 'Speeds through the slow part' },
] as const;
