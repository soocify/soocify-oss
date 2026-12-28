import { BadRequestException } from '@nestjs/common';
import { PrivateAddressError, publicFetchOptions } from '../../../common/utils/public-fetch';
import { Injectable, Optional } from '@nestjs/common';
import axios, { AxiosRequestConfig, AxiosResponse } from 'axios';
import { BasePlatformAdapter } from './base-platform.adapter';
import { ContentType, PlatformType } from '../../../common/enums';
import {
  PlatformOAuthData,
  PlatformPostData,
  PlatformPostResult,
  PlatformPost,
  PlatformAudienceMetrics,
  TokenRefreshResult,
  PublicProfile,
  PublicPost,
} from '../../../common/interfaces/platform.interface';
import { SocialAccount } from '../entities/social-account.entity';
import { InboxChannel } from '../../inbox/entities/inbox-thread.entity';
import {
  InboxCapableAdapter,
  PlatformMessage,
  PlatformReplyResult,
  PlatformThread,
} from '../../inbox/inbox-capability';
import { extractApiError } from '../../../common/utils/api-error.util';
import { BlueskyOAuthMetadata, BlueskyOAuthService } from './bluesky-oauth.service';

const DEFAULT_PDS = 'https://bsky.social';
const DEFAULT_VIDEO_SERVICE_URL = 'https://video.bsky.app';

/** A PDS address from the user (or their DID document), reduced to an https origin. */
export function safeServiceUrl(raw: unknown): string {
  let parsed: URL;
  try {
    parsed = new URL(String(raw || '').trim());
  } catch {
    throw new BadRequestException('The Bluesky server address is not a valid URL.');
  }
  if (parsed.protocol !== 'https:') {
    throw new BadRequestException('The Bluesky server address must start with https://');
  }
  if (parsed.username || parsed.password) {
    throw new BadRequestException('The Bluesky server address cannot contain credentials.');
  }
  return parsed.origin;
}
const VIDEO_MAX_BYTES = 300 * 1024 * 1024; // 300 MB per app.bsky.embed.video lexicon

/**
 * Bluesky adapter — AT Protocol.
 *
 * Supports two authentication modes:
 * 1. AT Protocol OAuth 2.1 (`metadata.authType === 'oauth'`): DPoP-bound access tokens
 *    and rotating refresh tokens against the user's resolved PDS endpoint.
 * 2. Legacy / manual App Passwords (`metadata.authType !== 'oauth'`): handle + app password
 *    exchanged via `com.atproto.server.createSession` for Bearer JWTs.
 *
 * Docs: https://docs.bsky.app
 */
@Injectable()
export class BlueskyAdapter extends BasePlatformAdapter implements InboxCapableAdapter {
  private readonly blueskyOAuthService: BlueskyOAuthService;
  private videoPollIntervalMs = 2000;
  private videoPollMaxAttempts = 60;

  constructor(@Optional() blueskyOAuthService?: BlueskyOAuthService) {
    super(PlatformType.BLUESKY);
    this.blueskyOAuthService = blueskyOAuthService || new BlueskyOAuthService();
  }

  private serviceUrl(account?: Partial<SocialAccount>): string {
    return safeServiceUrl(account?.metadata?.serviceUrl || process.env.BLUESKY_SERVICE_URL || DEFAULT_PDS);
  }

  private isOAuthAccount(account?: Partial<SocialAccount>): boolean {
    return (
      account?.metadata?.authType === 'oauth' &&
      Boolean(account?.metadata?.oauth?.dpopPrivateJwk) &&
      Boolean(account?.metadata?.oauth?.dpopPublicJwk)
    );
  }

  private async authenticatedRequest<T = any>(
    account: SocialAccount,
    config: AxiosRequestConfig & { url: string; method?: string },
  ): Promise<AxiosResponse<T>> {
    const accessToken = await this.ensureValidToken(account);

    if (!this.isOAuthAccount(account)) {
      return axios.request<T>({
        ...config,
        ...publicFetchOptions(config.url),
        headers: {
          ...(config.headers || {}),
          Authorization: `Bearer ${accessToken}`,
        },
      });
    }

    const oauth = account.metadata.oauth as BlueskyOAuthMetadata;
    try {
      return await this.blueskyOAuthService.requestWithDpop<T>(oauth, accessToken, config);
    } catch (error: any) {
      if (error?.response?.status === 401 && account.refreshToken) {
        this.logger.warn(
          `Bluesky OAuth token rejected for account ${account.id}, refreshing and retrying once`,
        );
        const refreshed = await this.refreshToken(account, { force: true });
        return this.blueskyOAuthService.requestWithDpop<T>(oauth, refreshed.accessToken, config);
      }
      throw error;
    }
  }

