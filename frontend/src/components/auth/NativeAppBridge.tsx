'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Button, Input } from '@/components/ui';
import { getServer, isNativeApp, setActiveServer } from '@/lib/server';
import { safeExternalUrl } from '@/utils/safeUrl';
import { signOut } from '@/services/auth';

interface AppInfo {
  version: string;
  bundle_id: string;
  cloud_server_url: string;
}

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
}

interface UpdateCheckResult {
  current_version: string;
  latest_version: string;
  update_available: boolean;
  release_url: string;
  release_notes?: string | null;
}

interface TauriGlobal {
  core?: {
    invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  };
  event?: {
    listen: <T = unknown>(event: string, handler: (event: { payload: T }) => void) => Promise<() => void>;
  };
}

function getTauri(): TauriGlobal | null {
  if (!isNativeApp()) return null;
  return (window as unknown as { __TAURI__?: TauriGlobal }).__TAURI__ ?? null;
}

const CLOUD_URL = 'https://api.soocify.com';

/**
 * Global native-app bridge mounted in the root layout (renders nothing on the web).
 *
 * - Defaults the desktop/mobile app to Soocify Cloud (`https://api.soocify.com`).
 * - Opens the "Switch Server" modal when triggered from the native menu bar.
 * - Automatically checks for app updates on startup and when "Check for Updates…"
 *   is clicked in the native menu bar, displaying the current version and prompting
 *   the user when a newer release is available.
 */
