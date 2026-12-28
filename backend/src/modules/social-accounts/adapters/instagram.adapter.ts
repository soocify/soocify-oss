import { Injectable } from '@nestjs/common';
import axios from 'axios';
import { BasePlatformAdapter } from './base-platform.adapter';
import { PlatformType } from '../../../common/enums';
import {
  PlatformOAuthData,
  PlatformPostData,
  PlatformPostResult,
  PlatformPost,
  TokenRefreshResult,
  PlatformAnalytics,
  PublicProfile,
  PublicPost,
} from '../../../common/interfaces/platform.interface';
import { SocialAccount } from '../entities/social-account.entity';
import { extractApiError } from '../../../common/utils/api-error.util';
import { InboxChannel } from '../../inbox/entities/inbox-thread.entity';
import {
  InboxCapableAdapter,
  PlatformMessage,
  PlatformReplyResult,
  PlatformThread,
} from '../../inbox/inbox-capability';

/**
 * business_discovery is a Facebook Graph edge, not an Instagram-Login one. Instagram
 * tokens are rejected here, which is why these lookups need a connected Page.
 */
const FACEBOOK_GRAPH_URL = `https://graph.facebook.com/${process.env.FACEBOOK_API_VERSION || 'v18.0'}`;
import {
  INSTAGRAM_ACCOUNT_FIELDS,
  instagramAccountFieldsFor,
  INSTAGRAM_GRAPH_URL,
  instagramGraphUrlFor,
  INSTAGRAM_MEDIA_METRICS,
  publishToInstagram,
} from './instagram-api';

/**
 * Instagram adapter for the Instagram API with Instagram Login.
 *
 * This matches the OAuth flow configured in social-accounts.service.ts. It does not
 * use Facebook Pages: the connected account IS the Instagram Business/Creator
 * account, and every call goes to graph.instagram.com.
 */
@Injectable()
export class InstagramAdapter extends BasePlatformAdapter implements InboxCapableAdapter {
  constructor() {
    super(PlatformType.INSTAGRAM);
  }

  async connect(
    oauthData: PlatformOAuthData,
    organizationId: string,
    clientId?: string,
  ): Promise<Partial<SocialAccount>> {
    try {
      this.logger.log('Connecting Instagram account...');

      let accessToken = oauthData.accessToken;
      let expiresAt = new Date();
      expiresAt.setDate(expiresAt.getDate() + 60);

      if (oauthData.code && !accessToken) {
        const tokenResponse = await axios.post(
          'https://api.instagram.com/oauth/access_token',
          new URLSearchParams({
            client_id: process.env.INSTAGRAM_CLIENT_ID || '',
            client_secret: process.env.INSTAGRAM_CLIENT_SECRET || '',
            grant_type: 'authorization_code',
            redirect_uri: process.env.INSTAGRAM_REDIRECT_URI || '',
            code: oauthData.code,
          }).toString(),
          { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
        );

        const longLived = await this.oauthTokenService.exchangeForLongLivedToken(
          PlatformType.INSTAGRAM,
          tokenResponse.data.access_token,
        );

        accessToken = longLived.accessToken;
        if (longLived.expiresAt) {
          expiresAt = longLived.expiresAt;
        }
      }

      // Connect time: this is the Instagram Login flow by definition, so the
      // Instagram graph is the right host.
      const igResponse = await axios.get(`${INSTAGRAM_GRAPH_URL}/me`, {
        params: { fields: INSTAGRAM_ACCOUNT_FIELDS, access_token: accessToken },
      });

      const profile = igResponse.data;

      return {
        platform: PlatformType.INSTAGRAM,
        accountId: profile.id,
        accountName: profile.username || profile.name,
        accessToken,
        tokenExpiresAt: expiresAt,
        organizationId,
        clientId,
        metadata: {
          username: profile.username,
          accountType: profile.account_type,
          profilePicture: profile.profile_picture_url,
          followerCount: profile.followers_count,
          mediaCount: profile.media_count,
        },
      };
    } catch (error) {
      const apiError = extractApiError(error, 'instagram');
      this.logger.error(`Instagram connection failed: ${apiError.message}`);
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
        return this.createErrorResult(
          'Instagram requires at least one image or video',
        );
      }

      const mediaUrls = this.fitMediaUrls(postData.mediaUrls, 10);
      postData = { ...postData, mediaUrls };

      const { mediaId, permalink } = await publishToInstagram(
        account.accountId,
        mediaUrls,
        postData.content,
        accessToken,
        { isStory: (postData as any).isStory === true, coverUrl: postData.coverUrl },
        instagramGraphUrlFor(account),
      );

      const result = this.createSuccessResult(mediaId, permalink);

      this.logSuccess(account, result);
      return result;
    } catch (error) {
      this.logError(account, error);
      const apiError = extractApiError(error, 'instagram');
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

      const baseFields =
        'id,caption,media_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count';

      // The /media edge ignores `since`, so the window is applied client-side.
      // Insights are requested inline, then dropped on failure: a single metric that
      // Meta has retired for this media type would otherwise fail the whole request.
      let posts: any[];
      try {
        posts = await this.getMedia(
          account.accountId,
          `${baseFields},insights.metric(${INSTAGRAM_MEDIA_METRICS})`,
          accessToken,
        );
      } catch (insightsError) {
        this.logger.warn(
          `Instagram insights unavailable, fetching posts without them: ${extractApiError(insightsError, 'instagram').message}`,
        );
        posts = await this.getMedia(account.accountId, baseFields, accessToken);
      }

      return posts
        .filter(post => new Date(post.timestamp) >= startDate)
        .map(post => this.transformPost(post));
    } catch (error) {
      const apiError = extractApiError(error, 'instagram');
      this.logger.error(`Failed to fetch Instagram posts: ${apiError.message}`);
      return [];
    }
  }

