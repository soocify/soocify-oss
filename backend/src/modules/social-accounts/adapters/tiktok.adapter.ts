import { Injectable } from '@nestjs/common';
import axios from 'axios';
import { BasePlatformAdapter } from './base-platform.adapter';
import { PlatformType } from '../../../common/enums';
import {
  PlatformOAuthData,
  PlatformPostData,
  PlatformPostResult,
  PlatformPost,
  PlatformAudienceMetrics,
  TokenRefreshResult,
  TikTokPostOptions,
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

/**
 * TikTok adapter — Content Posting API v2.
 *
 * Publishing is asynchronous: an init call returns a publish_id, TikTok pulls the
 * media from the supplied URL, and the result is polled from the status endpoint.
 *
 * Note on app review: until the app passes TikTok's content-posting audit, only
 * `MEDIA_UPLOAD` (draft to the creator's inbox) is permitted. `DIRECT_POST` requires
 * the audit. TIKTOK_POST_MODE selects which mode this adapter uses.
 *
 * Docs: https://developers.tiktok.com/doc/content-posting-api-get-started
 */
@Injectable()
export class TikTokAdapter extends BasePlatformAdapter implements InboxCapableAdapter {
  private readonly BASE_URL = 'https://open.tiktokapis.com/v2';
  private clientTokenCache: { token: string; expiresAt: number } | null = null;

  constructor() {
    super(PlatformType.TIKTOK);
  }

  /** Turns an image URL into one TikTok accepts (JPEG/WebP). Set by the adapter factory. */
  private imageConverter?: (url: string) => Promise<string>;

  setImageConverter(convert: (url: string) => Promise<string>): void {
    this.imageConverter = convert;
  }

  /** Turns photos into a slideshow video URL. Set by the adapter factory. */
  private slideshowMaker?: (urls: string[]) => Promise<string>;

  setSlideshowMaker(make: (urls: string[]) => Promise<string>): void {
    this.slideshowMaker = make;
  }

  private get postMode(): 'DIRECT_POST' | 'MEDIA_UPLOAD' {
    return process.env.TIKTOK_POST_MODE === 'DIRECT_POST'
      ? 'DIRECT_POST'
      : 'MEDIA_UPLOAD';
  }

  private authHeaders(accessToken: string) {
    return {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
    };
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
        const tokenResponse = await axios.post(
          `${this.BASE_URL}/oauth/token/`,
          new URLSearchParams({
            client_key: process.env.TIKTOK_CLIENT_KEY || '',
            client_secret: process.env.TIKTOK_CLIENT_SECRET || '',
            code: oauthData.code,
            grant_type: 'authorization_code',
            redirect_uri: process.env.TIKTOK_REDIRECT_URI || '',
          }).toString(),
          { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
        );

        accessToken = tokenResponse.data.access_token;
        refreshToken = tokenResponse.data.refresh_token;
        expiresAt = new Date(Date.now() + tokenResponse.data.expires_in * 1000);
      }

      const profile = await this.fetchUserInfo(accessToken as string);

      return {
        platform: PlatformType.TIKTOK,
        accountId: profile.open_id,
        accountName: profile.display_name || profile.username,
        accessToken,
        refreshToken,
        tokenExpiresAt: expiresAt as Date,
        profileImageUrl: profile.avatar_url,
        followerCount: profile.follower_count || 0,
        organizationId,
        clientId,
        metadata: {
          username: profile.username,
          unionId: profile.union_id,
          bioDescription: profile.bio_description,
          isVerified: profile.is_verified,
          profileDeepLink: profile.profile_deep_link,
          profileWebLink: profile.profile_web_link,
          followingCount: profile.following_count,
          likesCount: profile.likes_count,
          videoCount: profile.video_count,
        },
      };
    } catch (error) {
      const apiError = extractApiError(error, 'tiktok');
      this.logger.error(`TikTok connection failed: ${apiError.message}`);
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
        return this.createErrorResult('TikTok requires a video or at least one image');
      }

      let mediaUrls = postData.mediaUrls;
      let isVideo = /\.(mp4|mov|m4v|webm)(\?|#|$)/i.test(mediaUrls[0]);

      // TikTok photo posts cannot carry a chosen Commercial Music track; only videos
      // can. So photos with a chosen track go out as a slideshow video with it.
      if (!isVideo && postData.tiktok?.musicSoundId) {
        if (!this.slideshowMaker) {
          return this.createErrorResult('Music on photo posts needs video rendering, which is not available on this server.');
        }
        mediaUrls = [await this.slideshowMaker(mediaUrls)];
        isVideo = true;
      }
      const title = this.truncateContent(
        postData.title || postData.content || '',
        2200,
      );

      const init = (mode: 'DIRECT_POST' | 'MEDIA_UPLOAD') =>
        isVideo
          ? this.initVideoPost(
              mediaUrls[0],
              title,
              accessToken,
              postData.coverAtSec,
              mode,
              postData.tiktok,
            )
          : this.initPhotoPost(mediaUrls, title, accessToken, mode, postData.tiktok);

      // The user can ask for a draft; otherwise the server's mode decides.
      let mode: 'DIRECT_POST' | 'MEDIA_UPLOAD' = postData.tiktok?.sendAsDraft ? 'MEDIA_UPLOAD' : this.postMode;
      let publishId: string;
      try {
        publishId = await init(mode);
      } catch (error) {
        // Init failed, so nothing was posted and a retry cannot duplicate. Typical cause:
        // an unaudited app posting to a public account. Save as a draft in the inbox instead.
        if (mode !== 'DIRECT_POST') throw error;
        const apiError = extractApiError(error, 'tiktok');
        this.logger.warn(`TikTok direct post refused (${apiError.code}: ${apiError.message}); saving as draft`);
        mode = 'MEDIA_UPLOAD';
        publishId = await init(mode);
      }

      const status = await this.waitForPublish(publishId, accessToken);

      // DIRECT_POST yields a public post id; MEDIA_UPLOAD lands in the creator's
      // inbox and has no public URL until they finish it in the TikTok app.
      const postId = status.publicaly_available_post_id?.[0] || publishId;
      const url = status.publicaly_available_post_id?.[0]
        ? `https://www.tiktok.com/@${account.metadata?.username || ''}/video/${postId}`
        : undefined;

      const result = this.createSuccessResult(postId, url, {
        postMode: mode,
        publishId,
        awaitingCreatorAction: status.status === 'SEND_TO_USER_INBOX',
      });

      this.logSuccess(account, result);
      return result;
    } catch (error) {
      this.logError(account, error);
      const apiError = extractApiError(error, 'tiktok');
      // TikTok's message is often a generic "review our guidelines"; its error code (like
      // unaudited_client_can_only_post_to_private_accounts) is what says what is wrong.
      const code = apiError.code && apiError.code !== 'ok' ? ` [${apiError.code}]` : '';
      return this.createErrorResult(`${apiError.message}${code}`);
    }
  }

  async fetchPosts(account: SocialAccount, days: number): Promise<PlatformPost[]> {
    try {
      const accessToken = await this.ensureValidToken(account);
      const { startDate } = this.getDateRange(days);

      const videos: any[] = [];
      let cursor: number | undefined;
      let hasMore = true;

      // Page through /v2/video/list/ until we pass startDate or TikTok has no more pages.
      while (hasMore && videos.length < 1000) {
        const body: Record<string, any> = { max_count: 20 };
        if (cursor !== undefined) {
          body.cursor = cursor;
        }

        const response = await axios.post(`${this.BASE_URL}/video/list/`, body, {
          headers: this.authHeaders(accessToken),
          params: {
            fields:
              'id,title,video_description,create_time,cover_image_url,share_url,embed_link,view_count,like_count,comment_count,share_count',
          },
        });

        const data = response.data?.data;
        const pageVideos: any[] = data?.videos || [];
        if (pageVideos.length === 0) break;

        videos.push(...pageVideos);

        const oldestTime = pageVideos[pageVideos.length - 1]?.create_time;
        if (oldestTime && new Date(oldestTime * 1000) < startDate) {
          break;
        }

        hasMore = Boolean(data?.has_more && data?.cursor !== undefined);
        cursor = data?.cursor;
      }

      return videos
        .map((video: any) => ({
          id: video.id,
          platform: PlatformType.TIKTOK,
          content: video.video_description || video.title || '',
          contentType: 'video',
          mediaUrls: video.cover_image_url ? [video.cover_image_url] : undefined,
          thumbnailUrl: video.cover_image_url,
          embedUrl: video.id ? `https://www.tiktok.com/player/v1/${video.id}` : video.embed_link,
          publishedAt: new Date(video.create_time * 1000),
          url: video.share_url,
          analytics: (() => {
            const likes = video.like_count || 0;
            const comments = video.comment_count || 0;
            const shares = video.share_count || 0;
            const views = video.view_count || 0;
            const engagement = likes + comments + shares;

            return {
              views,
              likes,
              comments,
              shares,
              saves: 0,
              engagement,
              engagementRate: views ? (engagement / views) * 100 : undefined,
            };
          })(),
          rawData: video,
        }))
        .filter((post: PlatformPost) => post.publishedAt >= startDate);
    } catch (error) {
      const apiError = extractApiError(error, 'tiktok');
      this.logger.error(`Failed to fetch TikTok posts: ${apiError.message}`);
      return [];
    }
  }

  async refreshToken(account: SocialAccount): Promise<TokenRefreshResult> {
    return this.oauthTokenService.refreshToken(PlatformType.TIKTOK, account);
  }

  async getAccountInfo(account: SocialAccount): Promise<Record<string, any>> {
    const accessToken = await this.ensureValidToken(account);
    return this.fetchUserInfo(accessToken);
  }

  async getAudienceMetrics(account: SocialAccount): Promise<PlatformAudienceMetrics> {
    const info = await this.getAccountInfo(account);

    return {
      followers: info.follower_count,
      following: info.following_count,
      postsCount: info.video_count,
      likes: info.likes_count,
      fetchedAt: new Date(),
      raw: info,
    };
  }

  getPostingLimits() {
    return {
      maxTextLength: 2200,
      maxMediaCount: 35, // photo mode; a video post takes exactly one file
      maxHashtags: 30,
      supportedMediaTypes: ['video/mp4', 'video/quicktime', 'video/webm', 'image/jpeg', 'image/webp'],
    };
  }

  private async fetchUserInfo(accessToken: string): Promise<Record<string, any>> {
    const fetchFields = async (fields: string[]) => {
      const response = await axios.get(`${this.BASE_URL}/user/info/`, {
        headers: { Authorization: `Bearer ${accessToken}` },
        params: { fields: fields.join(',') },
      });
      return response.data?.data?.user || {};
    };

    const basic = await fetchFields(['open_id', 'union_id', 'avatar_url', 'display_name']);

    const [profile, stats] = await Promise.all([
      fetchFields([
        'username',
        'bio_description',
        'is_verified',
        'profile_deep_link',
        'profile_web_link',
      ]).catch(() => ({})),
      fetchFields(['follower_count', 'following_count', 'likes_count', 'video_count']).catch(
        () => ({}),
      ),
    ]);

    return { ...basic, ...profile, ...stats };
  }

  /**
   * Obtain an app-level Client Access Token (`clt.`) for app-scoped TikTok APIs
   * such as the Commercial Music Library (`discovery.cml.read`).
   */
  private async getClientAccessToken(): Promise<string> {
    if (this.clientTokenCache && this.clientTokenCache.expiresAt > Date.now() + 60_000) {
      return this.clientTokenCache.token;
    }

    const clientKey = process.env.TIKTOK_CLIENT_KEY || '';
    const clientSecret = process.env.TIKTOK_CLIENT_SECRET || '';
    if (!clientKey || !clientSecret) {
      throw new Error('TikTok client credentials are not configured');
    }

    const response = await axios.post(
      `${this.BASE_URL}/oauth/token/`,
      new URLSearchParams({
        client_key: clientKey,
        client_secret: clientSecret,
        grant_type: 'client_credentials',
      }).toString(),
      { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
    );

    const token = response.data?.access_token;
    const expiresIn = Number(response.data?.expires_in || 7200);
    if (!token) {
      throw new Error('Failed to obtain TikTok client access token');
    }

    this.clientTokenCache = {
      token,
      expiresAt: Date.now() + expiresIn * 1000,
    };
    return token;
  }

  /**
   * Fetch trending tracks from TikTok's pre-cleared Commercial Music Library
   * (`GET /v2/discovery/cml/trending_list/`, scope `discovery.cml.read`).
   */
  async getCommercialMusicTracks(params: {
    genre?: string;
    countryCode?: string;
    dateRange?: '1DAY' | '7DAY' | '30DAY' | '90DAY';
  } = {}): Promise<
    Array<{
      commercialMusicId: string;
      title: string;
      artist: string;
      duration: number;
      thumbnailUrl?: string;
      previewUrl?: string;
      genres: string[];
      rankPosition: string;
      songClipId: string;
      clipDuration: number;
      clipPreviewUrl?: string;
      fullSongClipId?: string;
    }>
  > {
    const clientToken = await this.getClientAccessToken();
    const query: Record<string, string> = {
      country_code: params.countryCode || 'US',
      date_range: params.dateRange || '7DAY',
    };
    if (params.genre && params.genre !== 'ALL') {
      query.genre = params.genre;
    }

    const response = await axios.get(`${this.BASE_URL}/discovery/cml/trending_list/`, {
      headers: { Authorization: `Bearer ${clientToken}` },
      params: query,
    });

    const list: any[] = response.data?.data?.list || [];
    return list
      .map((item) => {
        const trendingClip = item.trending_song_clip;
        const fullClip = item.full_duration_song_clip;
        const fullId = fullClip?.song_clip_id && fullClip.song_clip_id !== '-1' ? fullClip.song_clip_id : undefined;
        const clipId = trendingClip?.song_clip_id || fullId || '';
        return {
          commercialMusicId: String(item.commercial_music_id || ''),
          title: item.commercial_music_name || 'Untitled track',
          artist: item.artist || 'Unknown artist',
          duration: Number(item.duration || 0),
          thumbnailUrl: item.thumbnail_url || undefined,
          previewUrl: item.preview_url || undefined,
          genres: Array.isArray(item.genres) ? item.genres : [],
          rankPosition: String(item.rank_position || ''),
          songClipId: clipId,
          clipDuration: Number(trendingClip?.duration || fullClip?.duration || item.duration || 0),
          clipPreviewUrl: trendingClip?.preview_url || item.preview_url || undefined,
          fullSongClipId: fullId,
        };
      })
      .filter((t) => Boolean(t.songClipId));
  }

  /**
   * Fetch TikTok creator_info for the composer UI (privacy options, interaction
   * limits, max video duration, and creator nickname).
   */
  async getCreatorInfo(account: SocialAccount): Promise<{
    creatorAvatarUrl?: string;
    creatorUsername?: string;
    creatorNickname?: string;
    privacyLevelOptions: string[];
    commentDisabled: boolean;
    duetDisabled: boolean;
    stitchDisabled: boolean;
    maxVideoPostDurationSec: number;
    isAudited: boolean;
  }> {
    const accessToken = await this.ensureValidToken(account);
    const isAudited = process.env.TIKTOK_APP_AUDITED === 'true';

    try {
      const response = await axios.post(
        `${this.BASE_URL}/post/publish/creator_info/query/`,
        {},
        { headers: this.authHeaders(accessToken) },
      );

      const data = response.data?.data || {};
      const options: string[] = Array.isArray(data.privacy_level_options) && data.privacy_level_options.length
        ? data.privacy_level_options
        : ['SELF_ONLY'];

      return {
        creatorAvatarUrl: data.creator_avatar_url || account.profileImageUrl || undefined,
        creatorUsername: data.creator_username || account.metadata?.username || undefined,
        creatorNickname: data.creator_nickname || account.accountName || undefined,
        privacyLevelOptions: isAudited ? options : ['SELF_ONLY'],
        commentDisabled: Boolean(data.comment_disabled),
        duetDisabled: Boolean(data.duet_disabled),
        stitchDisabled: Boolean(data.stitch_disabled),
        maxVideoPostDurationSec: Number(data.max_video_post_duration_sec) || 600,
        isAudited,
      };
    } catch (error) {
      const apiError = extractApiError(error, 'tiktok');
      this.logger.warn(`TikTok creator_info/query failed: ${apiError.message}`);
      // Connected before video.publish was granted: only a reconnect can add the scope.
      if ((error as any)?.response?.data?.error?.code === 'scope_not_authorized') {
        await this.oauthTokenService.markAccountNeedsReconnect(
          account,
          'TikTok posting permission is missing. Please reconnect this TikTok account to allow public posts.',
        );
      }
      return {
        creatorAvatarUrl: account.profileImageUrl || undefined,
        creatorUsername: account.metadata?.username || undefined,
        creatorNickname: account.accountName || undefined,
        privacyLevelOptions: ['SELF_ONLY'],
        commentDisabled: false,
        duetDisabled: false,
        stitchDisabled: false,
        maxVideoPostDurationSec: 600,
        isAudited,
      };
    }
  }

  /**
   * Query the creator's allowed privacy levels. TikTok rejects a DIRECT_POST whose
   * privacy_level the creator has not enabled, so the first permitted value is used.
   */
  private async resolvePrivacyLevel(
    accessToken: string,
    requested?: TikTokPostOptions['privacyLevel'],
  ): Promise<string> {
    // Until TikTok has audited the app, anything it posts must be private ("only me") or
    // TikTok refuses with a generic "review our integration guidelines" error. Asking what
    // the creator allows and taking the first answer picked "everyone" and was refused.
    // Set TIKTOK_APP_AUDITED=true once TikTok approves the app.
    if (process.env.TIKTOK_APP_AUDITED !== 'true') {
      return 'SELF_ONLY';
    }

    if (requested) {
      return requested;
    }

    try {
      const response = await axios.post(
        `${this.BASE_URL}/post/publish/creator_info/query/`,
        {},
        { headers: this.authHeaders(accessToken) },
      );

      const options: string[] = response.data?.data?.privacy_level_options || [];
      return options[0] || 'SELF_ONLY';
    } catch {
      // SELF_ONLY is always permitted, so it is the safe fallback.
      return 'SELF_ONLY';
    }
  }

  private async initVideoPost(
    videoUrl: string,
    title: string,
    accessToken: string,
    coverAtSec: number | undefined,
    mode: 'DIRECT_POST' | 'MEDIA_UPLOAD',
    tiktokOptions?: TikTokPostOptions,
  ): Promise<string> {
    const body: Record<string, any> = {
      source_info: { source: 'PULL_FROM_URL', video_url: videoUrl },
    };

    const endpoint =
      mode === 'DIRECT_POST'
        ? `${this.BASE_URL}/post/publish/video/init/`
        : `${this.BASE_URL}/post/publish/inbox/video/init/`;

    if (mode === 'DIRECT_POST') {
      const privacyLevel = await this.resolvePrivacyLevel(accessToken, tiktokOptions?.privacyLevel);
      body.post_info = {
        title,
        privacy_level: privacyLevel,
        disable_duet: tiktokOptions?.disableDuet ?? false,
        disable_comment: tiktokOptions?.disableComment ?? false,
        disable_stitch: tiktokOptions?.disableStitch ?? false,
        ...(tiktokOptions?.brandOrganicToggle ? { brand_organic_toggle: true } : {}),
        // Branded content cannot be private per TikTok policy.
        ...(tiktokOptions?.brandContentToggle && privacyLevel !== 'SELF_ONLY'
          ? { brand_content_toggle: true }
          : {}),
        // Commercial Music Library track (discovery.cml.read -> song_clip_id).
        ...(tiktokOptions?.musicSoundId
          ? { music_sound_info: { music_sound_id: tiktokOptions.musicSoundId } }
          : {}),
        // Which moment of the video is its cover. Only a direct post takes it: a draft in
        // the creator's inbox is finished in the TikTok app, where they choose the cover.
        ...(coverAtSec !== undefined ? { video_cover_timestamp_ms: Math.round(coverAtSec * 1000) } : {}),
      };
    }

    this.logger.log(`TikTok init → ${endpoint} (mode: ${mode})`);
    const response = await axios.post(endpoint, body, {
      headers: this.authHeaders(accessToken),
    });

    return response.data?.data?.publish_id;
  }

  private async initPhotoPost(
    imageUrls: string[],
    title: string,
    accessToken: string,
    mode: 'DIRECT_POST' | 'MEDIA_UPLOAD',
    tiktokOptions?: TikTokPostOptions,
  ): Promise<string> {
    // TikTok photo posts accept only JPEG and WebP; anything else (PNG from AI
    // tools or screenshots) fails with file_format_check_failed, so it is converted.
    if (this.imageConverter) {
      imageUrls = await Promise.all(imageUrls.map((url) => this.imageConverter!(url)));
    }

    // A draft is finished in the TikTok app, which chooses visibility there.
    const privacyLevel =
      mode === 'DIRECT_POST' ? await this.resolvePrivacyLevel(accessToken, tiktokOptions?.privacyLevel) : undefined;
    const response = await axios.post(
      `${this.BASE_URL}/post/publish/content/init/`,
      {
        media_type: 'PHOTO',
        post_mode: mode,
        post_info: {
          title,
          description: title,
          ...(privacyLevel ? { privacy_level: privacyLevel } : {}),
          ...(tiktokOptions?.autoAddMusic ? { auto_add_music: true } : {}),
          ...(tiktokOptions?.disableComment !== undefined
            ? { disable_comment: tiktokOptions.disableComment }
            : {}),
          ...(tiktokOptions?.brandOrganicToggle ? { brand_organic_toggle: true } : {}),
          ...(tiktokOptions?.brandContentToggle && privacyLevel !== 'SELF_ONLY'
            ? { brand_content_toggle: true }
            : {}),
        },
        source_info: {
          source: 'PULL_FROM_URL',
          photo_images: imageUrls,
          photo_cover_index: 0,
        },
      },
      { headers: this.authHeaders(accessToken) },
    );

    return response.data?.data?.publish_id;
  }

  /**
   * Poll until TikTok finishes pulling and processing the media.
   */
  private async waitForPublish(
    publishId: string,
    accessToken: string,
    { timeoutMs = 5 * 60 * 1000, intervalMs = 4000 } = {},
  ): Promise<Record<string, any>> {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      const response = await axios.post(
        `${this.BASE_URL}/post/publish/status/fetch/`,
        { publish_id: publishId },
        { headers: this.authHeaders(accessToken) },
      );

      const data = response.data?.data || {};
      this.logger.log(`TikTok status ${publishId}: ${data.status}`);

      if (data.status === 'PUBLISH_COMPLETE' || data.status === 'SEND_TO_USER_INBOX') {
        return data;
      }

      if (data.status === 'FAILED') {
        throw new Error(
          `TikTok failed to publish the media: ${data.fail_reason || 'no reason provided'}`,
        );
      }

      await new Promise(resolve => setTimeout(resolve, intervalMs));
    }

    throw new Error('Timed out waiting for TikTok to process the media');
  }

  // ---------------------------------------------------------------------------
  // Inbox: comments on the account's videos
  // ---------------------------------------------------------------------------

  /**
   * TikTok has no direct-message API at all, and comment access needs the
   * comment.list / comment.create scopes granted to the app.
   *
   * Those scopes are granted per app after TikTok's audit, so an app without them
   * gets a 404 on the endpoint — indistinguishable from a broken integration in the
   * logs. Declaring the channel unsupported unless the scope was actually requested
   * keeps every sync from failing the same way once per run.
   */
  supportsInboxChannel(channel: InboxChannel): boolean {
    if (channel !== InboxChannel.COMMENT) return false;

    const granted = (process.env.TIKTOK_SCOPE || '').split(',').map((scope) => scope.trim());
    return granted.includes('comment.list');
  }

  async fetchThreads(
    account: SocialAccount,
    channel: InboxChannel,
    since: Date,
  ): Promise<PlatformThread[]> {
    if (channel !== InboxChannel.COMMENT) return [];

    try {
      const accessToken = await this.ensureValidToken(account);

      const videosResponse = await axios.post(
        `${this.BASE_URL}/video/list/`,
        { max_count: 20 },
        {
          headers: this.authHeaders(accessToken),
          params: { fields: 'id,title,create_time,share_url' },
        },
      );

      const threads: PlatformThread[] = [];

      for (const video of videosResponse.data?.data?.videos || []) {
        const commentsResponse = await axios.post(
          `${this.BASE_URL}/video/comment/list/`,
          { video_id: video.id, max_count: 50 },
          {
            headers: this.authHeaders(accessToken),
            params: { fields: 'id,text,create_time,username,user_id,parent_comment_id' },
          },
        );

        const messages: PlatformMessage[] = (commentsResponse.data?.data?.comments || [])
          .map((comment: any) => ({
            externalId: comment.id,
            text: comment.text,
            authorExternalId: comment.user_id,
            authorName: comment.username,
            fromMe: comment.user_id === account.accountId,
            parentExternalId: comment.parent_comment_id,
            sentAt: new Date(Number(comment.create_time) * 1000),
          }))
          .filter((message: PlatformMessage) => message.sentAt >= since);

        if (!messages.length) continue;

        const firstFromOther = messages.find((m) => !m.fromMe);
        threads.push({
          channel: InboxChannel.COMMENT,
          externalId: video.id,
          participantExternalId: firstFromOther?.authorExternalId,
          participantName: firstFromOther?.authorName ?? messages[0]?.authorName,
          subject: video.title,
          permalinkUrl: video.share_url,
          messages,
        });
      }

      return threads;
    } catch (error) {
      const apiError = extractApiError(error, 'tiktok');
      this.logger.warn(`TikTok comments unavailable: ${apiError.message}`);
      return [];
    }
  }

  async sendReply(
    account: SocialAccount,
    _channel: InboxChannel,
    threadExternalId: string,
    text: string,
    replyToExternalId?: string,
  ): Promise<PlatformReplyResult> {
    const accessToken = await this.ensureValidToken(account);

    const response = await axios.post(
      `${this.BASE_URL}/video/comment/reply/create/`,
      {
        video_id: threadExternalId,
        comment_id: replyToExternalId,
        text,
      },
      { headers: this.authHeaders(accessToken) },
    );

    return {
      externalId: response.data?.data?.comment_id || response.data?.data?.id,
      sentAt: new Date(),
    };
  }
}
