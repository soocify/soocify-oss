'use client';

import { useEffect, useState } from 'react';

const ATTEMPT_KEY = 'soocify_error_recovery_attempts';
const MAX_ATTEMPTS = 2;
const DELAY_SECONDS = 5;

/**
 * Recover from a crashed render without the user having to do anything.
 *
 * Two failure modes are worth handling automatically:
 *
 * - A stale chunk after a deploy. The old page asks for a JS file that no longer
 *   exists; a hard reload fixes it and retrying in place never will, so that one
 *   reloads immediately.
 * - Anything else transient — a backend restart mid-request, a dropped socket.
 *   Those get a countdown and then `reset()`, which re-renders without losing
 *   the whole page.
 *
 * Attempts are counted in sessionStorage so a genuinely broken page settles on
 * the error screen instead of reloading forever.
 */
export function useAutoRecover(error: Error, reset: () => void) {
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const [gaveUp, setGaveUp] = useState(false);

  useEffect(() => {
    const message = `${error?.name || ''} ${error?.message || ''}`;
    const isStaleChunk = /ChunkLoadError|Loading chunk|dynamically imported module|MIME type/i.test(
      message,
    );

    let attempts = 0;
    try {
      attempts = Number(sessionStorage.getItem(ATTEMPT_KEY) || '0');
    } catch {
      // Private browsing can throw on access; treat it as a first attempt.
    }

    if (attempts >= MAX_ATTEMPTS) {
      setGaveUp(true);
      return;
    }

    const remember = () => {
      try {
        sessionStorage.setItem(ATTEMPT_KEY, String(attempts + 1));
      } catch {
        // Not being able to count attempts is not a reason to skip recovery.
      }
    };

    if (isStaleChunk) {
      remember();
      window.location.reload();
      return;
    }

    setSecondsLeft(DELAY_SECONDS);
    const timer = setInterval(() => {
      setSecondsLeft((value) => {
        if (value === null) return null;
        if (value <= 1) {
          clearInterval(timer);
          remember();
          reset();
          return null;
        }
        return value - 1;
      });
    }, 1000);

    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [error]);

  /** Call once the page renders successfully again. */
  const clearAttempts = () => {
    try {
      sessionStorage.removeItem(ATTEMPT_KEY);
    } catch {
      // Nothing to do.
    }
  };

  return { secondsLeft, gaveUp, clearAttempts };
}
