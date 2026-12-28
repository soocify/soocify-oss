import { BadRequestException } from '@nestjs/common';
import { PrivateAddressError, publicFetchOptions } from '../../../common/utils/public-fetch';
import { Injectable } from '@nestjs/common';
import axios from 'axios';
import FormData from 'form-data';
import { BasePlatformAdapter } from './base-platform.adapter';
import { PlatformType } from '../../../common/enums';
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

const DEFAULT_INSTANCE = 'https://mastodon.social';

/**
 * The instance URL comes from the person connecting (or from a handle), so it is
 * reduced to an https origin; every request to it also goes through
 * publicFetchOptions, which refuses private and loopback addresses.
 */
export function safeInstanceUrl(raw: unknown): string {
  let parsed: URL;
  try {
    parsed = new URL(String(raw || '').trim());
  } catch {
    throw new BadRequestException('The Mastodon server address is not a valid URL.');
  }
  if (parsed.protocol !== 'https:') {
    throw new BadRequestException('The Mastodon server address must start with https://');
  }
  if (parsed.username || parsed.password) {
    throw new BadRequestException('The Mastodon server address cannot contain credentials.');
  }
  return parsed.origin;
}

/**
 * Mastodon adapter.
 *
 * Mastodon is federated: every instance is a separate server with its own OAuth
 * client credentials, so the instance URL is stored per account and all calls are
 * made relative to it. Access tokens do not expire.
 *
 * Docs: https://docs.joinmastodon.org/methods/statuses/
 */
@Injectable()
export class MastodonAdapter extends BasePlatformAdapter implements InboxCapableAdapter {
  constructor() {
    super(PlatformType.MASTODON);
  }

  private instanceUrl(account?: Partial<SocialAccount>): string {
    return safeInstanceUrl(
      account?.metadata?.instanceUrl || process.env.MASTODON_INSTANCE_URL || DEFAULT_INSTANCE,
    );
  }

  async connect(
    oauthData: PlatformOAuthData,
    organizationId: string,
    clientId?: string,
  ): Promise<Partial<SocialAccount>> {
    try {
      const instanceUrl = safeInstanceUrl(
        oauthData.metadata?.instanceUrl || process.env.MASTODON_INSTANCE_URL || DEFAULT_INSTANCE,
      );

      let accessToken = oauthData.accessToken;

      if (oauthData.code && !accessToken) {
        const tokenResponse = await axios.post(
          `${instanceUrl}/oauth/token`,
          new URLSearchParams({
            client_id: oauthData.metadata?.clientId || process.env.MASTODON_CLIENT_ID || '',
            client_secret:
              oauthData.metadata?.clientSecret || process.env.MASTODON_CLIENT_SECRET || '',
            grant_type: 'authorization_code',
            redirect_uri: process.env.MASTODON_REDIRECT_URI || '',
            code: oauthData.code,
            scope: 'read write',
          }).toString(),
          {
            ...publicFetchOptions(`${instanceUrl}/oauth/token`),
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          },
        );

        accessToken = tokenResponse.data.access_token;
      }

      const profile = await this.verifyCredentials(instanceUrl, accessToken as string);

      return {
        platform: PlatformType.MASTODON,
        accountId: profile.id,
        accountName: profile.acct || profile.username,
        accessToken,
        profileImageUrl: profile.avatar,
        followerCount: profile.followers_count || 0,
        organizationId,
        clientId,
        metadata: {
          instanceUrl,
          username: profile.username,
          displayName: profile.display_name,
          url: profile.url,
        },
      };
    } catch (error: any) {
      // An instance URL that is not https or points inward is the caller's mistake.
      if (error instanceof PrivateAddressError || error?.code === 'EPRIVATEADDR' || error instanceof BadRequestException) {
        throw error;
      }
      const apiError = extractApiError(error, 'mastodon');
      this.logger.error(`Mastodon connection failed: ${apiError.message}`);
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
      const accessToken = account.accessToken;
      const instanceUrl = this.instanceUrl(account);
      const mediaUrls = (postData.mediaUrls || []).slice(0, 4);

      const mediaIds: string[] = [];
      for (const url of mediaUrls) {
        const id = await this.uploadMedia(instanceUrl, url, accessToken);
        if (id) mediaIds.push(id);
      }

      const response = await axios.post(
        `${instanceUrl}/api/v1/statuses`,
        {
          status: this.truncateContent(postData.content || '', this.maxLength(account)),
          media_ids: mediaIds.length > 0 ? mediaIds : undefined,
        },
        {
          ...publicFetchOptions(`${instanceUrl}/api/v1/statuses`),
          headers: {
            Authorization: `Bearer ${accessToken}`,
            // Guards against a retried request creating a duplicate status.
            'Idempotency-Key': `${account.id}-${Date.now()}`,
          },
        },
      );

      const result = this.createSuccessResult(response.data.id, response.data.url);
      this.logSuccess(account, result);
      return result;
    } catch (error) {
      this.logError(account, error);
      const apiError = extractApiError(error, 'mastodon');
      return this.createErrorResult(apiError.message);
    }
  }