  async connect(
    oauthData: PlatformOAuthData,
    organizationId: string,
    clientId?: string,
  ): Promise<Partial<SocialAccount>> {
    try {
      // AT Protocol OAuth Quick Connect flow
      if (oauthData.metadata?.authType === 'oauth' && oauthData.accessToken) {
        const did = oauthData.metadata?.did as string;
        const serviceUrl = safeServiceUrl(
          oauthData.metadata?.serviceUrl || process.env.BLUESKY_SERVICE_URL || DEFAULT_PDS,
        );
        const oauth = oauthData.metadata?.oauth as BlueskyOAuthMetadata;

        if (!did || !oauth?.dpopPrivateJwk || !oauth?.dpopPublicJwk) {
          throw new Error('Bluesky OAuth connection is missing required identity or DPoP metadata.');
        }

        let profile: Record<string, any> = {};
        try {
          const profileRes = await this.blueskyOAuthService.requestWithDpop(
            oauth,
            oauthData.accessToken,
            {
              method: 'GET',
              url: `${serviceUrl}/xrpc/app.bsky.actor.getProfile`,
              params: { actor: did },
            },
          );
          profile = profileRes.data || {};
        } catch (profileErr) {
          this.logger.warn(
            `Bluesky OAuth profile fetch on PDS failed, falling back to public AppView: ${extractApiError(profileErr, 'bluesky').message}`,
          );
          const publicApi = (
            process.env.BLUESKY_PUBLIC_API_URL || 'https://public.api.bsky.app'
          ).replace(/\/+$/, '');
          const publicRes = await axios.get(`${publicApi}/xrpc/app.bsky.actor.getProfile`, {
            params: { actor: did },
          });
          profile = publicRes.data || {};
        }

        const handle = profile.handle || oauthData.metadata?.handle || did;

        return {
          platform: PlatformType.BLUESKY,
          accountId: did,
          accountName: handle,
          accessToken: oauthData.accessToken,
          refreshToken: oauthData.refreshToken,
          tokenExpiresAt: oauthData.expiresAt || new Date(Date.now() + 60 * 60 * 1000),
          profileImageUrl: profile.avatar,
          followerCount: profile.followersCount || 0,
          organizationId,
          clientId,
          metadata: {
            did,
            handle,
            serviceUrl,
            authType: 'oauth',
            oauth,
            // Explicitly clear any legacy app password when upgrading an existing account to OAuth.
            appPassword: undefined,
            displayName: profile.displayName,
          },
        };
      }

      // Manual / legacy App Password connect flow
      const identifier = oauthData.metadata?.identifier || oauthData.accountName;
      const appPassword = oauthData.metadata?.appPassword;
      const serviceUrl = safeServiceUrl(
        oauthData.metadata?.serviceUrl || process.env.BLUESKY_SERVICE_URL || DEFAULT_PDS,
      );

      if (!identifier || !appPassword) {
        throw new Error(
          'Bluesky requires either OAuth sign-in or a handle and app password (Settings -> App Passwords).',
        );
      }

      const session = await axios.post(
        `${serviceUrl}/xrpc/com.atproto.server.createSession`,
        {
          identifier,
          password: appPassword,
        },
        {
          ...publicFetchOptions(serviceUrl),
          timeout: 15_000,
        },
      );

      const { did, handle, accessJwt, refreshJwt } = session.data;
      const profile = await this.fetchProfileWithBearer(serviceUrl, did, accessJwt);

      return {
        platform: PlatformType.BLUESKY,
        accountId: did,
        accountName: handle,
        accessToken: accessJwt,
        refreshToken: refreshJwt,
        // Access JWTs last about two hours.
        tokenExpiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000),
        profileImageUrl: profile.avatar,
        followerCount: profile.followersCount || 0,
        organizationId,
        clientId,
        metadata: {
          did,
          handle,
          serviceUrl,
          authType: 'app_password',
          oauth: undefined,
          // Retained so a session can be rebuilt once the refresh JWT also expires.
          appPassword,
          displayName: profile.displayName,
        },
      };
    } catch (error: any) {
      // A refused (private or non-https) server address is the caller's mistake.
      if (error instanceof PrivateAddressError || error?.code === 'EPRIVATEADDR' || error instanceof BadRequestException) {
        throw error;
      }
      const apiError = extractApiError(error, 'bluesky');
      this.logger.error(`Bluesky connection failed: ${apiError.message}`);
      // Keep the status so the caller can tell refused credentials from an outage.
      throw Object.assign(new Error(apiError.message), {
        response: error?.response ? { status: error.response.status } : undefined,
      });
    }
  }

  async post(
    account: SocialAccount,
    postData: PlatformPostData,
  ): Promise<PlatformPostResult> {
    try {
      const serviceUrl = this.serviceUrl(account);
      const mediaUrls = (postData.mediaUrls || []).slice(0, 4);

      const text = this.truncateContent(postData.content || '', 300);
      const record: Record<string, any> = {
        $type: 'app.bsky.feed.post',
        text,
        createdAt: new Date().toISOString(),
        facets: this.buildFacets(text),
      };

      if (mediaUrls.length > 0) {
        const firstUrl = mediaUrls[0];
        const looksLikeVideo = this.isVideoUrl(firstUrl);

        if (looksLikeVideo) {
          const videoBlob = await this.uploadVideo(account, serviceUrl, firstUrl);
          record.embed = {
            $type: 'app.bsky.embed.video',
            video: videoBlob,
            ...(postData.title ? { alt: postData.title.slice(0, 1000) } : {}),
          };
        } else if (mediaUrls.length === 1) {
          // Single attachment without a video extension may still serve a video/* Content-Type
          // (e.g. extensionless CDN/R2 URLs). Download once and route by MIME type.
          const download = await axios.get(firstUrl, {
            ...publicFetchOptions(firstUrl),
            responseType: 'arraybuffer',
            timeout: 30_000,
          });
          const headerType = String(download.headers?.['content-type'] || '')
            .split(';')[0]
            .trim()
            .toLowerCase();

          if (headerType.startsWith('video/')) {
            const videoBlob = await this.uploadVideo(account, serviceUrl, firstUrl, {
              data: Buffer.from(download.data),
              contentType: headerType,
            });
            record.embed = {
              $type: 'app.bsky.embed.video',
              video: videoBlob,
              ...(postData.title ? { alt: postData.title.slice(0, 1000) } : {}),
            };
          } else {
            const blob = await this.uploadBlob(account, serviceUrl, firstUrl, {
              data: download.data,
              contentType: headerType || 'image/jpeg',
            });
            if (blob) {
              record.embed = {
                $type: 'app.bsky.embed.images',
                images: [{ alt: postData.title || '', image: blob }],
              };
            }
          }
        } else {
          const images = [];
          for (const url of mediaUrls) {
            const blob = await this.uploadBlob(account, serviceUrl, url);
            if (blob) {
              images.push({ alt: postData.title || '', image: blob });
            }
          }

          if (images.length > 0) {
            record.embed = { $type: 'app.bsky.embed.images', images };
          }
        }
      }

      const response = await this.authenticatedRequest(account, {
        method: 'POST',
        url: `${serviceUrl}/xrpc/com.atproto.repo.createRecord`,
        data: {
          repo: account.accountId,
          collection: 'app.bsky.feed.post',
          record,
        },
      });

      // A post URI looks like at://did/app.bsky.feed.post/<rkey>; the web URL uses the rkey.
      const rkey = String(response.data.uri).split('/').pop();
      const handle = account.metadata?.handle || account.accountName;

      const result = this.createSuccessResult(
        response.data.uri,
        `https://bsky.app/profile/${handle}/post/${rkey}`,
        { cid: response.data.cid },
      );

      this.logSuccess(account, result);
      return result;
    } catch (error) {
      this.logError(account, error);
      const apiError = extractApiError(error, 'bluesky');
      return this.createErrorResult(apiError.message);
    }
  }

  async fetchPosts(account: SocialAccount, days: number): Promise<PlatformPost[]> {
    try {
      const serviceUrl = this.serviceUrl(account);
      const { startDate } = this.getDateRange(days);

      let response: AxiosResponse<any>;
      try {
        response = await this.authenticatedRequest(account, {
          method: 'GET',
          url: `${serviceUrl}/xrpc/app.bsky.feed.getAuthorFeed`,
          params: { actor: account.accountId, limit: 100, filter: 'posts_no_replies' },
        });
      } catch (pdsErr: any) {
        const status = pdsErr?.response?.status;
        const xrpcError = pdsErr?.response?.data?.error;
        // Self-hosted PDS instances sometimes do not proxy AppView read endpoints;
        // fall back to the public AppView only for unsupported-endpoint responses,
        // never for auth/token failures (which must surface so the user reconnects).
        if (status === 404 || status === 501 || xrpcError === 'XRPCNotSupported') {
          const publicApi = (
            process.env.BLUESKY_PUBLIC_API_URL || 'https://public.api.bsky.app'
          ).replace(/\/+$/, '');
          this.logger.warn(
            `Bluesky PDS getAuthorFeed unavailable (${xrpcError || status}), falling back to public AppView`,
          );
          response = await axios.get(`${publicApi}/xrpc/app.bsky.feed.getAuthorFeed`, {
            params: { actor: account.accountId, limit: 100, filter: 'posts_no_replies' },
          });
        } else {
          throw pdsErr;
        }
      }

      const handle = account.metadata?.handle || account.accountName;

      return (response.data?.feed || [])
        .map((item: any) => item.post)
        .filter((post: any) => post && new Date(post.record?.createdAt) >= startDate)
        .map((post: any) => {
          const likes = post.likeCount || 0;
          const comments = post.replyCount || 0;
          const shares = (post.repostCount || 0) + (post.quoteCount || 0);
          const videoEmbed = this.extractVideoEmbed(post.embed);
          const isVideo =
            Boolean(videoEmbed) ||
            post.record?.embed?.$type === 'app.bsky.embed.video' ||
            post.record?.embed?.media?.$type === 'app.bsky.embed.video';

          return {
            id: post.uri,
            platform: PlatformType.BLUESKY,
            content: post.record?.text || '',
            ...(isVideo ? { contentType: ContentType.VIDEO } : {}),
            ...(videoEmbed?.thumbnail ? { thumbnailUrl: videoEmbed.thumbnail } : {}),
            mediaUrls: this.extractEmbedMediaUrls(post.embed),
            publishedAt: new Date(post.record.createdAt),
            url: `https://bsky.app/profile/${handle}/post/${String(post.uri).split('/').pop()}`,
            analytics: {
              likes,
              comments,
              shares,
              engagement: likes + comments + shares,
            },
            rawData: post,
          };
        });
    } catch (error) {
      // Thrown, not swallowed: returning [] disguised a revoked/expired OAuth token as
      // "Synced 0 posts" and left channel_sync_logs showing success instead of flagging reconnect.
      const apiError = extractApiError(error, 'bluesky');
      this.logger.error(`Failed to fetch Bluesky posts: ${apiError.message}`);
      throw new Error(apiError.message);
    }
  }

  async refreshToken(
    account: SocialAccount,
    options?: { force?: boolean },
  ): Promise<TokenRefreshResult> {
    return options
      ? this.oauthTokenService.refreshToken(PlatformType.BLUESKY, account, options)
      : this.oauthTokenService.refreshToken(PlatformType.BLUESKY, account);
  }

  async getAccountInfo(account: SocialAccount): Promise<Record<string, any>> {
    const response = await this.authenticatedRequest(account, {
      method: 'GET',
      url: `${this.serviceUrl(account)}/xrpc/app.bsky.actor.getProfile`,
      params: { actor: account.accountId },
    });
    return response.data;
  }

  async getAudienceMetrics(account: SocialAccount): Promise<PlatformAudienceMetrics> {
    const profile = await this.getAccountInfo(account);

    return {
      followers: profile.followersCount,
      following: profile.followsCount,
      postsCount: profile.postsCount,
      fetchedAt: new Date(),
      raw: profile,
    };
  }

  /** The AT Protocol is fully public — no permission needed to read another profile. */
  readonly supportsPublicLookup = true;

  /**
   * Where to read public data from.
   *
   * The PDS (bsky.social) is a storage host and rejects unauthenticated reads with a
   * 401 — the public AppView is the endpoint that answers them. When we do hold a
   * session, using it against the PDS keeps the request in the authenticated rate limit.
   */
  private publicReadHost(account?: SocialAccount): string {
    return account?.accessToken
      ? this.serviceUrl(account)
      : process.env.BLUESKY_PUBLIC_API_URL || 'https://public.api.bsky.app';
  }

  async fetchPublicProfile(handle: string, account?: SocialAccount): Promise<PublicProfile> {
    const serviceUrl = this.publicReadHost(account);
    const params = { actor: handle.replace(/^@/, '') };
    const response = account?.accessToken
      ? await this.authenticatedRequest(account, {
          method: 'GET',
          url: `${serviceUrl}/xrpc/app.bsky.actor.getProfile`,
          params,
        })
      : await axios.get(`${serviceUrl}/xrpc/app.bsky.actor.getProfile`, { ...publicFetchOptions(serviceUrl), params });

    const profile = response.data;
    return {
      platformAccountId: profile.did,
      handle: profile.handle,
      displayName: profile.displayName,
      profileImageUrl: profile.avatar,
      followerCount: profile.followersCount,
      followingCount: profile.followsCount,
      postsCount: profile.postsCount,
      raw: profile,
    };
  }

  async fetchPublicPosts(
    handle: string,
    days: number,
    account?: SocialAccount,
  ): Promise<PublicPost[]> {
    const serviceUrl = this.publicReadHost(account);
    const params = { actor: handle.replace(/^@/, ''), limit: 100, filter: 'posts_no_replies' };
    const { startDate } = this.getDateRange(days);

    const response = account?.accessToken
      ? await this.authenticatedRequest(account, {
          method: 'GET',
          url: `${serviceUrl}/xrpc/app.bsky.feed.getAuthorFeed`,
          params,
        })
      : await axios.get(`${serviceUrl}/xrpc/app.bsky.feed.getAuthorFeed`, { ...publicFetchOptions(serviceUrl), params });

    return (response.data?.feed || [])
      .map((item: any) => item.post)
      .filter((post: any) => post && new Date(post.record?.createdAt) >= startDate)
      .map((post: any) => ({
        platformPostId: post.uri,
        content: post.record?.text || '',
        url: `https://bsky.app/profile/${post.author?.handle}/post/${String(post.uri).split('/').pop()}`,
        mediaUrls: this.extractEmbedMediaUrls(post.embed),
        publishedAt: new Date(post.record.createdAt),
        likes: post.likeCount || 0,
        comments: post.replyCount || 0,
        shares: (post.repostCount || 0) + (post.quoteCount || 0),
        raw: post,
      }));
  }

  getPostingLimits() {
    return {
      maxTextLength: 300,
      maxMediaCount: 4,
      supportedMediaTypes: [
        'image/jpeg',
        'image/png',
        'image/webp',
        'image/gif',
        'video/mp4',
        'video/quicktime',
        'video/webm',
      ],
    };
  }

  private extractVideoEmbed(embed: any): { thumbnail?: string; playlist?: string } | null {
    if (!embed) return null;
    if (
      embed.$type === 'app.bsky.embed.video#view' ||
      embed.$type === 'app.bsky.embed.video' ||
      typeof embed.playlist === 'string'
    ) {
      return {
        thumbnail: typeof embed.thumbnail === 'string' ? embed.thumbnail : undefined,
        playlist: typeof embed.playlist === 'string' ? embed.playlist : undefined,
      };
    }
    if (embed.media) {
      return this.extractVideoEmbed(embed.media);
    }
    return null;
  }

  private extractEmbedMediaUrls(embed: any): string[] {
    if (!embed) return [];
    const urls: string[] = [];
    if (Array.isArray(embed.images)) {
      urls.push(...embed.images.map((image: any) => image.fullsize).filter(Boolean));
    }
    if (typeof embed.thumbnail === 'string' && embed.thumbnail) {
      urls.push(embed.thumbnail);
    }
    if (embed.media) {
      urls.push(...this.extractEmbedMediaUrls(embed.media));
    }
    return urls;
  }

  private isVideoUrl(url: string): boolean {
    return /\.(mp4|mov|m4v|webm|mpeg|mpg)(\?|#|$)/i.test(url);
  }

  private resolveVideoMimeType(headerType: string | undefined, url: string): string {
    const clean = (headerType || '').split(';')[0].trim().toLowerCase();
    if (clean.startsWith('video/')) {
      return clean;
    }
    const ext = (url.split('?')[0].split('#')[0].split('.').pop() || '').toLowerCase();
    if (ext === 'mov') return 'video/quicktime';
    if (ext === 'webm') return 'video/webm';
    return 'video/mp4';
  }

  private resolveVideoFilename(url: string, mimeType: string): string {
    try {
      const pathname = new URL(url).pathname;
      const base = pathname.split('/').pop() || '';
      if (base && /\.(mp4|mov|m4v|webm|mpeg|mpg)$/i.test(base)) {
        return base;
      }
    } catch {
      // Fallback below
    }
    const ext = mimeType === 'video/quicktime' ? 'mov' : mimeType === 'video/webm' ? 'webm' : 'mp4';
    return `video.${ext}`;
  }

  /**
   * Resolve the user's real PDS hostname for `com.atproto.server.getServiceAuth`.
   *
   * `video.bsky.app` forwards the service-auth JWT to the user's PDS (`uploadBlob`), so
   * `aud` must be `did:web:<pds-host>` — not the `bsky.social` entryway used by legacy
   * App Password accounts.
   */
  private async resolvePdsHostForServiceAuth(
    account: SocialAccount,
    serviceUrl: string,
  ): Promise<string> {
    const parsedHost = new URL(serviceUrl).hostname;
    if (parsedHost !== 'bsky.social' || !account.accountId?.startsWith('did:')) {
      return parsedHost;
    }

    const { pdsUrl } = await this.blueskyOAuthService.resolveDidIdentity(account.accountId);
    return new URL(pdsUrl).hostname;
  }

  /**
   * Upload a video via Bluesky's video service (`app.bsky.video.uploadVideo`), poll
   * transcoding via `app.bsky.video.getJobStatus`, and return the resulting BlobRef.
   */
  private async uploadVideo(
    account: SocialAccount,
    serviceUrl: string,
    mediaUrl: string,
    prefetched?: { data: Buffer; contentType: string },
  ): Promise<Record<string, any>> {
    let videoBytes: Buffer;
    let contentType: string;

    if (prefetched) {
      videoBytes = prefetched.data;
      contentType = this.resolveVideoMimeType(prefetched.contentType, mediaUrl);
    } else {
      const download = await axios.get(mediaUrl, { ...publicFetchOptions(mediaUrl),  responseType: 'arraybuffer' });
      videoBytes = Buffer.from(download.data);
      contentType = this.resolveVideoMimeType(String(download.headers?.['content-type'] ?? '') || undefined, mediaUrl);
    }

    if (!videoBytes.length) {
      throw new Error('Video file is empty and cannot be uploaded to Bluesky.');
    }
    if (videoBytes.length > VIDEO_MAX_BYTES) {
      throw new Error('Video exceeds Bluesky’s 300 MB upload limit.');
    }

    const pdsHost = await this.resolvePdsHostForServiceAuth(account, serviceUrl);
    const serviceAuthResponse = await this.authenticatedRequest<{ token?: string }>(account, {
      method: 'GET',
      url: `${serviceUrl}/xrpc/com.atproto.server.getServiceAuth`,
      params: {
        aud: `did:web:${pdsHost}`,
        lxm: 'com.atproto.repo.uploadBlob',
        exp: Math.floor(Date.now() / 1000) + 60 * 30,
      },
    });

    const serviceToken = serviceAuthResponse.data?.token;
    if (!serviceToken) {
      throw new Error('Bluesky PDS did not return a service auth token for video upload.');
    }

    const videoServiceUrl = (
      process.env.BLUESKY_VIDEO_SERVICE_URL || DEFAULT_VIDEO_SERVICE_URL
    ).replace(/\/+$/, '');
    const filename = this.resolveVideoFilename(mediaUrl, contentType);

    let jobStatus: Record<string, any>;
    try {
      const uploadResponse = await axios.post(
        `${videoServiceUrl}/xrpc/app.bsky.video.uploadVideo`,
        videoBytes,
        {
          params: {
            did: account.accountId,
            name: filename,
          },
          headers: {
            Authorization: `Bearer ${serviceToken}`,
            'Content-Type': contentType,
            'Content-Length': String(videoBytes.length),
          },
          maxBodyLength: Infinity,
          maxContentLength: Infinity,
        },
      );
      jobStatus = uploadResponse.data?.jobStatus ?? uploadResponse.data;
    } catch (error: any) {
      // Bluesky returns 409 Conflict with the existing jobId/blob when an identical video
      // was already uploaded for this account. Reuse that job instead of failing.
      const errorBody = error?.response?.data;
      const errorJobStatus = errorBody?.jobStatus ?? errorBody;
      if (error?.response?.status === 409 && errorJobStatus && (errorJobStatus.jobId || errorJobStatus.blob)) {
        jobStatus = errorJobStatus;
      } else if (errorJobStatus?.error === 'unconfirmed_email') {
        throw new Error(
          'Bluesky requires a confirmed email address before uploading videos. Confirm your email at bsky.app (Settings → Account), then retry.',
        );
      } else if (errorJobStatus?.message || errorJobStatus?.error) {
        throw new Error(errorJobStatus.message || errorJobStatus.error);
      } else {
        throw error;
      }
    }

    if (jobStatus?.blob) {
      return jobStatus.blob;
    }

    const jobId = jobStatus?.jobId;
    if (!jobId) {
      throw new Error(
        jobStatus?.message ||
          jobStatus?.error ||
          'Bluesky video upload did not return a job ID or video blob.',
      );
    }

    for (let attempt = 0; attempt < this.videoPollMaxAttempts; attempt++) {
      if (attempt > 0 && this.videoPollIntervalMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, this.videoPollIntervalMs));
      }

      const statusResponse = await axios.get(
        `${videoServiceUrl}/xrpc/app.bsky.video.getJobStatus`,
        { params: { jobId } },
      );
      const current = statusResponse.data?.jobStatus ?? statusResponse.data;

      if (current?.blob) {
        return current.blob;
      }

      if (current?.state === 'JOB_STATE_FAILED') {
        throw new Error(
          current.message || current.error || 'Bluesky failed to process the uploaded video.',
        );
      }
    }

    throw new Error('Timed out waiting for Bluesky to finish processing the video.');
  }

  private async fetchProfileWithBearer(
    serviceUrl: string,
    actor: string,
    accessToken: string,
  ): Promise<Record<string, any>> {
    const response = await axios.get(`${serviceUrl}/xrpc/app.bsky.actor.getProfile`, {
      ...publicFetchOptions(serviceUrl),
      params: { actor },
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    return response.data;
  }

  /**
   * Bluesky does not accept remote media URLs; the bytes must be uploaded as a blob
   * and the returned reference embedded in the record.
   */
  private async uploadBlob(
    account: SocialAccount,
    serviceUrl: string,
    mediaUrl: string,
    prefetched?: { data: any; contentType: string },
  ): Promise<Record<string, any> | undefined> {
    try {
      let data: any;
      let contentType: string;
      if (prefetched) {
        data = prefetched.data;
        contentType = prefetched.contentType || 'image/jpeg';
      } else {
        const download = await axios.get(mediaUrl, { ...publicFetchOptions(mediaUrl),  responseType: 'arraybuffer' });
        data = download.data;
        contentType = String(download.headers['content-type'] || '') || 'image/jpeg';
      }

      const response = await this.authenticatedRequest(account, {
        method: 'POST',
        url: `${serviceUrl}/xrpc/com.atproto.repo.uploadBlob`,
        data,
        headers: {
          'Content-Type': contentType,
        },
        maxBodyLength: Infinity,
        maxContentLength: Infinity,
      });

      return response.data.blob;
    } catch (error) {
      this.logger.warn(
        `Bluesky blob upload failed for ${mediaUrl}: ${extractApiError(error, 'bluesky').message}`,
      );
      return undefined;
    }
  }

  /**
   * Build rich-text facets so links and hashtags are clickable.
   *
   * Byte offsets, not character offsets — the AT Protocol indexes UTF-8.
   */
  private buildFacets(text: string): Array<Record<string, any>> {
    const facets: Array<Record<string, any>> = [];
    const encoder = new TextEncoder();

    const patterns: Array<{ regex: RegExp; feature: (match: string) => Record<string, any> }> = [
      {
        regex: /https?:\/\/[^\s]+/g,
        feature: match => ({ $type: 'app.bsky.richtext.facet#link', uri: match }),
      },
      {
        regex: /#(\w+)/g,
        feature: match => ({ $type: 'app.bsky.richtext.facet#tag', tag: match.slice(1) }),
      },
    ];

    for (const { regex, feature } of patterns) {
      for (const match of text.matchAll(regex)) {
        const byteStart = encoder.encode(text.slice(0, match.index)).length;
        const byteEnd = byteStart + encoder.encode(match[0]).length;

        facets.push({
          index: { byteStart, byteEnd },
          features: [feature(match[0])],
        });
      }
    }

    return facets;
  }

  // ---------------------------------------------------------------------------
  // Inbox: replies and mentions from the notification feed
  // ---------------------------------------------------------------------------

  /**
   * Bluesky's direct messages live on a separate chat service that needs its own
   * proxy grant, so this covers the public side: replies and mentions.
   */
  supportsInboxChannel(channel: InboxChannel): boolean {
    return channel === InboxChannel.COMMENT;
  }

  async fetchThreads(
    account: SocialAccount,
    channel: InboxChannel,
    since: Date,
  ): Promise<PlatformThread[]> {
    if (channel !== InboxChannel.COMMENT) return [];

    try {
      const serviceUrl = this.serviceUrl(account);

      // Notifications mix likes, follows and reposts in with replies, so one page of
      // 50 could be all likes and the replies behind it never read. Page back until
      // the notifications are older than `since`.
      // ponytail: capped at 10 pages (1,000 notifications); raise if a busy account
      // still misses replies in its backfill.
      const notifications: any[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 10; page++) {
        const response = await this.authenticatedRequest(account, {
          method: 'GET',
          url: `${serviceUrl}/xrpc/app.bsky.notification.listNotifications`,
          params: { limit: 100, ...(cursor && { cursor }) },
        });
        const batch: any[] = response.data?.notifications || [];
        notifications.push(...batch);
        cursor = response.data?.cursor;
        const oldest = batch[batch.length - 1];
        if (!cursor || !oldest || new Date(oldest.indexedAt) < since) break;
      }

      const threads: PlatformThread[] = [];

      for (const notification of notifications) {
        if (!['reply', 'mention', 'quote'].includes(notification.reason)) continue;

        const sentAt = new Date(notification.indexedAt);
        if (sentAt < since) continue;

        const record = notification.record || {};
        // The root of the reply chain is the conversation; a mention starts its own.
        const rootUri = record.reply?.root?.uri || notification.uri;
        const rkey = String(notification.uri).split('/').pop();

        threads.push({
          channel: InboxChannel.COMMENT,
          externalId: rootUri,
          participantExternalId: notification.author?.did,
          participantName: notification.author?.handle
            ? `@${notification.author.handle}`
            : undefined,
          participantAvatarUrl: notification.author?.avatar,
          permalinkUrl: notification.author?.handle
            ? `https://bsky.app/profile/${notification.author.handle}/post/${rkey}`
            : undefined,
          messages: [
            {
              externalId: notification.uri,
              text: record.text,
              authorExternalId: notification.author?.did,
              authorName: notification.author?.handle
                ? `@${notification.author.handle}`
                : undefined,
              fromMe: notification.author?.did === account.accountId,
              parentExternalId: record.reply?.parent?.uri,
              sentAt,
              // A reply has to name both the record and its hash, so keep them.
              metadata: {
                cid: notification.cid,
                rootUri,
                rootCid: record.reply?.root?.cid || notification.cid,
              },
            },
          ],
        });
      }

      return threads;
    } catch (error) {
      // Thrown, not swallowed: returning [] made a refused login look like "no new
      // messages" in the sync log. The inbox records this run as failed instead.
      const apiError = extractApiError(error, 'bluesky');
      this.logger.warn(`Bluesky notifications unavailable: ${apiError.message}`);
      throw new Error(apiError.message);
    }
  }

  /**
   * A reply is a post record naming the post it answers and the root of the
   * thread, both by URI and content hash, so the parent is looked up to get its
   * cid rather than guessed.
   */
  async sendReply(
    account: SocialAccount,
    _channel: InboxChannel,
    threadExternalId: string,
    text: string,
    replyToExternalId?: string,
  ): Promise<PlatformReplyResult> {
    const serviceUrl = this.serviceUrl(account);

    const parentUri = replyToExternalId || threadExternalId;
    const posts = await this.authenticatedRequest(account, {
      method: 'GET',
      url: `${serviceUrl}/xrpc/app.bsky.feed.getPosts`,
      params: { uris: [parentUri, threadExternalId].join(',') },
    });

    const byUri = new Map<string, any>(
      (posts.data?.posts || []).map((post: any) => [post.uri, post]),
    );
    const parent = byUri.get(parentUri);
    const root = byUri.get(threadExternalId) || parent;

    if (!parent || !root) {
      throw new Error('The post being replied to could not be found on Bluesky.');
    }

    const response = await this.authenticatedRequest(account, {
      method: 'POST',
      url: `${serviceUrl}/xrpc/com.atproto.repo.createRecord`,
      data: {
        repo: account.accountId,
        collection: 'app.bsky.feed.post',
        record: {
          $type: 'app.bsky.feed.post',
          text,
          createdAt: new Date().toISOString(),
          reply: {
            root: { uri: root.uri, cid: root.cid },
            parent: { uri: parent.uri, cid: parent.cid },
          },
        },
      },
    });

    return { externalId: response.data.uri, sentAt: new Date() };
  }
}