  async refreshToken(account: SocialAccount): Promise<TokenRefreshResult> {
    return this.oauthTokenService.refreshToken(PlatformType.INSTAGRAM, account);
  }

  async getAccountInfo(account: SocialAccount): Promise<Record<string, any>> {
    try {
      const accessToken = await this.ensureValidToken(account);
      // Instagram Login tokens always belong to the single authenticated user, so /me
      // avoids any mismatch between app-scoped id and user_id; Page-linked accounts
      // query the IG user ID against graph.facebook.com.
      const node = account.metadata?.connectedVia === 'facebook_page' ? account.accountId : 'me';

      const response = await axios.get(`${instagramGraphUrlFor(account)}/${node}`, {
        params: { fields: instagramAccountFieldsFor(account), access_token: accessToken },
      });

      return response.data;
    } catch (error) {
      const apiError = extractApiError(error, 'instagram');
      throw new Error(apiError.message);
    }
  }

  /**
   * Instagram publishes competitor data officially, through business_discovery.
   *
   * It returns any *public Business or Creator* account by username: follower and media
   * counts, plus recent media with like and comment counts. Personal accounts are not
   * covered, and neither are impressions — those stay owner-only.
   */
  readonly supportsPublicLookup = true;

  async fetchPublicProfile(handle: string, account?: SocialAccount): Promise<PublicProfile> {
    const data = await this.businessDiscovery(handle, account, false);

    return {
      platformAccountId: data.id,
      handle: data.username,
      displayName: data.name,
      profileImageUrl: data.profile_picture_url,
      followerCount: data.followers_count,
      postsCount: data.media_count,
      raw: { biography: data.biography, website: data.website },
    };
  }

  async fetchPublicPosts(
    handle: string,
    days: number,
    account?: SocialAccount,
  ): Promise<PublicPost[]> {
    const data = await this.businessDiscovery(handle, account, true);
    const { startDate } = this.getDateRange(days);

    return (data.media?.data || [])
      .filter((media: any) => new Date(media.timestamp) >= startDate)
      .map((media: any) => ({
        platformPostId: media.id,
        content: media.caption || '',
        url: media.permalink,
        mediaUrls: [media.thumbnail_url || media.media_url].filter(Boolean),
        publishedAt: new Date(media.timestamp),
        likes: media.like_count ?? 0,
        comments: media.comments_count ?? 0,
        // Instagram publishes no share count for any account, owned or not.
        shares: 0,
        raw: { mediaType: media.media_type },
      }));
  }

