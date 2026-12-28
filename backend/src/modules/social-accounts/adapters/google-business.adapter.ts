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

const ACCOUNT_MANAGEMENT_URL = 'https://mybusinessaccountmanagement.googleapis.com/v1';
const BUSINESS_INFO_URL = 'https://mybusinessbusinessinformation.googleapis.com/v1';
const PERFORMANCE_URL = 'https://businessprofileperformance.googleapis.com/v1';
// Local posts still live on the legacy v4 endpoint; Google has not migrated them.
const LEGACY_POSTS_URL = 'https://mybusiness.googleapis.com/v4';

/** Google reports star ratings as words; the inbox stores them as numbers. */
const STAR_RATINGS = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5 } as const;

/**
 * Google Business Profile adapter.
 *
 * A "post" here is a local post attached to a specific business location, so a
 * location is resolved at connect time and stored in metadata. Access to these APIs
 * requires Google to approve the project for the Business Profile APIs.
 *
 * Docs: https://developers.google.com/my-business/content/overview
 */
@Injectable()
export class GoogleBusinessAdapter extends BasePlatformAdapter implements InboxCapableAdapter {
  constructor() {
    super(PlatformType.GOOGLE_BUSINESS);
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
          'https://oauth2.googleapis.com/token',
          new URLSearchParams({
            client_id: process.env.GOOGLE_CLIENT_ID || '',
            client_secret: process.env.GOOGLE_CLIENT_SECRET || '',
            grant_type: 'authorization_code',
            redirect_uri: process.env.GOOGLE_BUSINESS_REDIRECT_URI || '',
            code: oauthData.code,
          }).toString(),
          { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
        );

        accessToken = tokenResponse.data.access_token;
        refreshToken = tokenResponse.data.refresh_token;
        expiresAt = new Date(Date.now() + tokenResponse.data.expires_in * 1000);
      }

      const account = await this.fetchFirstAccount(accessToken as string);
      const location = await this.fetchFirstLocation(account.name, accessToken as string);

      if (!location) {
        throw new Error(
          'No Google Business Profile location found for this account. Verify a location, then reconnect.',
        );
      }

