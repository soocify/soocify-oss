'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Alert, Button } from '@/components/ui';
import api from '@/services/api';

interface Config {
  appId: string;
  configId: string;
  graphVersion: string;
}

declare global {
  interface Window {
    FB?: any;
    fbAsyncInit?: () => void;
  }
}

const SDK_ID = 'facebook-jssdk';

/** Loads Meta's JavaScript SDK once and initialises it for this app. */
function loadSdk(config: Config): Promise<any> {
  return new Promise((resolve, reject) => {
    const init = () => {
      window.FB.init({ appId: config.appId, autoLogAppEvents: true, xfbml: false, version: config.graphVersion });
      resolve(window.FB);
    };
    if (window.FB) return init();
    window.fbAsyncInit = init;
    if (document.getElementById(SDK_ID)) return;
    const script = document.createElement('script');
    script.id = SDK_ID;
    script.src = 'https://connect.facebook.net/en_US/sdk.js';
    script.async = true;
    script.defer = true;
    script.crossOrigin = 'anonymous';
    script.onerror = () => reject(new Error('Could not load Facebook. Check that nothing is blocking facebook.net.'));
    document.body.appendChild(script);
  });
}

/**
 * WhatsApp in one click: Meta's Embedded Signup popup, where the customer picks or
 * creates their business, WhatsApp account and number. The popup returns a one-time
 * code (to the login callback) and the account and number IDs (as a message from
 * facebook.com); the server needs all three. They arrive in either order.
 *
 * Renders nothing when the server has no Embedded Signup configuration, which
 * leaves the manual form below as the only route.
 */
export function WhatsAppEmbeddedSignup({ clientId, onConnected }: { clientId?: string; onConnected: () => void }) {
  const [config, setConfig] = useState<Config | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const session = useRef<{ code?: string; wabaId?: string; phoneNumberId?: string; businessApp?: boolean; done?: boolean }>({});
  const [mode, setMode] = useState<'new' | 'app' | null>(null);
  const waitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    api
      .getWhatsAppEmbeddedConfig()
      .then(({ data }) => setConfig((data?.data ?? data)?.config ?? null))
      .catch(() => setConfig(null));
  }, []);

  const finish = async () => {
    const { code, wabaId, phoneNumberId, businessApp, done } = session.current;
    // The Business app flow reports only the account; the server finds its number.
    if (done || !code || !wabaId || (!phoneNumberId && !businessApp)) return;
    session.current.done = true;
    if (waitTimer.current) clearTimeout(waitTimer.current);
    try {
      await api.completeWhatsAppEmbeddedSignup({ code, wabaId, phoneNumberId, businessApp, clientId });
      onConnected();
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Could not connect WhatsApp. Please try again.');
    } finally {
      setBusy(false);
      setMode(null);
    }
  };

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      let origin = '';
      try {
        origin = new URL(event.origin).hostname;
      } catch {
        return;
      }
      if (origin !== 'facebook.com' && !origin.endsWith('.facebook.com')) return;
      let data: any;
      try {
        data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
      } catch {
        return;
      }
      if (data?.type !== 'WA_EMBEDDED_SIGNUP') return;
      if (data.event === 'FINISH' || data.event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING') {
        session.current.wabaId = data.data?.waba_id;
        session.current.phoneNumberId = data.data?.phone_number_id;
        if (data.event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING') session.current.businessApp = true;
        void finish();
      } else if (data.event === 'CANCEL') {
        setBusy(false);
        setMode(null);
      } else if (data.event === 'ERROR') {
        setBusy(false);
        setError(data.data?.error_message || 'Meta reported an error during signup.');
      }
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      if (waitTimer.current) clearTimeout(waitTimer.current);
    };
    // finish reads refs and the latest clientId through closure; re-binding on change is enough.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientId]);

  if (!config) return null;

  const start = async (businessApp: boolean) => {
    setError(null);
    setBusy(true);
    setMode(businessApp ? 'app' : 'new');
    session.current = { businessApp };
    try {
      const FB = await loadSdk(config);
      FB.login(
        (response: any) => {
          const code = response?.authResponse?.code;
          if (!code) {
            setBusy(false);
            setMode(null);
            return; // closed or declined
          }
          session.current.code = code;
          void finish();
          // The IDs normally arrive first or right after; the code expires in 5 minutes.
          waitTimer.current = setTimeout(() => {
            if (session.current.done) return;
            setBusy(false);
            setError('Meta did not say which number you picked. Please try again, or enter the details below.');
          }, 15000);
        },
        {
          config_id: config.configId,
          response_type: 'code',
          override_default_response_type: true,
          // Matches the Embedded Signup Builder: v4 flow, session info v3 (sends waba_id/phone_number_id).
          // The Business app flow keeps the number on the customer's phone (coexistence):
          // they scan a QR code in the WhatsApp Business app instead of verifying by SMS.
          extras: businessApp
            ? { setup: {}, version: 'v4', sessionInfoVersion: '3', featureType: 'whatsapp_business_app_onboarding' }
            : { setup: {}, version: 'v4', sessionInfoVersion: '3' },
        },
      );
    } catch (err: any) {
      setBusy(false);
      setMode(null);
      setError(err?.message || 'Could not open the WhatsApp signup.');
    }
  };

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border bg-surface-muted p-4">
      <div>
        <p className="text-sm font-semibold text-text">Connect with Facebook (recommended)</p>
        <p className="mt-1 text-[13px] text-text-muted">
          Sign in with Facebook, choose or create your WhatsApp Business account and verify your number. No IDs or
          tokens to copy.
        </p>
      </div>
      {error && (
        <Alert tone="danger" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button onClick={() => start(true)} loading={busy && mode === 'app'} disabled={busy}>
          I use the WhatsApp Business app
        </Button>
        <Button variant="secondary" onClick={() => start(false)} loading={busy && mode === 'new'} disabled={busy}>
          Connect a new number
        </Button>
      </div>
      <p className="text-[12px] text-text-muted">
        <strong className="font-medium text-text">Business app:</strong> keep using WhatsApp on your phone; you&apos;ll scan
        a QR code in the app, and your contacts and recent chats come into Soocify.{' '}
        <strong className="font-medium text-text">New number:</strong> a number not on WhatsApp yet. Either way, add a
        payment method in WhatsApp Manager to send beyond Meta&apos;s free tier.
      </p>
      <div className="flex items-center gap-3 pt-1 text-xs text-text-muted">
        <span className="h-px flex-1 bg-border" />
        or enter the details by hand
        <span className="h-px flex-1 bg-border" />
      </div>
    </div>
  );
}