  /**
   * Run a business_discovery query.
   *
   * Two prerequisites, and both fail loudly rather than returning empty data:
   *
   *  - A *Facebook* Page token. Tokens from Instagram Login authenticate against
   *    graph.instagram.com and are rejected here, so a connected Instagram account is not
   *    enough on its own.
   *  - That Page must have an Instagram Business account linked, because Meta requires
   *    the query to be made *as* an Instagram Business account.
   */
  private async businessDiscovery(
    handle: string,
    account: SocialAccount | undefined,
    withMedia: boolean,
  ): Promise<any> {
    if (!account || account.platform !== PlatformType.FACEBOOK) {
      throw new Error(
        'Instagram competitor lookups run through business_discovery, which needs a ' +
          'connected Facebook Page whose Instagram Business account is linked. Connect a ' +
          'Facebook Page first.',
      );
    }

    const igUserId = await this.linkedInstagramAccountId(account);
    const username = handle.replace(/^@/, '');

    try {
      const profileFields = [
        'id',
        'username',
        'name',
        'biography',
        'website',
        'profile_picture_url',
        'followers_count',
        'media_count',
      ];

      if (withMedia) {
        profileFields.push(
          'media.limit(50){id,caption,like_count,comments_count,timestamp,permalink,media_url,thumbnail_url,media_type}',
        );
      }

      const response = await axios.get(`${FACEBOOK_GRAPH_URL}/${igUserId}`, {
        params: {
          fields: `business_discovery.username(${username}){${profileFields.join(',')}}`,
          access_token: account.accessToken,
        },
      });

      const discovery = response.data?.business_discovery;

      if (!discovery) {
        throw new Error(`No public Instagram Business account found for @${username}`);
      }

      this.logger.log(
        `Instagram business_discovery succeeded for @${username} (${withMedia ? 'profile+media' : 'profile'} via Page ${account.accountId})`,
      );
      return discovery;
    } catch (error) {
      const graphError = (error as any)?.response?.data?.error;

      // Meta returns a generic code for "not a business account", which is by far the
      // most common cause and worth naming rather than passing through raw.
      if (graphError?.code === 110 || /does not exist/i.test(graphError?.message || '')) {
        throw new Error(
          `@${username} is not a public Instagram Business or Creator account. ` +
            `business_discovery only covers those.`,
        );
      }

      throw new Error(graphError?.message || extractApiError(error, 'instagram').message);
    }
  }

  /**
   * The Instagram Business account attached to a Facebook Page.
   *
   * Cached on the account's metadata: it never changes in practice, and looking it up on
   * every competitor sync would spend a Graph call per lookup for a constant.
   */
  private async linkedInstagramAccountId(account: SocialAccount): Promise<string> {
    const cached = account.metadata?.instagramBusinessAccountId;
    if (cached) return cached;

    const response = await axios.get(`${FACEBOOK_GRAPH_URL}/${account.accountId}`, {
      params: { fields: 'instagram_business_account', access_token: account.accessToken },
    });

    const igUserId = response.data?.instagram_business_account?.id;

    if (!igUserId) {
      throw new Error(
        `The Facebook Page "${account.accountName}" has no Instagram Business account ` +
          `linked. Link one in Meta Business Suite, then reconnect the Page.`,
      );
    }

    return igUserId;
  }

  getPostingLimits() {
    return {
      maxTextLength: 2200,
      maxMediaCount: 10,
      maxHashtags: 30,
      supportedMediaTypes: ['image/jpeg', 'image/png', 'video/mp4', 'video/quicktime'],
    };
  }

  private async getMedia(
    igUserId: string,
    fields: string,
    accessToken: string,
  ): Promise<any[]> {
    const response = await axios.get(`${INSTAGRAM_GRAPH_URL}/${igUserId}/media`, {
      params: { fields, access_token: accessToken, limit: 100 },
    });
    return response.data.data || [];
  }

  /**
   * Helper: Transform Instagram post to standard format
   */
  private transformPost(post: any): PlatformPost {
    const analytics = this.extractAnalytics(post);

    return {
      id: post.id,
      platform: PlatformType.INSTAGRAM,
      content: post.caption || '',
      mediaUrls: post.media_url ? [post.media_url] : undefined,
      publishedAt: new Date(post.timestamp),
      url: post.permalink,
      analytics,
      rawData: post,
    };
  }

  /**
   * Helper: Extract analytics from post data
   */
  private extractAnalytics(post: any): PlatformAnalytics {
    const analytics: PlatformAnalytics = {
      likes: post.like_count || 0,
      comments: post.comments_count || 0,
    };

    if (post.insights?.data) {
      post.insights.data.forEach((insight: any) => {
        const value = insight.values?.[0]?.value || 0;

        switch (insight.name) {
          case 'reach':
            analytics.reach = value;
            break;
          case 'views':
            // `views` replaced the retired `impressions` metric.
            analytics.impressions = value;
            break;
          case 'total_interactions':
            analytics.engagement = value;
            break;
          case 'saved':
            analytics.saves = value;
            break;
          case 'shares':
            analytics.shares = value;
            break;
        }
      });
    }

    // Calculate engagement rate
    if (analytics.impressions && analytics.engagement) {
      analytics.engagementRate = (analytics.engagement / analytics.impressions) * 100;
    }

    return analytics;
  }

  // ---------------------------------------------------------------------------
  // Inbox: comments on media, and Instagram Direct
  // ---------------------------------------------------------------------------

  supportsInboxChannel(channel: InboxChannel): boolean {
    return channel === InboxChannel.COMMENT || channel === InboxChannel.DM;
  }

