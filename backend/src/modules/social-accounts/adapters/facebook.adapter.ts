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
  PlatformAudienceMetrics,
} from '../../../common/interfaces/platform.interface';
import { SocialAccount } from '../entities/social-account.entity';
import { extractApiError } from '../../../common/utils/api-error.util';
import { publishFacebookStory } from './facebook-stories';
import { InboxChannel } from '../../inbox/entities/inbox-thread.entity';
import {
  InboxCapableAdapter,
  PlatformMessage,
  PlatformReplyResult,
  PlatformThread,
} from '../../inbox/inbox-capability';

@Injectable()
export class FacebookAdapter extends BasePlatformAdapter implements InboxCapableAdapter {
  private readonly API_VERSION = 'v18.0';
  private readonly BASE_URL = `https://graph.facebook.com/${this.API_VERSION}`;

  constructor() {
    super(PlatformType.FACEBOOK);
  }

  async connect(
    oauthData: PlatformOAuthData,
    organizationId: string,
    clientId?: string,
  ): Promise<Partial<SocialAccount>> {
    try {
      this.logger.log('Connecting Facebook account...');

      // Exchange code for access token if needed
      let accessToken = oauthData.accessToken;

      if (oauthData.code && !accessToken) {
        const tokenResponse = await axios.get(`${this.BASE_URL}/oauth/access_token`, {
          params: {
            client_id: process.env.FACEBOOK_APP_ID,
            client_secret: process.env.FACEBOOK_APP_SECRET,
            redirect_uri: process.env.FACEBOOK_REDIRECT_URI,
            code: oauthData.code,
          },
        });
        accessToken = tokenResponse.data.access_token;
      }

      // Get user info
      const userResponse = await axios.get(`${this.BASE_URL}/me`, {
        params: {
          fields: 'id,name,email',
          access_token: accessToken,
        },
      });

      // Get user's pages
      const pagesResponse = await axios.get(
        `${this.BASE_URL}/${userResponse.data.id}/accounts`,
        {
          params: {
            access_token: accessToken,
          },
        },
      );

      // If specific page ID provided, use that page
      let pageData;
      if (oauthData.accountId) {
        pageData = pagesResponse.data.data.find(
          (page: any) => page.id === oauthData.accountId,
        );
      } else {
        pageData = pagesResponse.data.data[0]; // Use first page by default
      }

      if (!pageData) {
        throw new Error('No Facebook page found or insufficient permissions');
      }

      // Exchange for long-lived token
      const longLivedToken = await this.oauthTokenService.exchangeForLongLivedToken(
        PlatformType.FACEBOOK,
        pageData.access_token,
      );

      const expiresAt = new Date();
      expiresAt.setDate(expiresAt.getDate() + 60); // Facebook tokens last ~60 days

      return {
        platform: PlatformType.FACEBOOK,
        accountId: pageData.id,
        accountName: pageData.name,
        accessToken: longLivedToken.accessToken,
        tokenExpiresAt: expiresAt,
        organizationId,
        clientId,
        metadata: {
          userId: userResponse.data.id,
          userEmail: userResponse.data.email,
          pageCategory: pageData.category,
        },
      };
    } catch (error) {
      const apiError = extractApiError(error, 'facebook');
      this.logger.error(`Facebook connection failed: ${apiError.message}`);
      throw new Error(apiError.message);
    }
  }

