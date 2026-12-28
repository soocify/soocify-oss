/**
 * Editor keyboard shortcuts: the actions, their default keys, and the user's own
 * remapping (kept in this browser).
 *
 * A binding is written like "Mod+Shift+Z": Mod is ⌘ on a Mac and Ctrl elsewhere
 * (Ctrl also works on a Mac, as it always has here). Letters are matched by their
 * physical key, so ⌥ and non-English layouts still trigger them.
 */
import { useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent } from 'react';

export type ActionId =
  | 'playPause'
  | 'pause'
  | 'forward'
  | 'backward'
  | 'split'
  | 'trimBefore'
  | 'trimAfter'
  | 'delete'
  | 'rippleDelete'
  | 'duplicate'
  | 'copy'
  | 'paste'
  | 'selectAll'
  | 'undo'
  | 'redo'
  | 'separateAudio'
  | 'toggleLink'
  | 'addAdjustment'
  | 'askAI'
  | 'frameBack'
  | 'frameForward'
  | 'secondBack'
  | 'secondForward'
  | 'toStart'
  | 'toEnd'
  | 'deselect'
  | 'zoomIn'
  | 'zoomOut'
  | 'guides'
  | 'shortcuts';

export interface ActionInfo {
  id: ActionId;
  label: string;
  group: 'Playback' | 'Editing' | 'Clips' | 'Navigation' | 'View';
  keys: string[];
}

export const ACTIONS: ActionInfo[] = [
  { id: 'playPause', label: 'Play / pause', group: 'Playback', keys: ['Space'] },
  { id: 'pause', label: 'Pause', group: 'Playback', keys: ['K'] },
  { id: 'forward', label: 'Play forward · press again to go faster', group: 'Playback', keys: ['L'] },
  { id: 'backward', label: 'Play backward · press again to go faster', group: 'Playback', keys: ['J'] },
  { id: 'split', label: 'Split at playhead', group: 'Editing', keys: ['B', 'S'] },
  { id: 'trimBefore', label: 'Cut clip before playhead', group: 'Editing', keys: ['Q'] },
  { id: 'trimAfter', label: 'Cut clip after playhead', group: 'Editing', keys: ['W'] },
  { id: 'delete', label: 'Delete', group: 'Editing', keys: ['Delete', 'Backspace'] },
  { id: 'rippleDelete', label: 'Delete and close the gap', group: 'Editing', keys: ['Shift+Delete', 'Shift+Backspace'] },
  { id: 'undo', label: 'Undo', group: 'Editing', keys: ['Mod+Z'] },
  { id: 'redo', label: 'Redo', group: 'Editing', keys: ['Mod+Shift+Z', 'Mod+Y'] },
  { id: 'duplicate', label: 'Duplicate clip', group: 'Clips', keys: ['Mod+D'] },
  { id: 'copy', label: 'Copy clip', group: 'Clips', keys: ['Mod+C'] },
  { id: 'paste', label: 'Paste at playhead', group: 'Clips', keys: ['Mod+V'] },
  { id: 'selectAll', label: 'Select all', group: 'Clips', keys: ['Mod+A'] },
  { id: 'separateAudio', label: 'Separate audio from video', group: 'Clips', keys: ['Mod+Shift+S'] },
  { id: 'toggleLink', label: 'Link / unlink audio and video', group: 'Clips', keys: ['Mod+Shift+L'] },
  { id: 'addAdjustment', label: 'Add adjustment layer', group: 'Clips', keys: ['Mod+Shift+A'] },
  { id: 'askAI', label: 'Ask AI to edit the selected clip', group: 'Clips', keys: ['Mod+K'] },
  { id: 'frameBack', label: 'Back one frame', group: 'Navigation', keys: ['ArrowLeft'] },
  { id: 'frameForward', label: 'Forward one frame', group: 'Navigation', keys: ['ArrowRight'] },
  { id: 'secondBack', label: 'Back one second', group: 'Navigation', keys: ['Shift+ArrowLeft'] },
  { id: 'secondForward', label: 'Forward one second', group: 'Navigation', keys: ['Shift+ArrowRight'] },
  { id: 'toStart', label: 'Go to start', group: 'Navigation', keys: ['Home'] },
  { id: 'toEnd', label: 'Go to end', group: 'Navigation', keys: ['End'] },
  { id: 'deselect', label: 'Clear selection', group: 'Navigation', keys: ['Escape'] },
  { id: 'zoomIn', label: 'Zoom timeline in', group: 'View', keys: ['=', '+'] },
  { id: 'zoomOut', label: 'Zoom timeline out', group: 'View', keys: ['-'] },
  { id: 'guides', label: 'Show / hide guides', group: 'View', keys: ['G'] },
  { id: 'shortcuts', label: 'Keyboard shortcuts', group: 'View', keys: ['?'] },
];