  async fetchThreads(
    account: SocialAccount,
    channel: InboxChannel,
    since: Date,
  ): Promise<PlatformThread[]> {
    if (channel === InboxChannel.COMMENT) {
      const [comments, mentions] = await Promise.all([
        this.fetchMediaComments(account, since),
        this.fetchMediaMentions(account, since),
      ]);
      return [...comments, ...mentions];
    }
    if (channel === InboxChannel.DM) {
      return this.fetchDirectConversations(account, since);
    }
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

    if (channel === InboxChannel.DM) {
      // The thread id is the person being written to.
      const recipientId = threadExternalId;

      const response = await axios.post(
        `${instagramGraphUrlFor(account)}/me/messages`,
        { recipient: { id: recipientId }, message: { text } },
        { params: { access_token: accessToken } },
      );

      return { externalId: response.data.message_id, sentAt: new Date() };
    }

    // Instagram only threads replies under a top-level comment, so answer the
    // comment when there is one and the media otherwise.
    if (!replyToExternalId) {
      const response = await axios.post(
        `${instagramGraphUrlFor(account)}/${threadExternalId}/comments`,
        { message: text },
        { params: { access_token: accessToken } },
      );
      return { externalId: response.data.id, sentAt: new Date() };
    }

    const response = await axios.post(
      `${instagramGraphUrlFor(account)}/${replyToExternalId}/replies`,
      { message: text },
      { params: { access_token: accessToken } },
    );

    return { externalId: response.data.id, sentAt: new Date() };
  }

  /**
   * The first comment on a new post — where the link goes, since a link in an
   * Instagram caption is not clickable anyway.
   */
  async commentOnOwnPost(
    account: SocialAccount,
    platformPostId: string,
    text: string,
  ): Promise<PlatformReplyResult> {
    const accessToken = await this.ensureValidToken(account);

    const response = await axios.post(
      `${INSTAGRAM_GRAPH_URL}/${platformPostId}/comments`,
      { message: text },
      { params: { access_token: accessToken } },
    );

    return { externalId: response.data.id, sentAt: new Date() };
  }

  /** One thread per top-level comment on a media item, with its replies inside. */
  private async fetchMediaComments(account: SocialAccount, since: Date): Promise<PlatformThread[]> {
    try {
      const accessToken = await this.ensureValidToken(account);

      const response = await axios.get(`${instagramGraphUrlFor(account)}/${account.accountId}/media`, {
        params: {
          fields:
            'id,caption,permalink,timestamp,media_url,thumbnail_url,media_type,comments{id,text,timestamp,username,from,parent_id,replies{id,text,timestamp,username,from}}',
          limit: 25,
          access_token: accessToken,
        },
      });

      const threads: PlatformThread[] = [];

      for (const media of response.data?.data || []) {
        const comments = media.comments?.data || [];

        for (const comment of comments) {
          // Replies nest one level deep under the top-level comment.
          const byId = new Map<string, any>();
          byId.set(comment.id, comment);
          for (const reply of comment.replies?.data || []) {
            const existing = byId.get(reply.id) || {};
            byId.set(reply.id, { ...reply, ...existing, parent_id: comment.id });
          }
          const items = [...byId.values()];

          const hasRecentActivity = items.some((item: any) => new Date(item.timestamp) >= since);
          if (!hasRecentActivity) continue;

          const messages: PlatformMessage[] = items.map((item: any) => ({
            externalId: item.id,
            text: item.text,
            authorExternalId: item.from?.id,
            authorName: item.username || item.from?.username,
            fromMe:
              Boolean(item.from?.id && item.from.id === account.accountId) ||
              Boolean(
                item.username &&
                  account.metadata?.username &&
                  item.username === account.metadata.username,
              ),
            parentExternalId: item.parent_id,
            sentAt: new Date(item.timestamp),
          }));

          const firstFromOther = messages.find((m) => !m.fromMe);
          // Skip self-only comment threads where no other user participated.
          if (!firstFromOther) continue;

          threads.push({
            channel: InboxChannel.COMMENT,
            externalId: comment.id,
            participantExternalId: firstFromOther.authorExternalId,
            participantName: firstFromOther.authorName,
            subject: media.caption,
            permalinkUrl: media.permalink,
            messages,
            metadata: {
              mediaId: media.id,
              commentId: comment.id,
              mediaUrl: media.thumbnail_url || media.media_url || undefined,
              mediaType: media.media_type || undefined,
            },
          });
        }
      }

      return threads;
    } catch (error) {
      const apiError = extractApiError(error, 'instagram');
      this.logger.warn(`Instagram comments unavailable: ${apiError.message}`);
      return [];
    }
  }