  /**
   * The Page's audience figures for the daily snapshot.
   *
   * Followers come off the Page object; profile views and daily follows come from
   * Page insights. Meta retired the impressions family (post_impressions,
   * page_impressions, page_fans all answer "not a valid insights metric" now), so
   * those are simply absent rather than recorded as zero — the metrics below are
   * what the API still answers for.
   */
  async getAudienceMetrics(account: SocialAccount): Promise<PlatformAudienceMetrics> {
    const accessToken = await this.ensureValidToken(account);

    let followers: number | undefined;
    let postsCount: number | undefined;

    try {
      const page = await axios.get(`${this.BASE_URL}/${account.accountId}`, {
        params: { fields: 'followers_count,fan_count', access_token: accessToken },
      });
      followers = page.data?.followers_count ?? page.data?.fan_count;
    } catch (error) {
      this.logger.warn(`Facebook page figures unavailable: ${extractApiError(error, 'facebook').message}`);
    }

    // Each metric on its own request: one retired name would otherwise fail the lot,
    // which is exactly how the impressions deprecation took every other number with it.
    const insight = async (metric: string): Promise<number | undefined> => {
      try {
        const response = await axios.get(`${this.BASE_URL}/${account.accountId}/insights`, {
          params: { metric, period: 'day', access_token: accessToken },
        });
        const values = response.data?.data?.[0]?.values || [];
        const latest = values[values.length - 1]?.value;
        return typeof latest === 'number' ? latest : undefined;
      } catch {
        return undefined;
      }
    };

    const [views, engagements, follows] = await Promise.all([
      insight('page_views_total'),
      insight('page_post_engagements'),
      insight('page_daily_follows'),
    ]);

    return {
      followers,
      postsCount,
      views,
      likes: engagements,
      fetchedAt: new Date(),
      raw: { views, engagements, dailyFollows: follows },
    };
  }

  async post(
    account: SocialAccount,
    postData: PlatformPostData,
  ): Promise<PlatformPostResult> {
    try {
      const accessToken = await this.ensureValidToken(account);

      postData = { ...postData, mediaUrls: this.fitMediaUrls(postData.mediaUrls, 10) };

      if (postData.isStory) {
        // Stories live on their own edges and carry no caption, so they skip the
        // feed branches entirely.
        const story = await publishFacebookStory(
          account.accountId,
          accessToken,
          (postData.mediaUrls || [])[0],
        );
        const storyResult = this.createSuccessResult(
          story.postId || story.mediaId || '',
          story.postId ? `https://facebook.com/${story.postId}` : undefined,
        );
        this.logSuccess(account, storyResult);
        return storyResult;
      }

      let postResponse;

      if (postData.mediaUrls && postData.mediaUrls.length > 0) {
        // Post with media
        if (postData.mediaUrls.length === 1 && this.isVideoUrl(postData.mediaUrls[0])) {
          // Video goes to /videos with file_url — /photos rejects it outright.
          // Facebook fetches the file itself, so the URL has to be publicly reachable.
          postResponse = await axios.post(
            `${this.BASE_URL}/${account.accountId}/videos`,
            {
              file_url: postData.mediaUrls[0],
              description: postData.content,
              ...(postData.title && { title: postData.title }),
              access_token: accessToken,
            },
          );
        } else if (postData.mediaUrls.length === 1) {
          // Single photo
          postResponse = await axios.post(
            `${this.BASE_URL}/${account.accountId}/photos`,
            {
              url: postData.mediaUrls[0],
              caption: postData.content,
              access_token: accessToken,
            },
          );
        } else {
          // Multiple photos (album)
          const mediaIds = await this.uploadMultiplePhotos(
            account.accountId,
            postData.mediaUrls,
            accessToken,
          );

          postResponse = await axios.post(
            `${this.BASE_URL}/${account.accountId}/feed`,
            {
              message: postData.content,
              attached_media: mediaIds.map(id => ({ media_fbid: id })),
              access_token: accessToken,
            },
          );
        }
      } else {
        // Text-only post
        postResponse = await axios.post(
          `${this.BASE_URL}/${account.accountId}/feed`,
          {
            message: postData.content,
            access_token: accessToken,
            ...(postData.linkUrl && { link: postData.linkUrl }),
          },
        );
      }

      const publishedPostId = postResponse.data.post_id || postResponse.data.id;
      const result = this.createSuccessResult(
        publishedPostId,
        `https://facebook.com/${publishedPostId}`,
      );

      this.logSuccess(account, result);
      return result;
    } catch (error) {
      this.logError(account, error);
      const apiError = extractApiError(error, 'facebook');
      return this.createErrorResult(apiError.message);
    }
  }

  /** Facebook needs a different endpoint for video, and only the URL tells us which. */
  private isVideoUrl(url: string): boolean {
    return /\.(mp4|mov|m4v|webm|avi|mkv)(\?|$)/i.test(url);
  }

