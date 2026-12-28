import axios, { AxiosInstance, AxiosError, AxiosResponse } from 'axios';
import { getSession, signOut, setAuthCookies } from './auth';
import { handleApiError, logError } from '@/utils/errorHandler';
import { requestDeduplicator } from '@/utils/requestDeduplicator';
import { toast } from '@/utils/toast';
import { LIVE_KEYS, cachedResponse } from '@/lib/liveQueries';

// API Response type from backend
interface ApiResponse<T = any> {
  success: boolean;
  data: T;
  message: string;
  statusCode: number;
}

// Endpoints that should show success toasts (mutating operations)
const SHOW_SUCCESS_TOAST_METHODS = ['post', 'put', 'patch', 'delete'];

// Endpoints to skip success toasts (read operations or silent operations)
const SKIP_SUCCESS_TOAST_ENDPOINTS = [
  '/auth/login',
  '/auth/register',
  '/auth/refresh',
  '/auth/me',
  '/auth/check-slug',
];

export const API_URL = process.env.NEXT_PUBLIC_API_URL || 'https://dev.soocify.com/api/v1';

class ApiService implements Pick<AxiosInstance, 'get' | 'post' | 'put' | 'delete' | 'patch' | 'request' | 'head' | 'options'> {
  private api: AxiosInstance;
  private isRedirecting = false;
  
  // Axios HTTP methods
  get!: AxiosInstance['get'];
  post!: AxiosInstance['post'];
  put!: AxiosInstance['put'];
  delete!: AxiosInstance['delete'];
  patch!: AxiosInstance['patch'];
  request!: AxiosInstance['request'];
  head!: AxiosInstance['head'];
  options!: AxiosInstance['options'];

  constructor() {
    this.api = axios.create({
      baseURL: API_URL,
      headers: {
        'Content-Type': 'application/json',
      },
    });

    // Initialize HTTP methods after api is created
    this.get = this.api.get.bind(this.api);
    this.post = this.api.post.bind(this.api);
    this.put = this.api.put.bind(this.api);
    this.delete = this.api.delete.bind(this.api);
    this.patch = this.api.patch.bind(this.api);
    this.request = this.api.request.bind(this.api);
    this.head = this.api.head.bind(this.api);
    this.options = this.api.options.bind(this.api);

    // Request interceptor to add auth token and client info
    this.api.interceptors.request.use(
      (config) => {
        // First try to get token from localStorage
        let token = getSession();

        // Not in localStorage: the cookie is the other place a session is kept, and
        // is what survives a full page load before the app has hydrated.
        if (!token && typeof document !== 'undefined') {
          const cookies = document.cookie.split(';');
          const tokenCookie = cookies.find(c => c.trim().startsWith('token='));
          if (tokenCookie) {
            token = tokenCookie.split('=')[1];
          }
        }

        if (token) {
          config.headers.Authorization = `Bearer ${token}`;
        }

        // Add client info headers
        if (typeof window !== 'undefined') {
          config.headers['X-Client-User-Agent'] = navigator.userAgent;
          config.headers['X-Client-Platform'] = navigator.platform;
          config.headers['X-Client-Language'] = navigator.language;
          config.headers['X-Client-Timezone'] = Intl.DateTimeFormat().resolvedOptions().timeZone;
        }

        // Enable credentials for CORS with cookies
        config.withCredentials = true;

        return config;
      },
      (error) => {
        return Promise.reject(error);
      }
    );

    // Response interceptor to handle success/errors and show toasts
    this.api.interceptors.response.use(
      (response: AxiosResponse<ApiResponse>) => {
        // Show success toast for mutating operations
        const method = response.config.method?.toLowerCase();
        const url = response.config.url || '';

        const shouldShowToast =
          method &&
          SHOW_SUCCESS_TOAST_METHODS.includes(method) &&
          !SKIP_SUCCESS_TOAST_ENDPOINTS.some(endpoint => url.includes(endpoint));

        if (shouldShowToast && response.data?.message && response.data.message !== 'Success') {
          toast.success(response.data.message);
        }

        // Unwrap the data from the standard response format
        // This allows existing code using response.data.xxx to continue working
        if (response.data && typeof response.data === 'object' && 'success' in response.data && 'data' in response.data) {
          response.data = response.data.data;
        }

        return response;
      },
      async (error: AxiosError<ApiResponse>) => {
        // Put the failing fields back into the message.
        //
        // The server's exception filter moves class-validator's per-field
        // messages into `errors` and sets `message` to a bare "Validation
        // failed". Every page reads `data.message`, so the one thing worth
        // knowing — which field the server rejected — was being thrown away, and
        // a save would fail with nothing on screen to act on.
        const data = error.response?.data as (ApiResponse & { errors?: unknown }) | undefined;
        const fieldErrors = Array.isArray(data?.errors) ? (data!.errors as unknown[]) : [];
        if (fieldErrors.length > 0) {
          const detail = fieldErrors
            .map(e => (typeof e === 'string' ? e : JSON.stringify(e)))
            .join('; ');
          data!.message = data?.message && data.message !== 'Validation failed'
            ? `${data.message}: ${detail}`
            : detail;
        }

        // Log error details in development
        if (process.env.NODE_ENV === 'development') {
          console.log('API Error Details:', {
            status: error.response?.status,
            url: error.config?.url,
            message: error.message,
            code: error.code,
          });
        }

        // Handle network errors (backend not reachable)
        if (!error.response) {
          logError(error, 'Network Error - Backend unreachable or CORS issue');
          toast.error('Network error. Please check your connection.');

          // Check if we have no auth token
          const token = getSession();
          if (!token) {
            this.redirectToLogin('No authentication token found');
            return Promise.reject(handleApiError(error));
          }

          // Network error with token - let it bubble up
          return Promise.reject(handleApiError(error));
        }

        // Handle 401 Unauthorized
        if (error.response?.status === 401) {
          // Prevent multiple simultaneous redirects
          if (this.isRedirecting) {
            return Promise.reject(handleApiError(error));
          }

          // Check if we're already on the login page
          if (typeof window !== 'undefined' && window.location.pathname === '/login') {
            const errorMessage = error.response?.data?.message || 'Invalid credentials';
            toast.error(errorMessage);
            return Promise.reject(handleApiError(error));
          }

          // Check if we have URL params indicating we just redirected from login
          const urlParams = new URLSearchParams(window.location.search);
          const hasTokenInUrl = urlParams.has('token');

          if (hasTokenInUrl) {
            // Race condition - tokens are being processed
            // Don't redirect immediately, let the request fail and component can retry
            return Promise.reject(handleApiError(error));
          }

          // Attempt to refresh token before redirecting
          const originalRequest = error.config;
          if (originalRequest && !originalRequest.url?.includes('/auth/refresh')) {
            try {
              // Keys must match auth.ts (socify_access_token / socify_refresh_token),
              // otherwise the refresh token is never found and auto-refresh silently fails.
              const refreshToken =
                localStorage.getItem('socify_refresh_token') ||
                sessionStorage.getItem('socify_refresh_token');
              if (refreshToken) {
                const response = await this.refreshToken(refreshToken);
                if (response.data?.accessToken) {
                  const newAccess = response.data.accessToken;
                  const newRefresh = response.data.refreshToken;
                  // Update stored tokens (both storages)
                  localStorage.setItem('socify_access_token', newAccess);
                  sessionStorage.setItem('socify_access_token', newAccess);
                  if (newRefresh) {
                    localStorage.setItem('socify_refresh_token', newRefresh);
                    sessionStorage.setItem('socify_refresh_token', newRefresh);
                  }
                  // Refresh the auth cookies too, so the middleware (cookie-based)
                  // sees a valid session after the access token was renewed.
                  setAuthCookies(newAccess, newRefresh);

                  // Retry the original request with new token
                  if (originalRequest.headers) {
                    originalRequest.headers.Authorization = `Bearer ${newAccess}`;
                  }
                  return this.api.request(originalRequest);
                }
              }
            } catch (refreshError) {
              // Refresh failed, proceed to logout
              logError(refreshError, 'Token refresh failed');
            }
          }

          // Some pages are reachable without a session and ask who the caller is on
          // purpose, expecting "nobody" as a valid answer. Bouncing those to login is
          // wrong twice over: it throws away the page the person was sent to, and for
          // an invitation there is nothing to log in to until they accept.
          if (this.isPublicPage()) {
            return Promise.reject(handleApiError(error));
          }

          // Token refresh failed or not available - redirect to login
          this.redirectToLogin('Session expired');
          return Promise.reject(handleApiError(error));
        }

        // Handle other errors using centralized error handler
        const apiError = handleApiError(error);
        logError(apiError, `API Error: ${error.config?.url}`);

        // A refused permission is not an error the person can act on, and a page that
        // makes several calls raises one toast per call — three stacked banners saying
        // the same thing. The page itself says what is missing; the toast only adds
        // noise on top of it.
        if (error.response?.status === 403) {
          return Promise.reject(apiError);
        }

        // Show error toast with API message
        const errorMessage = error.response?.data?.message || apiError.message || 'An error occurred';
        toast.error(errorMessage);

        return Promise.reject(apiError);
      }
    );
  }

  /**
   * Pages that work signed out, where a 401 is an answer rather than a failure.
   *
   * Kept in step with PUBLIC_PATHS in proxy.ts: the middleware lets these load without
   * a session, so the client must not undo that by redirecting on the first
   * unauthenticated request the page makes.
   */
  private isPublicPage(): boolean {
    if (typeof window === 'undefined') return false;

    const { pathname } = window.location;

    return (
      pathname.startsWith('/invitations/') ||
      pathname.startsWith('/reset-password') ||
      pathname.startsWith('/forgot-password') ||
      pathname === '/register' ||
      pathname === '/login'
    );
  }

  /**
   * Helper method to redirect to login page
   */
  private redirectToLogin(reason: string): void {
    if (this.isRedirecting) return;

    // Don't redirect if we're on a public page
    const publicPaths = ['/', '/login', '/register', '/pricing', '/features', '/terms', '/privacy', '/about', '/contact', '/blog'];
    const currentPath = typeof window !== 'undefined' ? window.location.pathname : '';
    const isPublicPage = publicPaths.some(path => currentPath === path || currentPath.startsWith(path + '/'));

    if (isPublicPage) {
      // We're on a public page, don't redirect - just fail silently
      if (process.env.NODE_ENV === 'development') {
        console.log(`API auth failed on public page (${currentPath}): ${reason} - not redirecting`);
      }
      return;
    }

    this.isRedirecting = true;

    if (process.env.NODE_ENV === 'development') {
      console.log(`Redirecting to login: ${reason}`);
    }

    // Clear session
    signOut();

    // One origin, so a plain path. This used to strip the organization's subdomain off
    // the hostname to find the login page, which is no longer anywhere else.
    if (typeof window !== 'undefined') {
      window.location.replace('/login');
    }
  }

  // Auth endpoints
  async register(data: {
    accountType: 'company' | 'agency';
    email: string;
    password: string;
    firstName: string;
    lastName: string;
    organizationName: string;
    organizationSlug: string;
    selectedPlan?: string | null;
    planPrice?: number | null;
    billingCycle?: 'monthly' | 'yearly';
    country?: string;
  }) {
    return this.api.post('/auth/register', data);
  }

  /** Step one of signup: validate and email a verification code. */
  async requestRegistrationOtp(data: Record<string, any>) {
    return this.api.post('/auth/register/request-otp', data);
  }