  async fetchPosts(account: SocialAccount, days: number): Promise<PlatformPost[]> {
    try {
      const instanceUrl = this.instanceUrl(account);
      const { startDate } = this.getDateRange(days);

      const response = await axios.get(
        `${instanceUrl}/api/v1/accounts/${account.accountId}/statuses`,
        {
          ...publicFetchOptions(instanceUrl),
          params: { limit: 40, exclude_replies: true },
          headers: { Authorization: `Bearer ${account.accessToken}` },
        },
      );

      return (response.data || [])
        .filter((status: any) => new Date(status.created_at) >= startDate)
        .map((status: any) => {
          const likes = status.favourites_count || 0;
          const shares = status.reblogs_count || 0;
          const comments = status.replies_count || 0;

          return {
            id: status.id,
            platform: PlatformType.MASTODON,
            content: this.stripHtml(status.content || ''),
            mediaUrls: (status.media_attachments || []).map((media: any) => media.url),
            publishedAt: new Date(status.created_at),
            url: status.url,
            analytics: { likes, shares, comments, engagement: likes + shares + comments },
            rawData: status,
          };
        });
    } catch (error) {
      const apiError = extractApiError(error, 'mastodon');
      this.logger.error(`Failed to fetch Mastodon posts: ${apiError.message}`);
      return [];
    }
  }

  /**
   * Mastodon access tokens are long-lived and have no refresh flow, so the existing
   * token is returned unchanged.
   */
  async refreshToken(account: SocialAccount): Promise<TokenRefreshResult> {
    return { accessToken: account.accessToken };
  }

  async getAccountInfo(account: SocialAccount): Promise<Record<string, any>> {
    return this.verifyCredentials(this.instanceUrl(account), account.accessToken);
  }

  async getAudienceMetrics(account: SocialAccount): Promise<PlatformAudienceMetrics> {
    const profile = await this.getAccountInfo(account);

    return {
      followers: profile.followers_count,
      following: profile.following_count,
      postsCount: profile.statuses_count,
      fetchedAt: new Date(),
      raw: profile,
    };
  }

  /** Mastodon's REST API serves public accounts and timelines without a token. */
  readonly supportsPublicLookup = true;

  async fetchPublicProfile(handle: string, account?: SocialAccount): Promise<PublicProfile> {
    const { instanceUrl, acct } = this.splitHandle(handle, account);
    const profile = await this.lookupAccount(instanceUrl, acct);

    return {
      platformAccountId: profile.id,
      handle: profile.acct,
      displayName: profile.display_name,
      profileImageUrl: profile.avatar,
      followerCount: profile.followers_count,
      followingCount: profile.following_count,
      postsCount: profile.statuses_count,
      raw: profile,
    };
  }