  async fetchPosts(
    account: SocialAccount,
    days: number,
  ): Promise<PlatformPost[]> {
    try {
      const accessToken = await this.ensureValidToken(account);
      const { startDate } = this.getDateRange(days);

      const response = await axios.get(
        `${this.BASE_URL}/${account.accountId}/posts`,
        {
          params: {
            fields: 'id,message,created_time,full_picture,permalink_url,insights.metric(post_impressions,post_engaged_users,post_reactions_like_total,post_reactions_love_total,post_reactions_wow_total,post_reactions_haha_total,post_reactions_sorry_total,post_reactions_anger_total,post_clicks,post_video_views)',
            since: Math.floor(startDate.getTime() / 1000),
            access_token: accessToken,
            limit: 100,
          },
        },
      );

      return response.data.data.map((post: any) => this.transformPost(post));
    } catch (error) {
      const apiError = extractApiError(error, 'facebook');
      this.logger.error(`Failed to fetch Facebook posts: ${apiError.message}`);
      return [];
    }
  }

  async refreshToken(account: SocialAccount): Promise<TokenRefreshResult> {
    return this.oauthTokenService.refreshToken(PlatformType.FACEBOOK, account);
  }

  async getAccountInfo(account: SocialAccount): Promise<Record<string, any>> {
    try {
      const accessToken = await this.ensureValidToken(account);

      const response = await axios.get(
        `${this.BASE_URL}/${account.accountId}`,
        {
          params: {
            fields: 'id,name,about,category,fan_count,followers_count,link',
            access_token: accessToken,
          },
        },
      );

      return response.data;
    } catch (error) {
      const apiError = extractApiError(error, 'facebook');
      throw new Error(apiError.message);
    }
  }

  getPostingLimits() {
    return {
      maxTextLength: 63206,
      maxMediaCount: 10,
      maxHashtags: 30,
      supportedMediaTypes: ['image/jpeg', 'image/png', 'image/gif', 'video/mp4'],
    };
  }

  /**
   * Helper: Upload multiple photos and return media IDs
   */
  private async uploadMultiplePhotos(
    pageId: string,
    mediaUrls: string[],
    accessToken: string,
  ): Promise<string[]> {
    const uploadPromises = mediaUrls.map(url =>
      axios.post(`${this.BASE_URL}/${pageId}/photos`, {
        url,
        published: false,
        access_token: accessToken,
      }),
    );

    const responses = await Promise.all(uploadPromises);
    return responses.map(response => response.data.id);
  }

  /**
   * Helper: Transform Facebook post to standard format
   */
  private transformPost(post: any): PlatformPost {
    const analytics = this.extractAnalytics(post.insights?.data || []);

    return {
      id: post.id,
      platform: PlatformType.FACEBOOK,
      content: post.message || '',
      mediaUrls: post.full_picture ? [post.full_picture] : undefined,
      publishedAt: new Date(post.created_time),
      url: post.permalink_url,
      analytics,
      rawData: post,
    };
  }

  /**
   * Helper: Extract analytics from insights
   */
  private extractAnalytics(insights: any[]): PlatformAnalytics {
    const analytics: PlatformAnalytics = {};

    insights.forEach(insight => {
      const value = insight.values?.[0]?.value || 0;

      switch (insight.name) {
        case 'post_impressions':
          analytics.impressions = value;
          break;
        case 'post_engaged_users':
          analytics.engagement = value;
          break;
        case 'post_reactions_like_total':
        case 'post_reactions_love_total':
        case 'post_reactions_wow_total':
        case 'post_reactions_haha_total':
        case 'post_reactions_sorry_total':
        case 'post_reactions_anger_total':
          analytics.likes = (analytics.likes || 0) + value;
          break;
        case 'post_clicks':
          analytics.clicks = value;
          break;
        case 'post_video_views':
          analytics.views = value;
          break;
      }
    });

    // Calculate engagement rate
    if (analytics.impressions && analytics.engagement) {
      analytics.engagementRate = (analytics.engagement / analytics.impressions) * 100;
    }

    return analytics;
  }

