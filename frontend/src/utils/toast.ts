import { OptionsObject, SnackbarKey, SnackbarMessage } from 'notistack';

type EnqueueSnackbar = (message: SnackbarMessage, options?: OptionsObject) => SnackbarKey;

// Store the enqueueSnackbar function reference
let enqueueSnackbarRef: EnqueueSnackbar | null = null;

// Set the reference (called from SnackbarProvider component)
export const setSnackbarRef = (enqueueSnackbar: EnqueueSnackbar) => {
  enqueueSnackbarRef = enqueueSnackbar;
};

/**
 * The same message, twice, is never news.
 *
 * A page that makes two calls which fail the same way raises two identical banners; so
 * does React's development double-mount, which runs every effect twice. Neither tells
 * anybody anything the first banner did not, and stacked duplicates push the real
 * content off screen.
 *
 * Keyed on variant and message so a success and an error that happen to read alike are
 * still both shown, and windowed rather than permanent — the same message an hour later
 * is a new event worth surfacing.
 */
const RECENT_WINDOW_MS = 4000;
const recent = new Map<string, number>();

function isRepeat(variant: string, message: SnackbarMessage): boolean {
  if (typeof message !== 'string') return false;

  const key = `${variant}:${message}`;
  const now = Date.now();
  const last = recent.get(key);

  // Swept on write rather than on a timer: nothing here needs to outlive the window,
  // and an interval would keep a page alive for the sake of a cache of strings.
  for (const [entry, at] of recent) {
    if (now - at > RECENT_WINDOW_MS) recent.delete(entry);
  }

  if (last !== undefined && now - last < RECENT_WINDOW_MS) return true;

  recent.set(key, now);
  return false;
}

// Toast utility functions
export const toast = {
  success: (message: string, options?: OptionsObject) => {
    if (enqueueSnackbarRef && !isRepeat('success', message)) {
      enqueueSnackbarRef(message, { variant: 'success', ...options });
    }
  },

  error: (message: string, options?: OptionsObject) => {
    if (enqueueSnackbarRef && !isRepeat('error', message)) {
      enqueueSnackbarRef(message, { variant: 'error', ...options });
    }
  },

  warning: (message: string, options?: OptionsObject) => {
    if (enqueueSnackbarRef && !isRepeat('warning', message)) {
      enqueueSnackbarRef(message, { variant: 'warning', ...options });
    }
  },

  info: (message: string, options?: OptionsObject) => {
    if (enqueueSnackbarRef && !isRepeat('info', message)) {
      enqueueSnackbarRef(message, { variant: 'info', ...options });
    }
  },

  default: (message: string, options?: OptionsObject) => {
    if (enqueueSnackbarRef && !isRepeat('default', message)) {
      enqueueSnackbarRef(message, { variant: 'default', ...options });
    }
  },
};

export default toast;
