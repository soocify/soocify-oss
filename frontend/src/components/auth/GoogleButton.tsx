'use client';

import React, { useEffect, useRef, useState } from 'react';
import api from '@/services/api';

declare global {
  interface Window {
    google?: any;
  }
}

// hl: without it Google picks the button's language from the visitor's location.
const SCRIPT_SRC = 'https://accounts.google.com/gsi/client?hl=en';
let scriptPromise: Promise<void> | null = null;
let configPromise: Promise<string | null> | null = null;

function loadScript(): Promise<void> {
  if (typeof window === 'undefined') return Promise.reject(new Error('no window'));
  if (window.google?.accounts?.id) return Promise.resolve();
  if (!scriptPromise) {
    scriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = SCRIPT_SRC;
      script.async = true;
      script.defer = true;
      script.onload = () => resolve();
      script.onerror = () => {
        scriptPromise = null;
        reject(new Error('Google sign-in could not load'));
      };
      document.head.appendChild(script);
    });
  }
  return scriptPromise;
}

/** The client id comes from the backend, so there is one place to set it. */
function loadClientId(): Promise<string | null> {
  const fromEnv = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
  if (fromEnv) return Promise.resolve(fromEnv);
  if (!configPromise) {
    configPromise = api
      .getGoogleAuthConfig()
      .then((response) => {
        const data = response.data?.data ?? response.data;
        return data?.enabled ? (data.clientId as string) : null;
      })
      .catch(() => {
        configPromise = null;
        return null;
      });
  }
  return configPromise;
}

/**
 * Google's own "Continue with Google" button (Google Identity Services).
 *
 * Google draws it, so it always matches Google's brand rules, and hands back an
 * ID token, which the backend checks. Renders nothing when Google sign-in is
 * not set up, so the page still works with email only.
 */
export function GoogleButton({
  onCredential,
  text = 'continue_with',
  disabled = false,
  after,
}: {
  onCredential: (credential: string) => void;
  text?: 'continue_with' | 'signup_with' | 'signin_with';
  disabled?: boolean;
  /** Shown under the button only when it is (e.g. an "or" divider). */
  after?: React.ReactNode;
}) {
  const container = useRef<HTMLDivElement>(null);
  const callback = useRef(onCredential);
  const [available, setAvailable] = useState<boolean | null>(null);
  callback.current = onCredential;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const clientId = await loadClientId();
      if (!clientId) {
        if (!cancelled) setAvailable(false);
        return;
      }
      try {
        await loadScript();
      } catch {
        if (!cancelled) setAvailable(false);
        return;
      }
      if (cancelled || !container.current) return;
      window.google.accounts.id.initialize({
        client_id: clientId,
        callback: (response: { credential?: string }) => {
          if (response?.credential) callback.current(response.credential);
        },
        ux_mode: 'popup',
        auto_select: false,
        itp_support: true,
      });
      const width = Math.min(400, Math.max(200, container.current.offsetWidth || 360));
      window.google.accounts.id.renderButton(container.current, {
        type: 'standard',
        theme: document.documentElement.classList.contains('dark') ? 'filled_black' : 'outline',
        size: 'large',
        text,
        shape: 'rectangular',
        logo_alignment: 'center',
        // Google otherwise picks the language from the visitor's location.
        locale: document.documentElement.lang || 'en',
        width,
      });
      setAvailable(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [text]);

  if (available === false) return null;

  return (
    <div
      className={disabled ? 'pointer-events-none opacity-60' : undefined}
      aria-busy={available === null}
    >
      <div ref={container} className="flex min-h-[44px] w-full justify-center" />
      {after}
    </div>
  );
}

/** "or" between the Google button and the email form. */
export function AuthDivider({ label = 'or' }: { label?: string }) {
  return (
    <div className="my-5 flex items-center gap-3 text-xs text-text-muted">
      <span className="h-px flex-1 bg-border" />
      {label}
      <span className="h-px flex-1 bg-border" />
    </div>
  );
}

/** Where a new Google signup is handed from the sign-in page to the register page. */
export const GOOGLE_SIGNUP_KEY = 'soocify_google_signup';

export interface GoogleSignupHandoff {
  signupToken: string;
  profile: { email: string; firstName: string; lastName: string; avatarUrl: string | null };
}