  // ---------------------------------------------------------------------------
  // Inbox: comments on Page posts, and Messenger conversations
  // ---------------------------------------------------------------------------

  /** Pages do both halves; reviews are Google Business territory. */
  supportsInboxChannel(channel: InboxChannel): boolean {
    return channel === InboxChannel.COMMENT || channel === InboxChannel.DM;
  }

  async fetchThreads(
    account: SocialAccount,
    channel: InboxChannel,
    since: Date,
  ): Promise<PlatformThread[]> {
    if (channel === InboxChannel.DM) {
      return this.fetchConversations(account, since);
    }
    if (channel === InboxChannel.COMMENT) {
      const [comments, mentions] = await Promise.all([
        this.fetchPostComments(account, since),
        this.fetchPageMentions(account, since),
      ]);
      return [...comments, ...mentions];
    }
    return [];
  }

  /**
   * A Messenger participant's avatar.
   *
   * Not available from the conversation itself — Meta ignores `picture` on the
   * participants field — so it is a separate read per person, and one Meta often
   * refuses: identity is withheld for anyone who has not interacted with the app,
   * which is the same reason those threads show as "Facebook user". Best effort,
   * never a reason to fail the sync.
   */
  private async profilePicture(psid?: string, accessToken?: string): Promise<string | undefined> {
    if (!psid || !accessToken) return undefined;

    try {
      const response = await axios.get(`${this.BASE_URL}/${psid}`, {
        params: { fields: 'profile_pic', access_token: accessToken },
      });
      return response.data?.profile_pic || undefined;
    } catch {
      return undefined;
    }
  }

  // ---------------------------------------------------------------------------
  // Instagram through the Page
  // ---------------------------------------------------------------------------

  /**
   * The linked Instagram account's conversations and comments, read with the Page token.
   *
   * Meta serves an Instagram professional account's direct messages to the Page that
   * owns it, not to an Instagram Login token — that route answers with an empty list
   * and no error, which reads as "there are no messages" when there are plenty. So the
   * Instagram inbox comes through here whenever a Facebook Page is connected.
   */
  async fetchInstagramThreads(
    pageAccount: SocialAccount,
    channel: InboxChannel,
    since: Date,
    /** The Instagram account's graph id, when the caller already knows it. */
    igUserId?: string | null,
  ): Promise<PlatformThread[]> {
    if (channel === InboxChannel.DM) {
      return this.fetchInstagramConversations(pageAccount, since, igUserId);
    }
    if (channel === InboxChannel.COMMENT) {
      const [comments, mentions] = await Promise.all([
        this.fetchInstagramComments(pageAccount, since, igUserId),
        this.fetchInstagramMentions(pageAccount, since, igUserId),
      ]);
      return [...comments, ...mentions];
    }
    return [];
  }

  /** The Instagram professional account this Page owns, if any. */
  async linkedInstagramAccountId(pageAccount: SocialAccount): Promise<string | null> {
    try {
      const accessToken = await this.ensureValidToken(pageAccount);
      const response = await axios.get(`${this.BASE_URL}/${pageAccount.accountId}`, {
        params: { fields: 'instagram_business_account{id,username}', access_token: accessToken },
      });
      return response.data?.instagram_business_account?.id || null;
    } catch (error) {
      const apiError = extractApiError(error, 'facebook');
      this.logger.warn(`No linked Instagram account: ${apiError.message}`);
      return null;
    }
  }

