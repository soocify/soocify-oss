/**
 * Runtime server address resolver (Phase 0 / F1).
 *
 * On the web, this returns the build-time `NEXT_PUBLIC_API_URL` /
 * `NEXT_PUBLIC_SOCKET_URL` values. Inside the Tauri desktop/mobile app,
 * `setActiveServer()` switches the active server profile at runtime without
 * rebuilding the UI bundle.
 */

export interface ServerEndpoints {
  apiUrl: string;
  socketUrl: string;
  origin: string;
}

const DEFAULT_API_URL = 'http://localhost:3001/api/v1';
const CLOUD_API_URL = 'https://api.soocify.com/api/v1';
const CLOUD_ORIGIN = 'https://api.soocify.com';
const STORAGE_KEY = 'soocify.activeServer';

let activeOverride: ServerEndpoints | null = null;

function originOf(url: string, fallback: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return fallback;
  }
}

function buildTimeServer(): ServerEndpoints {
  // In the installed desktop/mobile app, always default to Soocify Cloud
  // (https://api.soocify.com) unless the user switched servers from the menu.
  if (isNativeApp()) {
    return {
      apiUrl: CLOUD_API_URL,
      socketUrl: CLOUD_ORIGIN,
      origin: CLOUD_ORIGIN,
    };
  }
  const apiUrl = (process.env.NEXT_PUBLIC_API_URL || DEFAULT_API_URL).replace(/\/+$/, '');
  const fallbackOrigin = originOf(apiUrl, 'http://localhost:3001');
  const socketUrl = (process.env.NEXT_PUBLIC_SOCKET_URL || fallbackOrigin).replace(/\/+$/, '');
  return {
    apiUrl,
    socketUrl,
    origin: originOf(socketUrl, fallbackOrigin),
  };
}

/** True when the UI is running inside the Tauri 2 desktop/mobile shell. */
export function isNativeApp(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/** Returns the active server's API and Socket.IO URLs. */
export function getServer(): ServerEndpoints {
  if (activeOverride) return activeOverride;

  if (typeof window !== 'undefined') {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<ServerEndpoints>;
        if (parsed.apiUrl && parsed.socketUrl) {
          activeOverride = {
            apiUrl: parsed.apiUrl.replace(/\/+$/, ''),
            socketUrl: parsed.socketUrl.replace(/\/+$/, ''),
            origin: parsed.origin || originOf(parsed.socketUrl, originOf(parsed.apiUrl, '')),
          };
          return activeOverride;
        }
      }
    } catch {
      // Ignore malformed storage and fall back to build-time defaults.
    }
  }

  return buildTimeServer();
}

/** Convenience helper for the active API base URL (e.g. `https://api.soocify.com/api/v1`). */
export function getApiUrl(): string {
  return getServer().apiUrl;
}

/** Convenience helper for the active Socket.IO base URL. */
export function getSocketUrl(): string {
  return getServer().socketUrl;
}

/** Switch the active server profile at runtime (used by the Tauri app shell). */
export function setActiveServer(endpoints: { apiUrl: string; socketUrl?: string }): ServerEndpoints {
  const apiUrl = endpoints.apiUrl.replace(/\/+$/, '');
  const origin = originOf(apiUrl, '');
  const socketUrl = (endpoints.socketUrl || origin).replace(/\/+$/, '');
  const next: ServerEndpoints = { apiUrl, socketUrl, origin };
  activeOverride = next;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota / privacy mode errors.
    }
  }
  return next;
}

/** Reset back to build-time default server endpoints. */
export function clearActiveServer(): void {
  activeOverride = null;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore storage errors.
    }
  }
}