  /** Step two: confirm the code, which is what actually creates the account. */
  async verifyRegistrationOtp(email: string, code: string) {
    return this.api.post('/auth/register/verify-otp', { email, code });
  }

  // Account types (managed by the platform owner, not hardcoded)
  async getSignupAccountTypes() {
    return this.api.get('/account-types');
  }

  async getAllAccountTypes() {
    return this.api.get('/account-types/all');
  }

  async createAccountType(data: Record<string, any>) {
    return this.api.post('/account-types', data);
  }

  async updateAccountType(id: string, data: Record<string, any>) {
    return this.api.patch(`/account-types/${id}`, data);
  }

  async deleteAccountType(id: string) {
    return this.api.delete(`/account-types/${id}`);
  }

  // Organization approval queue
  async getPendingOrganizations(
    params: { page?: number; limit?: number; accountType?: string; status?: string } = {},
  ) {
    return this.api.get('/organizations/pending-approval', { params });
  }

  async approveOrganization(id: string) {
    return this.api.post(`/organizations/${id}/approve`);
  }

  async rejectOrganization(id: string, reason?: string) {
    return this.api.post(`/organizations/${id}/reject`, { reason });
  }

  /** Put an approved or rejected account back under review. */
  async revertOrganizationToPending(id: string) {
    return this.api.post(`/organizations/${id}/revert-to-pending`);
  }

  async checkSlugAvailability(slug: string) {
    return this.api.get('/auth/check-slug', { params: { slug } });
  }

  /**
   * Sign in.
   *
   * No organization is named: an account that belongs to several signs in to its home
   * one and moves with the switcher. That used to come from the subdomain the request
   * arrived on, which meant the same credentials behaved differently per hostname.
   */
  /**
   * `organizationSlug` is the subdomain the sign-in came from: an account that
   * belongs to several organizations signs in to that one when it is a member.
   */
  /** Whether "Continue with Google" is set up, and the client id for its button. */
  /** Status of a data deletion request, by the confirmation code Meta showed. */
  async getDataDeletionStatus(code: string) {
    return this.api.get(`/webhooks/data-deletion/${encodeURIComponent(code)}`);
  }

  async getGoogleAuthConfig() {
    return this.api.get('/auth/google/config');
  }

  /** Sign in with a Google ID token. New people get { needsSignup, signupToken, profile }. */
  async googleSignIn(credential: string, twoFactorCode?: string, organizationSlug?: string) {
    return this.api.post('/auth/google', { credential, twoFactorCode, organizationSlug });
  }

  /** Finish a signup that started with Google; returns a signed-in session. */
  async googleRegister(data: Record<string, unknown>) {
    return this.api.post('/auth/google/register', data);
  }

  async login(email: string, password: string, twoFactorCode?: string, organizationSlug?: string) {
    return this.api.post('/auth/login', { email, password, twoFactorCode, organizationSlug });
  }

  async switchOrganization(organizationId: string) {
    return this.api.post('/auth/switch-organization', { organizationId });
  }

  async getMyOrganizations() {
    return this.api.get('/auth/organizations');
  }

  /**
   * Published posts and their numbers as a CSV. Returned as a blob so the browser
   * can save it rather than render it.
   */
  async exportAnalyticsCsv(
    params: {
      startDate?: string;
      endDate?: string;
      clientId?: string;
      socialAccountId?: string;
      platform?: string;
    } = {},
  ) {
    return this.api.get('/analytics/export', { params, responseType: 'blob' });
  }

  // ---------------------------------------------------------------------------
  // Stock media
  // ---------------------------------------------------------------------------

  async getStockProviders() {
    return this.api.get('/media/stock/providers');
  }

  async searchStockMedia(provider: 'unsplash' | 'giphy', q: string, page = 1) {
    return this.api.get('/media/stock/search', { params: { provider, q, page } });
  }

  /** Lists videos previously uploaded by this company, or scoped to one client for an agency. */
  async getUploadedVideos(params?: { clientId?: string; q?: string }) {
    return this.api.get('/media/stock/uploads', { params });
  }

  /** Copies the asset into your own media storage and returns it as ordinary media. */
  async importStockMedia(data: {
    provider: 'unsplash' | 'giphy';
    url: string;
    downloadTrackingUrl?: string;
    description?: string;
  }) {
    return this.api.post('/media/stock/import', data);
  }

  // ---------------------------------------------------------------------------
  // White-label branding
  // ---------------------------------------------------------------------------

  async getBranding() {
    return this.api.get('/branding');
  }

  async updateBranding(data: {
    productName?: string;
    logoUrl?: string;
    primaryColor?: string;
    accentColor?: string;
    emailFromName?: string;
    emailFromAddress?: string;
    emailFooter?: string;
    customDomain?: string;
    hidePlatformBranding?: boolean;
    // The video brand kit, applied at render time rather than baked into a file.
    videoLogoUrl?: string;
    videoLogoPosition?: string;
    videoLogoOpacity?: number;
    videoFont?: string;
    videoTextColor?: string;
    videoCaptionBackground?: string;
    videoCta?: string;
    videoOutroEnabled?: boolean;
    videoOutroSeconds?: number;
  }) {
    return this.api.patch('/branding', data);
  }

  async getBrandingDns() {
    return this.api.get('/branding/dns');
  }

  /** Branding for a hostname, before anyone has signed in. */
  async getPublicBranding(host: string) {
    return this.api.get('/branding/public', { params: { host } });
  }

  // ---------------------------------------------------------------------------
  // Developer: API keys and outbound webhooks
  // ---------------------------------------------------------------------------

  async getApiKeys() {
    return this.api.get('/developer/keys');
  }

  /** The plaintext key comes back exactly once, in this response. */
  async createApiKey(data: { name: string; scopes?: string[]; expiresAt?: string }) {
    return this.api.post('/developer/keys', data);
  }

  async revokeApiKey(id: string) {
    return this.api.delete(`/developer/keys/${id}`);
  }

  async getWebhookEndpoints() {
    return this.api.get('/developer/webhooks');
  }

  async createWebhookEndpoint(data: { url: string; events?: string[]; description?: string }) {
    return this.api.post('/developer/webhooks', data);
  }

  async testWebhookEndpoint(id: string) {
    return this.api.post(`/developer/webhooks/${id}/test`);
  }

  async deleteWebhookEndpoint(id: string) {
    return this.api.delete(`/developer/webhooks/${id}`);
  }

  async getWebhookEvents() {
    return this.api.get('/developer/events');
  }

  // ---------------------------------------------------------------------------
  // ---- Video generation ----

  /**
   * Music available to put behind a generated video: the shared library and any the
   * organization has uploaded. Each carries its licence, which is shown at the point of
   * choosing — the only moment anyone reads it.
   */
  async getMusicTracks() {
    return this.api.get('/media/music');
  }