  private async fetchInstagramConversations(
    pageAccount: SocialAccount,
    since: Date,
    knownIgId?: string | null,
  ): Promise<PlatformThread[]> {
    try {
      const accessToken = await this.ensureValidToken(pageAccount);

      const response = await axios.get(`${this.BASE_URL}/${pageAccount.accountId}/conversations`, {
        params: {
          platform: 'instagram',
          fields:
            'id,updated_time,participants,messages.limit(25){id,message,created_time,from,attachments}',
          limit: 25,
          access_token: accessToken,
        },
      });

      // Reading it off the Page needs instagram_basic, which this app may not hold;
      // the caller usually knows it already from the Instagram connection itself.
      const igId = knownIgId || (await this.linkedInstagramAccountId(pageAccount));
      const threads: PlatformThread[] = [];

      for (const conversation of response.data?.data || []) {
        const other = (conversation.participants?.data || []).find(
          (participant: any) => participant.id !== igId && participant.id !== pageAccount.accountId,
        );

        const messages: PlatformMessage[] = (conversation.messages?.data || [])
          .filter((message: any) => new Date(message.created_time) >= since)
          .map((message: any) => ({
            externalId: message.id,
            text: message.message,
            authorExternalId: message.from?.id,
            authorName: message.from?.username || message.from?.name,
            fromMe: message.from?.id === igId,
            mediaUrls: (message.attachments?.data || [])
              .map((attachment: any) => attachment.image_data?.url || attachment.file_url)
              .filter(Boolean),
            sentAt: new Date(message.created_time),
          }));

        if (!messages.length) continue;

        threads.push({
          channel: InboxChannel.DM,
          externalId: other?.id || conversation.id,
          participantExternalId: other?.id,
          participantName: other?.username || other?.name,
          messages,
          metadata: { conversationId: conversation.id, via: 'page' },
        });
      }

      return threads;
    } catch (error) {
      const apiError = extractApiError(error, 'facebook');
      this.logger.warn(`Instagram Direct via Page unavailable: ${apiError.message}`);
      return [];
    }
  }

  private async fetchInstagramComments(
    pageAccount: SocialAccount,
    since: Date,
    knownIgId?: string | null,
  ): Promise<PlatformThread[]> {
    try {
      const accessToken = await this.ensureValidToken(pageAccount);
      const igId = knownIgId || (await this.linkedInstagramAccountId(pageAccount));
      if (!igId) return [];

      const response = await axios.get(`${this.BASE_URL}/${igId}/media`, {
        params: {
          fields:
            'id,caption,permalink,timestamp,comments{id,text,timestamp,username,from,parent_id,replies{id,text,timestamp,username,from}}',
          limit: 25,
          access_token: accessToken,
        },
      });

      const threads: PlatformThread[] = [];

      for (const media of response.data?.data || []) {
        const comments = media.comments?.data || [];

        // Replies nest one level deep; the thread is the post, so flatten them in.
        const flattened = comments.flatMap((comment: any) => [
          comment,
          ...(comment.replies?.data || []).map((reply: any) => ({ ...reply, parent_id: comment.id })),
        ]);

        const messages: PlatformMessage[] = flattened
          .filter((comment: any) => new Date(comment.timestamp) >= since)
          .map((comment: any) => ({
            externalId: comment.id,
            text: comment.text,
            authorExternalId: comment.from?.id,
            authorName: comment.username || comment.from?.username,
            fromMe: comment.from?.id === igId,
            parentExternalId: comment.parent_id,
            sentAt: new Date(comment.timestamp),
          }));

        if (!messages.length) continue;

        const firstFromOther = messages.find((message) => !message.fromMe);
        threads.push({
          channel: InboxChannel.COMMENT,
          externalId: media.id,
          participantExternalId: firstFromOther?.authorExternalId,
          participantName: firstFromOther?.authorName ?? messages[0]?.authorName,
          subject: media.caption,
          permalinkUrl: media.permalink,
          messages,
          metadata: { via: 'page' },
        });
      }

      return threads;
    } catch (error) {
      const apiError = extractApiError(error, 'facebook');
      this.logger.warn(`Instagram comments via Page unavailable: ${apiError.message}`);
      return [];
    }
  }

