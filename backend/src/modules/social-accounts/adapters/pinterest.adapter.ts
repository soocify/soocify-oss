import { publicFetchOptions } from '../../../common/utils/public-fetch';
import { Injectable } from '@nestjs/common';
import axios from 'axios';
import * as FormData from 'form-data';
import { BasePlatformAdapter } from './base-platform.adapter';
import { PlatformType } from '../../../common/enums';
import {
  PlatformOAuthData,
  PlatformPostData,
  PlatformPostResult,
  PlatformPost,
  PlatformAnalytics,
  PlatformAudienceMetrics,
  TokenRefreshResult,
} from '../../../common/interfaces/platform.interface';
import { SocialAccount } from '../entities/social-account.entity';
import { extractApiError } from '../../../common/utils/api-error.util';

export const PINTEREST_API_URL = 'https://api.pinterest.com/v5';

function pinterestApiUrl(): string {
  return (process.env.PINTEREST_API_URL || PINTEREST_API_URL).replace(/\/+$/, '');
}

/**
 * Pinterest adapter — API v5.
 *
 * Every Pin belongs to a board, so a default board is resolved at connect time and
 * stored in metadata; a post can override it via postData.metadata.boardId.
 *
 * Docs: https://developers.pinterest.com/docs/api/v5/
 */
@Injectable()
export class PinterestAdapter extends BasePlatformAdapter {
  constructor() {
    super(PlatformType.PINTEREST);
  }

  async connect(
    oauthData: PlatformOAuthData,
    organizationId: string,
    clientId?: string,
  ): Promise<Partial<SocialAccount>> {
    try {
      let accessToken = oauthData.accessToken;
      let refreshToken = oauthData.refreshToken;
      let expiresAt = oauthData.expiresAt;

      if (oauthData.code && !accessToken) {
        const credentials = Buffer.from(
          `${process.env.PINTEREST_APP_ID}:${process.env.PINTEREST_APP_SECRET}`,
        ).toString('base64');

        const tokenResponse = await axios.post(
          `${pinterestApiUrl()}/oauth/token`,
          new URLSearchParams({
            grant_type: 'authorization_code',
            code: oauthData.code,
            redirect_uri: process.env.PINTEREST_REDIRECT_URI || '',
          }).toString(),
          {
            headers: {
              Authorization: `Basic ${credentials}`,
              'Content-Type': 'application/x-www-form-urlencoded',
            },
          },
        );

        accessToken = tokenResponse.data.access_token;
        refreshToken = tokenResponse.data.refresh_token;
        expiresAt = new Date(Date.now() + tokenResponse.data.expires_in * 1000);
      }

      const profile = await this.fetchUserAccount(accessToken as string);
      let boards = await this.fetchBoards(accessToken as string);
      if (boards.length === 0 && pinterestApiUrl().includes('api-sandbox')) {
        const created = await this.createBoardWithToken(accessToken as string, {
          name: 'Soocify Pins',
          description: 'Pins published through Soocify',
          privacy: 'PUBLIC',
        }).catch(() => null);
        if (created) boards = [created];
      }
      const defaultBoard =
        boards.find((board) => board.privacy === 'PUBLIC') || boards[0];

      return {
        platform: PlatformType.PINTEREST,
        accountId: profile.username || profile.id,
        accountName: profile.username,
        accessToken,
        refreshToken,
        tokenExpiresAt: expiresAt as Date,
        profileImageUrl: profile.profile_image,
        followerCount: profile.follower_count || 0,
        organizationId,
        clientId,
        metadata: {
          username: profile.username,
          accountType: profile.account_type,
          websiteUrl: profile.website_url,
          pinCount: profile.pin_count,
          defaultBoardId: defaultBoard?.id,
          boards: boards.map((board) => ({
            id: board.id,
            name: board.name,
            description: board.description,
            privacy: board.privacy,
          })),
        },
      };
    } catch (error) {
      const apiError = extractApiError(error, 'pinterest');
      this.logger.error(`Pinterest connection failed: ${apiError.message}`);
      throw new Error(apiError.message);
    }
  }