const STORE_KEY = 'soocify.videoShortcuts.v1';
type Keymap = Record<ActionId, string[]>;

const defaults = (): Keymap => Object.fromEntries(ACTIONS.map((a) => [a.id, a.keys])) as Keymap;

function load(): Keymap {
  const map = defaults();
  if (typeof localStorage === 'undefined') return map;
  try {
    const custom = JSON.parse(localStorage.getItem(STORE_KEY) || '{}') as Partial<Keymap>;
    for (const a of ACTIONS) if (Array.isArray(custom[a.id])) map[a.id] = custom[a.id]!.filter((k) => typeof k === 'string');
  } catch {
    /* keep defaults */
  }
  return map;
}

let keymap: Keymap | null = null;
const listeners = new Set<() => void>();
const current = () => (keymap ??= load());

function commit(next: Keymap) {
  keymap = next;
  const base = defaults();
  const custom = Object.fromEntries(
    (Object.keys(next) as ActionId[]).filter((id) => next[id].join('|') !== base[id].join('|')).map((id) => [id, next[id]]),
  );
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(custom));
  } catch {
    /* private mode: the change still lasts this session */
  }
  listeners.forEach((l) => l());
}

/** Bind `combo` to `id` alone. Returns the action it was taken from, if any. */
export function rebind(id: ActionId, combo: string, replaceIndex?: number): ActionId | null {
  const map = { ...current() };
  let takenFrom: ActionId | null = null;
  for (const other of Object.keys(map) as ActionId[]) {
    if (other !== id && map[other].includes(combo)) {
      map[other] = map[other].filter((k) => k !== combo);
      takenFrom = other;
    }
  }
  const keys = map[id].filter((k) => k !== combo);
  if (replaceIndex !== undefined && replaceIndex < keys.length) keys.splice(replaceIndex, 1, combo);
  else keys.push(combo);
  map[id] = keys;
  commit(map);
  return takenFrom;
}

export function unbind(id: ActionId, combo: string) {
  commit({ ...current(), [id]: current()[id].filter((k) => k !== combo) });
}

export function resetShortcuts() {
  commit(defaults());
}

export function useKeymap(): Keymap {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    current,
    defaults,
  );
}

const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** The binding string for a key event, or null for a bare modifier. */
export function comboOf(e: KeyboardEvent | ReactKeyboardEvent): string | null {
  if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return null;
  let key: string;
  if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  else if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
  else if (e.key === ' ' || e.code === 'Space') key = 'Space';
  else key = e.key.length === 1 ? e.key.toUpperCase() : e.key;
  // A symbol already says whether Shift was down ("?" is Shift+/), so Shift is not part of it.
  const symbol = key.length === 1 && !/[A-Z0-9]/.test(key);
  const parts: string[] = [];
  if (e.metaKey || e.ctrlKey) parts.push('Mod');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey && !symbol) parts.push('Shift');
  parts.push(key);
  return parts.join('+');
}

/** The action a key event triggers under the current keymap. */
export function actionFor(e: KeyboardEvent): ActionId | null {
  const combo = comboOf(e);
  if (!combo) return null;
  const map = current();
  for (const a of ACTIONS) if (map[a.id].includes(combo)) return a.id;
  return null;
}

const KEY_LABELS: Record<string, string> = {
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Backspace: '⌫',
  Delete: 'Del',
  Escape: 'Esc',
  Space: 'Space',
};

/** "Mod+Shift+Z" → "⇧⌘Z" on a Mac, "Ctrl+Shift+Z" elsewhere. */
export function formatCombo(combo: string): string {
  // "Mod++" is Mod and the + key.
  const plusKey = combo.endsWith('++') || combo === '+';
  const key = plusKey ? '+' : combo.split('+').pop()!;
  const mods = (plusKey ? combo.slice(0, -1) : combo.slice(0, combo.length - key.length)).split('+').filter(Boolean);
  const label = KEY_LABELS[key] || key;
  if (isMac()) {
    const sym: Record<string, string> = { Mod: '⌘', Shift: '⇧', Alt: '⌥' };
    const order = ['Alt', 'Shift', 'Mod'];
    return mods.sort((a, b) => order.indexOf(a) - order.indexOf(b)).map((m) => sym[m] || m).join('') + label;
  }
  const names: Record<string, string> = { Mod: 'Ctrl', Shift: 'Shift', Alt: 'Alt' };
  return [...mods.map((m) => names[m] || m), label].join('+');
}

/** "Split at playhead (B)" — the label for a button or tooltip. */
export function withKey(label: string, keys: string[] | undefined): string {
  return keys?.length ? `${label} (${formatCombo(keys[0])})` : label;
}