  private async fetchInstagramMentions(
    pageAccount: SocialAccount,
    since: Date,
    knownIgId?: string | null,
  ): Promise<PlatformThread[]> {
    try {
      const accessToken = await this.ensureValidToken(pageAccount);
      const igId = knownIgId || (await this.linkedInstagramAccountId(pageAccount));
      if (!igId) return [];

      const response = await axios.get(`${this.BASE_URL}/${igId}/tags`, {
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
          ...(comment.replies?.data || []).map((reply: any) => ({ ...reply, parent_id: comment.id })),
        ]);

        const commentMessages: PlatformMessage[] = flattened
          .filter((comment: any) => !comment.timestamp || new Date(comment.timestamp) >= since)
          .map((comment: any) => ({
            externalId: comment.id,
            text: comment.text,
            authorExternalId: comment.from?.id,
            authorName: comment.username || comment.from?.username,
            fromMe: comment.from?.id === igId,
            parentExternalId: comment.parent_id,
            sentAt: new Date(comment.timestamp),
          }));

        const mentionMessage: PlatformMessage = {
          externalId: media.id,
          text: media.caption || 'Mentioned your Instagram account',
          authorName: media.username || 'Instagram user',
          fromMe: false,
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
          metadata: { via: 'page', mention: true },
        });
      }