  /** Add a track. `license` is required: nobody remembers the terms weeks later. */
  async uploadMusicTrack(form: FormData) {
    return this.api.post('/media/music', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  }

  async deleteMusicTrack(id: string) {
    return this.api.delete(`/media/music/${id}`);
  }

  /**
   * Turn a post's images into a vertical video and attach it.
   *
   * Rendering is synchronous and takes a few seconds per image, so callers should expect
   * to wait rather than poll.
   */
  async generatePostVideo(
    postId: string,
    options: {
      musicTrackId?: string;
      title?: string;
      subtitle?: string;
      callToAction?: string;
    } = {},
  ) {
    return this.api.post(`/posts/${postId}/video`, options, { timeout: 180000 });
  }

  // Content sources: saved hashtag sets and RSS feeds
  // ---------------------------------------------------------------------------

  /** Accounts mentioned in earlier posts, most used first, for the composer's suggestions. */
  async getRecentMentions() {
    return this.api.get('/posts/mentions/recent');
  }

  async getHashtagSets(clientId?: string) {
    return this.api.get('/content-sources/hashtags', {
      params: clientId ? { clientId } : undefined,
    });
  }

  async searchHashtags(q: string, platform?: string) {
    return this.api.get('/content-sources/hashtags/search', {
      params: {
        q,
        ...(platform && platform !== 'all' ? { platform } : {}),
      },
    });
  }

  async createHashtagSet(data: { name: string; hashtags: string[]; clientId?: string }) {
    return this.api.post('/content-sources/hashtags', data);
  }

  async updateHashtagSet(id: string, data: { name?: string; hashtags?: string[]; clientId?: string | null }) {
    return this.api.patch(`/content-sources/hashtags/${id}`, data);
  }

  async deleteHashtagSet(id: string) {
    return this.api.delete(`/content-sources/hashtags/${id}`);
  }

  /** Takes the set into a post and counts the use, so the list orders by usefulness. */
  async useHashtagSet(id: string) {
    return this.api.post(`/content-sources/hashtags/${id}/use`);
  }

  async getFeeds() {
    return this.api.get('/content-sources/feeds');
  }

  async createFeed(data: {
    name: string;
    url: string;
    template?: string;
    categoryId?: string;
    socialAccountIds?: string[];
    maxAgeDays?: number;
  }) {
    return this.api.post('/content-sources/feeds', data);
  }

  async updateFeed(id: string, data: Record<string, any>) {
    return this.api.patch(`/content-sources/feeds/${id}`, data);
  }

  async deleteFeed(id: string) {
    return this.api.delete(`/content-sources/feeds/${id}`);
  }

  async importFeedNow(id: string) {
    return this.api.post(`/content-sources/feeds/${id}/import`);
  }

  async getFeedItems(id: string) {
    return this.api.get(`/content-sources/feeds/${id}/items`);
  }

  // ---------------------------------------------------------------------------
  // Short links and campaign tagging
  // ---------------------------------------------------------------------------

  async getShortLinks() {
    return this.api.get('/links');
  }

  async createShortLink(data: { url: string; label?: string; postId?: string; applyUtm?: boolean }) {
    return this.api.post('/links', data);
  }

  async deleteShortLink(id: string) {
    return this.api.delete(`/links/${id}`);
  }

  async getLinkSettings() {
    return this.api.get('/links/settings/current');
  }

  async updateLinkSettings(data: {
    autoShorten?: boolean;
    autoUtm?: boolean;
    utmSource?: string;
    utmMedium?: string;
    utmCampaign?: string;
    utmContent?: string;
    utmTerm?: string;
  }) {
    return this.api.patch('/links/settings/current', data);
  }

  // ---------------------------------------------------------------------------
  // Content categories: the queue that fills its own slots
  // ---------------------------------------------------------------------------

  async getContentCategories(clientId?: string) {
    return this.api.get('/content-categories', { params: clientId ? { clientId } : {} });
  }

  async createContentCategory(data: {
    name: string;
    description?: string;
    color?: string;
    recycle?: boolean;
    /** Hashtag set applied to posts in this category by default. */
    hashtagCollectionId?: string | null;
    clientId?: string | null;
    slots?: { dayOfWeek: number; timeOfDay: string }[];
  }) {
    return this.api.post('/content-categories', data);
  }

  async updateContentCategory(
    id: string,
    data: Partial<{
      name: string;
      description: string;
      color: string;
      recycle: boolean;
      /** Null clears the set; omitting the field leaves it as it is. */
      hashtagCollectionId: string | null;
      slots: { dayOfWeek: number; timeOfDay: string }[];
    }>,
  ) {
    return this.api.patch(`/content-categories/${id}`, data);
  }

  async deleteContentCategory(id: string) {
    return this.api.delete(`/content-categories/${id}`);
  }

  /** When this organization's posts have done best, shaped as weekly slots. */
  async getBestTimes(params: { socialAccountId?: string; limit?: number } = {}) {
    return this.api.get('/content-categories/best-times', { params });
  }

  async getCategoryQueue(id: string) {
    return this.api.get(`/content-categories/${id}/queue`);
  }

  async addPostToCategory(categoryId: string, postId: string, expiresAt?: string) {
    return this.api.post(`/content-categories/${categoryId}/posts`, { postId, expiresAt });
  }

  async removePostFromQueue(postId: string) {
    return this.api.delete(`/content-categories/posts/${postId}`);
  }

  async fillCategoryQueues() {
    return this.api.post('/content-categories/fill');
  }

  async getPostVariations(postId: string) {
    return this.api.get(`/content-categories/posts/${postId}/variations`);
  }

  async addPostVariation(postId: string, content: string, mediaUrls?: string[]) {
    return this.api.post(`/content-categories/posts/${postId}/variations`, { content, mediaUrls });
  }

  async removePostVariation(postId: string, variationId: string) {
    return this.api.delete(`/content-categories/posts/${postId}/variations/${variationId}`);
  }

  // ---------------------------------------------------------------------------
  // Inbox: comments, direct messages and reviews from every connected account
  // ---------------------------------------------------------------------------

  async getInboxThreads(params: {
    page?: number;
    limit?: number;
    channel?: string;
    platform?: string;
    status?: string;
    unreadOnly?: boolean;
    assignedToMe?: boolean;
    search?: string;
  } = {}) {
    return this.api.get('/inbox/threads', { params });
  }

  async getInboxThread(threadId: string) {
    return this.api.get(`/inbox/threads/${threadId}`);
  }

  /** Which conversation types each platform supports, for explaining what is missing. */
  async getInboxCapabilities() {
    return this.api.get('/inbox/capabilities');
  }

  async getInboxUnread() {
    return this.api.get('/inbox/unread');
  }

  async replyToInboxThread(threadId: string, text: string) {
    return this.api.post(`/inbox/threads/${threadId}/reply`, { text });
  }

  /** Per platform: live (webhook) or checked on a timer, and when it was last checked. */
  async getInboxDelivery() {
    return this.api.get('/inbox/delivery');
  }

  async getInboxAutoReply() {
    return this.api.get('/inbox/auto-reply');
  }

  async updateInboxAutoReply(settings: object) {
    return this.api.patch('/inbox/auto-reply', settings);
  }

  /** Have the AI draft a reply to the latest message. Costs 1 AI credit. */
  async suggestInboxReply(threadId: string) {
    return this.api.post(`/inbox/threads/${threadId}/suggest-reply`);
  }

  /** Try a live-data source for AI replies; returns a preview of what the AI would see. */
  async testInboxKnowledgeSource(source: object) {
    return this.api.post('/inbox/auto-reply/test-source', source);
  }

  /** Stop (paused: true) or resume AI replies for one conversation. */
  async setInboxThreadAiPaused(threadId: string, paused: boolean) {
    return this.api.post(`/inbox/threads/${threadId}/ai-paused`, { paused });
  }

  // Inbox email (IMAP/SMTP mailboxes)
  /** Mailboxes, whether the plan includes email, the mailbox limit and the cost per email. */
  async getEmailAccounts() {
    return this.api.get('/inbox/email/accounts');
  }

  async testEmailAccount(settings: object, accountId?: string) {
    return accountId
      ? this.api.post(`/inbox/email/accounts/${accountId}/test`, settings)
      : this.api.post('/inbox/email/accounts/test', settings);
  }

  async createEmailAccount(settings: object) {
    return this.api.post('/inbox/email/accounts', settings);
  }

  async updateEmailAccount(id: string, patch: object) {
    return this.api.patch(`/inbox/email/accounts/${id}`, patch);
  }

  async deleteEmailAccount(id: string) {
    return this.api.delete(`/inbox/email/accounts/${id}`);
  }

  async syncEmailAccount(id: string) {
    return this.api.post(`/inbox/email/accounts/${id}/sync`);
  }

  /** Import a mailbox's past emails since a day (YYYY-MM-DD); runs in the background. */
  async importEmailHistory(id: string, since: string) {
    return this.api.post(`/inbox/email/accounts/${id}/import`, { since });
  }

  async cancelEmailImport(id: string) {
    return this.api.delete(`/inbox/email/accounts/${id}/import`);
  }
  /** Starts 2-way OAuth sign-in for a mailbox (Microsoft, Google, Zoho, or Yahoo). */
  async getEmailOAuthUrl(
    provider: 'microsoft' | 'google' | 'zoho' | 'yahoo',
    options?: { accountType?: 'm365' | 'personal'; region?: string; returnTo?: string; accountId?: string },
  ) {
    return this.api.get(`/inbox/email/oauth/${provider}/url`, { params: options });
  }

  /** Send a new email; charged to the credit balance. */
  async sendEmail(email: { accountId: string; to: string; subject: string; text: string; leadId?: string }) {
    return this.api.post('/inbox/email/send', email);
  }

  /** An AI-written email from what is known about the lead; spends AI credits. */
  async draftEmail(input: { leadId?: string; threadId?: string; accountId?: string; goal?: string; tone?: string }) {
    return this.api.post('/inbox/email/draft', input);
  }

  /** A lead's conversations: its chat (any channel) and every email with its address. */
  async getLeadActivity(leadId: string) {
    return this.api.get(`/inbox/leads/${leadId}/activity`);
  }

  async getLeadEmails(leadId: string) {
    return this.api.get(`/inbox/leads/${leadId}/emails`);
  }

  // Inbox leads
  async getInboxLeads(params: { status?: string; search?: string; assignedToUserId?: string; page?: number; limit?: number } = {}) {
    return this.api.get('/inbox/leads', { params });
  }

  async createInboxLead(lead: object) {
    return this.api.post('/inbox/leads', lead);
  }

  async updateInboxLead(id: string, patch: object) {
    return this.api.patch(`/inbox/leads/${id}`, patch);
  }

  async deleteInboxLead(id: string) {
    return this.api.delete(`/inbox/leads/${id}`);
  }

  async exportInboxLeads(status?: string) {
    return this.api.get('/inbox/leads/export', { params: status ? { status } : {}, responseType: 'blob' });
  }

  async getInboxLeadSettings() {
    return this.api.get('/inbox/leads/settings');
  }

  async updateInboxLeadSettings(settings: {
    autoCapture?: boolean;
    ignored?: string[];
    /** The pipeline, in order; stages without a key are new. */
    stages?: Array<{ key?: string; label: string; color?: string; kind?: 'open' | 'won' | 'lost' }>;
    /** Workflows from the automation canvas: a trigger, then conditions and actions joined by arrows. */
    flows?: Array<{
      id: string;
      name: string;
      enabled: boolean;
      nodes: Array<{ id: string; type: string; kind: string; config: Record<string, unknown>; x: number; y: number }>;
      edges: Array<{ from: string; to: string }>;
    }>;
    /** Where leads in removed stages go. */
    moveRemovedTo?: string;
  }) {
    return this.api.patch('/inbox/leads/settings', settings);
  }

  /** The lead saved from a conversation ({ lead: null } if none). */
  async getThreadLead(threadId: string) {
    return this.api.get(`/inbox/threads/${threadId}/lead`);
  }

  /** Save a conversation as a lead, filled in from the chat. */
  async saveThreadAsLead(threadId: string) {
    return this.api.post(`/inbox/threads/${threadId}/lead`);
  }

  async dismissInboxSuggestion(threadId: string) {
    return this.api.delete(`/inbox/threads/${threadId}/suggestion`);
  }

  async deleteInboxMessage(messageId: string) {
    return this.api.delete(`/inbox/messages/${messageId}`);
  }

  async markInboxThreadRead(threadId: string) {
    return this.api.patch(`/inbox/threads/${threadId}/read`);
  }

  async setInboxThreadStatus(threadId: string, status: 'open' | 'pending' | 'closed') {
    return this.api.patch(`/inbox/threads/${threadId}/status`, { status });
  }

  async assignInboxThread(threadId: string, userId: string | null) {
    return this.api.patch(`/inbox/threads/${threadId}/assign`, { userId });
  }

  // Ads: what has been spent, and putting budget behind a published post.
  async getAdAccounts() {
    return this.api.get('/ads/accounts');
  }

  async getAdCampaigns(adAccountId: string, datePreset = 'last_30d') {
    return this.api.get('/ads/campaigns', { params: { adAccountId, datePreset } });
  }

  async setCampaignStatus(campaignId: string, paused: boolean) {
    return this.api.patch(`/ads/campaigns/${campaignId}/status`, { paused });
  }

  async getAdSettings() {
    return this.api.get('/ads/settings');
  }

  async updateAdSettings(data: {
    currency?: string | null;
    dailyLimit?: number | null;
    monthlyLimit?: number | null;
    maxCampaignDailyBudget?: number | null;
    aiMayLaunch?: boolean;
  }) {
    return this.api.patch('/ads/settings', data);
  }

  async getAdActions(limit = 50) {
    return this.api.get('/ads/actions', { params: { limit } });
  }

  async searchAdTargeting(type: 'interest' | 'country' | 'city', q: string) {
    return this.api.get('/ads/targeting/search', { params: { type, q } });
  }

  async createAdCampaign(data: Record<string, any>) {
    return this.api.post('/ads/campaigns', data);
  }

  async launchAdCampaign(campaignId: string) {
    return this.api.post(`/ads/campaigns/${campaignId}/launch`);
  }

  async updateAdBudget(campaignId: string, data: { dailyBudget?: number; lifetimeBudget?: number }) {
    return this.api.patch(`/ads/campaigns/${campaignId}/budget`, data);
  }

  // Editing posts after they are live, where the platform allows it.
  async getPublishedEditOptions(postId: string) {
    return this.api.get(`/posts/${postId}/published`);
  }

  async editPublishedPost(postId: string, postPlatformId: string, data: { text?: string; title?: string; link?: string }) {
    return this.api.patch(`/posts/${postId}/published/${postPlatformId}`, data);
  }

  async getAdsOverview(range = 'last_30d') {
    return this.api.get('/ads/overview', { params: { range } });
  }

  // Google, TikTok, LinkedIn, Pinterest and Snapchat ads.
  async getAdPlatforms() {
    return this.api.get('/ads/platforms');
  }

  async connectAdPlatform(platform: string) {
    return this.api.post(`/ads/platforms/${platform}/connect`);
  }

  async disconnectAdPlatform(platform: string) {
    return this.api.delete(`/ads/platforms/${platform}`);
  }

  async getPlatformAdAccounts(platform: string) {
    return this.api.get(`/ads/platforms/${platform}/accounts`);
  }

  async getPlatformCampaigns(platform: string, accountId: string, range = 'last_30d') {
    return this.api.get(`/ads/platforms/${platform}/accounts/${encodeURIComponent(accountId)}/campaigns`, { params: { range } });
  }

  async createPlatformCampaign(platform: string, data: Record<string, any>) {
    return this.api.post(`/ads/platforms/${platform}/campaigns`, data);
  }

  async setPlatformCampaignStatus(platform: string, accountId: string, campaignId: string, active: boolean) {
    return this.api.post(
      `/ads/platforms/${platform}/accounts/${encodeURIComponent(accountId)}/campaigns/${campaignId}/${active ? 'launch' : 'pause'}`,
    );
  }

  async updatePlatformCampaignBudget(platform: string, accountId: string, campaignId: string, dailyBudget: number) {
    return this.api.patch(`/ads/platforms/${platform}/accounts/${encodeURIComponent(accountId)}/campaigns/${campaignId}/budget`, {
      dailyBudget,
    });
  }

  async boostPost(data: {
    postId: string;
    adAccountId: string;
    dailyBudget: number;
    days: number;
    targeting?: { countries?: string[]; ageMin?: number; ageMax?: number };
  }) {
    return this.api.post('/ads/boost', data);
  }

  /** Instagram accounts reachable through a connected Facebook page. */
  async getInstagramViaFacebook() {
    return this.api.get('/social-accounts/instagram/via-facebook');
  }

  /** Connect an Instagram account through the Facebook page that owns it. */
  async connectInstagramViaFacebook(pageId: string, clientId?: string) {
    return this.api.post('/social-accounts/instagram/via-facebook', { pageId, clientId });
  }

  /** Record this channel's audience figures now, rather than waiting for the nightly job. */
  async captureAccountSnapshot(socialAccountId: string) {
    return this.api.post(`/social-accounts/${socialAccountId}/snapshot`);
  }

  /** One channel's follower history, with the window before it to compare against. */
  async getAccountFollowers(socialAccountId: string, days: number) {
    return this.api.get(`/social-accounts/${socialAccountId}/followers`, { params: { days } });
  }

  /** One connected account's posts, in a given status. */
  async getAccountPosts(socialAccountId: string, status: string) {
    return this.api.get('/posts', { params: { socialAccountId, status } });
  }

  async syncInbox(since?: string, platform?: string) {
    return this.api.post('/inbox/sync', {
      ...(since ? { since } : {}),
      ...(platform ? { platform } : {}),
    });
  }

  async resendInvitation(userId: string) {
    return this.api.post(`/users/${userId}/resend-invitation`);
  }

  /**
   * Re-send an invitation nobody has answered yet. Addressed by membership id:
   * an invitee with no account has no user id to address.
   */
  async resendPendingInvitation(membershipId: string) {
    return this.api.post(`/users/invitations/${membershipId}/resend`);
  }

  async forgotPassword(email: string) {
    return this.api.post('/auth/forgot-password', { email });
  }

  async resetPassword(token: string, newPassword: string) {
    return this.api.post('/auth/reset-password', { token, newPassword });
  }

  async logout() {
    return this.api.post('/auth/logout');
  }

  async refreshToken(refreshToken: string) {
    return this.api.post('/auth/refresh', { refreshToken });
  }

  // async getMe() {
  //   return this.api.post('/auth/me');
  // }

  // User endpoints
  async getMe() {
    return this.api.get('/auth/me');
  }

  async getUsers() {
    return this.api.get('/users');
  }

  // Dashboard overview (real aggregated stats)
  async getDashboard(clientId?: string) {
    return this.api.get('/analytics/dashboard', {
      params: clientId ? { clientId } : undefined,
    });
  }

  // Login sessions / devices
  async getSessions() {
    return this.api.get('/auth/sessions');
  }

  async revokeSession(sessionId: string) {
    return this.api.delete(`/auth/sessions/${sessionId}`);
  }

  async revokeAllOtherSessions() {
    return this.api.delete('/auth/sessions/others');
  }

  // Your own activity history
  async getActivity(params: { page?: number; limit?: number } = {}) {
    return this.api.get('/activity', { params });
  }

  // What happened in the workspace you are in (workspace admins)
  async getTeamActivity(params: { page?: number; limit?: number; userId?: string; category?: string; from?: string; to?: string } = {}) {
    return this.api.get('/activity/organization', { params });
  }

  async getTeamActivityPeople() {
    return this.api.get('/activity/organization/people');
  }

  async exportTeamActivity(params: { userId?: string; category?: string; from?: string; to?: string } = {}) {
    return this.api.get('/activity/organization/export', { params, responseType: 'blob' });
  }

  // AI content generation
  /** Whether a provider is configured, which models, and what each modality costs. */
  async getAiStatus() {
    return this.api.get('/ai/status');
  }

  /** The brand parameters applied to every generation. */
  async getAiProfile(clientId?: string) {
    return this.api.get('/ai/profile', {
      params: clientId ? { clientId } : undefined,
    });
  }

  async updateAiProfile(data: Record<string, unknown>, clientId?: string) {
    return this.api.put('/ai/profile', data, {
      params: clientId ? { clientId } : undefined,
    });
  }

  /** Spends credits. Returns the generation, its outputs and its token usage. */
  async generateAiContent(data: {
    modality: 'text' | 'image' | 'video' | 'enhance';
    sourceImageUrl?: string;
    enhancement?: 'upscale' | 'denoise' | 'remove_background' | 'relight' | 'outpaint';
    prompt: string;
    variants?: number;
    categoryId?: string;
    clientId?: string;
    platform?: string;
    size?: string;
    language?: string;
    templateId?: string;
  }) {
    return this.api.post('/ai/generate', data);
  }

  /** One generation, for polling a submission to completion. */
  async getAiGeneration(id: string) {
    return this.api.get(`/ai/generations/${id}`);
  }

  // Post templates: the visual recipes that keep generated posts on brand.
  async getAiTemplates() {
    return this.api.get('/ai/templates');
  }

  async createAiTemplate(data: Record<string, any>) {
    return this.api.post('/ai/templates', data);
  }

  async updateAiTemplate(id: string, data: Record<string, any>) {
    return this.api.put(`/ai/templates/${id}`, data);
  }

  async deleteAiTemplate(id: string) {
    return this.api.delete(`/ai/templates/${id}`);
  }

  /**
   * Read the organisation's website and published posts to work out its brand.
   * Saves the logo and colours it finds; returns the rest as a draft.
   */
  async learnAiBrand(data?: { clientId?: string; websiteUrl?: string }) {
    return this.api.post('/ai/brand/learn', data ?? {});
  }

  /**
   * Every generated image, as usable URLs. The first call after an upgrade is
   * slower: anything still held inline is moved into storage as it is read.
   */
  async getAiImages(limit = 24) {
    return this.api.get('/ai/images', { params: { limit } });
  }

  async getAiGenerations(limit = 25) {
    return this.api.get('/ai/generations', { params: { limit } });
  }

  /** Credits and tokens spent, for the usage panel. */
  async getAiUsage(days = 30) {
    return this.api.get('/ai/usage', { params: { days } });
  }

  // ---- AI Credits wallet & per-account AI training / composer ----

  /** Cached; refreshed when the server pushes `org:changed` for credits. */
  async getAiCredits() {
    return cachedResponse(LIVE_KEYS.aiCredits, () => this.fetchAiCredits());
  }

  /** Always hits the network. For query functions; everything else uses getAiCredits. */
  async fetchAiCredits() {
    return this.api.get('/ai/credits');
  }

  async purchaseAiCredits(data: {
    packId?: 'starter_50' | 'growth_150' | 'pro_500' | 'scale_1500';
    platformCredits?: number;
  }) {
    return this.api.post('/ai/credits/purchase', data);
  }

  async getAccountAiProfile(accountId: string) {
    return this.api.get(`/ai/accounts/${accountId}/profile`);
  }

  async updateAccountAiProfile(accountId: string, data: Record<string, any>) {
    return this.api.put(`/ai/accounts/${accountId}/profile`, data);
  }

  async trainAccountAi(
    accountId: string,
    data?: { notes?: string; sampleCaptions?: string[] },
  ) {
    return this.api.post(`/ai/accounts/${accountId}/train`, data ?? {}, { timeout: 120000 });
  }

  /** Past AI compose results (caption, title, hashtags, first comment) to reuse. */
  async getAiComposeHistory(params: { limit?: number; q?: string; offset?: number } = {}) {
    return this.api.get('/ai/compose-history', { params });
  }

  async deleteAiComposeHistory(id: string) {
    return this.api.delete(`/ai/compose-history/${id}`);
  }

  async composePostWithAi(data: {
    prompt?: string;
    existingCaption?: string;
    mode?:
      | 'generate'
      | 'rephrase'
      | 'improve'
      | 'shorten'
      | 'elaborate'
      | 'engaging'
      | 'professional'
      | 'casual'
      | 'hashtags';
    captionType?:
      | 'auto'
      | 'storytelling'
      | 'promotional'
      | 'educational'
      | 'funny'
      | 'engagement'
      | 'announcement'
      | 'minimal';
    contentType?: string;
    socialAccountIds?: string[];
    clientId?: string;
    tailorPerAccount?: boolean;
    mediaImages?: string[];
    mediaUrls?: string[];
    mediaMeta?: {
      kind?: 'image' | 'video' | 'carousel';
      fileName?: string;
      durationSeconds?: number;
      count?: number;
    };
  }) {
    return this.api.post('/ai/compose-post', data, { timeout: 120000 });
  }

  // AI assistant. Anything it proposes waits for an explicit confirm.
  async sendAiChatMessage(data: { conversationId?: string; message: string }) {
    return this.api.post('/ai/chat/messages', data);
  }

  async getAiConversations() {
    return this.api.get('/ai/chat/conversations');
  }

  async getAiConversation(id: string) {
    return this.api.get(`/ai/chat/conversations/${id}`);
  }

  async confirmAiAction(id: string) {
    return this.api.post(`/ai/chat/actions/${id}/confirm`);
  }

  /** Run it, and stop asking about that tool from now on. */
  async alwaysAllowAiAction(id: string) {
    return this.api.post(`/ai/chat/actions/${id}/always-allow`);
  }

  async rejectAiAction(id: string) {
    return this.api.post(`/ai/chat/actions/${id}/reject`);
  }

  // Security: password, session timeout, 2FA
  /**
   * `accessToken` is for the forced change at first login, where the session is
   * deliberately not stored yet — pass it so the request is still authenticated.
   */
  async changePassword(
    data: { currentPassword: string; newPassword: string },
    accessToken?: string,
  ) {
    return this.api.post(
      '/auth/change-password',
      data,
      accessToken ? { headers: { Authorization: `Bearer ${accessToken}` } } : undefined,
    );
  }

  // ============ EMAIL LOG (platform admin, read-only) ============

  // ============ EMAIL ADDRESSES ============
  //
  // The primary address is the sign-in address; the rest are verified contact
  // addresses. Every mutation returns the whole list, so the caller replaces
  // its state rather than patching it.

  async getMyEmails() {
    return this.api.get('/users/me/emails');
  }

  async addMyEmail(data: { email: string; label?: string; intent?: 'contact' | 'primary' }) {
    return this.api.post('/users/me/emails', data);
  }

  async resendEmailVerification(id: string) {
    return this.api.post(`/users/me/emails/${id}/resend`);
  }

  async setPrimaryEmail(id: string) {
    return this.api.post(`/users/me/emails/${id}/primary`);
  }

  async removeMyEmail(id: string) {
    return this.api.delete(`/users/me/emails/${id}`);
  }

  /** Public — the emailed token is the only credential. */
  async verifyEmailToken(token: string) {
    return this.api.post('/emails/verify', { token });
  }

  async getSecuritySettings() {
    return this.api.get('/auth/security-settings');
  }

  async updateSecuritySettings(data: { sessionTimeoutMinutes: number }) {
    return this.api.patch('/auth/security-settings', data);
  }

  // Per-user notification preferences
  async getNotificationPreferences() {
    return this.api.get('/notifications/preferences');
  }

  async updateNotificationPreferences(prefs: Record<string, boolean>) {
    return this.api.put('/notifications/preferences', prefs);
  }

  async setup2FA() {
    return this.api.post('/auth/2fa/setup');
  }

  async enable2FA(code: string) {
    return this.api.post('/auth/2fa/enable', { code });
  }

  async disable2FA(code: string) {
    return this.api.post('/auth/2fa/disable', { code });
  }

  async getUser(id: string) {
    return this.api.get(`/users/${id}`);
  }

  async getUsersByOrganization(organizationId: string) {
    return this.api.get(`/users/organization/${organizationId}`);
  }

  // ---- Answering an invitation ----
  //
  // Public on purpose: the recipient may have no account yet, and will not be signed in
  // when they open the link from their email. The token is the credential.

  /** Withdraw an invitation nobody has answered. Addressed by the membership's id. */
  async cancelInvitation(membershipId: string) {
    return this.api.delete(`/users/invitations/${membershipId}`);
  }

  /** What an invitation link is offering, before anyone commits to an answer. */
  async previewInvitation(token: string) {
    return this.api.get(`/invitations/${token}`);
  }

  /** Accept, for somebody who already has an account. */
  async acceptInvitation(token: string) {
    return this.api.post(`/invitations/${token}/accept`);
  }

  /** Accept and create the account at the same time, with details they choose. */
  async acceptInvitationAsNewUser(
    token: string,
    details: { firstName: string; lastName: string; password: string },
  ) {
    return this.api.post(`/invitations/${token}/accept-new`, details);
  }

  /** Decline. The inviter is told either way. */
  async rejectInvitation(token: string) {
    return this.api.post(`/invitations/${token}/reject`);
  }

  /**
   * Invite an address to an organization.
   *
   * Only the address and the role: the invitee gives their own name and chooses their
   * own password when they accept, so there is nothing for the inviter to guess.
   * `roleId` names the organization's own role row, which is what lets a custom role
   * be invited into rather than the built-in one it is based on.
   */
  async inviteUser(data: {
    email: string;
    role: string;
    roleId?: string;
    organizationId?: string;
  }) {
    return this.api.post('/users/invite', data);
  }

  async updateMe(data: { firstName?: string; lastName?: string; avatarUrl?: string }) {
    return this.api.patch('/users/me', data);
  }

  async updateUser(id: string, data: any) {
    return this.api.patch(`/users/${id}`, data);
  }

  async deleteUser(id: string) {
    return this.api.delete(`/users/${id}`);
  }

  async getUserRemovalImpact(id: string) {
    return this.api.get(`/users/${id}/removal-impact`);
  }

  // Organization endpoints
  async getOrganization() {
    return this.api.get('/organizations/current');
  }

  async getOrganizationBySlug(slug: string) {
    return this.api.get(`/organizations/by-slug/${slug}`);
  }

  async checkOrganizationExists(slug: string) {
    return this.api.get('/organizations/check-exists', { params: { slug } });
  }

  async updateOrganization(data: any) {
    return this.api.patch('/organizations/current', data);
  }

  // Client endpoints (for agencies)
  async getClients() {
    return requestDeduplicator.deduplicate('get-clients', () =>
      this.api.get('/clients')
    );
  }

  async getClient(clientId: string) {
    return requestDeduplicator.deduplicate(`get-client-${clientId}`, () =>
      this.api.get(`/clients/${clientId}`)
    );
  }

  async getClientBySlug(slug: string) {
    return requestDeduplicator.deduplicate(`get-client-slug-${slug}`, () =>
      this.api.get(`/clients/slug/${slug}`)
    );
  }

  async createClient(data: {
    name: string;
    email?: string;
    phone?: string;
    companyName?: string;
    industry?: string;
    website?: string;
    logoUrl?: string;
    address?: string;
    city?: string;
    state?: string;
    zipCode?: string;
    country?: string;
    panOrVatNumber?: string;
    notes?: string;
  }) {
    return this.api.post('/clients', data);
  }

  async updateClient(clientId: string, data: any) {
    return this.api.patch(`/clients/${clientId}`, data);
  }

  async deleteClient(clientId: string) {
    return this.api.delete(`/clients/${clientId}`);
  }

  async deactivateClient(clientId: string) {
    return this.api.post(`/clients/${clientId}/deactivate`);
  }

  async activateClient(clientId: string) {
    return this.api.post(`/clients/${clientId}/activate`);
  }

  async getClientTeamMembers(clientId: string) {
    return this.api.get(`/clients/${clientId}/team-members`);
  }

  async assignClientTeamMember(
    clientId: string,
    userId: string,
    accessRole: 'manager' | 'editor' | 'viewer' = 'editor',
  ) {
    return this.api.post(`/clients/${clientId}/team-members`, { userId, accessRole });
  }

  async updateClientTeamMemberRole(
    clientId: string,
    userId: string,
    accessRole: 'manager' | 'editor' | 'viewer',
  ) {
    return this.api.patch(`/clients/${clientId}/team-members/${userId}`, { accessRole });
  }

  async removeClientTeamMember(clientId: string, userId: string) {
    return this.api.delete(`/clients/${clientId}/team-members/${userId}`);
  }

  // Posts endpoints
  async getPosts(params?: any) {
    const key = `get-posts-${JSON.stringify(params || {})}`;
    return requestDeduplicator.deduplicate(key, () =>
      this.api.get('/posts', { params })
    );
  }

  async getPost(id: string) {
    return requestDeduplicator.deduplicate(`get-post-${id}`, () =>
      this.api.get(`/posts/${id}`)
    );
  }

  async createPost(data: any) {
    return this.api.post('/posts', data);
  }

  /** Open jobs the signed-in creator was hired for in this workspace, to tag a post with. */
  /** Creator marketplace jobs: not part of the self-hosted edition, so never any. */
  async getOpenEngagementsForPost(): Promise<{ data: Array<{ id: string; title: string | null }> }> {
    return { data: [] };
  }

  /** Not part of the self-hosted edition; kept so the composer compiles. */
  async markEngagementDeliveredFromWorkspace(_id: string): Promise<void> {}

  async updatePost(id: string, data: any) {
    return this.api.patch(`/posts/${id}`, data);
  }

  async deletePost(id: string) {
    return this.api.delete(`/posts/${id}`);
  }

  async publishPostNow(id: string, options?: { background?: boolean }) {
    return this.api.post(
      `/posts/${id}/publish`,
      undefined,
      options?.background ? { params: { background: 'true' } } : undefined,
    );
  }

  async retryFailedPlatforms(postId: string, options?: { background?: boolean }) {
    return this.api.post(
      `/posts/${postId}/retry-failed`,
      undefined,
      options?.background ? { params: { background: 'true' } } : undefined,
    );
  }

  async retryFailedPlatform(
    postId: string,
    postPlatformId: string,
    options?: { background?: boolean },
  ) {
    return this.api.post(
      `/posts/${postId}/platforms/${postPlatformId}/retry`,
      undefined,
      options?.background ? { params: { background: 'true' } } : undefined,
    );
  }

  async repostPost(
    postId: string,
    data: {
      socialAccountIds: string[];
      mode?: 'now' | 'schedule' | 'draft';
      scheduledFor?: string;
      timezone?: string;
      title?: string;
      content?: string;
      pinterestBoardId?: string;
    },
    options?: { background?: boolean },
  ) {
    return this.api.post(
      `/posts/${postId}/repost`,
      data,
      options?.background ? { params: { background: 'true' } } : undefined,
    );
  }

  // async schedulePost(id: string, scheduleData: any) {
  //   return this.api.post(`/posts/${id}/schedule`, scheduleData);
  // }

  // Social Accounts endpoints

  async getSocialAccountsByClient(clientId: string) {
    return requestDeduplicator.deduplicate(`get-social-accounts-client-${clientId}`, () =>
      this.api.get(`/social-accounts/client/${clientId}`)
    );
  }

  /**
   * The permissions each platform is actually asked for at its consent screen.
   *
   * Deduplicated and cached by the caller: the answer only changes when the backend's
   * environment does, and the connect dialog would otherwise refetch it per open.
   */
  /**
   * Which metrics each platform does not report, and why.
   *
   * Cached: it describes the platforms themselves, so it is the same for every
   * organization and changes only when an adapter does.
   */
  async getMetricSupport() {
    return requestDeduplicator.deduplicate('get-metric-support', () =>
      this.api.get('/analytics/metric-support')
    );
  }

  async getPlatformScopes() {
    return requestDeduplicator.deduplicate('get-platform-scopes', () =>
      this.api.get('/social-accounts/platforms/scopes')
    );
  }

  async getOAuthUrl(
    platform: string,
    organizationId?: string,
    clientId?: string,
    mode?: 'personal' | 'community',
    handle?: string,
  ) {
    return this.api.get(`/social-accounts/${platform}/oauth-url`, {
      params: {
        organizationId,
        clientId,
        ...(mode ? { mode } : {}),
        ...(handle ? { handle } : {}),
      },
    });
  }

  async postToSocialAccounts(data: {
    accountIds: string[];
    content: string;
    mediaUrls?: string[];
    organizationId?: string;
  }) {
    return this.api.post('/social-accounts/post', data);
  }

  // Analytics endpoints
  async getAnalytics(params?: any) {
    const key = `get-analytics-${JSON.stringify(params || {})}`;
    return requestDeduplicator.deduplicate(key, () =>
      this.api.get('/analytics', { params })
    );
  }

  async getPostAnalytics(postId: string) {
    return requestDeduplicator.deduplicate(`get-post-analytics-${postId}`, () =>
      this.api.get(`/analytics/posts/${postId}`)
    );
  }

  async syncPlatformPosts(accountId: string, data?: { days?: number }) {
    return this.api.post(`/social-accounts/${accountId}/sync-posts`, data);
  }

  async syncSocialAccount(accountId: string) {
    return this.api.post(`/social-accounts/${accountId}/sync`);
  }

  /**
   * What is left of today's channel-refresh allowance. The scheduled runs and
   * the manual button share it, so this is the ceiling for both.
   */
  async getSyncQuota() {
    return this.api.get('/social-accounts/sync/quota');
  }

  // Media endpoints

  /**
   * Read a stored file back as bytes.
   *
   * Goes through the backend rather than straight at the storage URL: that host
   * is a different origin and sends no CORS headers, so a direct fetch is
   * refused even though the same URL renders fine in an <img>.
   */
  async fetchMediaBlob(url: string) {
    return this.api.get('/media/proxy', {
      params: { url },
      responseType: 'blob',
    });
  }

  // ---------------------------------------------------------------------------
  // Finding music online
  // ---------------------------------------------------------------------------

  async getAudioProviders() {
    return this.api.get('/media/audio/providers');
  }

  async searchAudio(provider: string, q: string, page = 1) {
    return this.api.get('/media/audio/search', { params: { provider, q, page } });
  }

  /** Copies a found track into the organization's own library. */
  async importAudio(provider: string, track: Record<string, unknown>) {
    return this.api.post('/media/audio/import', { provider, track });
  }

  // ---------------------------------------------------------------------------
  // Video templates — a saved set of editor settings.
  // ---------------------------------------------------------------------------

  async getVideoTemplates(clientId?: string) {
    return this.api.get('/media/templates', { params: clientId ? { clientId } : {} });
  }

  async createVideoTemplate(body: {
    name: string;
    clientId?: string;
    settings: Record<string, unknown>;
    previewUrl?: string;
  }) {
    return this.api.post('/media/templates', body);
  }

  async updateVideoTemplate(
    id: string,
    body: { name?: string; settings?: Record<string, unknown>; previewUrl?: string },
  ) {
    return this.api.post(`/media/templates/${id}`, body);
  }

  async deleteVideoTemplate(id: string) {
    return this.api.delete(`/media/templates/${id}`);
  }

  /** Whether this server can transcribe at all — captions are opt-in per install. */
  async getCaptionsStatus() {
    return this.api.get('/media/captions/status');
  }

  /** Speech to editable cues. Costs money per run, so it is never automatic. */
  /** Clean up a clip's sound; returns a new audio file of the same length. */
  async enhanceAudio(url: string, mode: 'denoise' | 'voice') {
    return this.api.post('/media/audio/enhance', { url, mode }, { timeout: 10 * 60_000 });
  }

  /** Ask the editor's AI to turn a request into actions on the selected clip. */
  async videoAssistant(instruction: string, context: unknown) {
    return this.api.post('/media/video/assistant', { instruction, context }, { timeout: 60_000 });
  }

  /** Tell the person what the editor AI replied and did (in-app, push and email). */
  async videoAssistantReport(report: {
    request: string;
    reply: string;
    done: string[];
    failed: string[];
    status: 'done' | 'error';
    projectId?: string;
    projectName?: string;
  }) {
    return this.api.post('/media/video/assistant/report', report);
  }

  /** Colour settings for a described look ("warm golden hour"). */
  async colourLook(prompt: string) {
    return this.api.post('/media/video/look', { prompt });
  }

  async transcribeCaptions(url: string, language?: string) {
    return this.api.post('/media/captions/transcribe', { url, language });
  }

  async translateCaptions(cues: { start: number; end: number; text: string }[], language: string) {
    return this.api.post('/media/captions/translate', { cues, language });
  }

  async burnCaptions(
    url: string,
    cues: { start: number; end: number; text: string }[],
    style?: Record<string, unknown>,
    /** Per-word timings, needed only for the karaoke style. */
    words?: { start: number; end: number; text: string }[],
  ) {
    return this.api.post('/media/captions/burn', { url, cues, style, words });
  }

  /** The shapes a video can be cut to, and the region each platform's UI covers. */
  async getVideoFormats() {
    return this.api.get('/media/video/formats');
  }

  async uploadMedia(file: File) {
    const formData = new FormData();
    formData.append('file', file);
    return this.api.post('/media/upload', formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    });
  }

