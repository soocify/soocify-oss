import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import axios from 'axios';
import { PlatformType } from '../enums';
import { SocialAccount } from '../../modules/social-accounts/entities/social-account.entity';
import {
  TokenRefreshResult,
  PlatformOAuthData,
} from '../interfaces/platform.interface';
import { extractApiError } from '../utils/api-error.util';
import {
  INSTAGRAM_GRAPH_URL,
  INSTAGRAM_OAUTH_URL,
} from '../../modules/social-accounts/adapters/instagram-api';
import { BlueskyOAuthService } from '../../modules/social-accounts/adapters/bluesky-oauth.service';

export interface RefreshTokenOptions {
  /** Force a refresh even if tokenExpiresAt still looks valid (e.g. after a 401). */
  force?: boolean;
}

@Injectable()
export class OAuthTokenService {
  private readonly logger = new Logger(OAuthTokenService.name);
  // Coalesce concurrent refreshes per account so platforms with single-use rotating
  // refresh tokens (Twitter/X, Pinterest, TikTok, Bluesky OAuth) never burn the same token twice.
  private readonly inFlightRefreshes = new Map<string, Promise<TokenRefreshResult>>();
  private readonly blueskyOAuthService: BlueskyOAuthService;

  constructor(
    @Optional()
    @InjectRepository(SocialAccount)
    private readonly socialAccountRepository?: Repository<SocialAccount>,
    @Optional()
    blueskyOAuthService?: BlueskyOAuthService,
  ) {
    this.blueskyOAuthService = blueskyOAuthService || new BlueskyOAuthService();
  }

  /**
   * Refresh OAuth token for any platform and persist the rotated credentials immediately.
   *
   * Serializes refreshes per account both in-process and across backend instances via a
   * PostgreSQL advisory lock, re-reading the stored row inside the lock so a second
   * instance never replays an already-rotated single-use refresh token.
   */
  async refreshToken(
    platform: PlatformType,
    account: SocialAccount,
    options?: RefreshTokenOptions,
  ): Promise<TokenRefreshResult> {
    const key = account.id
      ? `${platform}:${account.id}${options?.force ? ':force' : ''}`
      : null;
    if (key) {
      const existing = this.inFlightRefreshes.get(key);
      if (existing) return existing;
    }

    const work = this.executeRefreshAndPersist(platform, account, options).finally(() => {
      if (key) this.inFlightRefreshes.delete(key);
    });

    if (key) this.inFlightRefreshes.set(key, work);
    return work;
  }

  private async executeRefreshAndPersist(
    platform: PlatformType,
    account: SocialAccount,
    options?: RefreshTokenOptions,
  ): Promise<TokenRefreshResult> {
    const originalAccessToken = account.accessToken;
    const originalRefreshToken = account.refreshToken;

    return this.withAccountRefreshLock(account.id, async () => {
      // Re-read inside the cross-process lock: another worker or request may have
      // already rotated the token while we were waiting or after `account` was loaded.
      if (
        this.socialAccountRepository &&
        account.id &&
        typeof this.socialAccountRepository.findOne === 'function'
      ) {
        const latest = await this.socialAccountRepository.findOne({
          where: { id: account.id },
        });

        if (latest) {
          const tokenRotated =
            (Boolean(latest.accessToken) && latest.accessToken !== originalAccessToken) ||
            (Boolean(latest.refreshToken) && latest.refreshToken !== originalRefreshToken);
          const stillFresh = Boolean(latest.accessToken) && !this.isTokenExpired(latest);
          const usableAfterRotation =
            tokenRotated && Boolean(latest.accessToken) && !this.isTokenExpired(latest, 1);

          if ((!options?.force && stillFresh) || usableAfterRotation) {
            this.applyAccountCredentials(account, latest);
            this.logger.log(
              `Skipping duplicate refresh for ${platform} account ${account.id}; adopted freshly stored token`,
            );
            return {
              accessToken: latest.accessToken,
              refreshToken: latest.refreshToken,
              expiresAt: latest.tokenExpiresAt,
            };
          }

          // Still needs a refresh — always use the DB's latest credentials/metadata,
          // never a stale in-memory refresh token that may already have been rotated.
          this.applyAccountCredentials(account, latest);
          if (latest.metadata) {
            account.metadata = latest.metadata;
          }
        }
      }

      this.logger.log(`Refreshing token for ${platform} account ${account.id}`);

      const result = await this.performPlatformRefresh(platform, account);

      // Keep the in-memory entity and database row in sync right away — otherwise
      // adapters calling ensureValidToken() lose rotated refresh tokens (like X/Twitter or Bluesky).
      account.accessToken = result.accessToken;
      if (result.refreshToken) {
        account.refreshToken = result.refreshToken;
      }
      if (result.expiresAt) {
        account.tokenExpiresAt = result.expiresAt;
      }
      account.needsReconnect = false;
      account.reconnectReason = null;
      account.reconnectSince = null;

      if (this.socialAccountRepository && account.id) {
        try {
          await this.socialAccountRepository.update(account.id, {
            accessToken: result.accessToken,
            ...(result.refreshToken ? { refreshToken: result.refreshToken } : {}),
            ...(result.expiresAt ? { tokenExpiresAt: result.expiresAt } : {}),
            needsReconnect: false,
            reconnectReason: null,
            reconnectSince: null,
          });
        } catch (persistErr: any) {
          this.logger.warn(
            `Refreshed ${platform} token for account ${account.id} but failed to persist: ${persistErr?.message || persistErr}`,
          );
        }
      }

      return result;
    });
  }

