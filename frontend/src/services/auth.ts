import { User, AuthTokens, OrganizationMembership } from '@/types/auth';
import { clearPermissionsCache } from '@/lib/permissionsCache';
import { clearLive } from '@/lib/liveQueries';
import { queryClient } from '@/lib/queryClient';
import { clearAllCaches } from '@/utils/registerServiceWorker';
import { invalidateIdentity } from '@/services/identity';
import { disconnectSocket } from '@/services/socket';

const TOKEN_KEY = 'socify_access_token';
const REFRESH_TOKEN_KEY = 'socify_refresh_token';
const USER_KEY = 'socify_user';
const ORGANIZATIONS_KEY = 'socify_organizations';

// Cookie lifetimes are aligned to the backend JWTs so the middleware (cookie-based)
// and the client (storage-based) can't drift out of sync:
//   access  → JWT_EXPIRES_IN         (default 7d)
//   refresh → JWT_REFRESH_EXPIRES_IN (default 30d)
// Keep these in step with the backend auth.config if you change the env values.
const ACCESS_COOKIE_MAX_AGE = 7 * 24 * 60 * 60; // 7 days
const REFRESH_COOKIE_MAX_AGE = 30 * 24 * 60 * 60; // 30 days

/**
 * Write the auth cookies (which the middleware reads) with JWT-aligned lifetimes,
 * across the current domain plus the base-domain variant so subdomains share them.
 * Reused by login, session save, and the token-refresh flow so lifetimes stay
 * consistent in one place.
 */
/**
 * Write the session cookies the middleware reads.
 *
 * Host-only: there is one origin, so nothing has to be shared with a wider domain.
 * These used to be written twice, the second time with `domain=.<apex>`, purely so a
 * session could follow someone onto their organization's subdomain — which browsers
 * refuse outright for `.localhost`, and which widened the cookie to every subdomain of
 * the site in production.
 */
export const setAuthCookies = (accessToken: string, refreshToken?: string) => {
  if (typeof window === 'undefined') return;

  const secureAttr = window.location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `token=${accessToken}; path=/; max-age=${ACCESS_COOKIE_MAX_AGE}; SameSite=Lax${secureAttr}`;

  if (refreshToken) {
    document.cookie = `refreshToken=${refreshToken}; path=/; max-age=${REFRESH_COOKIE_MAX_AGE}; SameSite=Lax${secureAttr}`;
  }
};

export const saveSession = (tokens: AuthTokens, user: User) => {
  if (typeof window !== 'undefined') {
    localStorage.setItem(TOKEN_KEY, tokens.accessToken);
    localStorage.setItem(REFRESH_TOKEN_KEY, tokens.refreshToken);
    localStorage.setItem(USER_KEY, JSON.stringify(user));

    // sessionStorage persists across navigation within the tab.
    sessionStorage.setItem(TOKEN_KEY, tokens.accessToken);
    sessionStorage.setItem(REFRESH_TOKEN_KEY, tokens.refreshToken);
    sessionStorage.setItem(USER_KEY, JSON.stringify(user));

    setAuthCookies(tokens.accessToken, tokens.refreshToken);
  }
};

/**
 * The organizations this account can work in. Stored alongside the session so the
 * switcher can render before the API answers, and refreshed on every sign-in and
 * organization switch.
 */
export const saveOrganizations = (organizations: OrganizationMembership[]) => {
  if (typeof window === 'undefined') return;
  const value = JSON.stringify(organizations || []);
  localStorage.setItem(ORGANIZATIONS_KEY, value);
  sessionStorage.setItem(ORGANIZATIONS_KEY, value);
};

export const getOrganizations = (): OrganizationMembership[] => {
  if (typeof window === 'undefined') return [];
  const raw =
    localStorage.getItem(ORGANIZATIONS_KEY) || sessionStorage.getItem(ORGANIZATIONS_KEY);
  if (!raw) return [];
  try {
    return JSON.parse(raw);
  } catch {
    return [];
  }
};

