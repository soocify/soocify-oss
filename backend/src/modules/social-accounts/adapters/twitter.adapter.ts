import { headerText } from '../../../common/utils/header-text';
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
  PlatformAudienceMetrics,
  TokenRefreshResult,
  PlatformAnalytics,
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

@Injectable()
export class TwitterAdapter extends BasePlatformAdapter implements InboxCapableAdapter {
  private readonly BASE_URL = 'https://api.x.com/2';

  constructor() {
    super(PlatformType.TWITTER);
  }

  async connect(
    oauthData: PlatformOAuthData,
    organizationId: string,
    clientId?: string,
  ): Promise<Partial<SocialAccount>> {
    try {
      this.logger.log('Connecting Twitter account...');

      let accessToken = oauthData.accessToken;
      let refreshToken = oauthData.refreshToken;

      // Exchange code for tokens if needed
      if (oauthData.code && !accessToken) {
        const credentials = Buffer.from(
          `${process.env.TWITTER_CLIENT_ID}:${process.env.TWITTER_CLIENT_SECRET}`,
        ).toString('base64');

        const params = new URLSearchParams();
        params.append('code', oauthData.code);
        params.append('grant_type', 'authorization_code');
        params.append('client_id', process.env.TWITTER_CLIENT_ID || '');
        params.append('redirect_uri', process.env.TWITTER_REDIRECT_URI || '');
        params.append('code_verifier', oauthData.metadata?.codeVerifier || 'challenge');

        const tokenResponse = await axios.post(
          'https://api.x.com/2/oauth2/token',
          params,
          {
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              Authorization: `Basic ${credentials}`,
            },
          },
        );

        accessToken = tokenResponse.data.access_token;
        refreshToken = tokenResponse.data.refresh_token;
      }

      // Get user info
      let userResponse;
      try {
        userResponse = await axios.get(`${this.BASE_URL}/users/me`, {
          params: {
            'user.fields': 'id,name,username,profile_image_url',
          },
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        });
      } catch (userError) {
        const errorData = userError.response?.data;

        // Handle specific Twitter API errors with helpful messages
        if (errorData?.reason === 'client-not-enrolled') {
          throw new Error(
            `Twitter API Configuration Error: ${errorData.title || 'Client Forbidden'}. ` +
            `${errorData.detail || 'Your Twitter app needs to be attached to a Project with appropriate API access level'}. ` +
            `Please visit the Twitter Developer Portal (https://developer.x.com/en/portal/projects) to: ` +
            `1) Create a Project if you don't have one, ` +
            `2) Attach your Twitter app to the Project, ` +
            `3) Ensure you have the appropriate API access level (at least Essential access).`
          );
        }

        // Re-throw the error to be handled by outer catch block
        throw userError;
      }

      const userData = userResponse.data.data;

      const expiresAt = new Date();
      expiresAt.setHours(expiresAt.getHours() + 2); // Twitter tokens expire in 2 hours

      return {
        platform: PlatformType.TWITTER,
        accountId: userData.id,
        accountName: `@${userData.username}`,
        accessToken,
        refreshToken,
        tokenExpiresAt: expiresAt,
        organizationId,
        clientId,
        metadata: {
          username: userData.username,
          displayName: userData.name,
          profileImage: userData.profile_image_url,
        },
      };
    } catch (error) {
      const apiError = extractApiError(error, 'twitter');
      this.logger.error(`Twitter connection failed: ${apiError.message}`);
      throw new Error(apiError.message);
    }
  }

  async post(
    account: SocialAccount,
    postData: PlatformPostData,
  ): Promise<PlatformPostResult> {
    try {
      const accessToken = await this.ensureValidToken(account);

      // Truncate content if needed
      const content = this.truncateContent(postData.content, 280);

      const tweetData: any = {
        text: content,
      };

      // Handle media if provided
      if (postData.mediaUrls && postData.mediaUrls.length > 0) {
        const mediaIds = await this.uploadMedia(
          this.fitMediaUrls(postData.mediaUrls, 4),
          accessToken,
        );

        if (mediaIds.length > 0) {
          tweetData.media = {
            media_ids: mediaIds,
          };
        }
      }

      // Post tweet
      const response = await axios.post(
        `${this.BASE_URL}/tweets`,
        tweetData,
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
        },
      );

      const tweetId = response.data.data.id;
      const username = account.metadata?.username || account.accountName.replace('@', '');

      const result = this.createSuccessResult(
        tweetId,
        `https://x.com/${username}/status/${tweetId}`,
      );

      this.logSuccess(account, result);
      return result;
    } catch (error) {
      this.logError(account, error);
      const apiError = extractApiError(error, 'twitter');
      return this.createErrorResult(apiError.message);
    }
  }

  async fetchPosts(
    account: SocialAccount,
    days: number,
  ): Promise<PlatformPost[]> {
    try {
      const accessToken = await this.ensureValidToken(account);
      const { startDate } = this.getDateRange(days);

      const response = await axios.get(
        `${this.BASE_URL}/users/${account.accountId}/tweets`,
        {
          params: {
            'tweet.fields': 'id,text,created_at,public_metrics,attachments',
            'media.fields': 'url,preview_image_url',
            max_results: 100,
            start_time: startDate.toISOString(),
            exclude: 'retweets,replies',
          },
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
      );

      return (response.data.data || []).map((tweet: any) =>
        this.transformPost(tweet),
      );
    } catch (error) {
      const apiError = extractApiError(error, 'twitter');
      this.logger.error(`Failed to fetch Twitter posts: ${apiError.message}`);
      return [];
    }
  }

  async refreshToken(account: SocialAccount): Promise<TokenRefreshResult> {
    return this.oauthTokenService.refreshToken(PlatformType.TWITTER, account);
  }

  async getAccountInfo(account: SocialAccount): Promise<Record<string, any>> {
    try {
      const accessToken = await this.ensureValidToken(account);

      const response = await axios.get(
        `${this.BASE_URL}/users/${account.accountId}`,
        {
          params: {
            'user.fields': 'id,name,username,description,profile_image_url,public_metrics',
          },
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
      );

      return response.data.data;
    } catch (error) {
      const apiError = extractApiError(error, 'twitter');
      throw new Error(apiError.message);
    }
  }

  async getAudienceMetrics(account: SocialAccount): Promise<PlatformAudienceMetrics> {
    const info = await this.getAccountInfo(account);
    const pm = info?.public_metrics || {};

    return {
      followers: pm.followers_count ?? info?.followers_count,
      following: pm.following_count ?? info?.following_count,
      postsCount: pm.tweet_count ?? info?.tweet_count,
      fetchedAt: new Date(),
      raw: info,
    };
  }

  getPostingLimits() {
    return {
      maxTextLength: 280,
      maxMediaCount: 4,
      maxHashtags: undefined,
      supportedMediaTypes: ['image/jpeg', 'image/png', 'image/gif', 'video/mp4'],
    };
  }

  /**
   * Helper: Upload image or video media files to X API v2 chunked upload
   * (initialize -> append -> finalize -> status poll for async video/gif processing).
   */
  private async uploadMedia(
    mediaUrls: string[],
    accessToken: string,
  ): Promise<string[]> {
    const mediaIds: string[] = [];

    for (const url of mediaUrls) {
      const mediaResponse = await axios.get(url, { ...publicFetchOptions(url), 
        responseType: 'arraybuffer',
      });
      const buffer = Buffer.from(mediaResponse.data);
      const contentType = this.resolveMediaMimeType(
        headerText(mediaResponse.headers?.['content-type']),
        url,
      );
      const isVideo = contentType.startsWith('video/');
      const isGif = contentType === 'image/gif';
      const mediaCategory = isVideo
        ? 'tweet_video'
        : isGif
          ? 'tweet_gif'
          : 'tweet_image';

      // 1. Initialize upload session
      const initResp = await axios.post(
        `${this.BASE_URL}/media/upload/initialize`,
        {
          media_type: contentType,
          media_category: mediaCategory,
          total_bytes: buffer.byteLength,
        },
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
        },
      );

      const mediaId: string | undefined =
        initResp.data?.data?.id ||
        initResp.data?.data?.media_id ||
        initResp.data?.media_id;
      if (!mediaId) {
        throw new Error('Twitter/X did not return a media ID when initializing upload');
      }

      // 2. Append chunks (up to 4 MB per chunk)
      const CHUNK_SIZE = 4 * 1024 * 1024;
      let segmentIndex = 0;
      for (let offset = 0; offset < buffer.length; offset += CHUNK_SIZE) {
        const chunk = buffer.subarray(offset, Math.min(offset + CHUNK_SIZE, buffer.length));
        const form = new FormData();
        form.append('segment_index', String(segmentIndex));
        form.append('media', chunk, {
          filename: `chunk-${segmentIndex}`,
          contentType,
        });

        await axios.post(
          `${this.BASE_URL}/media/upload/${mediaId}/append`,
          form,
          {
            headers: {
              Authorization: `Bearer ${accessToken}`,
              ...form.getHeaders(),
            },
            maxContentLength: Infinity,
            maxBodyLength: Infinity,
          },
        );
        segmentIndex += 1;
      }

      // 3. Finalize upload
      const finalizeResp = await axios.post(
        `${this.BASE_URL}/media/upload/${mediaId}/finalize`,
        null,
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
      );

      // 4. Wait for async transcoding when X returns processing_info (videos / GIFs)
      let processingInfo =
        finalizeResp.data?.data?.processing_info || finalizeResp.data?.processing_info;
      const deadline = Date.now() + 5 * 60 * 1000;

      while (
        processingInfo &&
        (processingInfo.state === 'pending' || processingInfo.state === 'in_progress') &&
        Date.now() < deadline
      ) {
        const waitSec = Math.max(1, Math.min(Number(processingInfo.check_after_secs) || 2, 15));
        await new Promise((resolve) => setTimeout(resolve, waitSec * 1000));

        const statusResp = await axios.get(`${this.BASE_URL}/media/upload`, {
          params: { command: 'STATUS', media_id: mediaId },
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        processingInfo =
          statusResp.data?.data?.processing_info || statusResp.data?.processing_info;
      }

      if (processingInfo?.state === 'failed') {
        const reason =
          processingInfo.error?.message ||
          processingInfo.error?.name ||
          'Twitter/X media processing failed';
        throw new Error(reason);
      }

      mediaIds.push(mediaId);
    }

    return mediaIds;
  }

  private resolveMediaMimeType(headerType: string | undefined, url: string): string {
    const cleanHeader = (headerType || '').split(';')[0].trim().toLowerCase();
    if (cleanHeader.startsWith('image/') || cleanHeader.startsWith('video/')) {
      return cleanHeader === 'image/jpg' ? 'image/jpeg' : cleanHeader;
    }

    const ext = (url.split('?')[0].split('#')[0].split('.').pop() || '').toLowerCase();
    switch (ext) {
      case 'jpg':
      case 'jpeg':
        return 'image/jpeg';
      case 'png':
        return 'image/png';
      case 'gif':
        return 'image/gif';
      case 'webp':
        return 'image/webp';
      case 'mov':
        return 'video/quicktime';
      case 'mp4':
      case 'm4v':
        return 'video/mp4';
      default:
        return 'image/jpeg';
    }
  }

  /**
   * Helper: Transform Twitter post to standard format
   */
  private transformPost(tweet: any): PlatformPost {
    const analytics: PlatformAnalytics = {
      likes: tweet.public_metrics?.like_count || 0,
      comments: tweet.public_metrics?.reply_count || 0,
      shares: tweet.public_metrics?.retweet_count || 0,
      impressions: tweet.public_metrics?.impression_count,
    };

    // Calculate engagement
    analytics.engagement =
      (analytics.likes || 0) +
      (analytics.comments || 0) +
      (analytics.shares || 0);

    // Calculate engagement rate
    if (analytics.impressions && analytics.engagement) {
      analytics.engagementRate = (analytics.engagement / analytics.impressions) * 100;
    }

    return {
      id: tweet.id,
      platform: PlatformType.TWITTER,
      content: tweet.text,
      publishedAt: new Date(tweet.created_at),
      url: `https://x.com/i/web/status/${tweet.id}`,
      analytics,
      rawData: tweet,
    };
  }

  // ---------------------------------------------------------------------------
  // Inbox: mentions and replies, plus direct messages
  // ---------------------------------------------------------------------------

  /**
   * Both need a paid API tier, and DMs additionally need the dm.read / dm.write
   * scopes on the connection. Where the plan does not cover it the API answers
   * 403 and the channel quietly stays empty rather than breaking the sync.
   */
  supportsInboxChannel(channel: InboxChannel): boolean {
    return channel === InboxChannel.COMMENT || channel === InboxChannel.DM;
  }

  async fetchThreads(
    account: SocialAccount,
    channel: InboxChannel,
    since: Date,
  ): Promise<PlatformThread[]> {
    if (channel === InboxChannel.COMMENT) return this.fetchMentions(account, since);
    if (channel === InboxChannel.DM) return this.fetchDirectMessages(account, since);
    return [];
  }

  async sendReply(
    account: SocialAccount,
    channel: InboxChannel,
    threadExternalId: string,
    text: string,
    replyToExternalId?: string,
  ): Promise<PlatformReplyResult> {
    const accessToken = await this.ensureValidToken(account);
    const headers = { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' };

    if (channel === InboxChannel.DM) {
      const response = await axios.post(
        `${this.BASE_URL}/dm_conversations/with/${threadExternalId}/messages`,
        { text },
        { headers },
      );
      return { externalId: response.data?.data?.dm_event_id, sentAt: new Date() };
    }

    // Replies attach to the newest tweet in the conversation, or to its root.
    const response = await axios.post(
      `${this.BASE_URL}/tweets`,
      { text, reply: { in_reply_to_tweet_id: replyToExternalId || threadExternalId } },
      { headers },
    );

    return { externalId: response.data?.data?.id, sentAt: new Date() };
  }

  /** Mentions of the connected account, grouped by the conversation they belong to. */
  private async fetchMentions(account: SocialAccount, since: Date): Promise<PlatformThread[]> {
    try {
      const accessToken = await this.ensureValidToken(account);

      const response = await axios.get(`${this.BASE_URL}/users/${account.accountId}/mentions`, {
        params: {
          max_results: 50,
          start_time: since.toISOString(),
          'tweet.fields': 'created_at,conversation_id,in_reply_to_user_id,author_id,text',
          expansions: 'author_id',
          'user.fields': 'name,username,profile_image_url',
        },
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      const users = new Map<string, any>(
        (response.data?.includes?.users || []).map((user: any) => [user.id, user]),
      );

      // One thread per conversation, which is how X threads them too.
      const byConversation = new Map<string, PlatformThread>();

      for (const tweet of response.data?.data || []) {
        const conversationId = tweet.conversation_id || tweet.id;
        const author = users.get(tweet.author_id);

        const message: PlatformMessage = {
          externalId: tweet.id,
          text: tweet.text,
          authorExternalId: tweet.author_id,
          authorName: author?.username ? `@${author.username}` : tweet.author_id,
          fromMe: tweet.author_id === account.accountId,
          sentAt: new Date(tweet.created_at),
        };

        const existing = byConversation.get(conversationId);
        if (existing) {
          existing.messages.push(message);
          continue;
        }

        byConversation.set(conversationId, {
          channel: InboxChannel.COMMENT,
          externalId: conversationId,
          participantExternalId: tweet.author_id,
          participantName: message.authorName,
          participantAvatarUrl: author?.profile_image_url,
          permalinkUrl: `https://x.com/i/status/${conversationId}`,
          messages: [message],
        });
      }

      return [...byConversation.values()];
    } catch (error) {
      const apiError = extractApiError(error, 'twitter');
      this.logger.warn(`X mentions unavailable: ${apiError.message}`);
      return [];
    }
  }

  /** Direct messages, keyed by the person so replies address them directly. */
  private async fetchDirectMessages(account: SocialAccount, since: Date): Promise<PlatformThread[]> {
    try {
      const accessToken = await this.ensureValidToken(account);

      const response = await axios.get(`${this.BASE_URL}/dm_events`, {
        params: {
          max_results: 50,
          'dm_event.fields': 'id,text,created_at,sender_id,dm_conversation_id',
          expansions: 'sender_id',
          'user.fields': 'name,username,profile_image_url',
        },
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      const users = new Map<string, any>(
        (response.data?.includes?.users || []).map((user: any) => [user.id, user]),
      );

      const byParticipant = new Map<string, PlatformThread>();

      for (const event of response.data?.data || []) {
        const sentAt = new Date(event.created_at);
        if (sentAt < since) continue;

        const fromMe = event.sender_id === account.accountId;
        // A one-to-one conversation id is "<my id>-<their id>".
        const participantId = fromMe
          ? String(event.dm_conversation_id || '').split('-').find((id: string) => id !== account.accountId)
          : event.sender_id;
        if (!participantId) continue;

        const sender = users.get(event.sender_id);
        const message: PlatformMessage = {
          externalId: event.id,
          text: event.text,
          authorExternalId: event.sender_id,
          authorName: sender?.username ? `@${sender.username}` : event.sender_id,
          fromMe,
          sentAt,
        };

        const existing = byParticipant.get(participantId);
        if (existing) {
          existing.messages.push(message);
          continue;
        }

        const participant = users.get(participantId);
        byParticipant.set(participantId, {
          channel: InboxChannel.DM,
          externalId: participantId,
          participantExternalId: participantId,
          participantName: participant?.username ? `@${participant.username}` : participantId,
          participantAvatarUrl: participant?.profile_image_url,
          messages: [message],
          metadata: { conversationId: event.dm_conversation_id },
        });
      }

      return [...byParticipant.values()];
    } catch (error) {
      const apiError = extractApiError(error, 'twitter');
      this.logger.warn(`X direct messages unavailable: ${apiError.message}`);
      return [];
    }
  }
}