  private applyAccountCredentials(target: SocialAccount, source: SocialAccount): void {
    target.accessToken = source.accessToken;
    target.refreshToken = source.refreshToken;
    target.tokenExpiresAt = source.tokenExpiresAt;
    target.needsReconnect = source.needsReconnect;
    target.reconnectReason = source.reconnectReason;
    target.reconnectSince = source.reconnectSince;
  }

  /**
   * Acquire a PostgreSQL session advisory lock for one account's token refresh so two
   * backend processes sharing a database can never refresh the same rotating token at once.
   */
  private async withAccountRefreshLock<T>(
    accountId: string | undefined,
    work: () => Promise<T>,
  ): Promise<T> {
    const dataSource = (this.socialAccountRepository as any)?.manager?.connection;
    if (!accountId || !dataSource || typeof dataSource.createQueryRunner !== 'function') {
      return work();
    }

    const queryRunner = dataSource.createQueryRunner();
    let locked = false;
    try {
      await queryRunner.connect();
      await queryRunner.query(
        "SELECT pg_advisory_lock(hashtext('oauth_refresh'), hashtext($1))",
        [accountId],
      );
      locked = true;
      return await work();
    } finally {
      if (locked) {
        await queryRunner
          .query("SELECT pg_advisory_unlock(hashtext('oauth_refresh'), hashtext($1))", [
            accountId,
          ])
          .catch((err: any) =>
            this.logger.warn(
              `Failed to release refresh lock for account ${accountId}: ${err?.message || err}`,
            ),
          );
      }
      await queryRunner.release().catch(() => undefined);
    }
  }

  private performPlatformRefresh(
    platform: PlatformType,
    account: SocialAccount,
  ): Promise<TokenRefreshResult> {
    switch (platform) {
      case PlatformType.FACEBOOK:
        return this.refreshFacebookToken(account);

      case PlatformType.INSTAGRAM:
        return this.refreshInstagramToken(account);

      case PlatformType.TWITTER:
        return this.refreshTwitterToken(account);

      case PlatformType.LINKEDIN:
        return this.refreshLinkedInToken(account);

      case PlatformType.YOUTUBE:
      case PlatformType.GOOGLE_BUSINESS:
        return this.refreshGoogleToken(account);

      case PlatformType.TIKTOK:
        return this.refreshTikTokToken(account);

      case PlatformType.THREADS:
        return this.refreshThreadsToken(account);

      case PlatformType.BLUESKY:
        return this.refreshBlueskySession(account);

      case PlatformType.PINTEREST:
        return this.refreshPinterestToken(account);

      case PlatformType.MASTODON:
        // Mastodon tokens do not expire and have no refresh grant.
        return Promise.resolve({ accessToken: account.accessToken });

      default:
        throw new Error(`Token refresh not supported for platform: ${platform}`);
    }
  }

