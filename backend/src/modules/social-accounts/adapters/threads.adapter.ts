import { Injectable } from '@nestjs/common';
import axios from 'axios';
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
import { InboxChannel } from '../../inbox/entities/inbox-thread.entity';
import {
  InboxCapableAdapter,
  PlatformMessage,
  PlatformReplyResult,
  PlatformThread,
} from '../../inbox/inbox-capability';
import { extractApiError } from '../../../common/utils/api-error.util';

export const THREADS_API_VERSION = process.env.THREADS_API_VERSION || 'v1.0';
export const THREADS_GRAPH_URL = `https://graph.threads.net/${THREADS_API_VERSION}`;
export const THREADS_OAUTH_URL = 'https://graph.threads.net';

/**
 * Threads adapter — Meta's Threads API.
 *
 * Uses the same two-step container/publish model as Instagram, but text-only posts
 * are allowed (Instagram requires media) and the caption field is `text`, not `caption`.
 *
 * Docs: https://developers.facebook.com/docs/threads
 */
@Injectable()
export class ThreadsAdapter extends BasePlatformAdapter implements InboxCapableAdapter {
  constructor() {
    super(PlatformType.THREADS);
  }

  async connect(
    oauthData: PlatformOAuthData,
    organizationId: string,
    clientId?: string,
  ): Promise<Partial<SocialAccount>> {
    try {
      let accessToken = oauthData.accessToken;
      let expiresAt = oauthData.expiresAt || new Date(Date.now() + 60 * 24 * 60 * 60 * 1000);

      if (oauthData.code && !accessToken) {
        const shortLived = await axios.post(
          'https://graph.threads.net/oauth/access_token',
          new URLSearchParams({
            client_id: process.env.THREADS_APP_ID || '',
            client_secret: process.env.THREADS_APP_SECRET || '',
            grant_type: 'authorization_code',
            redirect_uri: process.env.THREADS_REDIRECT_URI || '',
            code: oauthData.code,
          }).toString(),
          { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
        );

        const longLived = await this.oauthTokenService.exchangeForLongLivedToken(
          PlatformType.THREADS,
          shortLived.data.access_token,
        );

        accessToken = longLived.accessToken;
        if (longLived.expiresAt) {
          expiresAt = longLived.expiresAt;
        }
      }

      const profile = await this.fetchProfile('me', accessToken as string);

      return {
        platform: PlatformType.THREADS,
        accountId: profile.id,
        accountName: profile.username || profile.name,
        accessToken,
        tokenExpiresAt: expiresAt,
        profileImageUrl: profile.threads_profile_picture_url,
        organizationId,
        clientId,
        metadata: {
          username: profile.username,
          biography: profile.threads_biography,
        },
      };
    } catch (error) {
      const apiError = extractApiError(error, 'threads');
      this.logger.error(`Threads connection failed: ${apiError.message}`);
      throw new Error(apiError.message);
    }
  }

  async post(
    account: SocialAccount,
    postData: PlatformPostData,
  ): Promise<PlatformPostResult> {
    try {
      const accessToken = await this.ensureValidToken(account);
      const text = this.truncateContent(postData.content || '', 500);
      const mediaUrls = this.fitMediaUrls(postData.mediaUrls, 20);

      let containerId: string;

      if (mediaUrls.length === 0) {
        containerId = await this.createContainer(account.accountId, accessToken, {
          media_type: 'TEXT',
          text,
        });
      } else if (mediaUrls.length === 1) {
        containerId = await this.createContainer(account.accountId, accessToken, {
          ...this.mediaFields(mediaUrls[0]),
          text,
        });
      } else {
        const children: string[] = [];
        for (const url of mediaUrls) {
          children.push(
            await this.createContainer(account.accountId, accessToken, {
              ...this.mediaFields(url),
              is_carousel_item: true,
            }),
          );
        }

        // Threads rejects a carousel whose items are still processing, which made
        // carousels fail at random and pass on a retry. Wait for every item first.
        await Promise.all(children.map((id) => this.waitForContainerReady(id, accessToken, true)));

        containerId = await this.createContainer(account.accountId, accessToken, {
          media_type: 'CAROUSEL',
          children: children.join(','),
          text,
        });
      }

      // Meta advises ~30s before publishing a container; media containers need the
      // wait, so the status is polled instead of sleeping blindly.
      await this.waitForContainerReady(containerId, accessToken, mediaUrls.length > 0);

      const publishResponse = await axios.post(
        `${THREADS_GRAPH_URL}/${account.accountId}/threads_publish`,
        { creation_id: containerId, access_token: accessToken },
      );

      const mediaId = publishResponse.data.id;
      const permalink = await this.getPermalink(mediaId, accessToken);

      const result = this.createSuccessResult(mediaId, permalink);
      this.logSuccess(account, result);
      return result;
    } catch (error) {
      this.logError(account, error);
      const apiError = extractApiError(error, 'threads');
      return this.createErrorResult(apiError.message);
    }
  }

  async fetchPosts(account: SocialAccount, days: number): Promise<PlatformPost[]> {
    try {
      const accessToken = await this.ensureValidToken(account);
      const { startDate } = this.getDateRange(days);

      const response = await axios.get(`${THREADS_GRAPH_URL}/${account.accountId}/threads`, {
        params: {
          fields: 'id,text,media_type,media_url,permalink,timestamp,is_quote_post',
          since: Math.floor(startDate.getTime() / 1000),
          limit: 100,
          access_token: accessToken,
        },
      });

      const posts = response.data?.data || [];

      // Insights are a separate edge on Threads, fetched per post and best-effort so
      // one unavailable metric cannot empty the whole report.
      return Promise.all(
        posts
          .filter((post: any) => new Date(post.timestamp) >= startDate)
          .map(async (post: any) => ({
            id: post.id,
            platform: PlatformType.THREADS,
            content: post.text || '',
            mediaUrls: post.media_url ? [post.media_url] : undefined,
            publishedAt: new Date(post.timestamp),
            url: post.permalink,
            analytics: await this.fetchPostInsights(post.id, accessToken),
            rawData: post,
          })),
      );
    } catch (error) {
      const apiError = extractApiError(error, 'threads');
      this.logger.error(`Failed to fetch Threads posts: ${apiError.message}`);
      return [];
    }
  }

  async refreshToken(account: SocialAccount): Promise<TokenRefreshResult> {
    return this.oauthTokenService.refreshToken(PlatformType.THREADS, account);
  }

  async getAccountInfo(account: SocialAccount): Promise<Record<string, any>> {
    const accessToken = await this.ensureValidToken(account);
    return this.fetchProfile(account.accountId, accessToken);
  }

  async getAudienceMetrics(account: SocialAccount): Promise<PlatformAudienceMetrics> {
    const accessToken = await this.ensureValidToken(account);
    const metrics: PlatformAudienceMetrics = { fetchedAt: new Date() };

    try {
      const response = await axios.get(
        `${THREADS_GRAPH_URL}/${account.accountId}/threads_insights`,
        {
          params: { metric: 'followers_count,views', access_token: accessToken },
        },
      );

      for (const entry of response.data?.data || []) {
        const value = entry.total_value?.value ?? entry.values?.[0]?.value ?? 0;
        if (entry.name === 'followers_count') metrics.followers = value;
        if (entry.name === 'views') metrics.views = value;
      }

      metrics.raw = response.data;
    } catch (error) {
      this.logger.warn(
        `Threads audience metrics unavailable: ${extractApiError(error, 'threads').message}`,
      );
    }

    return metrics;
  }

  getPostingLimits() {
    return {
      maxTextLength: 500,
      maxMediaCount: 20,
      supportedMediaTypes: ['image/jpeg', 'image/png', 'video/mp4', 'video/quicktime'],
    };
  }

  private mediaFields(url: string): Record<string, any> {
    return /\.(mp4|mov|m4v)(\?|#|$)/i.test(url)
      ? { media_type: 'VIDEO', video_url: url }
      : { media_type: 'IMAGE', image_url: url };
  }

  private async createContainer(
    userId: string,
    accessToken: string,
    fields: Record<string, any>,
  ): Promise<string> {
    const response = await axios.post(`${THREADS_GRAPH_URL}/${userId}/threads`, {
      ...fields,
      access_token: accessToken,
    });
    return response.data.id;
  }

  private async waitForContainerReady(
    containerId: string,
    accessToken: string,
    hasMedia: boolean,
    { timeoutMs = 3 * 60 * 1000, intervalMs = 3000 } = {},
  ): Promise<void> {
    if (!hasMedia) {
      return; // Text containers are publishable immediately.
    }

    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      const response = await axios.get(`${THREADS_GRAPH_URL}/${containerId}`, {
        params: { fields: 'status,error_message', access_token: accessToken },
      });

      const status = response.data.status;

      if (status === 'FINISHED' || status === 'PUBLISHED') return;

      if (status === 'ERROR' || status === 'EXPIRED') {
        throw new Error(
          `Threads failed to process the media (${status}): ${response.data.error_message || 'no detail provided'}`,
        );
      }

      await new Promise(resolve => setTimeout(resolve, intervalMs));
    }

    throw new Error('Timed out waiting for Threads to process the media container');
  }

  private async fetchProfile(
    userId: string,
    accessToken: string,
  ): Promise<Record<string, any>> {
    const response = await axios.get(`${THREADS_GRAPH_URL}/${userId}`, {
      params: {
        fields: 'id,username,name,threads_profile_picture_url,threads_biography',
        access_token: accessToken,
      },
    });
    return response.data;
  }

  private async getPermalink(
    mediaId: string,
    accessToken: string,
  ): Promise<string | undefined> {
    try {
      const response = await axios.get(`${THREADS_GRAPH_URL}/${mediaId}`, {
        params: { fields: 'permalink', access_token: accessToken },
      });
      return response.data.permalink;
    } catch {
      return undefined;
    }
  }

  private async fetchPostInsights(
    mediaId: string,
    accessToken: string,
  ): Promise<PlatformAnalytics> {
    const analytics: PlatformAnalytics = {};

    try {
      const response = await axios.get(`${THREADS_GRAPH_URL}/${mediaId}/insights`, {
        params: { metric: 'views,likes,replies,reposts,quotes,shares', access_token: accessToken },
      });

      for (const entry of response.data?.data || []) {
        const value = entry.values?.[0]?.value ?? entry.total_value?.value ?? 0;

        switch (entry.name) {
          case 'views':
            analytics.views = value;
            analytics.impressions = value;
            break;
          case 'likes':
            analytics.likes = value;
            break;
          case 'replies':
            analytics.comments = value;
            break;
          case 'reposts':
          case 'shares':
            analytics.shares = (analytics.shares || 0) + value;
            break;
        }
      }

      analytics.engagement =
        (analytics.likes || 0) + (analytics.comments || 0) + (analytics.shares || 0);

      if (analytics.impressions) {
        analytics.engagementRate = (analytics.engagement / analytics.impressions) * 100;
      }
    } catch {
      // Insights can be unavailable for older or restricted posts.
    }

    return analytics;
  }

  // ---------------------------------------------------------------------------
  // Inbox: replies to the account's posts
  // ---------------------------------------------------------------------------

  /** Threads exposes replies; it has no messaging API. */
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

      const postsResponse = await axios.get(`${THREADS_GRAPH_URL}/${account.accountId}/threads`, {
        params: {
          fields: 'id,text,permalink,timestamp',
          since: Math.floor(since.getTime() / 1000),
          limit: 25,
          access_token: accessToken,
        },
      });

      const threads: PlatformThread[] = [];

      for (const post of postsResponse.data?.data || []) {
        // `conversation` returns the whole reply tree under a post, flattened.
        const repliesResponse = await axios.get(`${THREADS_GRAPH_URL}/${post.id}/conversation`, {
          params: {
            fields: 'id,text,username,timestamp,replied_to,is_reply_owned_by_me',
            limit: 50,
            access_token: accessToken,
          },
        });

        const messages: PlatformMessage[] = (repliesResponse.data?.data || [])
          .map((reply: any) => ({
            externalId: reply.id,
            text: reply.text,
            authorName: reply.username,
            fromMe: Boolean(reply.is_reply_owned_by_me),
            parentExternalId: reply.replied_to?.id,
            sentAt: new Date(reply.timestamp),
          }))
          .filter((message: PlatformMessage) => message.sentAt >= since);

        if (!messages.length) continue;

        const firstFromOther = messages.find((m) => !m.fromMe);
        threads.push({
          channel: InboxChannel.COMMENT,
          externalId: post.id,
          participantName: firstFromOther?.authorName ?? messages[0]?.authorName,
          subject: post.text,
          permalinkUrl: post.permalink,
          messages,
        });
      }

      return threads;
    } catch (error) {
      const apiError = extractApiError(error, 'threads');
      this.logger.warn(`Threads replies unavailable: ${apiError.message}`);
      return [];
    }
  }

  /**
   * A reply is a post with `reply_to_id`, so it goes through the same two-step
   * container-then-publish dance as any other Threads post.
   */
  async sendReply(
    account: SocialAccount,
    _channel: InboxChannel,
    threadExternalId: string,
    text: string,
    replyToExternalId?: string,
  ): Promise<PlatformReplyResult> {
    const accessToken = await this.ensureValidToken(account);

    const container = await axios.post(`${THREADS_GRAPH_URL}/${account.accountId}/threads`, null, {
      params: {
        media_type: 'TEXT',
        text,
        reply_to_id: replyToExternalId || threadExternalId,
        access_token: accessToken,
      },
    });

    const published = await axios.post(
      `${THREADS_GRAPH_URL}/${account.accountId}/threads_publish`,
      null,
      { params: { creation_id: container.data.id, access_token: accessToken } },
    );

    return { externalId: published.data.id, sentAt: new Date() };
  }
}
