import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios';
import { isNativeApp } from './server';

interface TauriCore {
  invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
}

interface TauriGlobal {
  core?: TauriCore;
}

interface CoreApiResponse {
  status: number;
  body: unknown;
}

function getTauriInvoke(): TauriCore['invoke'] | null {
  if (!isNativeApp()) return null;
  const tauri = (window as unknown as { __TAURI__?: TauriGlobal }).__TAURI__;
  return tauri?.core?.invoke ?? null;
}

/**
 * Axios adapter for Tauri 2 desktop/mobile builds (Phase 1 / F2).
 *
 * Routes JSON API requests through the Rust `soocify-client` core (`invoke('api_request')`)
 * so the OS keychain attaches `Authorization: Bearer` and handles automatic refresh without
 * exposing refresh tokens to the webview. Falls back to the default browser adapter for
 * `FormData` / binary uploads or non-Tauri web sessions.
 */
export function createAppTransportAdapter(fallback: AxiosAdapter): AxiosAdapter {
  return async (config: InternalAxiosRequestConfig): Promise<AxiosResponse> => {
    const invoke = getTauriInvoke();
    const isBinaryBody =
      typeof FormData !== 'undefined' && config.data instanceof FormData;
    const isBlobResponse =
      config.responseType === 'blob' || config.responseType === 'arraybuffer';

    if (!invoke || isBinaryBody || isBlobResponse) {
      return fallback(config);
    }

    const method = (config.method || 'GET').toUpperCase();
    const rawUrl = config.url || '/';
    let path = rawUrl;
    if (/^https?:\/\//i.test(rawUrl)) {
      try {
        const parsed = new URL(rawUrl);
        path = `${parsed.pathname}${parsed.search}`;
      } catch {
        return fallback(config);
      }
    }

    if (config.params && typeof config.params === 'object') {
      const sp = new URLSearchParams();
      for (const [k, v] of Object.entries(config.params as Record<string, unknown>)) {
        if (v !== undefined && v !== null) sp.append(k, String(v));
      }
      const qs = sp.toString();
      if (qs) path += path.includes('?') ? `&${qs}` : `?${qs}`;
    }

    const headers: Record<string, string> = {};
    if (config.headers) {
      for (const [k, v] of Object.entries(config.headers)) {
        if (typeof v === 'string') {
          headers[k] = v;
        }
      }
    }
    // Always request token-mode responses in the native app (no browser cookies).
    headers['x-auth-mode'] = 'token';

    let body: unknown = undefined;
    if (config.data !== undefined && config.data !== null) {
      body = typeof config.data === 'string' ? safeJsonParse(config.data) : config.data;
    }

    const res = await invoke<CoreApiResponse>('api_request', {
      request: { method, path, headers, body },
    });

    const response: AxiosResponse = {
      data: res.body,
      status: res.status,
      statusText: res.status >= 200 && res.status < 300 ? 'OK' : 'Error',
      headers: {},
      config,
    };

    const validateStatus = config.validateStatus ?? ((s: number) => s >= 200 && s < 300);
    if (!validateStatus(res.status)) {
      const err = Object.assign(new Error(`Request failed with status code ${res.status}`), {
        isAxiosError: true,
        config,
        response,
      });
      throw err;
    }

    return response;
  };
}

function safeJsonParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}