export const getSession = (): string | null => {
  if (typeof window !== 'undefined') {
    // Try localStorage first
    let token = localStorage.getItem(TOKEN_KEY);

    // Try sessionStorage if not in localStorage
    if (!token) {
      token = sessionStorage.getItem(TOKEN_KEY);
    }

    // Try cookies as last resort
    if (!token) {
      const cookies = document.cookie.split(';');
      const tokenCookie = cookies.find(c => c.trim().startsWith('token='));
      if (tokenCookie) {
        token = tokenCookie.split('=')[1];
      }
    }

    return token;
  }
  return null;
};

export const getRefreshToken = (): string | null => {
  if (typeof window !== 'undefined') {
    return localStorage.getItem(REFRESH_TOKEN_KEY);
  }
  return null;
};

export const getUser = (): User | null => {
  if (typeof window !== 'undefined') {
    // Try localStorage first
    let userStr = localStorage.getItem(USER_KEY);

    // Try sessionStorage if not in localStorage
    if (!userStr) {
      userStr = sessionStorage.getItem(USER_KEY);
    }

    if (userStr) {
      try {
        const user = JSON.parse(userStr);
        return user;
      } catch (e) {
        return null;
      }
    }
  }
  return null;
};

export const updateUser = (user: User) => {
  if (typeof window !== 'undefined') {
    localStorage.setItem(USER_KEY, JSON.stringify(user));
    sessionStorage.setItem(USER_KEY, JSON.stringify(user));
  }
};

/**
 * Expire the auth cookies.
 *
 * The domain-scoped variants are swept too, because a session created before the move
 * to a single origin still has them — and a leftover `.soocify.com` cookie survives
 * logout, leaving the middleware convinced there is a session. Harmless once those have
 * aged out; cheap enough to keep until they have.
 */
export const clearAuthCookies = () => {
  if (typeof window === 'undefined') return;

  // default-organization and organization-slug are no longer written, but old browsers
  // still carry them, and organization-slug in particular used to steer the login page.
  const names = ['token', 'refreshToken', 'default-organization', 'organization-slug'];

  const expire = (domainAttr: string) => {
    for (const name of names) {
      document.cookie = `${name}=; path=/;${domainAttr} expires=Thu, 01 Jan 1970 00:00:00 GMT`;
    }
  };

  expire('');

  const hostname = window.location.hostname;
  expire(` domain=${hostname};`);

  if (hostname.includes('localhost')) {
    expire(' domain=.localhost;');
  } else {
    const parts = hostname.split('.');
    if (parts.length >= 2) {
      expire(` domain=.${parts.slice(-2).join('.')};`);
    }
  }
};

/**
 * Where to send someone after signing out.
 *
 * A plain path: one origin means there is no other copy of localStorage to strand a
 * stale session in. `signedout` still tells the login page to clear its own storage
 * before rendering, and `switch` keeps it on the form rather than bouncing anyone who
 * still looks signed in.
 */
export const signedOutUrl = (): string => '/login?switch=1&signedout=1';

export const signOut = () => {
  // A cached permissions answer must not outlive the session it belongs to.
  clearPermissionsCache();
  clearLive();
  invalidateIdentity();
  disconnectSocket();
  // Cached answers (dashboard, credits, permissions…) belong to this account; the
  // next sign-in happens without a reload, so drop them here.
  queryClient.clear();
  if (typeof window !== 'undefined') {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(REFRESH_TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    localStorage.removeItem(ORGANIZATIONS_KEY);

    // Also clear sessionStorage (including publish notifications)
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(REFRESH_TOKEN_KEY);
    sessionStorage.removeItem(USER_KEY);
    sessionStorage.removeItem(ORGANIZATIONS_KEY);
    sessionStorage.removeItem('soocify_publish_notifications_v1');

    clearAuthCookies();
    void clearAllCaches().catch(() => undefined);
  }
};

export const isAuthenticated = (): boolean => {
  return !!getSession();
};