export function NativeAppBridge() {
  const [appVersion, setAppVersion] = useState<string>('');
  const [serverModalOpen, setServerModalOpen] = useState(false);
  const [serverInput, setServerInput] = useState(CLOUD_URL);
  const [activeLabel, setActiveLabel] = useState(CLOUD_URL);
  const [serverStatus, setServerStatus] = useState<{ tone: 'ok' | 'err'; text: string } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);

  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);

  const runUpdateCheck = useCallback(async (showWhenUpToDate: boolean) => {
    const invoke = getTauri()?.core?.invoke;
    if (!invoke) return;
    setCheckingUpdate(true);
    setUpdateError(null);
    if (showWhenUpToDate) setUpdateModalOpen(true);
    try {
      const res = await invoke<UpdateCheckResult>('check_for_updates');
      setUpdateInfo(res);
      if (res.update_available || showWhenUpToDate) {
        setUpdateModalOpen(true);
      }
    } catch (err: unknown) {
      if (showWhenUpToDate) {
        setUpdateError(err instanceof Error ? err.message : String(err));
        setUpdateModalOpen(true);
      }
    } finally {
      setCheckingUpdate(false);
    }
  }, []);

  useEffect(() => {
    const tauri = getTauri();
    if (!tauri?.core?.invoke) return;

    const current = getServer();
    setActiveLabel(current.origin || CLOUD_URL);
    setServerInput(current.origin || CLOUD_URL);

    void tauri.core
      .invoke<AppInfo>('app_info')
      .then((info) => setAppVersion(info.version))
      .catch(() => {});

    // Silent startup check for newer releases.
    void runUpdateCheck(false);

    let unlistenServer: (() => void) | undefined;
    let unlistenUpdates: (() => void) | undefined;
    let unlistenNavigate: (() => void) | undefined;
    let cancelled = false;

    if (tauri.event?.listen) {
      void tauri.event
        .listen('soocify://open-server-modal', () => {
          const srv = getServer();
          setActiveLabel(srv.origin || CLOUD_URL);
          setServerInput(srv.origin || CLOUD_URL);
          setServerStatus(null);
          setServerModalOpen(true);
        })
        .then((fn) => {
          if (cancelled) fn();
          else unlistenServer = fn;
        });

      void tauri.event
        .listen('soocify://check-updates', () => {
          void runUpdateCheck(true);
        })
        .then((fn) => {
          if (cancelled) fn();
          else unlistenUpdates = fn;
        });

      void tauri.event
        .listen<string>('soocify://navigate', (evt) => {
          const path = evt.payload;
          if (typeof path === 'string' && path.startsWith('/') && !path.startsWith('//')) {
            window.location.href = path;
          }
        })
        .then((fn) => {
          if (cancelled) fn();
          else unlistenNavigate = fn;
        });
    }

    return () => {
      cancelled = true;
      unlistenServer?.();
      unlistenUpdates?.();
      unlistenNavigate?.();
    };
  }, [runUpdateCheck]);

  const connectTo = async (rawUrl: string) => {
    const invoke = getTauri()?.core?.invoke;
    const trimmed = rawUrl.trim();
    if (!invoke || !trimmed) return;
    setBusy(true);
    setServerStatus(null);
    try {
      const discovered = await invoke<DiscoveryResponse>('discover_server', { url: trimmed });
      const { api_url, socket_url, name, edition } = discovered.document;

      const profile = {
        id:
          edition === 'cloud'
            ? 'soocify-cloud'
            : discovered.server.origin.replace(/[^a-zA-Z0-9_-]/g, '_'),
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
      setServerStatus({
        tone: 'ok',
        text: `Switched to ${name}. Reloading…`,
      });

      // Clear previous server's web session and reload to sign in on the new server.
      signOut();
      window.location.href = '/login';
    } catch (err: unknown) {
      setServerStatus({
        tone: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  if (!serverModalOpen && !updateModalOpen) return null;

  return (
    <>
      {serverModalOpen && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Switch Soocify Server"
        >
          <div className="w-full max-w-md rounded-2xl border border-border bg-surface p-6 shadow-2xl">
            <div className="mb-1 flex items-center justify-between">
              <h2 className="text-base font-semibold text-text">Switch Server</h2>
              {appVersion && (
                <span className="text-xs text-text-muted">Soocify v{appVersion}</span>
              )}
            </div>
            <p className="mb-4 text-xs text-text-muted">
              Active: <span className="font-medium text-text">{activeLabel}</span>
            </p>

            <Button
              type="button"
              variant="primary"
              fullWidth
              disabled={busy}
              onClick={() => void connectTo(CLOUD_URL)}
              className="mb-4"
            >
              Use Soocify Cloud (api.soocify.com)
            </Button>

            <label className="mb-1.5 block text-xs font-medium text-text-muted">
              Or enter your self-hosted server URL
            </label>
            <div className="flex gap-2">
              <Input
                type="url"
                value={serverInput}
                onChange={(e) => setServerInput(e.target.value)}
                placeholder="https://soocify.mycompany.com"
                aria-label="Self-hosted server URL"
              />
              <Button
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={() => void connectTo(serverInput)}
              >
                {busy ? 'Checking…' : 'Connect'}
              </Button>
            </div>

            {serverStatus && (
              <p
                className={
                  serverStatus.tone === 'ok'
                    ? 'mt-3 text-xs text-emerald-600 dark:text-emerald-400'
                    : 'mt-3 text-xs text-red-600 dark:text-red-400'
                }
              >
                {serverStatus.text}
              </p>
            )}

            <div className="mt-5 flex justify-end">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setServerModalOpen(false)}
              >
                Close
              </Button>
            </div>
          </div>
        </div>
      )}

      {updateModalOpen && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Soocify Updates"
        >
          <div className="w-full max-w-md rounded-2xl border border-border bg-surface p-6 shadow-2xl">
            <h2 className="mb-1 text-base font-semibold text-text">
              {checkingUpdate
                ? 'Checking for updates…'
                : updateInfo?.update_available
                  ? `Update available: v${updateInfo.latest_version}`
                  : 'Soocify is up to date'}
            </h2>
            <p className="mb-4 text-xs text-text-muted">
              Installed version: <span className="font-medium text-text">v{updateInfo?.current_version || appVersion || '0.1.0'}</span>
            </p>

            {updateError && (
              <p className="mb-4 text-xs text-red-600 dark:text-red-400">{updateError}</p>
            )}

            {updateInfo?.update_available && updateInfo.release_notes && (
              <pre className="mb-4 max-h-40 overflow-y-auto whitespace-pre-wrap rounded-lg border border-border bg-surface-muted/40 p-3 text-xs text-text">
                {updateInfo.release_notes}
              </pre>
            )}

            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setUpdateModalOpen(false)}
              >
                Later
              </Button>
              {updateInfo?.update_available && safeExternalUrl(updateInfo.release_url) && (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    const url = safeExternalUrl(updateInfo.release_url);
                    if (url) window.open(url, '_blank', 'noopener,noreferrer');
                  }}
                >
                  Download v{updateInfo.latest_version}
                </Button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
