'use client';

import React, { useEffect, useState } from 'react';
import { Button, Input } from '@/components/ui';
import { getServer, isNativeApp, setActiveServer } from '@/lib/server';

interface DiscoveryResponse {
  server: {
    origin: string;
    insecure_local_warning: boolean;
  };
  document: {
    name: string;
    api_url: string;
    socket_url: string;
    edition: string;
    features: string[];
  };
  legacy_fallback: boolean;
}

interface TauriCore {
  invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
}

function getInvoke(): TauriCore['invoke'] | null {
  if (!isNativeApp()) return null;
  const win = window as unknown as { __TAURI__?: { core?: TauriCore } };
  return win.__TAURI__?.core?.invoke ?? null;
}

const CLOUD_URL = 'https://api.soocify.com';

/**
 * Shown only inside the Tauri desktop/mobile app so users can choose between
 * Soocify Cloud and any self-hosted Soocify server before signing in.
 */
export function NativeServerPicker() {
  const [visible, setVisible] = useState(false);
  const [serverInput, setServerInput] = useState('');
  const [activeLabel, setActiveLabel] = useState('');
  const [status, setStatus] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isNativeApp()) return;
    setVisible(true);
    const current = getServer();
    setActiveLabel(current.origin || current.apiUrl);
    setServerInput(current.origin === 'http://localhost:3001' ? CLOUD_URL : current.origin);
  }, []);

  if (!visible) return null;

  const connectTo = async (rawUrl: string) => {
    const trimmed = rawUrl.trim();
    if (!trimmed) return;
    setBusy(true);
    setStatus(null);
    try {
      const invoke = getInvoke();
      if (!invoke) throw new Error('Native bridge unavailable');

      const discovered = await invoke<DiscoveryResponse>('discover_server', { url: trimmed });
      const { api_url, socket_url, name, edition } = discovered.document;

      const profile = {
        id: edition === 'cloud' ? 'soocify-cloud' : discovered.server.origin.replace(/[^a-zA-Z0-9_-]/g, '_'),
        name,
        server_origin: discovered.server.origin,
        api_url,
        socket_url,
        edition,
        user_email: null,
        active_organization_id: null,
        features: discovered.document.features || [],
        insecure_local_warning: discovered.server.insecure_local_warning,
        created_at: new Date().toISOString(),
        last_used_at: new Date().toISOString(),
      };
      await invoke('save_profile', { profile, makeActive: true });

      setActiveServer({ apiUrl: api_url, socketUrl: socket_url });
      setActiveLabel(`${name} (${discovered.server.origin})`);
      setServerInput(discovered.server.origin);
      setStatus({
        tone: 'ok',
        text: `Connected to ${name}${discovered.server.insecure_local_warning ? ' (local HTTP)' : ''}`,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatus({ tone: 'err', text: msg });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mb-5 rounded-xl border border-border bg-surface-muted/50 p-3.5 text-left">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wide text-text-muted">
          Server
        </span>
        <button
          type="button"
          onClick={() => void connectTo(CLOUD_URL)}
          disabled={busy}
          className="text-xs font-medium text-brand hover:underline disabled:opacity-50"
        >
          Use Soocify Cloud
        </button>
      </div>

      <p className="mb-2.5 truncate text-xs text-text-muted" title={activeLabel}>
        Active: <span className="font-medium text-text">{activeLabel}</span>
      </p>

      <div className="flex gap-2">
        <Input
          type="url"
          value={serverInput}
          onChange={(e) => setServerInput(e.target.value)}
          placeholder="https://soocify.mycompany.com"
          aria-label="Server URL"
          className="h-9 text-xs"
        />
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={busy}
          onClick={() => void connectTo(serverInput)}
        >
          {busy ? 'Checking…' : 'Connect'}
        </Button>
      </div>

      {status && (
        <p
          className={
            status.tone === 'ok'
              ? 'mt-2 text-xs text-emerald-600 dark:text-emerald-400'
              : 'mt-2 text-xs text-red-600 dark:text-red-400'
          }
        >
          {status.text}
        </p>
      )}
    </div>
  );
}
