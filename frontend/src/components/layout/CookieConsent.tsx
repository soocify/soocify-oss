'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui';

/** Where the answer is kept, and what a stored answer looks like. */
const STORAGE_KEY = 'soocify.cookie-consent';

export type CookieChoice = 'accepted' | 'essential-only';

interface StoredConsent {
  choice: CookieChoice;
  /** ISO date, so a policy change can ask again for answers given before it. */
  decidedAt: string;
}

/** Reads the stored answer. Returns null when there is none, or it is unreadable. */
export function readCookieConsent(): StoredConsent | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredConsent;
    return parsed?.choice ? parsed : null;
  } catch {
    // Private windows and blocked site data both throw. No answer is the safe read.
    return null;
  }
}

/**
 * The cookie notice.
 *
 * Soocify stores only what a signed-in app needs — the session, the theme, the
 * workspace you were last in — so "essential only" and "accept" keep the same
 * things working today. The choice is recorded anyway: it is the hook anything
 * non-essential would have to check before it runs, and asking later, after
 * such a thing exists, is the version people resent.
 *
 * Renders nothing until mounted, because the answer lives in localStorage and a
 * server-rendered banner would flash for people who already answered.
 */
export default function CookieConsent() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!readCookieConsent()) setVisible(true);
  }, []);

  const decide = (choice: CookieChoice) => {
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ choice, decidedAt: new Date().toISOString() } satisfies StoredConsent),
      );
    } catch {
      // Storage can be unavailable. Closing the banner is still the right response
      // to a click — it will simply ask again next time.
    }
    setVisible(false);
  };

  if (!visible) return null;

  return (
    <div
      role="dialog"
      aria-modal="false"
      aria-labelledby="cookie-consent-title"
      className="fixed inset-x-0 bottom-0 z-50 p-4 sm:p-6"
    >
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 rounded-2xl border border-border bg-surface p-5 shadow-[0_18px_50px_rgba(0,0,0,0.18)] sm:flex-row sm:items-center sm:gap-6">
        <div className="flex-1">
          <h2 id="cookie-consent-title" className="mb-1 text-[15px] font-semibold text-text">
            Cookies on Soocify
          </h2>
          <p className="text-sm leading-relaxed text-text-muted">
            We store only what the app needs to work: the session that keeps you signed
            in, your theme, and the workspace you were last in. Nothing here follows you
            to other sites.{' '}
            <Link
              href={process.env.NEXT_PUBLIC_PRIVACY_URL || '#'}
              className="font-medium text-brand underline-offset-2 hover:underline"
            >
              Read the cookie policy
            </Link>
            .
          </p>
        </div>

        <div className="flex shrink-0 gap-2">
          <Button variant="secondary" onClick={() => decide('essential-only')}>
            Essential only
          </Button>
          <Button variant="primary" onClick={() => decide('accepted')}>
            Accept
          </Button>
        </div>
      </div>
    </div>
  );
}