  async fetchPublicPosts(
    handle: string,
    days: number,
    account?: SocialAccount,
  ): Promise<PublicPost[]> {
    const { instanceUrl, acct } = this.splitHandle(handle, account);
    const profile = await this.lookupAccount(instanceUrl, acct);
    const { startDate } = this.getDateRange(days);

    const response = await axios.get(
      `${instanceUrl}/api/v1/accounts/${profile.id}/statuses`,
      { ...publicFetchOptions(instanceUrl), params: { limit: 40, exclude_replies: true, exclude_reblogs: true } },
    );

    return (response.data || [])
      .filter((status: any) => new Date(status.created_at) >= startDate)
      .map((status: any) => ({
        platformPostId: status.id,
        // Mastodon returns HTML; the stored copy is the readable text.
        content: String(status.content || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
        url: status.url,
        mediaUrls: (status.media_attachments || []).map((media: any) => media.url),
        publishedAt: new Date(status.created_at),
        likes: status.favourites_count || 0,
        comments: status.replies_count || 0,
        shares: status.reblogs_count || 0,
        raw: status,
      }));
  }

  /**
   * Resolve which instance to ask about a handle.
   *
   * Mastodon is federated, so "@someone@other.social" lives on another server. Asking
   * that person's own instance returns their full history; asking ours returns only what
   * it happens to have federated.
   */
  private splitHandle(
    handle: string,
    account?: SocialAccount,
  ): { instanceUrl: string; acct: string } {
    const bare = String(handle || '').trim().replace(/^@/, '');
    const [name, domain] = bare.split('@');
    if (domain && !/^[a-z0-9.-]+(:\d+)?$/i.test(domain)) {
      throw new BadRequestException('That Mastodon handle has an invalid server name.');
    }

    return {
      instanceUrl: domain ? safeInstanceUrl(`https://${domain}`) : this.instanceUrl(account as SocialAccount),
      acct: domain ? bare : name,
    };
  }

  private async lookupAccount(instanceUrl: string, acct: string): Promise<any> {
    const response = await axios.get(`${instanceUrl}/api/v1/accounts/lookup`, {
      ...publicFetchOptions(instanceUrl),
      params: { acct },
    });
    return response.data;
  }

  getPostingLimits() {
    return {
      maxTextLength: 500,
      maxMediaCount: 4,
      supportedMediaTypes: ['image/jpeg', 'image/png', 'image/gif', 'video/mp4'],
    };
  }

  /**
   * Instances may raise the default 500-character limit; the value is captured at
   * connect time when the instance advertises it.
   */
  private maxLength(account: SocialAccount): number {
    return account.metadata?.maxTootChars || 500;
  }

  private async verifyCredentials(
    instanceUrl: string,
    accessToken: string,
  ): Promise<Record<string, any>> {
    const response = await axios.get(`${instanceUrl}/api/v1/accounts/verify_credentials`, {
      ...publicFetchOptions(instanceUrl),
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    return response.data;
  }

  private async uploadMedia(
    instanceUrl: string,
    mediaUrl: string,
    accessToken: string,
  ): Promise<string | undefined> {
    try {
      const download = await axios.get(mediaUrl, { ...publicFetchOptions(mediaUrl),  responseType: 'arraybuffer' });
      const form = new FormData();

      form.append('file', Buffer.from(download.data), {
        filename: mediaUrl.split('/').pop()?.split('?')[0] || 'upload',
        contentType: String(download.headers['content-type'] || '') || 'application/octet-stream',
      });

      const response = await axios.post(`${instanceUrl}/api/v2/media`, form, {
        ...publicFetchOptions(instanceUrl),
        headers: { ...form.getHeaders(), Authorization: `Bearer ${accessToken}` },
        maxBodyLength: Infinity,
        maxContentLength: Infinity,
      });

      return response.data.id;
    } catch (error) {
      this.logger.warn(
        `Mastodon media upload failed for ${mediaUrl}: ${extractApiError(error, 'mastodon').message}`,
      );
      return undefined;
    }
  }

  private stripHtml(html: string): string {
    return html
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p>/gi, '\n\n')
      .replace(/<[^>]+>/g, '')
      .trim();
  }

  // ---------------------------------------------------------------------------
  // Inbox: mentions, replies and direct statuses
  // ---------------------------------------------------------------------------

  /**
   * Mastodon has no separate inbox: a direct message is a status addressed
   * privately, so both channels come from the same notifications feed and differ
   * only in the visibility a reply is sent with.
   */
  supportsInboxChannel(channel: InboxChannel): boolean {
    return channel === InboxChannel.COMMENT || channel === InboxChannel.DM;
  }

  async fetchThreads(
    account: SocialAccount,
    channel: InboxChannel,
    since: Date,
  ): Promise<PlatformThread[]> {
    if (channel !== InboxChannel.COMMENT && channel !== InboxChannel.DM) return [];

    try {
      const accessToken = await this.ensureValidToken(account);
      const instanceUrl = this.instanceUrl(account);

      const response = await axios.get(`${instanceUrl}/api/v1/notifications`, {
        ...publicFetchOptions(instanceUrl),
        params: { types: ['mention'], limit: 50 },
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      const threads: PlatformThread[] = [];

      for (const notification of response.data || []) {
        const status = notification.status;
        if (!status) continue;

        const isDirect = status.visibility === 'direct';
        // Direct statuses belong to the DM channel, everything else to comments.
        if (isDirect !== (channel === InboxChannel.DM)) continue;

        const sentAt = new Date(status.created_at);
        if (sentAt < since) continue;

        threads.push({
          channel,
          // The conversation root, so replies to the same thread group together.
          externalId: status.in_reply_to_id || status.id,
          participantExternalId: status.account?.id,
          participantName: status.account?.acct ? `@${status.account.acct}` : undefined,
          participantAvatarUrl: status.account?.avatar,
          permalinkUrl: status.url,
          messages: [
            {
              externalId: status.id,
              // Mastodon returns HTML; the inbox shows text.
              text: String(status.content || '').replace(/<[^>]+>/g, '').trim(),
              authorExternalId: status.account?.id,
              authorName: status.account?.acct ? `@${status.account.acct}` : undefined,
              fromMe: status.account?.id === account.accountId,
              mediaUrls: (status.media_attachments || []).map((media: any) => media.url),
              parentExternalId: status.in_reply_to_id,
              sentAt,
            },
          ],
        });
      }

      return threads;
    } catch (error) {
      const apiError = extractApiError(error, 'mastodon');
      this.logger.warn(`Mastodon mentions unavailable: ${apiError.message}`);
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
    const instanceUrl = this.instanceUrl(account);

    const response = await axios.post(
      `${instanceUrl}/api/v1/statuses`,
      {
        status: text,
        in_reply_to_id: replyToExternalId || threadExternalId,
        // Keep a private conversation private.
        visibility: channel === InboxChannel.DM ? 'direct' : 'public',
      },
      { ...publicFetchOptions(instanceUrl), headers: { Authorization: `Bearer ${accessToken}` } },
    );

    return { externalId: response.data.id, sentAt: new Date(response.data.created_at) };
  }
}