  /**
   * Check if token is expired or about to expire
   */
  isTokenExpired(account: SocialAccount, bufferMinutes?: number): boolean {
    if (!account.tokenExpiresAt) {
      return false; // If no expiry set, assume it's valid
    }

    // Bluesky OAuth access tokens typically last 1 hour (or less on custom PDSes);
    // a 5-minute buffer avoids excessive refresh-token rotations while still refreshing ahead of expiry.
    const effectiveBuffer =
      bufferMinutes ?? (account.platform === PlatformType.BLUESKY ? 5 : 30);
    const expiryMs = new Date(account.tokenExpiresAt).getTime();
    if (Number.isNaN(expiryMs)) {
      return false;
    }

    return Date.now() >= expiryMs - effectiveBuffer * 60 * 1000;
  }

  /**
   * Validate token by making a simple API call
   */
  async validateToken(
    platform: PlatformType,
    account: SocialAccount,
  ): Promise<boolean> {
    try {
      switch (platform) {
        case PlatformType.FACEBOOK:
          return await this.validateFacebookToken(account);

        case PlatformType.INSTAGRAM:
          return await this.validateInstagramToken(account);

        case PlatformType.TWITTER:
          return await this.validateTwitterToken(account);

        case PlatformType.LINKEDIN:
          return await this.validateLinkedInToken(account);

        case PlatformType.YOUTUBE:
        case PlatformType.GOOGLE_BUSINESS:
          return await this.validateGoogleToken(account);

        case PlatformType.TIKTOK:
        case PlatformType.THREADS:
        case PlatformType.BLUESKY:
        case PlatformType.MASTODON:
        case PlatformType.PINTEREST:
          // These platforms have no cheap token-introspection endpoint; a failed
          // refresh is what surfaces an invalid token.
          return !!account.accessToken;

        default:
          return false;
      }
    } catch (error) {
      this.logger.error(
        `Token validation failed for ${platform}: ${error.message}`,
      );
      return false;
    }
  }

  /**
   * Refresh Facebook/Instagram token
   */
  private async refreshFacebookToken(
    account: SocialAccount,
  ): Promise<TokenRefreshResult> {
    try {
      const response = await axios.get(
        'https://graph.facebook.com/v18.0/oauth/access_token',
        {
          params: {
            grant_type: 'fb_exchange_token',
            client_id: process.env.FACEBOOK_APP_ID,
            client_secret: process.env.FACEBOOK_APP_SECRET,
            fb_exchange_token: account.accessToken,
          },
        },
      );

      const expiresAt = new Date();
      expiresAt.setSeconds(expiresAt.getSeconds() + response.data.expires_in);

      return {
        accessToken: response.data.access_token,
        expiresAt,
      };
    } catch (error) {
      const apiError = extractApiError(error, 'facebook');
      this.logger.error(`Facebook token refresh failed: ${apiError.message}`);
      throw new Error(apiError.message);
    }
  }

  /**
   * Refresh Instagram token (Instagram API with Instagram Login).
   *
   * Instagram-scoped long-lived tokens are refreshed with `ig_refresh_token` against
   * graph.instagram.com. They are not valid for Facebook's `fb_exchange_token`
   * endpoint, which is what this used to call.
   *
   * The token must be at least 24 hours old and not yet expired to be refreshable.
   */
  private async refreshInstagramToken(
    account: SocialAccount,
  ): Promise<TokenRefreshResult> {
    try {
      const response = await axios.get(
        `${INSTAGRAM_OAUTH_URL}/refresh_access_token`,
        {
          params: {
            grant_type: 'ig_refresh_token',
            access_token: account.accessToken,
          },
        },
      );

      const expiresAt = new Date();
      expiresAt.setSeconds(
        expiresAt.getSeconds() + (response.data.expires_in || 60 * 24 * 60 * 60),
      );

      return {
        accessToken: response.data.access_token,
        expiresAt,
      };
    } catch (error) {
      const apiError = extractApiError(error, 'instagram');
      this.logger.error(`Instagram token refresh failed: ${apiError.message}`);
      throw new Error(apiError.message);
    }
  }