      return threads;
    } catch (error) {
      const apiError = extractApiError(error, 'facebook');
      this.logger.warn(`Instagram mentions via Page unavailable: ${apiError.message}`);
      return [];
    }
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
      // Messenger replies are addressed to the person, which is what the thread id is.
      const recipientId = threadExternalId;

      const response = await axios.post(
        `${this.BASE_URL}/${account.accountId}/messages`,
        {
          recipient: { id: recipientId },
          message: { text },
          messaging_type: 'RESPONSE',
        },
        { params: { access_token: accessToken } },
      );

      return { externalId: response.data.message_id, sentAt: new Date() };
    }

    // A comment reply hangs off the comment being answered when there is one, and
    // off the post itself otherwise.
    const parentId = replyToExternalId || threadExternalId;
    const response = await axios.post(
      `${this.BASE_URL}/${parentId}/comments`,
      { message: text },
      { params: { access_token: accessToken } },
    );

    return { externalId: response.data.id, sentAt: new Date() };
  }

  /** The first comment: a comment on the post that has just gone out. */
  async commentOnOwnPost(
    account: SocialAccount,
    platformPostId: string,
    text: string,
  ): Promise<PlatformReplyResult> {
    const accessToken = await this.ensureValidToken(account);

    const response = await axios.post(
      `${this.BASE_URL}/${platformPostId}/comments`,
      { message: text },
      { params: { access_token: accessToken } },
    );

    return { externalId: response.data.id, sentAt: new Date() };
  }

  /**
   * Comments on recent Page posts.
   *
   * One thread per post rather than per comment: that is how people read them, and
   * it keeps a busy post from filling the inbox with one-line threads.
   */
  private async fetchPostComments(account: SocialAccount, since: Date): Promise<PlatformThread[]> {
    const accessToken = await this.ensureValidToken(account);
    const sinceUnix = Math.floor(since.getTime() / 1000);

    const response = await axios.get(`${this.BASE_URL}/${account.accountId}/posts`, {
      params: {
        fields:
          'id,message,permalink_url,created_time,comments.filter(stream).limit(50){id,message,created_time,from,parent,attachment}',
        since: sinceUnix,
        limit: 25,
        access_token: accessToken,
      },
    });

    const threads: PlatformThread[] = [];

    for (const post of response.data?.data || []) {
      const comments = post.comments?.data || [];
      const messages: PlatformMessage[] = comments
        .filter((comment: any) => new Date(comment.created_time) >= since)
        .map((comment: any) => this.toCommentMessage(comment, account));

      if (!messages.length) continue;

      const firstFromOther = messages.find((m) => !m.fromMe);
      threads.push({
        channel: InboxChannel.COMMENT,
        externalId: post.id,
        participantExternalId: firstFromOther?.authorExternalId,
        participantName: firstFromOther?.authorName ?? messages[0]?.authorName,
        subject: post.message,
        permalinkUrl: post.permalink_url,
        messages,
      });
    }

    return threads;
  }

  /**
   * Posts and comments where another Page or user tagged/mentioned this Page
   * (uses Meta's Page Mentions / `/{page-id}/tagged` edge).
   *
   * Degrades to [] when the token does not yet hold Page Mentions approval so
   * regular Page comment sync continues uninterrupted.
   */
  private async fetchPageMentions(account: SocialAccount, since: Date): Promise<PlatformThread[]> {
    try {
      const accessToken = await this.ensureValidToken(account);
      const sinceUnix = Math.floor(since.getTime() / 1000);

      const response = await axios.get(`${this.BASE_URL}/${account.accountId}/tagged`, {
        params: {
          fields:
            'id,message,permalink_url,created_time,from{id,name,picture},comments.filter(stream).limit(50){id,message,created_time,from,parent,attachment}',
          since: sinceUnix,
          limit: 25,
          access_token: accessToken,
        },
      });

      const threads: PlatformThread[] = [];
      for (const post of response.data?.data || []) {
        const postTime = post.created_time ? new Date(post.created_time) : null;
        const comments: PlatformMessage[] = (post.comments?.data || [])
          .filter((comment: any) => !comment.created_time || new Date(comment.created_time) >= since)
          .map((comment: any) => this.toCommentMessage(comment, account));

        const mentionMessage: PlatformMessage = {
          externalId: post.id,
          text: post.message || 'Mentioned your Page',
          authorExternalId: post.from?.id,
          authorName: post.from?.name || 'Facebook user',
          fromMe: post.from?.id === account.accountId,
          mediaUrls: [],
          sentAt: postTime || new Date(),
        };

        const messages =
          postTime && postTime >= since ? [mentionMessage, ...comments] : comments;
        if (!messages.length) continue;

        threads.push({
          channel: InboxChannel.COMMENT,
          externalId: post.id,
          participantExternalId: post.from?.id ?? messages.find((m) => !m.fromMe)?.authorExternalId,
          participantName: post.from?.name ?? messages.find((m) => !m.fromMe)?.authorName,
          participantAvatarUrl: post.from?.picture?.data?.url,
          subject: post.message ? `Mention: ${post.message}` : 'Page Mention',
          permalinkUrl: post.permalink_url,
          messages,
        });
      }

      return threads;
    } catch (error) {
      const apiError = extractApiError(error, 'facebook');
      this.logger.warn(
        `[Facebook] Could not fetch Page Mentions for ${account.accountId}: ${apiError.message}`,
      );
      return [];
    }
  }

  private toCommentMessage(comment: any, account: SocialAccount): PlatformMessage {
    const authorId = comment.from?.id;
    return {
      externalId: comment.id,
      text: comment.message,
      authorExternalId: authorId,
      authorName: comment.from?.name,
      fromMe: authorId === account.accountId,
      mediaUrls: comment.attachment?.media?.image?.src ? [comment.attachment.media.image.src] : [],
      parentExternalId: comment.parent?.id,
      sentAt: new Date(comment.created_time),
    };
  }

  /**
   * Messenger conversations.
   *
   * Requires the pages_messaging permission; without it the Graph API answers with
   * an error rather than an empty list, so that is logged and treated as "nothing
   * to show" instead of breaking the whole sync.
   */
  private async fetchConversations(account: SocialAccount, since: Date): Promise<PlatformThread[]> {
    try {
      const accessToken = await this.ensureValidToken(account);

      const response = await axios.get(`${this.BASE_URL}/${account.accountId}/conversations`, {
        params: {
          fields:
            'id,updated_time,participants,messages.limit(25){id,message,created_time,from,attachments}',
          platform: 'messenger',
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
            authorName: message.from?.name,
            fromMe: message.from?.id === account.accountId,
            mediaUrls: (message.attachments?.data || [])
              .map((attachment: any) => attachment.image_data?.url || attachment.file_url)
              .filter(Boolean),
            sentAt: new Date(message.created_time),
          }));

        if (!messages.length) continue;

        threads.push({
          channel: InboxChannel.DM,
          // Keyed by the person: a webhook knows who wrote, not which conversation
          // row Meta filed it under, and both have to reach the same thread.
          externalId: other?.id || conversation.id,
          participantExternalId: other?.id,
          participantName: other?.name,
          participantAvatarUrl: await this.profilePicture(other?.id, accessToken),
          messages,
          metadata: { conversationId: conversation.id },
        });
      }

      return threads;
    } catch (error) {
      const apiError = extractApiError(error, 'facebook');
      this.logger.warn(`Messenger conversations unavailable: ${apiError.message}`);
      return [];
    }
  }
}
