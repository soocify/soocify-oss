import { publicFetchOptions } from '../../../common/utils/public-fetch';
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

/** The dated version of LinkedIn's REST API (versions are retired after about a year). */
const LINKEDIN_API_VERSION = process.env.LINKEDIN_API_VERSION || '202511';

/**
 * Post commentary is LinkedIn "little text": these characters are markup and
 * have to be escaped to appear as typed.
 */
export function escapeLittleText(text: string): string {
  const escape = (part: string) => part.replace(/[\\|{}@\[\]()<>#*_~]/g, (c) => `\\${c}`);
  // Hashtags stay clickable: LinkedIn wants them in its own template.
  return text
    .split(/(#[\p{L}\p{N}_]+)/u)
    .map((part) => (/^#[\p{L}\p{N}_]+$/u.test(part) ? `{hashtag|\\#|${part.slice(1)}}` : escape(part)))
    .join('');
}

@Injectable()
export class LinkedInAdapter extends BasePlatformAdapter implements InboxCapableAdapter {
  private readonly BASE_URL = 'https://api.linkedin.com/v2';

  constructor() {
    super(PlatformType.LINKEDIN);
  }

  async connect(
    oauthData: PlatformOAuthData,
    organizationId: string,
    clientId?: string,
  ): Promise<Partial<SocialAccount>> {
    try {
      this.logger.log('Connecting LinkedIn account...');

      let accessToken = oauthData.accessToken;
      let refreshToken = oauthData.refreshToken;

      // Exchange code for token if needed
      if (oauthData.code && !accessToken) {
        const params = new URLSearchParams();
        params.append('grant_type', 'authorization_code');
        params.append('code', oauthData.code);
        params.append('redirect_uri', process.env.LINKEDIN_REDIRECT_URI || '');
        params.append('client_id', process.env.LINKEDIN_CLIENT_ID || '');
        params.append('client_secret', process.env.LINKEDIN_CLIENT_SECRET || '');

        const tokenResponse = await axios.post(
          'https://www.linkedin.com/oauth/v2/accessToken',
          params,
          {
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
            },
          },
        );

        accessToken = tokenResponse.data.access_token;
        refreshToken = tokenResponse.data.refresh_token;
      }

      // Get user info
      const userResponse = await axios.get(
        'https://api.linkedin.com/v2/userinfo',
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
      );

      const userData = userResponse.data;

      // Check if this is a personal or organization account
      let accountType = 'personal';
      let accountId = `urn:li:person:${userData.sub}`;
      let accountName = userData.name;

      // If organization access, get organizations
      if (oauthData.accountType === 'organization') {
        const orgsResponse = await axios.get(
          `${this.BASE_URL}/organizationAcls`,
          {
            params: {
              q: 'roleAssignee',
              projection: '(elements*(organization~(id,localizedName)))',
            },
            headers: {
              Authorization: `Bearer ${accessToken}`,
            },
          },
        );

        if (orgsResponse.data.elements && orgsResponse.data.elements.length > 0) {
          const org = orgsResponse.data.elements[0]['organization~'];
          accountType = 'organization';
          accountId = `urn:li:organization:${org.id}`;
          accountName = org.localizedName;
        }
      }

      const expiresAt = new Date();
      expiresAt.setDate(expiresAt.getDate() + 60); // LinkedIn tokens last 60 days

      return {
        platform: PlatformType.LINKEDIN,
        accountId,
        accountName,
        accessToken,
        refreshToken,
        tokenExpiresAt: expiresAt,
        organizationId,
        clientId,
        metadata: {
          accountType,
          userId: userData.sub,
          email: userData.email,
          picture: userData.picture,
        },
      };
    } catch (error) {
      const apiError = extractApiError(error, 'linkedin');
      this.logger.error(`LinkedIn connection failed: ${apiError.message}`);
      throw new Error(apiError.message);
    }
  }

  async post(
    account: SocialAccount,
    postData: PlatformPostData,
  ): Promise<PlatformPostResult> {
    try {
      const accessToken = await this.ensureValidToken(account);

      const postBody: any = {
        author: account.accountId,
        lifecycleState: 'PUBLISHED',
        specificContent: {
          'com.linkedin.ugc.ShareContent': {
            shareCommentary: {
              text: postData.content,
            },
            shareMediaCategory: postData.mediaUrls && postData.mediaUrls.length > 0
              ? 'IMAGE'
              : 'NONE',
          },
        },
        visibility: {
          'com.linkedin.ugc.MemberNetworkVisibility': 'PUBLIC',
        },
      };

      // Add media if provided
      if (postData.mediaUrls && postData.mediaUrls.length > 0) {
        const mediaAssets = await this.uploadMedia(
          account.accountId,
          this.fitMediaUrls(postData.mediaUrls, 9),
          accessToken,
        );

        postBody.specificContent['com.linkedin.ugc.ShareContent'].media = mediaAssets;
      }

      const response = await axios.post(
        `${this.BASE_URL}/ugcPosts`,
        postBody,
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
            'X-Restli-Protocol-Version': '2.0.0',
          },
        },
      );

      const postId = response.data.id;

      const result = this.createSuccessResult(
        postId,
        `https://www.linkedin.com/feed/update/${postId}`,
      );

      this.logSuccess(account, result);
      return result;
    } catch (error) {
      this.logError(account, error);
      const apiError = extractApiError(error, 'linkedin');
      return this.createErrorResult(apiError.message);
    }
  }

  async fetchPosts(
    account: SocialAccount,
    days: number,
  ): Promise<PlatformPost[]> {
    try {
      const accessToken = await this.ensureValidToken(account);

      // LinkedIn API for fetching posts is complex and may require additional permissions
      // This is a simplified version
      const response = await axios.get(
        `${this.BASE_URL}/ugcPosts`,
        {
          params: {
            q: 'authors',
            authors: account.accountId,
            count: 100,
          },
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'X-Restli-Protocol-Version': '2.0.0',
          },
        },
      );

      return (response.data.elements || []).map((post: any) =>
        this.transformPost(post),
      );
    } catch (error) {
      const apiError = extractApiError(error, 'linkedin');
      this.logger.error(`Failed to fetch LinkedIn posts: ${apiError.message}`);
      return [];
    }
  }

  async refreshToken(account: SocialAccount): Promise<TokenRefreshResult> {
    return this.oauthTokenService.refreshToken(PlatformType.LINKEDIN, account);
  }

  async getAccountInfo(account: SocialAccount): Promise<Record<string, any>> {
    try {
      const accessToken = await this.ensureValidToken(account);

      if (account.metadata?.accountType === 'organization') {
        // Get organization info
        const orgId = account.accountId.split(':').pop();
        const response = await axios.get(
          `${this.BASE_URL}/organizations/${orgId}`,
          {
            headers: {
              Authorization: `Bearer ${accessToken}`,
            },
          },
        );
        return response.data;
      } else {
        // Get user info
        const response = await axios.get(
          'https://api.linkedin.com/v2/userinfo',
          {
            headers: {
              Authorization: `Bearer ${accessToken}`,
            },
          },
        );
        return response.data;
      }
    } catch (error) {
      const apiError = extractApiError(error, 'linkedin');
      throw new Error(apiError.message);
    }
  }

  getPostingLimits() {
    return {
      maxTextLength: 3000,
      maxMediaCount: 9,
      supportedMediaTypes: ['image/jpeg', 'image/png', 'image/gif'],
    };
  }

  /**
   * Helper: Upload media to LinkedIn
   */
  private async uploadMedia(
    authorId: string,
    mediaUrls: string[],
    accessToken: string,
  ): Promise<any[]> {
    const mediaAssets: any[] = [];

    for (const url of mediaUrls) {
      try {
        // Step 1: Register upload
        const registerResponse = await axios.post(
          `${this.BASE_URL}/assets?action=registerUpload`,
          {
            registerUploadRequest: {
              recipes: ['urn:li:digitalmediaRecipe:feedshare-image'],
              owner: authorId,
              serviceRelationships: [
                {
                  relationshipType: 'OWNER',
                  identifier: 'urn:li:userGeneratedContent',
                },
              ],
            },
          },
          {
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
            },
          },
        );

        const uploadUrl = registerResponse.data.value.uploadMechanism[
          'com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest'
        ].uploadUrl;
        const asset = registerResponse.data.value.asset;

        // Step 2: Download media
        const mediaResponse = await axios.get(url, { ...publicFetchOptions(url), 
          responseType: 'arraybuffer',
        });

        // Step 3: Upload to LinkedIn
        await axios.put(uploadUrl, mediaResponse.data, {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/octet-stream',
          },
        });

        mediaAssets.push({
          status: 'READY',
          description: {
            text: '',
          },
          media: asset,
          title: {
            text: '',
          },
        });
      } catch (error) {
        this.logger.error(`Failed to upload media: ${error.message}`);
      }
    }

    return mediaAssets;
  }

  /**
   * Helper: Transform LinkedIn post to standard format
   */
  private transformPost(post: any): PlatformPost {
    const content = post.specificContent?.['com.linkedin.ugc.ShareContent']
      ?.shareCommentary?.text || '';

    // LinkedIn analytics require additional API calls
    const analytics: PlatformAnalytics = {};

    return {
      id: post.id,
      platform: PlatformType.LINKEDIN,
      content,
      publishedAt: new Date(post.created?.time || Date.now()),
      analytics,
      rawData: post,
    };
  }

  // ---------------------------------------------------------------------------
  // Inbox: comments on the page's posts
  // ---------------------------------------------------------------------------

  /**
   * LinkedIn's messaging API is partner-only, so an app like this can read and
   * write comments but never DMs.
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
      const accessToken = await this.ensureValidToken(account);
      const headers = {
        Authorization: `Bearer ${accessToken}`,
        'X-Restli-Protocol-Version': '2.0.0',
        'LinkedIn-Version': '202405',
      };

      // Recent posts by the connected page, then the comments on each.
      const postsResponse = await axios.get('https://api.linkedin.com/rest/posts', {
        params: { q: 'author', author: account.accountId, count: 20, sortBy: 'LAST_MODIFIED' },
        headers,
      });

      const threads: PlatformThread[] = [];

      for (const post of postsResponse.data?.elements || []) {
        const postUrn = post.id;
        if (!postUrn) continue;

        const commentsResponse = await axios.get(
          `https://api.linkedin.com/rest/socialActions/${encodeURIComponent(postUrn)}/comments`,
          { params: { count: 50 }, headers },
        );

        const messages: PlatformMessage[] = (commentsResponse.data?.elements || [])
          .filter((comment: any) => new Date(comment.created?.time || 0) >= since)
          .map((comment: any) => ({
            externalId: comment.$URN || comment.id,
            text: comment.message?.text,
            authorExternalId: comment.actor,
            authorName: comment.actor,
            fromMe: comment.actor === account.accountId,
            sentAt: new Date(comment.created?.time || Date.now()),
          }));

        if (!messages.length) continue;

        const firstFromOther = messages.find((m) => !m.fromMe);
        threads.push({
          channel: InboxChannel.COMMENT,
          externalId: postUrn,
          participantExternalId: firstFromOther?.authorExternalId,
          participantName: firstFromOther?.authorName ?? messages[0]?.authorName,
          subject: post.commentary,
          permalinkUrl: `https://www.linkedin.com/feed/update/${postUrn}`,
          messages,
        });
      }

      return threads;
    } catch (error) {
      const apiError = extractApiError(error, 'linkedin');
      this.logger.warn(`LinkedIn comments unavailable: ${apiError.message}`);
      return [];
    }
  }

  /**
   * Reshare a company post to a member's own feed, with their own comment.
   *
   * Used by employee advocacy, and only ever on that member's click: LinkedIn
   * allows posting for a member when the member asks for it, not on a schedule.
   */
  async reshare(
    account: SocialAccount,
    parentUrn: string,
    commentary: string,
  ): Promise<{ urn: string; url: string }> {
    const accessToken = await this.ensureValidToken(account);
    const response = await axios.post(
      'https://api.linkedin.com/rest/posts',
      {
        author: account.accountId,
        commentary: escapeLittleText(commentary || ''),
        visibility: 'PUBLIC',
        distribution: {
          feedDistribution: 'MAIN_FEED',
          targetEntities: [],
          thirdPartyDistributionChannels: [],
        },
        lifecycleState: 'PUBLISHED',
        isReshareDisabledByAuthor: false,
        reshareContext: { parent: parentUrn },
      },
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'X-Restli-Protocol-Version': '2.0.0',
          'LinkedIn-Version': LINKEDIN_API_VERSION,
          'Content-Type': 'application/json',
        },
      },
    );
    const urn = response.headers?.['x-restli-id'] || response.headers?.['x-linkedin-id'] || response.data?.id;
    if (!urn) throw new Error('LinkedIn did not return the new post.');
    return { urn, url: `https://www.linkedin.com/feed/update/${urn}` };
  }

  /** The email on the member's LinkedIn sign-in, to confirm a profile is the person's own. */
  async memberEmail(account: SocialAccount): Promise<string | null> {
    const accessToken = await this.ensureValidToken(account);
    const response = await axios.get('https://api.linkedin.com/v2/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    return typeof response.data?.email === 'string' ? response.data.email : null;
  }

  /**
   * The first comment on a share. LinkedIn ranks posts with outbound links lower,
   * so the link belongs here rather than in the post body.
   */
  async commentOnOwnPost(
    account: SocialAccount,
    platformPostId: string,
    text: string,
  ): Promise<PlatformReplyResult> {
    const accessToken = await this.ensureValidToken(account);

    const response = await axios.post(
      `https://api.linkedin.com/rest/socialActions/${encodeURIComponent(platformPostId)}/comments`,
      { actor: account.accountId, object: platformPostId, message: { text } },
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'X-Restli-Protocol-Version': '2.0.0',
          'LinkedIn-Version': '202405',
          'Content-Type': 'application/json',
        },
      },
    );

    return { externalId: response.data?.$URN || response.data?.id, sentAt: new Date() };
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
      `https://api.linkedin.com/rest/socialActions/${encodeURIComponent(threadExternalId)}/comments`,
      {
        actor: account.accountId,
        object: threadExternalId,
        message: { text },
        // Answering a specific comment rather than the post nests the reply.
        ...(replyToExternalId ? { parentComment: replyToExternalId } : {}),
      },
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'X-Restli-Protocol-Version': '2.0.0',
          'LinkedIn-Version': '202405',
          'Content-Type': 'application/json',
        },
      },
    );

    return { externalId: response.data?.$URN || response.data?.id, sentAt: new Date() };
  }
}