  async post(
    account: SocialAccount,
    postData: PlatformPostData,
  ): Promise<PlatformPostResult> {
    try {
      const accessToken = await this.ensureValidToken(account);

      if (!postData.mediaUrls || postData.mediaUrls.length === 0) {
        return this.createErrorResult('Pinterest requires an image or video for the Pin');
      }

      let boardId = postData.boardId || account.metadata?.defaultBoardId;

      if (!boardId) {
        let boards = await this.fetchBoards(accessToken);
        if (boards.length === 0 && pinterestApiUrl().includes('api-sandbox')) {
          const created = await this.createBoardWithToken(accessToken, {
            name: 'Soocify Pins',
            description: 'Pins published through Soocify',
            privacy: 'PUBLIC',
          }).catch(() => null);
          if (created) boards = [created];
        }
        const fallbackBoard = boards.find((b) => b.privacy === 'PUBLIC') || boards[0];
        boardId = fallbackBoard?.id;
      }

      if (!boardId) {
        return this.createErrorResult(
          'No Pinterest board available. Create a board in the Pinterest Board selector or on Pinterest, then retry.',
        );
      }

      const mediaUrl = postData.mediaUrls[0];
      const isVideo = /\.(mp4|mov|m4v|webm)(\?|#|$)/i.test(mediaUrl);

      let mediaSource: Record<string, any>;
      if (isVideo) {
        const mediaId = await this.uploadVideo(mediaUrl, accessToken);
        mediaSource = {
          source_type: 'video_id',
          media_id: mediaId,
          ...(postData.coverUrl
            ? { cover_image_url: postData.coverUrl }
            : {
                cover_image_key_frame_time:
                  typeof postData.coverAtSec === 'number' && postData.coverAtSec >= 0
                    ? Math.round(postData.coverAtSec)
                    : 1,
              }),
        };
      } else {
        mediaSource = { source_type: 'image_url', url: mediaUrl };
      }

      const rawTitle =
        (postData.title?.trim() && postData.title.trim() !== 'Untitled Post'
          ? postData.title.trim()
          : '') ||
        (postData.content || '')
          .split(/\r?\n/)
          .map((line) => line.trim())
          .find(Boolean) ||
        '';

      const pinPayload: Record<string, any> = {
        board_id: boardId,
        title: this.truncateContent(rawTitle, 100),
        description: this.truncateContent(postData.content || '', 800),
        media_source: mediaSource,
      };
      if (postData.linkUrl?.trim()) {
        pinPayload.link = postData.linkUrl.trim();
      }

      const response = await axios.post(
        `${pinterestApiUrl()}/pins`,
        pinPayload,
        { headers: { Authorization: `Bearer ${accessToken}` } },
      );

      const result = this.createSuccessResult(
        response.data.id,
        `https://www.pinterest.com/pin/${response.data.id}/`,
        { boardId, mediaType: isVideo ? 'video' : 'image' },
      );

      this.logSuccess(account, result);
      return result;
    } catch (error) {
      this.logError(account, error);
      const apiError = extractApiError(error, 'pinterest');
      return this.createErrorResult(apiError.message);
    }
  }

  async fetchPosts(account: SocialAccount, days: number): Promise<PlatformPost[]> {
    try {
      const accessToken = await this.ensureValidToken(account);
      const { startDate, endDate } = this.getDateRange(days);

      const response = await axios.get(`${pinterestApiUrl()}/pins`, {
        params: { page_size: 100 },
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      const pins = (response.data?.items || []).filter(
        (pin: any) => new Date(pin.created_at) >= startDate,
      );

      return Promise.all(
        pins.map(async (pin: any) => ({
          id: pin.id,
          platform: PlatformType.PINTEREST,
          content: pin.description || pin.title || '',
          mediaUrls: pin.media?.images?.['1200x']?.url
            ? [pin.media.images['1200x'].url]
            : undefined,
          publishedAt: new Date(pin.created_at),
          url: `https://www.pinterest.com/pin/${pin.id}/`,
          analytics: await this.fetchPinAnalytics(pin.id, startDate, endDate, accessToken),
          rawData: pin,
        })),
      );
    } catch (error) {
      const apiError = extractApiError(error, 'pinterest');
      this.logger.error(`Failed to fetch Pinterest pins: ${apiError.message}`);
      return [];
    }
  }

  async refreshToken(account: SocialAccount): Promise<TokenRefreshResult> {
    return this.oauthTokenService.refreshToken(PlatformType.PINTEREST, account);
  }

  async getAccountInfo(account: SocialAccount): Promise<Record<string, any>> {
    const accessToken = await this.ensureValidToken(account);
    return this.fetchUserAccount(accessToken);
  }

  async getAudienceMetrics(account: SocialAccount): Promise<PlatformAudienceMetrics> {
    const profile = await this.getAccountInfo(account);

    return {
      followers: profile.follower_count,
      following: profile.following_count,
      postsCount: profile.pin_count,
      fetchedAt: new Date(),
      raw: profile,
    };
  }

  getPostingLimits() {
    return {
      maxTextLength: 800,
      maxMediaCount: 1,
      supportedMediaTypes: ['image/jpeg', 'image/png', 'video/mp4', 'video/quicktime'],
    };
  }

  /**
   * Upload a video to Pinterest API v5:
   *  1. POST /v5/media ({ media_type: 'video' }) to get media_id + presigned S3 POST params
   *  2. POST multipart/form-data to upload_url with all upload_parameters followed by `file`
   *  3. Poll GET /v5/media/{media_id} until status === 'succeeded'
   */
  private async uploadVideo(
    mediaUrl: string,
    accessToken: string,
    pollIntervalMs = 2500,
    timeoutMs = 5 * 60 * 1000,
  ): Promise<string> {
    try {
      this.logger.log(`[Pinterest] Registering video upload session...`);
      const registerResp = await axios.post(
        `${pinterestApiUrl()}/media`,
        { media_type: 'video' },
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          timeout: 30_000,
        },
      );

      const mediaId: string | undefined = registerResp.data?.media_id;
      const uploadUrl: string | undefined = registerResp.data?.upload_url;
      const uploadParameters: Record<string, any> = registerResp.data?.upload_parameters || {};

      if (!mediaId || !uploadUrl) {
        throw new Error('Pinterest did not return a valid media upload session');
      }

      this.logger.log(`[Pinterest] Media ${mediaId} registered; downloading source video...`);
      const videoResp = await axios.get(mediaUrl, { ...publicFetchOptions(mediaUrl), 
        responseType: 'arraybuffer',
        timeout: 90_000,
        maxContentLength: Infinity,
      });
      const videoBuffer = Buffer.from(videoResp.data);
      const rawContentType =
        typeof videoResp.headers?.['content-type'] === 'string'
          ? videoResp.headers['content-type'].split(';')[0].trim().toLowerCase()
          : '';
      const contentType = rawContentType.startsWith('video/')
        ? rawContentType
        : /\.mov(\?|#|$)/i.test(mediaUrl)
          ? 'video/quicktime'
          : 'video/mp4';
      const ext = contentType === 'video/quicktime' ? 'mov' : 'mp4';

      const form = new FormData();
      for (const [key, value] of Object.entries(uploadParameters)) {
        if (value !== undefined && value !== null) {
          form.append(key, String(value));
        }
      }
      // AWS S3 requires `file` to be the final field in a presigned multipart POST.
      form.append('file', videoBuffer, {
        filename: `video.${ext}`,
        contentType,
        knownLength: videoBuffer.length,
      });

      const bodyBuffer = form.getBuffer();
      // Do NOT send Pinterest's Bearer token to S3; upload_parameters carries the signature.
      // Sending a materialized Buffer with explicit Content-Length avoids S3 411/501 errors.
      const uploadHeaders: Record<string, string> = {
        ...form.getHeaders(),
        'Content-Length': String(bodyBuffer.length),
      };

      this.logger.log(
        `[Pinterest] Uploading ${(videoBuffer.length / (1024 * 1024)).toFixed(1)} MB to S3 for media ${mediaId}...`,
      );

      try {
        const s3Resp = await axios.post(uploadUrl, bodyBuffer, {
          headers: uploadHeaders,
          maxContentLength: Infinity,
          maxBodyLength: Infinity,
          timeout: 180_000,
        });
        this.logger.log(
          `[Pinterest] S3 upload finished for media ${mediaId} (HTTP ${s3Resp.status}); polling processing status...`,
        );
      } catch (s3Error: any) {
        const rawBody =
          typeof s3Error?.response?.data === 'string'
            ? s3Error.response.data
            : Buffer.isBuffer(s3Error?.response?.data)
              ? s3Error.response.data.toString('utf8')
              : '';
        const xmlMessage = rawBody.match(/<Message>([^<]+)<\/Message>/i)?.[1];
        const detail = xmlMessage || s3Error?.message || 'S3 upload failed';
        this.logger.error(
          `Pinterest S3 video upload failed (${s3Error?.response?.status || 'network'}): ${detail}`,
        );
        throw new Error(`Pinterest video upload failed: ${detail}`);
      }

      const startPollAt = Date.now();
      const deadline = startPollAt + timeoutMs;
      let lastStatus: string | undefined;

      while (Date.now() < deadline) {
        const statusResp = await axios.get(`${pinterestApiUrl()}/media/${mediaId}`, {
          headers: { Authorization: `Bearer ${accessToken}` },
          timeout: 30_000,
        });
        const status: string | undefined = statusResp.data?.status;

        if (status !== lastStatus) {
          this.logger.log(`[Pinterest] Media ${mediaId} status: ${status}`);
          lastStatus = status;
        }

        if (status === 'succeeded') {
          return mediaId;
        }

        if (status === 'failed') {
          throw new Error(
            'Pinterest failed to process the video. Make sure it is a valid MP4/MOV video (4 seconds to 15 minutes, under 2 GB).',
          );
        }

        // If Pinterest never moves past `registered` after 60s, the S3 upload wasn't ingested.
        if (status === 'registered' && Date.now() - startPollAt > 60_000) {
          throw new Error(
            'Pinterest did not begin processing the uploaded video (stayed in "registered"). Please retry.',
          );
        }

        await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
      }

      throw new Error('Timed out waiting for Pinterest to process the video');
    } catch (error: any) {
      if (error?.response?.data) {
        this.logger.error(
          `[Pinterest] Video upload API error (${error.response.status}): ${JSON.stringify(error.response.data).slice(0, 500)}`,
        );
      }
      throw error;
    }
  }

  /** Fetch all boards on the user's Pinterest account (auto-seeding one in Sandbox if empty). */
  async listBoards(account: SocialAccount): Promise<
    Array<{ id: string; name: string; description?: string; privacy?: string }>
  > {
    const accessToken = await this.ensureValidToken(account);
    let boards = await this.fetchBoards(accessToken);

    if (boards.length === 0 && pinterestApiUrl().includes('api-sandbox')) {
      const created = await this.createBoardWithToken(accessToken, {
        name: 'Soocify Pins',
        description: 'Pins published through Soocify',
        privacy: 'PUBLIC',
      }).catch(() => null);
      if (created) boards = [created];
    }

    return boards.map((board) => ({
      id: board.id,
      name: board.name,
      description: board.description,
      privacy: board.privacy,
    }));
  }

  /** Create a new Pinterest board via POST /v5/boards. */
  async createBoard(
    account: SocialAccount,
    input: { name: string; description?: string; privacy?: 'PUBLIC' | 'SECRET' },
  ): Promise<{ id: string; name: string; description?: string; privacy?: string }> {
    const accessToken = await this.ensureValidToken(account);
    const board = await this.createBoardWithToken(accessToken, input);
    return {
      id: board.id,
      name: board.name,
      description: board.description,
      privacy: board.privacy,
    };
  }

  private async createBoardWithToken(
    accessToken: string,
    input: { name: string; description?: string; privacy?: 'PUBLIC' | 'SECRET' },
  ): Promise<any> {
    const response = await axios.post(
      `${pinterestApiUrl()}/boards`,
      {
        name: input.name.trim(),
        ...(input.description?.trim() ? { description: input.description.trim() } : {}),
        privacy: input.privacy || 'PUBLIC',
      },
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
      },
    );
    return response.data;
  }

  private async fetchUserAccount(accessToken: string): Promise<Record<string, any>> {
    const response = await axios.get(`${pinterestApiUrl()}/user_account`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    return response.data;
  }

  private async fetchBoards(accessToken: string): Promise<any[]> {
    try {
      const response = await axios.get(`${pinterestApiUrl()}/boards`, {
        params: { page_size: 100 },
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      return response.data?.items || [];
    } catch {
      return [];
    }
  }

  private async fetchPinAnalytics(
    pinId: string,
    startDate: Date,
    endDate: Date,
    accessToken: string,
  ): Promise<PlatformAnalytics> {
    try {
      const response = await axios.get(`${pinterestApiUrl()}/pins/${pinId}/analytics`, {
        params: {
          start_date: startDate.toISOString().split('T')[0],
          end_date: endDate.toISOString().split('T')[0],
          metric_types: 'IMPRESSION,SAVE,PIN_CLICK,OUTBOUND_CLICK',
        },
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      const summary = response.data?.all?.summary_metrics || {};

      return {
        impressions: summary.IMPRESSION,
        saves: summary.SAVE,
        clicks: (summary.PIN_CLICK || 0) + (summary.OUTBOUND_CLICK || 0),
        engagement: (summary.SAVE || 0) + (summary.PIN_CLICK || 0),
        engagementRate: summary.IMPRESSION
          ? (((summary.SAVE || 0) + (summary.PIN_CLICK || 0)) / summary.IMPRESSION) * 100
          : undefined,
      };
    } catch {
      // Analytics require a business account and can lag behind new Pins.
      return {};
    }
  }
}