  // ============ SOCIAL SETS ============

  /** Saved groups of accounts that are posted to together. */
  async getSocialSets(clientId?: string) {
    return this.api.get('/social-sets', { params: { clientId: clientId || undefined } });
  }

  async createSocialSet(body: { name: string; color?: string; emoji?: string | null; accountIds: string[]; clientId?: string | null }) {
    return this.api.post('/social-sets', body);
  }

  async updateSocialSet(id: string, body: { name?: string; color?: string; emoji?: string | null; accountIds?: string[] }) {
    return this.api.patch(`/social-sets/${id}`, body);
  }

  async deleteSocialSet(id: string) {
    return this.api.delete(`/social-sets/${id}`);
  }

  async reorderSocialSets(ids: string[]) {
    return this.api.patch('/social-sets/order', { ids });
  }

  // ============ MEDIA STUDIO ============

  /** Files in the workspace library, filtered by collection, tag, search text or kind. */
  async getLibraryAssets(params?: { collection?: string; tag?: string; q?: string; kind?: string; limit?: number }) {
    return this.api.get('/media/library', { params });
  }

  async getLibrarySummary() {
    return this.api.get('/media/library/summary');
  }

  async updateLibraryAssets(body: {
    ids: string[];
    name?: string;
    collection?: string | null;
    tags?: string[];
    addTags?: string[];
  }) {
    return this.api.patch('/media/library', body);
  }