  /**
   * Validate Instagram token
   */
  private async validateInstagramToken(account: SocialAccount): Promise<boolean> {
    try {
      const response = await axios.get(`${INSTAGRAM_GRAPH_URL}/me`, {
        params: {
          fields: 'id',
          access_token: account.accessToken,
        },
      });
      return !!response.data.id;
    } catch {
      return false;
    }
  }

  /**
   * Refresh TikTok token.
   *
   * Refresh tokens rotate: the response carries a new one that must be persisted,
   * or the next refresh fails.
   */
  private async refreshTikTokToken(
    account: SocialAccount,
  ): Promise<TokenRefreshResult> {
    if (!account.refreshToken) {
      throw new Error('No refresh token available for TikTok account');
    }

    try {
      const response = await axios.post(
        'https://open.tiktokapis.com/v2/oauth/token/',
        new URLSearchParams({
          client_key: process.env.TIKTOK_CLIENT_KEY || '',
          client_secret: process.env.TIKTOK_CLIENT_SECRET || '',
          grant_type: 'refresh_token',
          refresh_token: account.refreshToken,
        }).toString(),
        { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
      );

      const expiresAt = new Date();
      expiresAt.setSeconds(expiresAt.getSeconds() + (response.data.expires_in || 86400));

      return {
        accessToken: response.data.access_token,
        refreshToken: response.data.refresh_token,
        expiresAt,
      };
    } catch (error) {
      const apiError = extractApiError(error, 'tiktok');
      this.logger.error(`TikTok token refresh failed: ${apiError.message}`);
      throw new Error(apiError.message);
    }
  }

  /**
   * Refresh Threads token (th_refresh_token, 60-day long-lived tokens).
   */
  private async refreshThreadsToken(
    account: SocialAccount,
  ): Promise<TokenRefreshResult> {
    try {
      const response = await axios.get(
        'https://graph.threads.net/refresh_access_token',
        {
          params: {
            grant_type: 'th_refresh_token',
            access_token: account.accessToken,
          },
        },
      );

      const expiresAt = new Date();
      expiresAt.setSeconds(
        expiresAt.getSeconds() + (response.data.expires_in || 60 * 24 * 60 * 60),
      );

      return { accessToken: response.data.access_token, expiresAt };
    } catch (error) {
      const apiError = extractApiError(error, 'threads');
      this.logger.error(`Threads token refresh failed: ${apiError.message}`);
      throw new Error(apiError.message);
    }
  }

  /**
   * Refresh a Bluesky session.
   *
   * OAuth accounts refresh via AT Protocol DPoP refresh_token grants.
   * Legacy App Password accounts try refreshSession first, then fall back to createSession.
   */
  private async refreshBlueskySession(
    account: SocialAccount,
  ): Promise<TokenRefreshResult> {
    if (account.metadata?.authType === 'oauth') {
      try {
        return await this.blueskyOAuthService.refreshOAuthToken(account);
      } catch (error: any) {
        const apiError = extractApiError(error, 'bluesky');
        const detail = apiError.message || 'Bluesky OAuth refresh failed';
        const isAuthRejection =
          /invalid[_ ]grant|invalid[_ ](?:refresh[_ ])?token|refresh[_ ]token[_ ]replayed|revoked|incomplete|no refresh token/i.test(
            detail,
          ) ||
          apiError.statusCode === 400 ||
          apiError.statusCode === 401;

        if (isAuthRejection) {
          const message = `Bluesky authorization expired (${detail}). Please reconnect your Bluesky account in Social Accounts.`;
          await this.markAccountNeedsReconnect(account, message);
          throw new Error(message);
        }
        throw error;
      }
    }

    const serviceUrl =
      account.metadata?.serviceUrl || process.env.BLUESKY_SERVICE_URL || 'https://bsky.social';

    if (account.refreshToken) {
      try {
        const response = await axios.post(
          `${serviceUrl}/xrpc/com.atproto.server.refreshSession`,
          {},
          { headers: { Authorization: `Bearer ${account.refreshToken}` } },
        );

        return {
          accessToken: response.data.accessJwt,
          refreshToken: response.data.refreshJwt,
          expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000),
        };
      } catch {
        this.logger.warn(
          `Bluesky refresh JWT rejected for account ${account.id}, recreating session`,
        );
      }
    }

    const appPassword = account.metadata?.appPassword;
    const identifier = account.metadata?.handle || account.accountName;

    if (!appPassword) {
      throw new Error('Bluesky session expired. Reconnect the account with an app password.');
    }

    try {
      const response = await axios.post(
        `${serviceUrl}/xrpc/com.atproto.server.createSession`,
        { identifier, password: appPassword },
      );

      return {
        accessToken: response.data.accessJwt,
        refreshToken: response.data.refreshJwt,
        expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000),
      };
    } catch (error) {
      const apiError = extractApiError(error, 'bluesky');
      this.logger.error(`Bluesky session refresh failed: ${apiError.message}`);
      throw new Error(apiError.message);
    }
  }

  /**
   * Refresh Pinterest token (Basic-auth client credentials, rotating refresh token).
   */
  private async refreshPinterestToken(
    account: SocialAccount,
  ): Promise<TokenRefreshResult> {
    if (!account.refreshToken) {
      throw new Error('No refresh token available for Pinterest account');
    }

    try {
      const credentials = Buffer.from(
        `${process.env.PINTEREST_APP_ID}:${process.env.PINTEREST_APP_SECRET}`,
      ).toString('base64');

      const pinterestBase = (
        process.env.PINTEREST_API_URL || 'https://api.pinterest.com/v5'
      ).replace(/\/+$/, '');
      const response = await axios.post(
        `${pinterestBase}/oauth/token`,
        new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: account.refreshToken,
        }).toString(),
        {
          headers: {
            Authorization: `Basic ${credentials}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
        },
      );

      const expiresAt = new Date();
      expiresAt.setSeconds(expiresAt.getSeconds() + (response.data.expires_in || 2592000));

      return {
        accessToken: response.data.access_token,
        refreshToken: response.data.refresh_token || account.refreshToken,
        expiresAt,
      };
    } catch (error) {
      const apiError = extractApiError(error, 'pinterest');
      this.logger.error(`Pinterest token refresh failed: ${apiError.message}`);
      throw new Error(apiError.message);
    }
  }

  /**
   * Refresh Twitter token (supports both confidential Basic-auth and public PKCE clients).
   */
  private async refreshTwitterToken(
    account: SocialAccount,
  ): Promise<TokenRefreshResult> {
    if (!account.refreshToken) {
      throw new Error(
        'Twitter/X session expired and no refresh token is stored. Please reconnect your Twitter/X account.',
      );
    }

    try {
      const clientId = process.env.TWITTER_CLIENT_ID || '';
      const clientSecret = process.env.TWITTER_CLIENT_SECRET || '';

      const params = new URLSearchParams();
      params.append('refresh_token', account.refreshToken);
      params.append('grant_type', 'refresh_token');
      params.append('client_id', clientId);

      const headers: Record<string, string> = {
        'Content-Type': 'application/x-www-form-urlencoded',
      };
      if (clientSecret) {
        const credentials = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
        headers.Authorization = `Basic ${credentials}`;
      }

      const response = await axios.post(
        'https://api.x.com/2/oauth2/token',
        params.toString(),
        { headers },
      );

      const expiresAt = new Date();
      expiresAt.setSeconds(expiresAt.getSeconds() + (response.data.expires_in || 7200));

      return {
        accessToken: response.data.access_token,
        refreshToken: response.data.refresh_token || account.refreshToken,
        expiresAt,
      };
    } catch (error: any) {
      const apiError = extractApiError(error, 'twitter');
      const oauthError = error?.response?.data?.error;
      this.logger.error(
        `Twitter token refresh failed (${oauthError || apiError.statusCode}): ${apiError.message}`,
      );
      if (oauthError === 'invalid_request' || oauthError === 'invalid_grant' || apiError.statusCode === 400 || apiError.statusCode === 401) {
        const message = `Twitter/X authorization expired (${apiError.message}). Please reconnect your Twitter/X account in Social Accounts.`;
        await this.markAccountNeedsReconnect(account, message);
        throw new Error(message);
      }
      throw new Error(apiError.message);
    }
  }

  async markAccountNeedsReconnect(
    account: SocialAccount,
    reason: string,
  ): Promise<void> {
    account.needsReconnect = true;
    account.reconnectReason = reason;
    account.reconnectSince = new Date();
    if (!this.socialAccountRepository || !account.id) return;
    try {
      await this.socialAccountRepository.update(
        { id: account.id, needsReconnect: false },
        {
          needsReconnect: true,
          reconnectReason: reason,
          reconnectSince: new Date(),
        },
      );
    } catch (err: any) {
      this.logger.warn(
        `Failed to flag account ${account.id} as needsReconnect: ${err?.message || err}`,
      );
    }
  }

  /**
   * Refresh LinkedIn token
   */
  private async refreshLinkedInToken(
    account: SocialAccount,
  ): Promise<TokenRefreshResult> {
    if (!account.refreshToken) {
      throw new Error('No refresh token available for LinkedIn account');
    }

    try {
      const isCommunity =
        (account.metadata as any)?.linkedinApp === 'community' ||
        (account.accountId?.startsWith('urn:li:organization:') &&
          !!process.env.LINKEDIN_COMMUNITY_CLIENT_ID);
      const clientId = isCommunity
        ? process.env.LINKEDIN_COMMUNITY_CLIENT_ID || process.env.LINKEDIN_CLIENT_ID || ''
        : process.env.LINKEDIN_CLIENT_ID || '';
      const clientSecret = isCommunity
        ? process.env.LINKEDIN_COMMUNITY_CLIENT_SECRET || process.env.LINKEDIN_CLIENT_SECRET || ''
        : process.env.LINKEDIN_CLIENT_SECRET || '';

      const params = new URLSearchParams();
      params.append('grant_type', 'refresh_token');
      params.append('refresh_token', account.refreshToken);
      params.append('client_id', clientId);
      params.append('client_secret', clientSecret);

      const response = await axios.post(
        'https://www.linkedin.com/oauth/v2/accessToken',
        params,
        {
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
          },
        },
      );

      const expiresAt = new Date();
      expiresAt.setSeconds(expiresAt.getSeconds() + response.data.expires_in);

      return {
        accessToken: response.data.access_token,
        refreshToken: response.data.refresh_token,
        expiresAt,
      };
    } catch (error) {
      const apiError = extractApiError(error, 'linkedin');
      this.logger.error(`LinkedIn token refresh failed: ${apiError.message}`);
      throw new Error(apiError.message);
    }
  }

  /**
   * Refresh Google/YouTube token
   */
  private async refreshGoogleToken(
    account: SocialAccount,
  ): Promise<TokenRefreshResult> {
    if (!account.refreshToken) {
      throw new Error('No refresh token available for Google account');
    }

    try {
      const response = await axios.post(
        'https://oauth2.googleapis.com/token',
        {
          client_id: process.env.GOOGLE_CLIENT_ID,
          client_secret: process.env.GOOGLE_CLIENT_SECRET,
          refresh_token: account.refreshToken,
          grant_type: 'refresh_token',
        },
      );

      const expiresAt = new Date();
      expiresAt.setSeconds(expiresAt.getSeconds() + response.data.expires_in);

      return {
        accessToken: response.data.access_token,
        expiresAt,
      };
    } catch (error: any) {
      const apiError = extractApiError(error, 'google');
      const oauthError = error?.response?.data?.error;
      this.logger.error(`Google token refresh failed (${oauthError || apiError.statusCode}): ${apiError.message}`);
      // invalid_grant: the refresh token is dead — revoked, password changed, or (most
      // often) issued while the Google OAuth app is in "Testing", where refresh tokens
      // last 7 days. Retrying never helps; only reconnecting does, so say so in the UI.
      if (oauthError === 'invalid_grant') {
        const platformName = account.platform === PlatformType.GOOGLE_BUSINESS ? 'Google Business Profile' : 'YouTube';
        const message = `${platformName} authorization expired (${error?.response?.data?.error_description || apiError.message}). Please reconnect your ${platformName} account in Social Accounts.`;
        await this.markAccountNeedsReconnect(account, message);
        throw new Error(message);
      }
      throw new Error(apiError.message);
    }
  }

  /**
   * Validate Facebook token
   */
  private async validateFacebookToken(account: SocialAccount): Promise<boolean> {
    try {
      const response = await axios.get(
        `https://graph.facebook.com/v18.0/me`,
        {
          params: {
            access_token: account.accessToken,
          },
        },
      );
      return !!response.data.id;
    } catch {
      return false;
    }
  }

  /**
   * Validate Twitter token
   */
  private async validateTwitterToken(account: SocialAccount): Promise<boolean> {
    try {
      const response = await axios.get(
        'https://api.x.com/2/users/me',
        {
          headers: {
            Authorization: `Bearer ${account.accessToken}`,
          },
        },
      );
      return !!response.data.data;
    } catch {
      return false;
    }
  }

  /**
   * Validate LinkedIn token
   */
  private async validateLinkedInToken(account: SocialAccount): Promise<boolean> {
    try {
      const response = await axios.get(
        'https://api.linkedin.com/v2/userinfo',
        {
          headers: {
            Authorization: `Bearer ${account.accessToken}`,
          },
        },
      );
      return !!response.data.sub;
    } catch {
      return false;
    }
  }

  /**
   * Validate Google token
   */
  private async validateGoogleToken(account: SocialAccount): Promise<boolean> {
    try {
      const response = await axios.get(
        'https://www.googleapis.com/oauth2/v2/userinfo',
        {
          headers: {
            Authorization: `Bearer ${account.accessToken}`,
          },
        },
      );
      return !!response.data.id;
    } catch {
      return false;
    }
  }

  /**
   * Get long-lived Facebook page token from user token
   */
  async getFacebookPageToken(
    userAccessToken: string,
    pageId: string,
  ): Promise<string> {
    try {
      const response = await axios.get(
        `https://graph.facebook.com/v18.0/${pageId}`,
        {
          params: {
            fields: 'access_token',
            access_token: userAccessToken,
          },
        },
      );

      return response.data.access_token;
    } catch (error) {
      const apiError = extractApiError(error, 'facebook');
      this.logger.error(`Failed to get page token: ${apiError.message}`);
      throw new Error(apiError.message);
    }
  }

  /**
   * Exchange short-lived token for long-lived token
   */
  async exchangeForLongLivedToken(
    platform: PlatformType,
    shortLivedToken: string,
  ): Promise<TokenRefreshResult> {
    if (platform === PlatformType.FACEBOOK) {
      return this.refreshFacebookToken({
        accessToken: shortLivedToken,
      } as SocialAccount);
    }

    if (platform === PlatformType.THREADS) {
      const response = await axios.get('https://graph.threads.net/access_token', {
        params: {
          grant_type: 'th_exchange_token',
          client_secret: process.env.THREADS_APP_SECRET,
          access_token: shortLivedToken,
        },
      });

      const expiresAt = new Date();
      expiresAt.setSeconds(
        expiresAt.getSeconds() + (response.data.expires_in || 60 * 24 * 60 * 60),
      );

      return { accessToken: response.data.access_token, expiresAt };
    }

    if (platform === PlatformType.INSTAGRAM) {
      const response = await axios.get(`${INSTAGRAM_OAUTH_URL}/access_token`, {
        params: {
          grant_type: 'ig_exchange_token',
          client_secret: process.env.INSTAGRAM_CLIENT_SECRET,
          access_token: shortLivedToken,
        },
      });

      const expiresAt = new Date();
      expiresAt.setSeconds(
        expiresAt.getSeconds() + (response.data.expires_in || 60 * 24 * 60 * 60),
      );

      return { accessToken: response.data.access_token, expiresAt };
    }

    throw new Error(`Long-lived token exchange not supported for ${platform}`);
  }
}
