/**
 * The shapes a video has to be in, and the parts of each that a platform covers.
 *
 * Kept as data rather than scattered through the render code because two different
 * things need the same numbers: ffmpeg, to crop, and the editor, to draw the guides
 * that stop somebody putting a caption where TikTok's UI will sit on it.
 */

export type AspectKey = 'vertical' | 'square' | 'portrait' | 'landscape';

export interface VideoFormat {
  key: AspectKey;
  label: string;
  ratio: string;
  width: number;
  height: number;
  /** The channels this shape is right for, in the words people use. */
  usedFor: string[];
  /**
   * Regions the platform's own interface covers, as fractions of the frame.
   *
   * Measured from the app rather than guessed: TikTok's caption block and action rail
   * are the reason otherwise good videos get reshot, and they are the single most
   * useful thing an editor can show that a general-purpose one does not.
   */
  safeArea: {
    top: number;
    bottom: number;
    left: number;
    right: number;
  };
}

/** 1080 wide is the sweet spot: every platform accepts it, and none upscales past it. */
export const VIDEO_FORMATS: Record<AspectKey, VideoFormat> = {
  vertical: {
    key: 'vertical',
    label: 'Vertical',
    ratio: '9:16',
    width: 1080,
    height: 1920,
    usedFor: ['TikTok', 'Reels', 'Shorts', 'Stories'],
    // TikTok is the tightest of the three, so its numbers are the ones used: the
    // caption block and buttons occupy roughly the bottom quarter and the right edge.
    safeArea: { top: 0.06, bottom: 0.25, left: 0.04, right: 0.16 },
  },
  square: {
    key: 'square',
    label: 'Square',
    ratio: '1:1',
    width: 1080,
    height: 1080,
    usedFor: ['Instagram feed', 'Facebook', 'LinkedIn'],
    safeArea: { top: 0.04, bottom: 0.08, left: 0.04, right: 0.04 },
  },
  portrait: {
    key: 'portrait',
    label: 'Portrait',
    ratio: '4:5',
    width: 1080,
    height: 1350,
    // The tallest shape the Instagram feed will show without cropping, which is why
    // it beats square for reach on a feed post.
    usedFor: ['Instagram feed', 'Facebook'],
    safeArea: { top: 0.04, bottom: 0.1, left: 0.04, right: 0.04 },
  },
  landscape: {
    key: 'landscape',
    label: 'Landscape',
    ratio: '16:9',
    width: 1920,
    height: 1080,
    usedFor: ['YouTube', 'X', 'LinkedIn'],
    safeArea: { top: 0.05, bottom: 0.12, left: 0.04, right: 0.04 },
  },
};

export const DEFAULT_FORMAT: AspectKey = 'vertical';

export function isAspectKey(value: string): value is AspectKey {
  return Object.prototype.hasOwnProperty.call(VIDEO_FORMATS, value);
}

/**
 * Where to take the crop from when the source is a different shape.
 *
 * Centre is right most of the time; `top` matters for talking heads, where centring a
 * 16:9 interview into 9:16 cuts the speaker's forehead off.
 */
export type CropAnchor = 'center' | 'top' | 'bottom' | 'left' | 'right';

export function cropExpression(format: VideoFormat, anchor: CropAnchor): string {
  const { width, height } = format;

  const x =
    anchor === 'left' ? '0' : anchor === 'right' ? '(iw-ow)' : '(iw-ow)/2';
  const y =
    anchor === 'top' ? '0' : anchor === 'bottom' ? '(ih-oh)' : '(ih-oh)/2';

  // Scale up until the frame is covered, then take the crop. Doing it the other way
  // round leaves letterbox bars, which every platform then pillarboxes again.
  return (
    `scale=${width}:${height}:force_original_aspect_ratio=increase,` +
    `crop=${width}:${height}:${x}:${y},setsar=1`
  );
}