  async renameLibraryCollection(from: string, to: string | null) {
    return this.api.patch('/media/library/collections', { from, to });
  }

  /** Upload straight into the library, optionally into a collection. */
  private uploadModeCache: Promise<{ direct: boolean; maxVideoBytes: number; maxProxyBytes: number }> | null = null;

  /** Whether large files go straight to storage (R2) or through the server. Asked once. */
  async getUploadMode() {
    if (!this.uploadModeCache) {
      this.uploadModeCache = this.api
        .get('/media/upload-mode')
        .then((res: any) => res.data)
        .catch(() => {
          this.uploadModeCache = null;
          return { direct: false, maxVideoBytes: 500 * 1024 * 1024, maxProxyBytes: 100 * 1024 * 1024 };
        });
    }
    return this.uploadModeCache!;
  }

  /**
   * Upload a file into the media library.
   *
   * Images and video go straight to storage when R2 is configured (the bytes never
   * pass through our server, so big videos are fast and limited to 500 MB). Without
   * R2 (local development) large files go through `upload-large` instead.
   */
  async uploadToLibrary(
    file: File | Blob,
    name: string,
    collection?: string | null,
    onProgress?: (fraction: number) => void,
  ) {
    const mode = await this.getUploadMode();
    const mimeType = file.type || 'application/octet-stream';
    const isMedia = mimeType.startsWith('image/') || mimeType.startsWith('video/');
    const progress = onProgress
      ? (e: any) => e.total && onProgress(Math.min(1, e.loaded / e.total))
      : undefined;

    if (file.size > mode.maxVideoBytes) {
      throw new Error(`That file is larger than the ${Math.round(mode.maxVideoBytes / 1024 / 1024)} MB limit.`);
    }

    if (mode.direct && isMedia) {
      const signed: any = (await this.api.post('/media/upload-url', { fileName: name, mimeType, sizeBytes: file.size })).data;
      await axios.put(signed.uploadUrl, file, {
        headers: signed.headers || { 'Content-Type': mimeType },
        onUploadProgress: progress,
        timeout: 0,
      });
      return this.api.post('/media/confirm', { key: signed.key, name, collection: collection || undefined });
    }

    const formData = new FormData();
    if (collection) formData.append('collection', collection);
    formData.append('file', file, name);
    const route = !mode.direct && file.size > 95 * 1024 * 1024 ? '/media/upload-large' : '/media/upload';
    return this.api.post(route, formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: 0,
      onUploadProgress: progress,
    });
  }

  /** Render a video editor project on the server; the result is saved to the library. */
  async renderVideo(project: any, collection = 'Edited videos') {
    return this.api.post('/media/video/render', { project, collection }, { timeout: 1800000 });
  }

  async deleteLibraryFile(url: string) {
    return this.api.delete('/media/file', { params: { url } });
  }

  /** Keep only these ranges of a video (or, with none, convert it to MP4). */
  async cutVideo(sourceUrl: string, keep: { start: number; end: number }[], collection?: string) {
    return this.api.post('/media/video/cut', { sourceUrl, keep, collection }, { timeout: 900000 });
  }

  async getMediaLibrary(params?: any) {
    return this.api.get('/media', { params });
  }

  // ============ COMPETITORS ============

  // Which platforms publish enough for a competitor to be tracked at all.
  async getCompetitorPlatforms() {
    return this.api.get('/competitors/platforms');
  }

  async getCompetitors(clientId?: string) {
    return this.api.get('/competitors', { params: { clientId } });
  }

  async getCompetitorComparison(params?: {
    days?: number;
    clientId?: string;
    from?: string;
    to?: string;
  }) {
    return this.api.get('/competitors/comparison', { params });
  }

  async addCompetitor(data: { platform: string; handle: string; clientId?: string }) {
    return this.api.post('/competitors', data);
  }

  async syncCompetitor(id: string, days?: number) {
    return this.api.post(`/competitors/${id}/sync`, {}, { params: { days } });
  }

  async syncAllCompetitors(days?: number) {
    return this.api.post('/competitors/sync', {}, { params: { days } });
  }

  async getCompetitorTimeSeries(params: {
    platform: string;
    days?: number;
    interval?: 'day' | 'week';
    clientId?: string;
  }) {
    return this.api.get('/competitors/timeseries', { params });
  }

  async getCompetitorPosts(id: string, days?: number) {
    return this.api.get(`/competitors/${id}/posts`, { params: { days } });
  }

  async removeCompetitor(id: string) {
    return this.api.delete(`/competitors/${id}`);
  }

  /** Turn a competitor's daily refresh on or off. `at` is HH:MM in the org timezone. */
  async setCompetitorSchedule(
    id: string,
    schedule: { enabled: boolean; at?: string; days?: number; intervalDays?: number },
  ) {
    return this.api.post(`/competitors/${id}/schedule`, schedule);
  }

  /** Recent refresh attempts for one competitor, including failures and what each cost. */
  async getCompetitorRuns(id: string, limit?: number) {
    return this.api.get(`/competitors/${id}/runs`, { params: { limit } });
  }

  /** What competitor tracking has cost this organization over a window. */
  async getCompetitorUsage(days?: number) {
    return this.api.get('/competitors/usage', { params: { days } });
  }

  // ============ BUYING CREDITS ============

  // ============ ROLES ============

  /** Roles this organization can assign, with how many people hold each. */
  async getRoles() {
    return this.api.get('/roles');
  }

  /** Everything a role can be granted: permissions and sidebar items. */
  async getRoleCatalogue() {
    return this.api.get('/roles/catalogue');
  }

  async getRole(id: string) {
    return this.api.get(`/roles/${id}`);
  }

  async createRole(data: {
    name: string;
    description?: string;
    baseRole?: string;
    permissionIds?: string[];
    sidebarItemIds?: string[];
  }) {
    return this.api.post('/roles', data);
  }

  async updateRole(
    id: string,
    data: {
      name?: string;
      description?: string;
      baseRole?: string;
      permissionIds?: string[];
      sidebarItemIds?: string[];
      isDefault?: boolean;
    },
  ) {
    return this.api.put(`/roles/${id}`, data);
  }

  /** Custom roles only; holders must be moved to `replacementRoleId` first. */
  async deleteRole(id: string, replacementRoleId?: string) {
    return this.api.delete(`/roles/${id}`, { params: { replacementRoleId } });
  }

  async assignRole(roleId: string, userId: string) {
    return this.api.post(`/roles/${roleId}/assign/${userId}`);
  }

  // Delete an uploaded file by the URL the upload returned. Called when media is removed
  // from the composer so an abandoned upload does not sit in storage until the nightly
  // orphan sweep collects it.
  async deleteMedia(url: string) {
    return this.api.delete('/media/file', { params: { url } });
  }

  // Notification endpoints
  async getNotifications(params?: any) {
    return this.api.get('/notifications', { params });
  }

  async markNotificationRead(id: string) {
    return this.api.patch(`/notifications/${id}/read`);
  }

  async markAllNotificationsRead() {
    return this.api.post('/notifications/read-all');
  }

  // Content Plan endpoints
  async getContentPlans(params?: {
    startDate?: Date;
    endDate?: Date;
    clientId?: string;
    isFulfilled?: boolean;
  }) {
    return this.api.get('/content-plans', { params });
  }

  async getContentPlansByClient(clientId: string, params?: {
    startDate?: Date;
    endDate?: Date;
  }) {
    return this.api.get(`/content-plans/client/${clientId}`, { params });
  }

  async createContentPlan(data: {
    plannedDate: string | Date;
    clientId?: string;
    title?: string;
    description?: string;
    platforms?: string[];
    timezone?: string;
    frequency?: string;
    frequencyDetails?: Record<string, any>;
    endDate?: string | Date;
  }) {
    return this.api.post('/content-plans', data);
  }

  async updateContentPlan(planId: string, data: {
    plannedDate?: Date;
    title?: string;
    description?: string;
    platforms?: string[];
    timezone?: string;
    frequency?: string;
    frequencyDetails?: Record<string, any>;
    endDate?: Date;
  }) {
    return this.api.patch(`/content-plans/${planId}`, data);
  }

  async fulfillContentPlan(planId: string, postId: string) {
    return this.api.post(`/content-plans/${planId}/fulfill/${postId}`);
  }

  async deleteContentPlan(planId: string) {
    return this.api.delete(`/content-plans/${planId}`);
  }

  // ============ PLATFORM ADMIN ENDPOINTS (Super Admin Only) ============

  /**
   * Counts across every organization on the platform.
   *
   * This used to be assembled here from `/users` and `/organizations/current` —
   * the administrator's own organization — so the overview always reported one
   * organization, zero agencies and zero companies, directly above a table
   * listing five. The backend counts them properly now.
   */
  /** Referrals across every organization, with what the scheme has cost. */
  async getPlatformReferrals(limit = 200) {
    return this.api.get('/platform/referrals', { params: { limit } });
  }

  async getWhatsAppTemplates(accountId: string) {
    return this.api.get(`/social-accounts/${accountId}/whatsapp/templates`);
  }

  async createWhatsAppTemplate(
    accountId: string,
    data: { name: string; language: string; category: string; header?: string; body: string; bodyExamples?: string[]; footer?: string },
  ) {
    return this.api.post(`/social-accounts/${accountId}/whatsapp/templates`, data);
  }

  async deleteWhatsAppTemplate(accountId: string, name: string) {
    return this.api.delete(`/social-accounts/${accountId}/whatsapp/templates/${encodeURIComponent(name)}`);
  }

  /** Meta's WhatsApp Embedded Signup settings; config is null when not set up. */
  async getWhatsAppEmbeddedConfig() {
    return this.api.get('/social-accounts/whatsapp/embedded-config');
  }

  async completeWhatsAppEmbeddedSignup(data: { code: string; wabaId: string; phoneNumberId?: string; businessApp?: boolean; clientId?: string }) {
    return this.api.post('/social-accounts/whatsapp/embedded-signup', data);
  }

  async getPlatformStats() {
    return this.api.get('/platform/stats');
  }

  /** Daily/weekly/monthly active users, the last sign-ins, and growth. */
  async getPlatformEngagement() {
    return this.api.get('/platform/engagement');
  }

  async getUserStats(startDate?: string, endDate?: string) {
    // Use existing users endpoint
    return this.api.get('/users');
  }

  // Revenue Analytics
  async getRevenueAnalytics(startDate: string, endDate: string) {
    return this.api.get('/analytics/revenue', { params: { startDate, endDate } });
  }

  // Marketplace (platform admin, read-only)
  async getMarketplaceOverview(months?: number) {
    return this.api.get('/platform/marketplace/overview', { params: { months } });
  }
  async getMarketplaceEngagements(params: { page?: number; limit?: number; status?: string; search?: string; flag?: string }) {
    return this.api.get('/platform/marketplace/engagements', { params });
  }
  async getMarketplaceBriefs(params: { page?: number; limit?: number; status?: string; search?: string; flag?: string }) {
    return this.api.get('/platform/marketplace/briefs', { params });
  }
  async getMarketplaceBriefBids(briefId: string) {
    return this.api.get(`/platform/marketplace/briefs/${briefId}/applications`);
  }
  async getMarketplaceCreators(params: { page?: number; limit?: number; search?: string }) {
    return this.api.get('/platform/marketplace/creators', { params });
  }
  async getMarketplaceRevenue(months?: number) {
    return this.api.get('/platform/marketplace/revenue', { params: { months } });
  }

  // Platform Analytics
  async getPlatformAnalytics() {
    return this.api.get('/analytics/platform');
  }

  // Public Pricing Plans
  /**
   * Every limit and capability a plan can carry, with where each is enforced.
   * The plan form renders from this rather than a hardcoded field list.
   */
  async getPlanEntitlements() {
    return this.api.get('/pricing-plans/entitlements');
  }

  async getPublicPricingPlans(accountType?: string) {
    return this.api.get('/pricing-plans', { params: { accountType } });
  }

  // Support Tickets
  async getSupportTickets(params: {
    page?: number;
    limit?: number;
    search?: string;
    status?: string;
    priority?: string;
  }) {
    return this.api.get('/support/tickets', { params });
  }

  async getSupportTicketById(id: string) {
    return this.api.get(`/support/tickets/${id}`);
  }

  // Email Campaigns
  async getEmailCampaigns(params: { page?: number; limit?: number }) {
    return this.api.get('/email-campaigns', { params });
  }

  // System Health
  async getSystemHealth() {
    // The platform view, not /system/health. That one answers "is the API up",
    // which is a different question from the one this screen asks — it reports
    // overdue posts, failed channel syncs and tokens about to expire, none of
    // which stop the API responding.
    return this.api.get('/platform/health');
  }

  /**
   * Sign-in addresses across every organization.
   *
   * Grouped by address: one office with fifty sessions is one fact, and a flat
   * list of sessions hides the address that belongs to nobody.
   */
  async getIpActivity(limit = 100) {
    return this.api.get('/platform/ip-activity', { params: { limit } });
  }

  // Notification Templates
  async getNotificationTemplates(params: { page?: number; limit?: number }) {
    return this.api.get('/notifications/templates', { params });
  }

  // Platform Settings
  //
  // The settings page, its billing/mail block and its AI section all read this
  // endpoint as they mount. One shared request serves them all, rather than one
  // each (and twice each under React's development double-mount).
  async getPlatformSettings() {
    return requestDeduplicator.deduplicate('platform-settings', () => this.api.get('/platform/settings'));
  }

  async updatePlatformSettings(settings: any) {
    return this.api.put('/platform/settings', settings);
  }

  // Platform key/value settings (super-admin) — e.g. USD→NPR FX rate
  async getPlatformSettingsMap() {
    return this.getPlatformSettings();
  }

  async updatePlatformSetting(key: string, value: string) {
    return this.api.put(`/platform/settings/${key}`, { value });
  }

  async sendPlatformTestEmail(to?: string) {
    return this.api.post('/platform/settings/test-email', { to });
  }

  // Organization Management (Platform Admin)
  async getAllOrganizations(params: {
    page?: number;
    limit?: number;
    search?: string;
    accountType?: string;
  }) {
    return this.api.get('/organizations', { params });
  }

  async getOrganizationById(id: string) {
    return this.api.get(`/organizations/${id}`);
  }

  async updateOrganizationStatus(id: string, isActive: boolean) {
    return this.api.patch(`/organizations/${id}/status`, { isActive });
  }

  // User Management - using existing endpoints
  async getAllPlatformUsers(params: {
    page?: number;
    limit?: number;
    search?: string;
    organizationId?: string;
    role?: string;
  }) {
    // Use existing users endpoint and format as paginated response
    const response = await this.api.get('/users');
    const users = response.data.data || response.data || [];
    const userArray = Array.isArray(users) ? users : [];

    // Apply client-side filtering if params provided
    let filtered = userArray;
    if (params.search) {
      const search = params.search.toLowerCase();
      filtered = filtered.filter((u: any) =>
        u.firstName?.toLowerCase().includes(search) ||
        u.lastName?.toLowerCase().includes(search) ||
        u.email?.toLowerCase().includes(search)
      );
    }
    if (params.role) {
      filtered = filtered.filter((u: any) => u.role === params.role);
    }

    // Apply pagination
    const page = params.page || 1;
    const limit = params.limit || 10;
    const start = (page - 1) * limit;
    const paginated = filtered.slice(start, start + limit);

    return {
      data: {
        data: paginated,
        total: filtered.length,
        page,
        limit,
      },
    };
  }

  async getPlatformUserById(id: string) {
    // Get all users and find by id
    const response = await this.api.get('/users');
    const users = response.data.data || response.data || [];
    const user = Array.isArray(users) ? users.find((u: any) => u.id === id) : null;
    return { data: user };
  }

  async updatePlatformUserRole(id: string, role: string) {
    return this.api.patch(`/users/${id}`, { role });
  }

  async updatePlatformUserStatus(id: string, isActive: boolean) {
    return this.api.patch(`/users/${id}`, { isActive });
  }

  // Client Management (Platform-wide)
  async getAllClients(params: {
    page?: number;
    limit?: number;
    search?: string;
    organizationId?: string;
  }) {
    return this.api.get('/clients', { params });
  }

  async getClientById(id: string) {
    return this.api.get(`/clients/${id}`);
  }

  // Audit Logs
  async getAuditLogs(params: {
    page?: number;
    limit?: number;
    userId?: string;
    action?: string;
  }) {
    return this.api.get('/audit-logs', { params });
  }

  // ============ PRICING PLAN MANAGEMENT (Super Admin Only) ============

  // Get all pricing plans (admin)
  async getAllPricingPlans(params?: {
    // Creator is an account type like the others; leaving it out of this union
    // made creator plans unreachable from the admin even though the backend
    // serves them.
    accountType?: 'creator' | 'company' | 'agency' | 'all';
    isActive?: boolean;
  }) {
    return this.api.get('/pricing-plans', { params });
  }

  // Get public pricing plans (for home page)
  // Get single pricing plan (admin)
  async getPricingPlanById(id: string) {
    return this.api.get(`/pricing-plans/${id}`);
  }

  // Create new pricing plan (admin)
  async createPricingPlan(data: any) {
    return this.api.post('/pricing-plans', data);
  }

  // Update pricing plan (admin)
  async updatePricingPlan(id: string, data: any) {
    return this.api.put(`/pricing-plans/${id}`, data);
  }

  // Delete pricing plan (admin)
  async deletePricingPlan(id: string) {
    return this.api.delete(`/pricing-plans/${id}`);
  }

  // Toggle plan active status (admin)
  async togglePlanStatus(id: string, isActive: boolean) {
    return this.api.patch(`/pricing-plans/${id}/status`, { isActive });
  }

  // Mark plan as popular (admin)
  async markPlanAsPopular(id: string, isPopular: boolean) {
    return this.api.patch(`/pricing-plans/${id}/popular`, { isPopular });
  }

  // Reorder plans (admin)
  async reorderPricingPlans(plans: Array<{ id: string; displayOrder: number }>) {
    return this.api.put('/pricing-plans/reorder', { plans });
  }

  // ============ POSTS & SCHEDULING ============

  // Create a new draft post

  // Get post by ID
  async getPostById(postId: string) {
    return this.api.get(`/posts/${postId}`);
  }

  // Get posts by status
  async getPostsByStatus(params?: {
    status?: string;
    clientId?: string;
  }) {
    return this.api.get('/posts', { params });
  }

  // Get all scheduled posts
  async getScheduledPosts(params?: {
    startDate?: string;
    endDate?: string;
    clientId?: string;
    status?: string;
  }) {
    const key = `get-scheduled-posts-${JSON.stringify(params || {})}`;
    return requestDeduplicator.deduplicate(key, () =>
      this.api.get('/posts/scheduled', { params })
    );
  }

  // Get scheduled posts for a specific client
  async getScheduledPostsByClient(clientId: string, params?: {
    startDate?: string;
    endDate?: string;
  }) {
    const key = `get-scheduled-posts-client-${clientId}-${JSON.stringify(params || {})}`;
    return requestDeduplicator.deduplicate(key, () =>
      this.api.get(`/posts/scheduled/client/${clientId}`, { params })
    );
  }

  // Schedule a new post
  async schedulePost(data: any) {
    return this.api.post('/posts/schedule', data);
  }

  // Update a scheduled post
  async updateScheduledPost(postId: string, data: any) {
    return this.api.patch(`/posts/scheduled/${postId}`, data);
  }

  // Delete a scheduled post
  async deleteScheduledPost(postId: string) {
    return this.api.delete(`/posts/scheduled/${postId}`);
  }

  // ============ APPROVAL WORKFLOW ============

  // Get all posts pending approval
  async getPendingApprovalPosts(params?: {
    clientId?: string;
  }) {
    return this.api.get('/posts/pending-approval/list', { params });
  }

  // Submit post for approval
  async submitForApproval(postId: string, data?: any) {
    return this.api.post(`/posts/${postId}/submit-approval`, data);
  }

  // Approve a post
  async approvePost(postId: string, data?: any) {
    return this.api.post(`/posts/${postId}/approve`, data);
  }

  // Reject a post
  async rejectPost(postId: string, data: any) {
    return this.api.post(`/posts/${postId}/reject`, data);
  }

  // Cancel a scheduled post
  async cancelScheduledPost(postId: string) {
    return this.api.post(`/posts/${postId}/cancel`);
  }

  // ============ SOCIAL ACCOUNTS ============

  // Get all social accounts for organization
  // Cached; refreshed when the server pushes `org:changed` for social accounts.
  async getSocialAccounts() {
    return cachedResponse(LIVE_KEYS.socialAccounts, () => this.fetchSocialAccounts());
  }

  /** Always hits the network. For query functions; everything else uses getSocialAccounts. */
  async fetchSocialAccounts() {
    return requestDeduplicator.deduplicate('get-social-accounts', () =>
      this.api.get('/social-accounts')
    );
  }

  // Get social account by ID
  async getSocialAccountById(accountId: string) {
    return requestDeduplicator.deduplicate(`get-social-account-${accountId}`, () =>
      this.api.get(`/social-accounts/${accountId}`)
    );
  }

  async getTikTokCreatorInfo(accountId: string) {
    return this.api.get(`/social-accounts/${accountId}/tiktok-creator-info`);
  }

  async getDiscordInstallUrl(clientId?: string, manage = false) {
    return this.api.get('/discord/install-url', { params: { clientId, manage: manage ? '1' : undefined } });
  }

  async getDiscordChannels(accountId: string) {
    return this.api.get(`/discord/accounts/${accountId}/channels`);
  }

  async setDiscordDefaultChannel(accountId: string, channelId: string) {
    return this.api.patch(`/discord/accounts/${accountId}/channel`, { channelId });
  }

  async getPinterestBoards(accountId: string) {
    return this.api.get(`/social-accounts/${accountId}/pinterest-boards`);
  }

  async createPinterestBoard(
    accountId: string,
    data: { name: string; description?: string; privacy?: 'PUBLIC' | 'SECRET' },
  ) {
    return this.api.post(`/social-accounts/${accountId}/pinterest-boards`, data);
  }

  async getTikTokCommercialMusic(params?: {
    genre?: string;
    countryCode?: string;
    dateRange?: '1DAY' | '7DAY' | '30DAY' | '90DAY';
  }) {
    return this.api.get('/social-accounts/tiktok/commercial-music', { params });
  }

  // Connect a new social account
  async connectSocialAccount(data: {
    platform: string;
    accountName: string;
    accountId: string;
    accessToken: string;
    refreshToken?: string;
  }) {
    return this.api.post('/social-accounts/connect', data);
  }

  // Connect a channel with credentials the user generated themselves, instead of OAuth.
  // additionalData carries whatever the channel needs beyond a token — a Mastodon
  // instance URL, a Facebook Page ID — and reaches the platform adapter as metadata.
  async manualConnectSocialAccount(
    platform: string,
    data: {
      accessToken?: string;
      refreshToken?: string;
      accountName?: string;
      accountId?: string;
      clientId?: string;
      additionalData?: Record<string, string>;
    },
  ) {
    return this.api.post(`/social-accounts/${platform}/manual-connect`, data);
  }

  // Manual fallback for Bluesky: exchange a handle and app password for a session.
  // Quick Connect uses AT Protocol OAuth via getOAuthUrl('bluesky').
  async connectBlueskyAccount(data: {
    identifier: string;
    appPassword: string;
    serviceUrl?: string;
    clientId?: string;
  }) {
    return this.api.post('/social-accounts/bluesky/connect', data);
  }

  // Disconnect a social account
  async disconnectSocialAccount(accountId: string) {
    return this.api.delete(`/social-accounts/${accountId}`);
  }

  // Assign or unassign a social account to a client (agency)
  async assignSocialAccountClient(accountId: string, clientId: string | null) {
    return this.api.patch(`/social-accounts/${accountId}/client`, { clientId });
  }

  // Organization media storage usage and remaining allowance
  // Cached; refreshed when the server pushes `org:changed` for storage.
  async getMediaStorageUsage() {
    return cachedResponse(LIVE_KEYS.storage, () => this.fetchMediaStorageUsage());
  }

  /** Always hits the network. For query functions; everything else uses getMediaStorageUsage. */
  async fetchMediaStorageUsage() {
    return requestDeduplicator.deduplicate('get-media-storage', () =>
      this.api.get('/media/storage'),
    );
  }

  // ====================
  // Permissions & Sidebar
  // ====================

  // Get current user's permissions
  async getUserPermissions() {
    return this.api.get('/permissions/my-permissions');
  }

  // Get all available roles
  async getAllRoles() {
    return this.api.get('/permissions/roles');
  }

  // Get permissions for a specific role
  async getRolePermissions(role: string) {
    return this.api.get(`/permissions/roles/${role}/permissions`);
  }

  // Update permissions for a specific role
  async updateRolePermissions(role: string, permissionIds: string[]) {
    return this.api.post(`/permissions/roles/${role}/permissions`, { permissionIds });
  }

  // Get sidebar items based on user role and account type
  async getSidebarItems() {
    return this.api.get('/permissions/sidebar');
  }

  // Get all available sidebar items (for admin to manage user access)
  async getAllSidebarItems() {
    return this.api.get('/permissions/sidebar-items');
  }

  // Get menu items (legacy)
  async getMenuItems() {
    return this.api.get('/permissions/menu-items');
  }

  // Get all available permissions
  async getAllPermissions() {
    return this.api.get('/permissions/all');
  }

  // Check if user has specific permission
  async checkPermission(resource: string, action: string) {
    return this.api.post('/permissions/check', { resource, action });
  }

  // Seed default permissions and sidebar items (Admin only)
  async seedPermissions() {
    return this.api.post('/permissions/seed');
  }

  /**
   * One member's access: the whole catalogue their organization has, each line saying
   * whether it comes from their role or from an exception made for them.
   */
  async getUserAccess(userId: string) {
    return this.api.get(`/permissions/users/${userId}/access`);
  }

  /**
   * Set what one member may do. Send every permission that should be open to them;
   * only the differences from their role are stored, and the role itself is untouched.
   */
  async setUserAccess(userId: string, permissionIds: string[]) {
    return this.api.put(`/permissions/users/${userId}/access`, { permissionIds });
  }

  /** Drop every exception, putting a member back on their role exactly. */
  async resetUserAccess(userId: string) {
    return this.api.delete(`/permissions/users/${userId}/access`);
  }

  // Get user's sidebar access

  // ============ PLATFORM ADMIN MANAGEMENT ============

  // Get all platform admin users
  async getPlatformAdmins(params?: {
    page?: number;
    limit?: number;
    search?: string;
    role?: string;
    roles?: string;
    isActive?: boolean;
    organizationId?: string;
    scope?: 'platform' | 'tenant';
  }) {
    return this.api.get('/users', { params });
  }

  // Create a new platform admin user - using /users/invite endpoint
  async createPlatformAdmin(data: {
    email: string;
    firstName: string;
    lastName: string;
    password: string;
    role: string;
  }) {
    return this.api.post('/users/invite', data);
  }

  // Delete a platform admin user - soft delete
  async deletePlatformAdmin(id: string) {
    return this.api.delete(`/users/${id}`);
  }

  // Update user status (activate/deactivate)
  async updateUserStatus(id: string, isActive: boolean) {
    return this.api.patch(`/users/${id}`, { isActive });
  }

  // Update user role
  async updateUserRole(id: string, role: string) {
    return this.api.patch(`/users/${id}`, { role });
  }

  // ============ LEGAL DOCUMENTS (PLATFORM) ============

  // Get legal document (public)
  async getLegalDocument(type: 'terms' | 'privacy') {
    return this.api.get(`/platform/legal/${type}`);
  }

  // Get all legal documents (public)
  async getAllLegalDocuments() {
    return this.api.get('/platform/legal');
  }

  // Create or update legal document (Platform Admin only)
  async updateLegalDocument(type: 'terms' | 'privacy', data: { content: string; version: string; effectiveDate?: string }) {
    return this.api.put(`/platform/legal/${type}`, data);
  }

  // Delete legal document (Platform Admin only)
  async deleteLegalDocument(type: 'terms' | 'privacy') {
    return this.api.delete(`/platform/legal/${type}`);
  }

  // ============ BLOG ============

  // The public blog reads through fetchBlogPosts/fetchBlogPost in lib/blog.ts.

  // AI tokens, credits and cost per organization (super admin). days: 7, 30, 90, 365 or 0 for all time.
  async adminGetAiUsage(params: { days?: number; from?: string; to?: string; q?: string } = {}) {
    return this.api.get('/ai/admin/usage', { params });
  }

  async adminGetOrganizationAiUsage(organizationId: string, range: { days?: number; from?: string; to?: string } = {}) {
    return this.api.get(`/ai/admin/usage/${organizationId}`, { params: range });
  }

  // Platform-wide usage (super admin): requests, AI and credits per organization.
  // Range: days back (0 = all time), or from/to as YYYY-MM-DD.
  async adminGetUsageOverview(params: { days?: number; from?: string; to?: string; q?: string } = {}) {
    return this.api.get('/admin/usage/overview', { params });
  }

  async adminGetApiUsage(params: { days?: number; from?: string; to?: string; organizationId?: string } = {}) {
    return this.api.get('/admin/usage/api', { params });
  }

  async adminGetMcpUsage(params: { days?: number; from?: string; to?: string; organizationId?: string } = {}) {
    return this.api.get('/admin/usage/mcp', { params });
  }

  async adminGetXUsage(params: { days?: number; from?: string; to?: string; organizationId?: string } = {}) {
    return this.api.get('/admin/usage/x', { params });
  }

  async adminSetXRates(body: {
    rates: Record<string, { perRequest: number; perResource: number }>;
    monthlyFeeUsd: number;
    note: string;
  }) {
    return this.api.put('/admin/usage/x/rates', body);
  }

  // One tiny request to the configured AI provider, to check the key (super admin)
  async testAiConnection() {
    return this.api.post('/ai/admin/test', {}, { timeout: 120000 });
  }

  // ============ MARKETPLACE: HIRING CREATORS ============

}

export default new ApiService();