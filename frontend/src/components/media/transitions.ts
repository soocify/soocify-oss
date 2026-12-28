/**
 * How one clip becomes the next.
 *
 * xfade ships around fifty. Most are the same idea at another angle, and a menu
 * of fifty is a menu nobody reads — so this is a cut plus six that look
 * genuinely different from one another, named for what they do rather than for
 * the filter that does it.
 *
 * `cut` is not an xfade at all: it is the absence of one, which is why it has no
 * filter name and why the renderer reaches for `concat` instead. It is also the
 * right default — most joins in a good edit are cuts, and a tool that dissolves
 * between everything produces video that looks like a screensaver.
 */
export const TRANSITIONS = {
  cut: { label: 'Cut', xfade: '', hint: 'Straight join, no overlap' },
  fade: { label: 'Crossfade', xfade: 'fade', hint: 'One dissolves into the other' },
  wipe: { label: 'Wipe', xfade: 'wipeleft', hint: 'A hard edge sweeps across' },
  slide: { label: 'Slide', xfade: 'slideleft', hint: 'The next clip pushes this one off' },
  up: { label: 'Push up', xfade: 'smoothup', hint: 'Rises from the bottom' },
  circle: { label: 'Circle', xfade: 'circleopen', hint: 'Opens out from the centre' },
  pixel: { label: 'Pixelate', xfade: 'pixelize', hint: 'Breaks up and reforms' },
} as const;

export type TransitionKey = keyof typeof TRANSITIONS;

export const TRANSITION_LIST = Object.entries(TRANSITIONS).map(([key, value]) => ({
  key: key as TransitionKey,
  ...value,
}));