      return {
        platform: PlatformType.GOOGLE_BUSINESS,
        accountId: location.name, // "locations/{locationId}"
        accountName: location.title || account.accountName,
        accessToken,
        refreshToken,
        tokenExpiresAt: expiresAt as Date,
        organizationId,
        clientId,
        metadata: {
          googleAccountName: account.name, // "accounts/{accountId}"
          locationName: location.name,
          locationTitle: location.title,
          storeCode: location.storeCode,
          websiteUri: location.websiteUri,
        },
      };
    } catch (error) {
      const apiError = extractApiError(error, 'google_business');
      this.logger.error(`Google Business Profile connection failed: ${apiError.message}`);
      throw new Error(apiError.message);
    }
  }

  async post(
    account: SocialAccount,
    postData: PlatformPostData,
  ): Promise<PlatformPostResult> {
    try {
      const accessToken = await this.ensureValidToken(account);
      const parent = this.localPostParent(account);

      if (!parent) {
        return this.createErrorResult(
          'This account has no linked Google Business Profile location. Reconnect the account.',
        );
      }

      const body: Record<string, any> = {
        languageCode: process.env.GOOGLE_BUSINESS_LANGUAGE || 'en-US',
        summary: this.truncateContent(postData.content || '', 1500),
        topicType: 'STANDARD',
      };

      const mediaUrls = postData.mediaUrls || [];
      if (mediaUrls.length > 0) {
        body.media = mediaUrls.slice(0, 10).map(url => ({
          mediaFormat: /\.(mp4|mov|m4v)(\?|#|$)/i.test(url) ? 'VIDEO' : 'PHOTO',
          sourceUrl: url,
        }));
      }

      if (postData.linkUrl) {
        body.callToAction = { actionType: 'LEARN_MORE', url: postData.linkUrl };
      }

      const response = await axios.post(`${LEGACY_POSTS_URL}/${parent}/localPosts`, body, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      const result = this.createSuccessResult(
        response.data.name,
        response.data.searchUrl,
        { state: response.data.state },
      );

      this.logSuccess(account, result);
      return result;
    } catch (error) {
      this.logError(account, error);
      const apiError = extractApiError(error, 'google_business');
      return this.createErrorResult(apiError.message);
    }
  }

  async fetchPosts(account: SocialAccount, days: number): Promise<PlatformPost[]> {
    try {
      const accessToken = await this.ensureValidToken(account);
      const parent = this.localPostParent(account);
      const { startDate } = this.getDateRange(days);

      if (!parent) return [];

      const response = await axios.get(`${LEGACY_POSTS_URL}/${parent}/localPosts`, {
        params: { pageSize: 100 },
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      return (response.data?.localPosts || [])
        .filter((post: any) => new Date(post.createTime) >= startDate)
        .map((post: any) => ({
          id: post.name,
          platform: PlatformType.GOOGLE_BUSINESS,
          content: post.summary || '',
          mediaUrls: (post.media || []).map((media: any) => media.googleUrl || media.sourceUrl),
          publishedAt: new Date(post.createTime),
          url: post.searchUrl,
          analytics: {
            views: post.insights?.viewCount,
            clicks: post.insights?.actionCount,
          },
          rawData: post,
        }));
    } catch (error) {
      const apiError = extractApiError(error, 'google_business');
      this.logger.error(`Failed to fetch Google Business posts: ${apiError.message}`);
      return [];
    }
  }

  async refreshToken(account: SocialAccount): Promise<TokenRefreshResult> {
    return this.oauthTokenService.refreshToken(PlatformType.GOOGLE_BUSINESS, account);
  }

  async getAccountInfo(account: SocialAccount): Promise<Record<string, any>> {
    try {
      const accessToken = await this.ensureValidToken(account);

      const response = await axios.get(`${BUSINESS_INFO_URL}/${account.accountId}`, {
        params: { readMask: 'name,title,storefrontAddress,websiteUri,phoneNumbers,metadata' },
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      return response.data;
    } catch (error) {
      const apiError = extractApiError(error, 'google_business');
      throw new Error(apiError.message);
    }
  }

  /**
   * Business Profiles have no follower concept, so growth is reported as profile
   * reach: impressions across Search and Maps for the trailing period.
   */
  async getAudienceMetrics(account: SocialAccount): Promise<PlatformAudienceMetrics> {
    const metrics: PlatformAudienceMetrics = { fetchedAt: new Date() };

    try {
      const accessToken = await this.ensureValidToken(account);
      const end = new Date();
      const start = new Date();
      start.setDate(start.getDate() - 30);

      const response = await axios.get(
        `${PERFORMANCE_URL}/${account.accountId}:fetchMultiDailyMetricsTimeSeries`,
        {
          params: {
            dailyMetrics: [
              'BUSINESS_IMPRESSIONS_DESKTOP_SEARCH',
              'BUSINESS_IMPRESSIONS_MOBILE_SEARCH',
              'BUSINESS_IMPRESSIONS_DESKTOP_MAPS',
              'BUSINESS_IMPRESSIONS_MOBILE_MAPS',
            ],
            'dailyRange.start_date.year': start.getFullYear(),
            'dailyRange.start_date.month': start.getMonth() + 1,
            'dailyRange.start_date.day': start.getDate(),
            'dailyRange.end_date.year': end.getFullYear(),
            'dailyRange.end_date.month': end.getMonth() + 1,
            'dailyRange.end_date.day': end.getDate(),
          },
          headers: { Authorization: `Bearer ${accessToken}` },
        },
      );

      let views = 0;
      for (const series of response.data?.multiDailyMetricTimeSeries || []) {
        for (const metric of series.dailyMetricTimeSeries || []) {
          for (const point of metric.timeSeries?.datedValues || []) {
            views += Number(point.value || 0);
          }
        }
      }

      metrics.views = views;
      metrics.raw = response.data;
    } catch (error) {
      this.logger.warn(
        `Google Business performance metrics unavailable: ${extractApiError(error, 'google_business').message}`,
      );
    }

    return metrics;
  }

  getPostingLimits() {
    return {
      maxTextLength: 1500,
      maxMediaCount: 10,
      supportedMediaTypes: ['image/jpeg', 'image/png', 'video/mp4'],
    };
  }

  /**
   * Local posts are addressed as accounts/{a}/locations/{l}. Older connections stored
   * only the bare location name, so the account prefix is re-attached here.
   */
  private localPostParent(account: SocialAccount): string | undefined {
    const location = account.metadata?.locationName || account.accountId;
    const googleAccount = account.metadata?.googleAccountName;

    if (!location) return undefined;
    if (location.startsWith('accounts/')) return location;
    if (!googleAccount) return undefined;

    return `${googleAccount}/${location}`;
  }

  private async fetchFirstAccount(accessToken: string): Promise<Record<string, any>> {
    const response = await axios.get(`${ACCOUNT_MANAGEMENT_URL}/accounts`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    const accounts = response.data?.accounts || [];
    if (accounts.length === 0) {
      throw new Error('No Google Business Profile accounts are accessible with this login.');
    }

    return accounts[0];
  }

  private async fetchFirstLocation(
    accountName: string,
    accessToken: string,
  ): Promise<Record<string, any> | undefined> {
    const response = await axios.get(`${BUSINESS_INFO_URL}/${accountName}/locations`, {
      params: { readMask: 'name,title,storeCode,websiteUri', pageSize: 100 },
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    return (response.data?.locations || [])[0];
  }

  // ---------------------------------------------------------------------------
  // Inbox: reviews left on the location, and your replies to them
  // ---------------------------------------------------------------------------

  /** A Business Profile has reviews; comments and messages live elsewhere. */
  supportsInboxChannel(channel: InboxChannel): boolean {
    return channel === InboxChannel.REVIEW;
  }

  async fetchThreads(
    account: SocialAccount,
    channel: InboxChannel,
    since: Date,
  ): Promise<PlatformThread[]> {
    if (channel !== InboxChannel.REVIEW) return [];

    const parent = this.localPostParent(account);
    if (!parent) {
      this.logger.warn('No Business Profile location resolved; cannot read reviews.');
      return [];
    }

    try {
      const accessToken = await this.ensureValidToken(account);

      // Reviews still live on the v4 API; the newer endpoints do not cover them.
      const response = await axios.get(`${LEGACY_POSTS_URL}/${parent}/reviews`, {
        params: { pageSize: 50, orderBy: 'updateTime desc' },
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      const threads: PlatformThread[] = [];

      for (const review of response.data?.reviews || []) {
        const createdAt = new Date(review.createTime);
        const reply = review.reviewReply;

        // The review itself, plus your reply, read as one two-message conversation.
        const messages: PlatformMessage[] = [
          {
            externalId: review.reviewId,
            text: review.comment,
            authorExternalId: review.reviewer?.profilePhotoUrl,
            authorName: review.reviewer?.displayName || 'A customer',
            fromMe: false,
            sentAt: createdAt,
          },
        ];

        if (reply?.comment) {
          messages.push({
            externalId: `${review.reviewId}:reply`,
            text: reply.comment,
            authorName: account.accountName,
            fromMe: true,
            sentAt: new Date(reply.updateTime || review.updateTime),
          });
        }

        const latest = messages[messages.length - 1].sentAt;
        if (latest < since) continue;

        threads.push({
          channel: InboxChannel.REVIEW,
          externalId: review.reviewId,
          participantName: review.reviewer?.displayName || 'A customer',
          participantAvatarUrl: review.reviewer?.profilePhotoUrl,
          rating: STAR_RATINGS[review.starRating as keyof typeof STAR_RATINGS],
          subject: review.comment,
          messages,
          metadata: { reviewName: review.name },
        });
      }

      return threads;
    } catch (error) {
      const apiError = extractApiError(error, 'google_business');
      this.logger.warn(`Business Profile reviews unavailable: ${apiError.message}`);
      return [];
    }
  }

  /**
   * A location has one reply per review, so this writes rather than appends —
   * replying twice edits the existing reply, which is what Google does too.
   */
  async sendReply(
    account: SocialAccount,
    _channel: InboxChannel,
    threadExternalId: string,
    text: string,
  ): Promise<PlatformReplyResult> {
    const parent = this.localPostParent(account);
    if (!parent) {
      throw new Error('No Business Profile location is linked to this account.');
    }

    const accessToken = await this.ensureValidToken(account);

    await axios.put(
      `${LEGACY_POSTS_URL}/${parent}/reviews/${threadExternalId}/reply`,
      { comment: text },
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );

    return { externalId: `${threadExternalId}:reply`, sentAt: new Date() };
  }
}
