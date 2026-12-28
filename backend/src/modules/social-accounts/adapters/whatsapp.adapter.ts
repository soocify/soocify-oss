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
} from '../../../common/interfaces/platform.interface';
import { SocialAccount } from '../entities/social-account.entity';
import { extractApiError } from '../../../common/utils/api-error.util';
import { InboxChannel } from '../../inbox/entities/inbox-thread.entity';
import {
  InboxCapableAdapter,
  PlatformReplyResult,
  PlatformThread,
} from '../../inbox/inbox-capability';

const WHATSAPP_API_VERSION = process.env.WHATSAPP_API_VERSION || 'v21.0';
const GRAPH_URL = `https://graph.facebook.com/${WHATSAPP_API_VERSION}`;

/**
 * WhatsApp Business, through the Cloud API.
 *
 * Unlike every other platform here, WhatsApp is a conversation channel and
 * nothing else: there is no feed to publish to, so `post` refuses rather than
 * pretending. The account is a phone number registered to a WhatsApp Business
 * Account (WABA); its id is what messages are sent from.
 *
 * There is also no endpoint that lists conversations — Meta delivers messages by
 * webhook and expects the app to keep its own record — so the inbox is filled by
 * the webhook and `fetchThreads` has nothing to poll for.
 *
 * Docs: https://developers.facebook.com/docs/whatsapp/cloud-api
 */
@Injectable()
export class WhatsAppAdapter extends BasePlatformAdapter implements InboxCapableAdapter {
  constructor() {
    super(PlatformType.WHATSAPP);
  }

  /**
   * Connects with a phone number id and a token — either a permanent system-user
   * token or the one Embedded Signup returns. The display number and its WABA are
   * read back so the account is labelled with something a person recognises.
   */
  async connect(
    oauthData: PlatformOAuthData,
    organizationId: string,
    clientId?: string,
  ): Promise<Partial<SocialAccount>> {
    const accessToken = oauthData.accessToken;
    const phoneNumberId = oauthData.accountId || oauthData.metadata?.phoneNumberId;

    if (!phoneNumberId) {
      throw new Error(
        'A WhatsApp phone number ID is required. Copy it from the WhatsApp section of your Meta app.',
      );
    }

    try {
      const response = await axios.get(`${GRAPH_URL}/${phoneNumberId}`, {
        params: {
          fields: 'id,display_phone_number,verified_name,quality_rating',
          access_token: accessToken,
        },
      });

      const number = response.data;

      return {
        platform: PlatformType.WHATSAPP,
        accountId: number.id,
        accountName: number.verified_name || number.display_phone_number || 'WhatsApp Business',
        accessToken,
        organizationId,
        clientId,
        metadata: {
          displayPhoneNumber: number.display_phone_number,
          verifiedName: number.verified_name,
          qualityRating: number.quality_rating,
          wabaId: oauthData.metadata?.wabaId,
        },
      };
    } catch (error) {
      const apiError = extractApiError(error, 'facebook');
      this.logger.error(`WhatsApp connection failed: ${apiError.message}`);
      throw new Error(apiError.message);
    }
  }

  /** WhatsApp has no feed. Scheduling a post here would be a broken promise. */
  async post(_account: SocialAccount, _postData: PlatformPostData): Promise<PlatformPostResult> {
    return {
      success: false,
      error:
        'WhatsApp Business has no public feed. Use the inbox to message the people who write to you.',
      platform: PlatformType.WHATSAPP,
      publishedAt: new Date(),
    };
  }

  async fetchPosts(_account: SocialAccount, _days: number): Promise<PlatformPost[]> {
    return [];
  }

  /**
   * Cloud API tokens are either permanent system-user tokens or come from
   * Embedded Signup; neither refreshes on a schedule the way an OAuth token does.
   */
  async refreshToken(account: SocialAccount): Promise<TokenRefreshResult> {
    return { accessToken: account.accessToken, expiresAt: account.tokenExpiresAt };
  }

  async getAccountInfo(account: SocialAccount): Promise<Record<string, any>> {
    try {
      const response = await axios.get(`${GRAPH_URL}/${account.accountId}`, {
        params: {
          fields: 'id,display_phone_number,verified_name,quality_rating',
          access_token: await this.ensureValidToken(account),
        },
      });
      return response.data;
    } catch (error) {
      const apiError = extractApiError(error, 'facebook');
      this.logger.error(`Failed to read WhatsApp number info: ${apiError.message}`);
      return {};
    }
  }

  getPostingLimits() {
    return {
      // The Cloud API's own body limit for a text message.
      maxTextLength: 4096,
      maxMediaCount: 1,
      supportedMediaTypes: ['image/jpeg', 'image/png', 'video/mp4', 'application/pdf'],
    };
  }

  // ---------------------------------------------------------------------------
  // Inbox
  // ---------------------------------------------------------------------------

  supportsInboxChannel(channel: InboxChannel): boolean {
    return channel === InboxChannel.DM;
  }

  /**
   * Nothing to poll: the Cloud API has no conversation-list endpoint, so the
   * webhook is the only source. Returning empty keeps the periodic sync harmless
   * rather than making it an error path.
   */
  async fetchThreads(
    _account: SocialAccount,
    _channel: InboxChannel,
    _since: Date,
  ): Promise<PlatformThread[]> {
    return [];
  }

  /**
   * Send a message to the person a thread belongs to.
   *
   * Outside the 24-hour customer service window WhatsApp only accepts approved
   * templates, and answers with an error that says so — passed through as-is,
   * because it is the one thing the person replying needs to know.
   */
  async sendReply(
    account: SocialAccount,
    _channel: InboxChannel,
    threadExternalId: string,
    text: string,
  ): Promise<PlatformReplyResult> {
    const accessToken = await this.ensureValidToken(account);

    const response = await axios.post(
      `${GRAPH_URL}/${account.accountId}/messages`,
      {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: threadExternalId,
        type: 'text',
        text: { preview_url: true, body: text },
      },
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
      },
    );

    return {
      externalId: response.data?.messages?.[0]?.id,
      sentAt: new Date(),
    };
  }
}
