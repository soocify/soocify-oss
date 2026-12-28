import { Injectable } from '@nestjs/common';
import axios from 'axios';
import { BasePlatformAdapter } from './base-platform.adapter';
import { ContentType, PlatformType } from '../../../common/enums';
import {
  PlatformOAuthData,
  PlatformPostData,
  PlatformPostResult,
  PlatformPost,
  PlatformAudienceMetrics,
  TokenRefreshResult,
  PlatformAnalytics,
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
import { setYoutubeThumbnail } from './youtube-thumbnail';
import { extractApiError } from '../../../common/utils/api-error.util';

@Injectable()
export class YouTubeAdapter extends BasePlatformAdapter implements InboxCapableAdapter {
  private readonly BASE_URL = 'https://www.googleapis.com/youtube/v3';
  private readonly UPLOAD_URL = 'https://www.googleapis.com/upload/youtube/v3/videos';

  constructor() {
    super(PlatformType.YOUTUBE);
  }

  async connect(
    oauthData: PlatformOAuthData,
    organizationId: string,
    clientId?: string,
  ): Promise<Partial<SocialAccount>> {
    try {
      this.logger.log('Connecting YouTube account...');

      let accessToken = oauthData.accessToken;
      let refreshToken = oauthData.refreshToken;

      // Exchange code for tokens if needed
      if (oauthData.code && !accessToken) {
        const tokenResponse = await axios.post(
          'https://oauth2.googleapis.com/token',
          {
            code: oauthData.code,
            client_id: process.env.GOOGLE_CLIENT_ID,
            client_secret: process.env.GOOGLE_CLIENT_SECRET,
            redirect_uri: process.env.GOOGLE_REDIRECT_URI,
            grant_type: 'authorization_code',
          },
        );

        accessToken = tokenResponse.data.access_token;
        refreshToken = tokenResponse.data.refresh_token;
      }

      // Get channel info
      const channelResponse = await axios.get(
        `${this.BASE_URL}/channels`,
        {
          params: {
            part: 'snippet,contentDetails,statistics',
            mine: true,
          },
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
      );

      if (!channelResponse.data.items || channelResponse.data.items.length === 0) {
        throw new Error('No YouTube channel found for this account');
      }

      const channel = channelResponse.data.items[0];

      const expiresAt = new Date();
      expiresAt.setHours(expiresAt.getHours() + 1); // Google tokens expire in 1 hour

      return {
        platform: PlatformType.YOUTUBE,
        accountId: channel.id,
        accountName: channel.snippet.title,
        accessToken,
        refreshToken,
        tokenExpiresAt: expiresAt,
        organizationId,
        clientId,
        metadata: {
          channelTitle: channel.snippet.title,
          channelDescription: channel.snippet.description,
          thumbnail: channel.snippet.thumbnails?.default?.url,
          subscriberCount: channel.statistics?.subscriberCount,
          videoCount: channel.statistics?.videoCount,
        },
      };
    } catch (error) {
      const apiError = extractApiError(error, 'youtube');
      this.logger.error(`YouTube connection failed: ${apiError.message}`);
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
        return this.createErrorResult('YouTube requires a video file');
      }

      const videoUrl = postData.mediaUrls[0];
      const title = this.buildVideoTitle(postData.title, postData.content, postData.isShort);
      const description = (postData.content || '').replace(/[<>]/g, '').substring(0, 5000);
      const tags = this.buildVideoTags(
        postData.hashtags || this.extractHashtags(postData.content || ''),
        postData.isShort,
      );

      // Prepare video metadata
      const metadata: any = {
        snippet: {
          title,
          description,
          ...(tags.length > 0 ? { tags } : {}),
          categoryId: '22', // People & Blogs
        },
        status: {
          privacyStatus: 'public',
          selfDeclaredMadeForKids: false,
        },
      };

      // Use a resumable upload session so metadata is validated and attached atomically
      // before any video bytes are sent. Uploading with uploadType=media + PUT /videos
      // creates an "unknown" video on YouTube if the metadata update fails.
      const initResponse = await axios.post(
        this.UPLOAD_URL,
        metadata,
        {
          params: {
            part: 'snippet,status',
            uploadType: 'resumable',
          },
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json; charset=UTF-8',
            'X-Upload-Content-Type': 'video/*',
          },
        },
      );

      const uploadUrl = initResponse.headers?.location;
      if (!uploadUrl) {
        return this.createErrorResult('YouTube did not return an upload session URL');
      }

      // Download video and stream it straight into the resumable upload session
      const videoResponse = await axios.get(videoUrl, {
        responseType: 'stream',
      });

      const contentType = videoResponse.headers?.['content-type'];
      const uploadHeaders: Record<string, string> = {
        'Content-Type':
          typeof contentType === 'string' && contentType.startsWith('video/')
            ? contentType
            : 'video/*',
      };
      if (videoResponse.headers?.['content-length']) {
        uploadHeaders['Content-Length'] = String(videoResponse.headers['content-length']);
      }

      const uploadResponse = await axios.put(
        uploadUrl,
        videoResponse.data,
        {
          headers: uploadHeaders,
          maxContentLength: Infinity,
          maxBodyLength: Infinity,
        },
      );

      const videoId = uploadResponse.data?.id;
      if (!videoId) {
        return this.createErrorResult('YouTube upload completed without returning a video ID');
      }

      await setYoutubeThumbnail(videoId, postData.coverUrl, accessToken);

      const result = this.createSuccessResult(
        videoId,
        `https://www.youtube.com/watch?v=${videoId}`,
        { isShort: postData.isShort },
      );

      this.logSuccess(account, result);
      return result;
    } catch (error) {
      this.logError(account, error);
      const apiError = extractApiError(error, 'youtube');
      return this.createErrorResult(apiError.message);
    }
  }

  /**
   * Build a valid YouTube title (non-empty, single-line, no angle brackets, max 100 chars
   * including any appended #Shorts tag).
   */
  private buildVideoTitle(title?: string, content?: string, isShort?: boolean): string {
    const firstLine = (content || '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    const raw = (title?.trim() && title.trim() !== 'Untitled Post' ? title.trim() : '') || firstLine || '';
    const cleaned = raw.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim() || 'Uploaded via Soocify';

    if (isShort && !/#shorts\b/i.test(cleaned)) {
      const suffix = ' #Shorts';
      return `${this.truncateContent(cleaned, 100 - suffix.length)}${suffix}`;
    }

    return this.truncateContent(cleaned, 100);
  }

  /**
   * Normalize hashtags into valid YouTube tags (no leading '#', no angle brackets,
   * total length capped well within YouTube's 500-character tag budget).
   */
  private buildVideoTags(rawTags: string[], isShort?: boolean): string[] {
    const candidates = [
      ...(isShort ? ['Shorts'] : []),
      ...rawTags,
    ];

    const seen = new Set<string>();
    const tags: string[] = [];
    let totalLength = 0;

    for (const raw of candidates) {
      const tag = String(raw || '')
        .replace(/^#+/, '')
        .replace(/[<>]/g, '')
        .trim();
      if (!tag) continue;

      const key = tag.toLowerCase();
      if (seen.has(key)) continue;

      // YouTube counts quotes around multi-word tags + separating commas toward the 500-char limit.
      const cost = tag.length + (tag.includes(' ') ? 2 : 0) + (tags.length > 0 ? 1 : 0);
      if (totalLength + cost > 450) break;

      seen.add(key);
      tags.push(tag);
      totalLength += cost;
    }

    return tags;
  }

  async fetchPosts(
    account: SocialAccount,
    days: number,
  ): Promise<PlatformPost[]> {
    try {
      const accessToken = await this.ensureValidToken(account);
      const { startDate } = this.getDateRange(days);

      // Get uploads playlist
      const channelResponse = await axios.get(
        `${this.BASE_URL}/channels`,
        {
          params: {
            part: 'contentDetails',
            id: account.accountId,
          },
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
      );

      const uploadsPlaylistId = channelResponse.data.items[0]?.contentDetails
        ?.relatedPlaylists?.uploads;

      if (!uploadsPlaylistId) {
        return [];
      }

      // Walk the uploads playlist.
      //
      // One page is 50 items, and a channel with more than that used to lose
      // everything past the first page — the list came back short and looked like
      // the channel had few videos. The playlist is newest-first, so paging stops
      // as soon as a page ends older than the window rather than reading the
      // whole history every sync.
      const videoIds: string[] = [];
      let pageToken: string | undefined;
      const MAX_PAGES = 10; // 500 videos, enough for any window we ask for

      for (let page = 0; page < MAX_PAGES; page += 1) {
        const playlistResponse = await axios.get(`${this.BASE_URL}/playlistItems`, {
          params: {
            part: 'snippet,contentDetails',
            playlistId: uploadsPlaylistId,
            maxResults: 50,
            ...(pageToken ? { pageToken } : {}),
          },
          headers: { Authorization: `Bearer ${accessToken}` },
        });

        const items = playlistResponse.data.items || [];
        if (!items.length) break;

        videoIds.push(...items.map((item: any) => item.contentDetails.videoId));

        // videoPublishedAt is the upload date; the last item on the page is the
        // oldest one on it.
        const oldest = items[items.length - 1]?.contentDetails?.videoPublishedAt;
        if (oldest && new Date(oldest) < startDate) break;

        pageToken = playlistResponse.data.nextPageToken;
        if (!pageToken) break;
      }

      if (!videoIds.length) return [];

      // The videos endpoint takes at most 50 ids per call.
      const batches: string[][] = [];
      for (let index = 0; index < videoIds.length; index += 50) {
        batches.push(videoIds.slice(index, index + 50));
      }

      const videos: any[] = [];
      for (const batch of batches) {
        const videosResponse = await axios.get(`${this.BASE_URL}/videos`, {
          params: {
            part: 'snippet,statistics,contentDetails',
            id: batch.join(','),
          },
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        videos.push(...(videosResponse.data.items || []));
      }

      // Filter by date and transform
      return videos
        .filter((video: any) => {
          const publishedAt = new Date(video.snippet.publishedAt);
          return publishedAt >= startDate;
        })
        .map((video: any) => this.transformPost(video));
    } catch (error) {
      const apiError = extractApiError(error, 'youtube');
      this.logger.error(`Failed to fetch YouTube posts: ${apiError.message}`);
      return [];
    }
  }

  async refreshToken(account: SocialAccount): Promise<TokenRefreshResult> {
    return this.oauthTokenService.refreshToken(PlatformType.YOUTUBE, account);
  }

  async getAccountInfo(account: SocialAccount): Promise<Record<string, any>> {
    try {
      const accessToken = await this.ensureValidToken(account);

      const response = await axios.get(
        `${this.BASE_URL}/channels`,
        {
          params: {
            part: 'snippet,statistics,contentDetails',
            id: account.accountId,
          },
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
      );

      return response.data.items?.[0] || {};
    } catch (error) {
      const apiError = extractApiError(error, 'youtube');
      throw new Error(apiError.message);
    }
  }

  async getAudienceMetrics(account: SocialAccount): Promise<PlatformAudienceMetrics> {
    const channel = await this.getAccountInfo(account);
    const stats = channel?.statistics || {};
    const hidden = stats.hiddenSubscriberCount === true;
    const parseCount = (value: unknown): number | undefined => {
      if (value == null || value === '') return undefined;
      const n = Number(value);
      return Number.isFinite(n) ? n : undefined;
    };

    return {
      followers: hidden ? undefined : parseCount(stats.subscriberCount),
      postsCount: parseCount(stats.videoCount),
      views: parseCount(stats.viewCount),
      fetchedAt: new Date(),
      raw: channel,
    };
  }

  /** The YouTube Data API serves public channel and video statistics. */
  readonly supportsPublicLookup = true;

  /**
   * Public reads need either an API key or a connected account's token.
   *
   * A key is preferable for competitor tracking: it does not spend a customer's OAuth
   * session and keeps the quota attributable to us rather than to them.
   */
  private publicAuth(account?: SocialAccount): Record<string, any> {
    const apiKey = process.env.YOUTUBE_API_KEY || process.env.GOOGLE_API_KEY;
    if (apiKey) {
      return { params: { key: apiKey } };
    }

    if (account?.accessToken) {
      return { headers: { Authorization: `Bearer ${account.accessToken}` } };
    }

    throw new Error(
      'YouTube public lookups need YOUTUBE_API_KEY, or a connected YouTube account to borrow a token from.',
    );
  }

  async fetchPublicProfile(handle: string, account?: SocialAccount): Promise<PublicProfile> {
    const auth = this.publicAuth(account);
    const bare = handle.replace(/^@/, '');

    // A channel can be addressed three ways and only one works per parameter, so the
    // form of the handle decides which: UC… is an id, anything else is a @handle.
    const params: Record<string, string> = bare.startsWith('UC')
      ? { id: bare }
      : { forHandle: `@${bare}` };

    const response = await axios.get(`${this.BASE_URL}/channels`, {
      ...auth,
      params: { part: 'snippet,statistics', ...params, ...(auth.params || {}) },
    });

    const channel = response.data?.items?.[0];
    if (!channel) {
      throw new Error(`No YouTube channel found for "${handle}"`);
    }

    return {
      platformAccountId: channel.id,
      handle: channel.snippet?.customUrl || channel.snippet?.title,
      displayName: channel.snippet?.title,
      profileImageUrl: channel.snippet?.thumbnails?.default?.url,
      followerCount: Number(channel.statistics?.subscriberCount || 0),
      postsCount: Number(channel.statistics?.videoCount || 0),
      totalViews: channel.statistics?.viewCount,
      raw: channel,
    };
  }

  async fetchPublicPosts(
    handle: string,
    days: number,
    account?: SocialAccount,
  ): Promise<PublicPost[]> {
    const auth = this.publicAuth(account);
    const profile = await this.fetchPublicProfile(handle, account);
    const { startDate } = this.getDateRange(days);

    // The uploads playlist lists a channel's videos for one quota unit; the search
    // endpoint would cost a hundred times as much for the same thing.
    const channelResponse = await axios.get(`${this.BASE_URL}/channels`, {
      ...auth,
      params: { part: 'contentDetails', id: profile.platformAccountId, ...(auth.params || {}) },
    });

    const uploadsId =
      channelResponse.data?.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
    if (!uploadsId) {
      return [];
    }

    const playlistResponse = await axios.get(`${this.BASE_URL}/playlistItems`, {
      ...auth,
      params: {
        part: 'snippet,contentDetails',
        playlistId: uploadsId,
        maxResults: 50,
        ...(auth.params || {}),
      },
    });

    const recent = (playlistResponse.data?.items || []).filter(
      (item: any) => new Date(item.contentDetails?.videoPublishedAt) >= startDate,
    );

    if (recent.length === 0) {
      return [];
    }

    // Statistics come from a separate endpoint, but up to 50 ids in one call.
    const statsResponse = await axios.get(`${this.BASE_URL}/videos`, {
      ...auth,
      params: {
        part: 'statistics',
        id: recent.map((item: any) => item.contentDetails.videoId).join(','),
        ...(auth.params || {}),
      },
    });

    const statsById = new Map<string, any>(
      (statsResponse.data?.items || []).map((video: any) => [video.id, video.statistics]),
    );

    return recent.map((item: any) => {
      const videoId = item.contentDetails.videoId;
      const stats = statsById.get(videoId) || {};

      return {
        platformPostId: videoId,
        content: item.snippet?.title,
        url: `https://www.youtube.com/watch?v=${videoId}`,
        mediaUrls: [item.snippet?.thumbnails?.high?.url].filter(Boolean),
        publishedAt: new Date(item.contentDetails.videoPublishedAt),
        likes: Number(stats.likeCount || 0),
        comments: Number(stats.commentCount || 0),
        shares: 0, // YouTube does not publish share counts
        views: stats.viewCount,
        raw: { ...item, statistics: stats },
      };
    });
  }

  getPostingLimits() {
    return {
      maxTextLength: 5000,
      maxMediaCount: 1,
      supportedMediaTypes: ['video/mp4', 'video/quicktime', 'video/x-msvideo'],
    };
  }

  /**
   * Helper: Transform YouTube video to standard format
   */
  private transformPost(video: any): PlatformPost {
    const analytics: PlatformAnalytics = {
      views: parseInt(video.statistics?.viewCount || '0'),
      likes: parseInt(video.statistics?.likeCount || '0'),
      comments: parseInt(video.statistics?.commentCount || '0'),
    };

    // Calculate engagement
    analytics.engagement =
      (analytics.likes || 0) + (analytics.comments || 0);

    // Calculate engagement rate
    if (analytics.views && analytics.engagement) {
      analytics.engagementRate = (analytics.engagement / analytics.views) * 100;
    }

    const thumbnails = video.snippet.thumbnails || {};
    const thumbnailUrl =
      thumbnails.maxres?.url ||
      thumbnails.standard?.url ||
      thumbnails.high?.url ||
      thumbnails.medium?.url ||
      thumbnails.default?.url;

    return {
      id: video.id,
      platform: PlatformType.YOUTUBE,
      // The title is what a video is known by; the description is the body. Storing
      // only the description left untitled-looking cards for videos that have one.
      title: video.snippet.title,
      content: video.snippet.description,
      // Every item in YouTube's uploads playlist is a video; without this, the sync
      // pipeline infers ContentType.IMAGE from the .jpg thumbnail URL in mediaUrls.
      contentType: ContentType.VIDEO,
      // Largest first: the default thumbnail is 120x90, which looked soft anywhere
      // bigger than a list row.
      mediaUrls: thumbnailUrl ? [thumbnailUrl] : [],
      thumbnailUrl,
      embedUrl: video.id ? `https://www.youtube.com/embed/${video.id}` : undefined,
      publishedAt: new Date(video.snippet.publishedAt),
      url: `https://www.youtube.com/watch?v=${video.id}`,
      analytics,
      rawData: video,
    };
  }

  // ---------------------------------------------------------------------------
  // Inbox: comment threads on the channel's videos
  // ---------------------------------------------------------------------------

  /** YouTube has no direct messages, so comments are the whole of it. */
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
      const accessToken = await this.ensureValidToken(account);

      // allThreadsRelatedToChannelId covers comments on every video plus the
      // channel discussion tab, which is what an inbox wants.
      const response = await axios.get(`${this.BASE_URL}/commentThreads`, {
        params: {
          part: 'snippet,replies',
          allThreadsRelatedToChannelId: account.accountId,
          maxResults: 50,
          order: 'time',
        },
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      const rawItems = response.data?.items || [];

      // Batch-fetch titles and thumbnails for the videos being commented on (1 quota unit
      // for up to 50 videos) so Inbox shows the actual video rather than a raw video ID.
      const videoIds = Array.from(
        new Set<string>(
          rawItems
            .map(
              (item: any) =>
                item.snippet?.videoId || item.snippet?.topLevelComment?.snippet?.videoId,
            )
            .filter(Boolean),
        ),
      );
      const videoMetaById = new Map<string, { title?: string; thumbnailUrl?: string }>();
      if (videoIds.length) {
        try {
          const videosRes = await axios.get(`${this.BASE_URL}/videos`, {
            params: {
              part: 'snippet',
              id: videoIds.slice(0, 50).join(','),
            },
            headers: { Authorization: `Bearer ${accessToken}` },
          });
          for (const video of videosRes.data?.items || []) {
            const thumbs = video.snippet?.thumbnails || {};
            videoMetaById.set(video.id, {
              title: video.snippet?.title,
              thumbnailUrl:
                thumbs.medium?.url ||
                thumbs.high?.url ||
                thumbs.standard?.url ||
                thumbs.default?.url,
            });
          }
        } catch {
          // Best-effort enrichment — comment threads still sync without video metadata.
        }
      }

      const threads: PlatformThread[] = [];

      for (const item of rawItems) {
        const top = item.snippet?.topLevelComment;
        const topSnippet = top?.snippet || {};
        const replies = item.replies?.comments || [];
        const videoId: string | undefined = item.snippet?.videoId || topSnippet.videoId;
        const videoMeta = videoId ? videoMetaById.get(videoId) : undefined;

        const all = [top, ...replies].filter(Boolean);
        const messages: PlatformMessage[] = all
          .filter((comment: any) => new Date(comment.snippet.publishedAt) >= since)
          .map((comment: any) => ({
            externalId: comment.id,
            text: comment.snippet.textOriginal || comment.snippet.textDisplay,
            authorExternalId: comment.snippet.authorChannelId?.value,
            authorName: comment.snippet.authorDisplayName,
            fromMe: comment.snippet.authorChannelId?.value === account.accountId,
            parentExternalId: comment.snippet.parentId,
            sentAt: new Date(comment.snippet.publishedAt),
          }));

        if (!messages.length) continue;

        threads.push({
          channel: InboxChannel.COMMENT,
          // The comment thread is the conversation; a reply is posted against it.
          externalId: item.id,
          participantExternalId: topSnippet.authorChannelId?.value,
          participantName: topSnippet.authorDisplayName,
          participantAvatarUrl: topSnippet.authorProfileImageUrl || undefined,
          subject: videoMeta?.title || (videoId ? `Video ${videoId}` : undefined),
          permalinkUrl: videoId
            ? `https://www.youtube.com/watch?v=${videoId}&lc=${item.id}`
            : undefined,
          messages,
          metadata: {
            videoId,
            ...(videoMeta?.title ? { postTitle: videoMeta.title } : {}),
            ...(videoMeta?.thumbnailUrl ? { mediaUrl: videoMeta.thumbnailUrl } : {}),
          },
        });
      }

      return threads;
    } catch (error) {
      const apiError = extractApiError(error, 'youtube');

      // "An error occurred" is what extractApiError falls back to when the thrown thing
      // carries no message and no HTTP body — which is exactly the case that needs
      // detail, and exactly the case the old line hid. Everything identifying is added
      // here rather than in the shared helper, which other callers rely on staying terse.
      const detail = [
        apiError.code ? `code ${apiError.code}` : null,
        apiError.statusCode ? `status ${apiError.statusCode}` : null,
        (error as any)?.name && (error as any).name !== 'Error' ? (error as any).name : null,
      ]
        .filter(Boolean)
        .join(', ');

      this.logger.warn(
        `YouTube comments unavailable: ${apiError.message}` +
          (detail ? ` (${detail})` : '') +
          (apiError.message === 'An error occurred' ? ` — raw: ${String(error).slice(0, 200)}` : ''),
      );
      return [];
    }
  }

  async sendReply(
    account: SocialAccount,
    _channel: InboxChannel,
    threadExternalId: string,
    text: string,
  ): Promise<PlatformReplyResult> {
    const accessToken = await this.ensureValidToken(account);

    const response = await axios.post(
      `${this.BASE_URL}/comments`,
      { snippet: { parentId: threadExternalId, textOriginal: text } },
      {
        params: { part: 'snippet' },
        headers: { Authorization: `Bearer ${accessToken}` },
      },
    );

    return { externalId: response.data.id, sentAt: new Date() };
  }
}