  private async fetchMediaMentions(account: SocialAccount, since: Date): Promise<PlatformThread[]> {
    try {
      const accessToken = await this.ensureValidToken(account);
      const response = await axios.get(`${instagramGraphUrlFor(account)}/${account.accountId}/tags`, {
        params: {
          fields:
            'id,caption,permalink,timestamp,username,media_url,comments{id,text,timestamp,username,from,parent_id,replies{id,text,timestamp,username,from}}',
          limit: 25,
          access_token: accessToken,
        },
      });

      const threads: PlatformThread[] = [];
      for (const media of response.data?.data || []) {
        const mediaTime = media.timestamp ? new Date(media.timestamp) : null;
        const comments = media.comments?.data || [];
        const flattened = comments.flatMap((comment: any) => [
          comment,
          ...(comment.replies?.data || []).map((reply: any) => ({
            ...reply,
            parent_id: comment.id,
          })),
        ]);

        const commentMessages: PlatformMessage[] = flattened
          .filter((comment: any) => !comment.timestamp || new Date(comment.timestamp) >= since)
          .map((comment: any) => ({
            externalId: comment.id,
            text: comment.text,
            authorExternalId: comment.from?.id,
            authorName: comment.username || comment.from?.username,
            fromMe:
              Boolean(comment.from?.id && comment.from.id === account.accountId) ||
              Boolean(
                comment.username &&
                  account.metadata?.username &&
                  comment.username === account.metadata.username,
              ),
            parentExternalId: comment.parent_id,
            sentAt: new Date(comment.timestamp),
          }));

        const mentionMessage: PlatformMessage = {
          externalId: media.id,
          text: media.caption || 'Mentioned your Instagram account',
          authorName: media.username || 'Instagram user',
          fromMe: Boolean(
            media.username &&
              account.metadata?.username &&
              media.username === account.metadata.username,
          ),
          mediaUrls: media.media_url ? [media.media_url] : [],
          sentAt: mediaTime || new Date(),
        };

        const messages =
          mediaTime && mediaTime >= since ? [mentionMessage, ...commentMessages] : commentMessages;
        if (!messages.length) continue;

        threads.push({
          channel: InboxChannel.COMMENT,
          externalId: media.id,
          participantName: media.username ?? messages.find((m) => !m.fromMe)?.authorName,
          subject: media.caption ? `Mention: ${media.caption}` : 'Instagram Mention',
          permalinkUrl: media.permalink,
          messages,
        });
      }

      return threads;
    } catch (error) {
      const apiError = extractApiError(error, 'instagram');
      this.logger.warn(`Instagram mentions unavailable: ${apiError.message}`);
      return [];
    }
  }

  /**
   * Instagram Direct conversations. Needs the messaging permissions on the
   * connected account; without them this is logged and skipped rather than failing
   * the sync for every other channel.
   */
  private async fetchDirectConversations(
    account: SocialAccount,
    since: Date,
  ): Promise<PlatformThread[]> {
    try {
      const accessToken = await this.ensureValidToken(account);

      const response = await axios.get(`${instagramGraphUrlFor(account)}/${account.accountId}/conversations`, {
        params: {
          fields:
            'id,updated_time,participants{id,username,name,profile_pic},messages.limit(25){id,message,created_time,from}',
          limit: 25,
          access_token: accessToken,
        },
      });

      const threads: PlatformThread[] = [];

      for (const conversation of response.data?.data || []) {
        const other = (conversation.participants?.data || []).find(
          (participant: any) => participant.id !== account.accountId,
        );

        const messages: PlatformMessage[] = (conversation.messages?.data || [])
          .filter((message: any) => new Date(message.created_time) >= since)
          .map((message: any) => ({
            externalId: message.id,
            text: message.message,
            authorExternalId: message.from?.id,
            authorName: message.from?.username || message.from?.name,
            fromMe: message.from?.id === account.accountId,
            sentAt: new Date(message.created_time),
          }));

        if (!messages.length) continue;

        threads.push({
          channel: InboxChannel.DM,
          // Keyed by the person, so a webhook and this sync agree on the thread.
          externalId: other?.id || conversation.id,
          participantExternalId: other?.id,
          participantName: other?.username || other?.name,
          participantAvatarUrl: other?.profile_pic,
          messages,
          metadata: { conversationId: conversation.id },
        });
      }

      return threads;
    } catch (error) {
      const apiError = extractApiError(error, 'instagram');
      this.logger.warn(`Instagram Direct unavailable: ${apiError.message}`);
      return [];
    }
  }
}
