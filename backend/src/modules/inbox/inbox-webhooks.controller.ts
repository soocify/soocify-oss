import {
  Controller,
  Get,
  Post,
  Query,
  Body,
  Headers,
  Req,
  Res,
  RawBodyRequest,
  HttpCode,
  HttpStatus,
  ForbiddenException,
  Param,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { ApiTags, ApiOperation, ApiExcludeEndpoint } from '@nestjs/swagger';
import { createHmac, timingSafeEqual } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { InboxService } from './inbox.service';
import { InboxChannel } from './entities/inbox-thread.entity';
import { PlatformThread } from './inbox-capability';
import { PlatformType } from '../../common/enums';
import { XWebhooksService } from './x-webhooks.service';
import { ThreadsDeauthService } from './threads-deauth.service';

/**
 * Where Meta pushes new comments, messages and WhatsApp conversations.
 *
 * Public by design — Meta cannot present a bearer token — so every delivery is
 * authenticated by its signature instead, and anything unsigned or wrongly signed
 * is refused before it is parsed. A 200 goes back as fast as possible either way:
 * Meta retries on anything else, and a slow handler earns duplicate deliveries.
 */
@ApiTags('webhooks')
@Controller('webhooks')
export class InboxWebhooksController {
  private readonly logger = new Logger(InboxWebhooksController.name);

  constructor(
    private readonly inboxService: InboxService,
    private readonly config: ConfigService,
    private readonly xWebhooks: XWebhooksService,
    private readonly threadsDeauth: ThreadsDeauthService,
  ) {}

  // ---------------------------------------------------------------------------
  // Threads account callbacks: uninstall and data deletion (signed by Meta)
  // ---------------------------------------------------------------------------

  @Post('threads/uninstall')
  @ApiExcludeEndpoint()
  @HttpCode(HttpStatus.OK)
  async threadsUninstall(@Body('signed_request') signedRequest: string) {
    await this.threadsDeauth.uninstall(signedRequest);
    return { received: true };
  }

  @Post('threads/delete')
  @ApiExcludeEndpoint()
  @HttpCode(HttpStatus.OK)
  async threadsDelete(@Body('signed_request') signedRequest: string, @Res() res: Response) {
    const result = await this.threadsDeauth.deleteData(signedRequest);
    // Meta reads url and confirmation_code at the top level, not inside the app's response wrapper.
    res.status(HttpStatus.OK).json(result);
  }

  @Get('data-deletion/:code')
  @ApiOperation({ summary: 'Status of a data deletion request, by its confirmation code' })
  async deletionStatus(@Param('code') code: string) {
    return this.threadsDeauth.deletionStatus(code);
  }

  // ---------------------------------------------------------------------------
  // Threads: replies and mentions on the connected account's posts
  // ---------------------------------------------------------------------------

  @Get('threads')
  @ApiOperation({ summary: 'Threads webhook verification handshake' })
  verifyThreads(
    @Query('hub.mode') mode: string,
    @Query('hub.verify_token') token: string,
    @Query('hub.challenge') challenge: string,
    @Res() res: Response,
  ): void {
    const expected =
      this.config.get<string>('THREADS_WEBHOOK_VERIFY_TOKEN') ||
      this.config.get<string>('META_WEBHOOK_VERIFY_TOKEN');
    if (mode === 'subscribe' && expected && token === expected) {
      this.logger.log('Threads webhook verified');
      res.status(HttpStatus.OK).type('text/plain').send(challenge);
      return;
    }
    throw new ForbiddenException('Verification failed');
  }

  @Post('threads')
  @ApiExcludeEndpoint()
  @HttpCode(HttpStatus.OK)
  async receiveThreads(
    @Req() request: RawBodyRequest<Request>,
    @Headers('x-hub-signature-256') signature: string,
    @Body() payload: any,
  ): Promise<{ received: boolean }> {
    const secret = this.config.get<string>('THREADS_APP_SECRET');
    if (!secret || !this.hmacHexMatches(secret, request.rawBody, signature)) {
      throw new ForbiddenException('Invalid signature');
    }
    try {
      // A Threads delivery names the account in different places depending on the
      // field; any of them is enough to know whose replies to fetch.
      const ids = new Set<string>();
      if (payload?.target_id) ids.add(String(payload.target_id));
      for (const v of payload?.values || []) {
        const owner = v?.value?.root_post?.owner_id ?? v?.value?.owner_id;
        if (owner) ids.add(String(owner));
      }
      for (const entry of payload?.entry || []) if (entry?.id) ids.add(String(entry.id));
      await this.nudgeAccounts(PlatformType.THREADS, ids);
    } catch (error: any) {
      this.logger.error(`Threads webhook handling failed: ${error.message}`);
    }
    return { received: true };
  }

  // ---------------------------------------------------------------------------
  // X: Account Activity (mentions, replies, DMs). Needs a paid X API plan.
  // ---------------------------------------------------------------------------

  @Get('x')
  @ApiOperation({ summary: 'X webhook challenge-response check' })
  crcX(@Query('crc_token') crcToken: string, @Res() res: Response): void {
    const token = this.xWebhooks.crcResponse(crcToken);
    if (!token) throw new ForbiddenException('X webhooks are not configured');
    // Raw JSON, not the global { success, data } wrapper: X reads response_token at the top level.
    res.status(HttpStatus.OK).json({ response_token: token });
  }

  @Post('x')
  @ApiExcludeEndpoint()
  @HttpCode(HttpStatus.OK)
  async receiveX(
    @Req() request: RawBodyRequest<Request>,
    @Headers('x-twitter-webhooks-signature') signature: string,
    @Body() payload: any,
  ): Promise<{ received: boolean }> {
    if (!this.xWebhooks.isSignatureValid(request.rawBody, signature)) {
      throw new ForbiddenException('Invalid signature');
    }
    try {
      const interesting =
        payload?.tweet_create_events?.length || payload?.direct_message_events?.length;
      if (interesting && payload?.for_user_id) {
        await this.nudgeAccounts(PlatformType.TWITTER, new Set([String(payload.for_user_id)]));
      }
    } catch (error: any) {
      this.logger.error(`X webhook handling failed: ${error.message}`);
    }
    return { received: true };
  }

  private async nudgeAccounts(platform: PlatformType, externalIds: Set<string>): Promise<void> {
    for (const id of externalIds) {
      const accounts = await this.inboxService.findAccountsByExternalId(platform, id);
      for (const account of accounts) this.inboxService.nudgeAccount(account);
      if (!accounts.length) this.logger.debug(`${platform} webhook for unknown account ${id}; ignored`);
    }
  }

  private hmacHexMatches(secret: string, rawBody: Buffer | undefined, signature?: string): boolean {
    if (!rawBody || !signature?.startsWith('sha256=')) return false;
    const received = Buffer.from(signature.slice(7), 'hex');
    const expected = createHmac('sha256', secret).update(rawBody).digest();
    return expected.length === received.length && timingSafeEqual(expected, received);
  }

  /**
   * Meta's subscription handshake: echo the challenge back when the token we were
   * configured with matches the one they send.
   */
  @Get('meta')
  @ApiOperation({ summary: 'Meta webhook verification handshake' })
  verify(
    @Query('hub.mode') mode: string,
    @Query('hub.verify_token') token: string,
    @Query('hub.challenge') challenge: string,
    @Res() res: Response,
  ): void {
    const expected = this.config.get<string>('META_WEBHOOK_VERIFY_TOKEN');

    if (mode === 'subscribe' && expected && token === expected) {
      this.logger.log('Meta webhook verified');
      // Meta expects the raw challenge string, not the global JSON response wrapper.
      res.status(HttpStatus.OK).type('text/plain').send(challenge);
      return;
    }

    throw new ForbiddenException('Verification failed');
  }

  @Post('meta')
  @ApiExcludeEndpoint()
  @HttpCode(HttpStatus.OK)
  async receive(
    @Req() request: RawBodyRequest<Request>,
    @Headers('x-hub-signature-256') signature: string,
    @Body() payload: any,
  ): Promise<{ received: boolean }> {
    if (!this.isSignatureValid(request.rawBody, signature)) {
      throw new ForbiddenException('Invalid signature');
    }

    // Never let a malformed entry stop the rest, and never answer with an error:
    // Meta would retry the whole batch, including what was stored fine.
    try {
      await this.handlePayload(payload);
    } catch (error: any) {
      this.logger.error(`Meta webhook handling failed: ${error.message}`);
    }

    return { received: true };
  }

  /**
   * Meta signs the raw body with the app secret (Facebook App Secret for Page/Messenger/Unified
   * webhooks, or Instagram Client Secret for Instagram Login webhooks). Compared in constant
   * time, and refused outright when no secret is configured.
   */
  private isSignatureValid(rawBody: Buffer | undefined, signature?: string): boolean {
    const secrets = [
      this.config.get<string>('FACEBOOK_APP_SECRET'),
      this.config.get<string>('INSTAGRAM_CLIENT_SECRET'),
    ].filter((s): s is string => Boolean(s));

    if (!secrets.length || !rawBody || !signature?.startsWith('sha256=')) {
      return false;
    }

    const received = signature.slice('sha256='.length);
    const receivedBuffer = Buffer.from(received, 'hex');

    return secrets.some((secret) => {
      const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
      const expectedBuffer = Buffer.from(expected, 'hex');
      return expectedBuffer.length === receivedBuffer.length && timingSafeEqual(expectedBuffer, receivedBuffer);
    });
  }

  private async handlePayload(payload: any): Promise<void> {
    // WhatsApp identifies the account by the phone number inside the change, not by
    // the entry id (which is the business account), so it takes its own path.
    if (payload?.object === 'whatsapp_business_account') {
      return this.handleWhatsApp(payload);
    }

    const platform =
      payload?.object === 'instagram' ? PlatformType.INSTAGRAM : PlatformType.FACEBOOK;

    for (const entry of payload?.entry || []) {
      // The entry id is the Page or Instagram account the event belongs to.
      const accounts = await this.inboxService.findAccountsByExternalId(platform, String(entry.id));

      if (!accounts.length) {
        this.logger.debug(`Webhook for unknown ${platform} account ${entry.id}; ignored`);
        continue;
      }

      // One copy per workspace the account is connected in.
      for (const account of accounts) {
        for (const change of entry.changes || []) {
          const thread = this.commentThread(change, account.accountId);
          if (thread) await this.inboxService.ingestThread(account, thread);
        }

        for (const event of entry.messaging || []) {
          const thread = this.messageThread(event, account.accountId);
          if (thread) await this.inboxService.ingestThread(account, thread);
        }
      }
    }
  }

  /**
   * WhatsApp Cloud API messages.
   *
   * There is no endpoint that lists conversations, so this webhook is the only
   * way a WhatsApp thread ever exists — which makes storing every delivery
   * exactly once the whole job. Delivery receipts (`statuses`) are ignored: the
   * inbox tracks what was said, not what was ticked.
   */
  private async handleWhatsApp(payload: any): Promise<void> {
    for (const entry of payload?.entry || []) {
      for (const change of entry.changes || []) {
        const value = change?.value;
        if (change.field === 'smb_message_echoes') {
          await this.handleWhatsAppEchoes(value);
          continue;
        }
        if (change.field === 'history') {
          await this.handleWhatsAppHistory(value);
          continue;
        }
        if (change.field !== 'messages' || !value?.messages?.length) continue;

        const phoneNumberId = value.metadata?.phone_number_id;
        if (!phoneNumberId) continue;

        const accounts = await this.inboxService.findAccountsByExternalId(
          PlatformType.WHATSAPP,
          String(phoneNumberId),
        );

        if (!accounts.length) {
          this.logger.debug(`WhatsApp message for unknown number ${phoneNumberId}; ignored`);
          continue;
        }
        for (const account of accounts) {

        // Contacts arrive alongside the messages, keyed by the sender's number.
        const contacts = new Map<string, any>(
          (value.contacts || []).map((contact: any) => [contact.wa_id, contact]),
        );

        for (const message of value.messages) {
          const from = message.from;
          if (!from) continue;

          const contact = contacts.get(from);

          await this.inboxService.ingestThread(account, {
            channel: InboxChannel.DM,
            // The customer's number: it is both the thread key and the reply address.
            externalId: String(from),
            participantExternalId: String(from),
            participantName: contact?.profile?.name || from,
            messages: [
              {
                externalId: String(message.id),
                text: this.whatsAppText(message),
                authorExternalId: String(from),
                authorName: contact?.profile?.name || from,
                fromMe: false,
                sentAt: message.timestamp
                  ? new Date(Number(message.timestamp) * 1000)
                  : new Date(),
                metadata: { type: message.type },
              },
            ],
          });
        }
        }
      }
    }
  }

  /**
   * Messages the business sent from the WhatsApp Business app on its phone, for a
   * number connected alongside the app (coexistence). Without them the inbox would
   * show only the customer's side of those conversations.
   */
  private async handleWhatsAppEchoes(value: any): Promise<void> {
    const phoneNumberId = value?.metadata?.phone_number_id;
    if (!phoneNumberId || !value?.message_echoes?.length) return;

    for (const account of await this.inboxService.findAccountsByExternalId(PlatformType.WHATSAPP, String(phoneNumberId))) {
      await this.ingestWhatsAppEchoes(account, value, phoneNumberId);
    }
  }

  private async ingestWhatsAppEchoes(account: any, value: any, phoneNumberId: string): Promise<void> {
    const contacts = new Map<string, any>((value.contacts || []).map((contact: any) => [contact.wa_id, contact]));

    for (const echo of value.message_echoes) {
      // The customer's number keys the thread; an echo without one cannot be placed.
      const to = echo.to;
      if (!to || !echo.id) continue;
      const name = contacts.get(to)?.profile?.name;

      await this.inboxService.ingestThread(account, {
        channel: InboxChannel.DM,
        externalId: String(to),
        participantExternalId: String(to),
        // Only when known, so an echo never replaces a name with a bare number.
        participantName: name,
        messages: [
          {
            externalId: String(echo.id),
            text: this.whatsAppText(echo),
            authorExternalId: String(echo.from || phoneNumberId),
            authorName: account.accountName || 'You',
            fromMe: true,
            sentAt: echo.timestamp ? new Date(Number(echo.timestamp) * 1000) : new Date(),
            metadata: { type: echo.type, source: 'whatsapp_business_app' },
          },
        ],
      });
    }
  }

  /**
   * Up to 180 days of chats from the WhatsApp Business app, sent once after a
   * coexistence signup, in chunks. Each thread is one customer; a message from the
   * business's own number is ours. Group chats are not sent by Meta.
   */
  private async handleWhatsAppHistory(value: any): Promise<void> {
    const phoneNumberId = value?.metadata?.phone_number_id;
    if (!phoneNumberId || !value?.history?.length) return;

    for (const account of await this.inboxService.findAccountsByExternalId(PlatformType.WHATSAPP, String(phoneNumberId))) {
      await this.ingestWhatsAppHistory(account, value, phoneNumberId);
    }
  }

  private async ingestWhatsAppHistory(account: any, value: any, phoneNumberId: string): Promise<void> {
    const ownNumber = String(value.metadata?.display_phone_number || '').replace(/\D/g, '');

    for (const chunk of value.history) {
      for (const thread of chunk.threads || []) {
        const customer = thread.id ? String(thread.id) : null;
        if (!customer) continue;
        const messages = (thread.messages || [])
          .filter((message: any) => message?.id)
          .map((message: any) => {
            const fromMe = String(message.from || '').replace(/\D/g, '') === ownNumber;
            return {
              externalId: String(message.id),
              text: this.whatsAppText(message),
              authorExternalId: String(message.from || (fromMe ? phoneNumberId : customer)),
              authorName: fromMe ? account.accountName || 'You' : customer,
              fromMe,
              sentAt: message.timestamp ? new Date(Number(message.timestamp) * 1000) : new Date(),
              metadata: { type: message.type, source: 'whatsapp_history' },
            };
          });
        if (!messages.length) continue;
        await this.inboxService.ingestThread(account, {
          channel: InboxChannel.DM,
          externalId: customer,
          participantExternalId: customer,
          messages,
        });
      }
    }
  }

  /**
   * WhatsApp carries a dozen message types. Text and captions come through as
   * themselves; anything else is named, so a thread never shows a blank bubble
   * where a location or a contact card was sent.
   */
  private whatsAppText(message: any): string {
    switch (message.type) {
      case 'text':
        return message.text?.body || '';
      case 'button':
        return message.button?.text || '';
      case 'interactive':
        return (
          message.interactive?.button_reply?.title ||
          message.interactive?.list_reply?.title ||
          '[interactive reply]'
        );
      case 'image':
      case 'video':
      case 'document':
      case 'audio':
        return message[message.type]?.caption || `[${message.type}]`;
      case 'location':
        return `[location: ${message.location?.name || message.location?.latitude}]`;
      default:
        return `[${message.type}]`;
    }
  }

  /**
   * A `feed` (Page), `mention` (Page Mentions), or `comments` (Instagram) change.
   * Edits and deletions are ignored: the periodic sync reconciles those.
   */
  private commentThread(change: any, accountId: string): PlatformThread | null {
    const value = change?.value;
    if (!value) return null;

    if (change.field === 'mention' || change.field === 'mentions') {
      const postId = value.media_id || value.post_id || value.comment_id || value.id;
      const itemId = value.comment_id || value.media_id || value.post_id || value.id;
      if (!postId || !itemId) return null;

      const authorId = value.sender_id || value.from?.id;
      const authorName =
        value.sender_name || value.from?.name || value.from?.username || 'Social user';
      const createdAt = value.created_time
        ? new Date(Number(value.created_time) * 1000)
        : new Date();

      return {
        channel: InboxChannel.COMMENT,
        externalId: String(postId),
        participantExternalId: authorId,
        participantName: authorName,
        subject: change.field === 'mentions' ? 'Instagram Mention' : 'Page Mention',
        permalinkUrl: value.permalink_url,
        messages: [
          {
            externalId: String(itemId),
            text:
              value.message ||
              value.text ||
              (change.field === 'mentions'
                ? 'Mentioned your Instagram account'
                : 'Mentioned your Page'),
            authorExternalId: authorId,
            authorName,
            fromMe: authorId === accountId,
            sentAt: createdAt,
          },
        ],
      };
    }

    const isComment =
      change.field === 'comments' || (change.field === 'feed' && value.item === 'comment');
    if (!isComment || (value.verb && value.verb !== 'add')) return null;

    const commentId = value.comment_id || value.id;
    const postId = value.post_id || value.media?.id || value.parent_id;
    if (!commentId || !postId) return null;

    // Instagram comment threads are keyed per top-level comment so each commenter
    // gets their own conversation and replies target that specific comment.
    const isInstagramComment = change.field === 'comments' && Boolean(value.media?.id);
    const topLevelCommentId =
      value.parent_id && value.parent_id !== postId ? String(value.parent_id) : String(commentId);
    const threadExternalId = isInstagramComment ? topLevelCommentId : String(postId);

    const authorId = value.from?.id;
    const createdAt = value.created_time
      ? new Date(Number(value.created_time) * 1000)
      : new Date();

    return {
      channel: InboxChannel.COMMENT,
      externalId: threadExternalId,
      participantExternalId: authorId,
      participantName: value.from?.name || value.from?.username,
      permalinkUrl: value.permalink_url,
      metadata: isInstagramComment
        ? { mediaId: String(postId), commentId: topLevelCommentId }
        : undefined,
      messages: [
        {
          externalId: String(commentId),
          text: value.message || value.text,
          authorExternalId: authorId,
          authorName: value.from?.name || value.from?.username,
          fromMe: authorId === accountId,
          parentExternalId: value.parent_id !== postId ? value.parent_id : undefined,
          sentAt: createdAt,
        },
      ],
    };
  }

  /** A Messenger or Instagram Direct message event. */
  private messageThread(event: any, accountId: string): PlatformThread | null {
    const message = event?.message;
    if (!message?.mid) return null;

    const senderId = event.sender?.id;
    const recipientId = event.recipient?.id;
    const fromMe = senderId === accountId;
    // Whoever is not us is the person we are talking to.
    const participantId = fromMe ? recipientId : senderId;

    if (!participantId) return null;

    return {
      channel: InboxChannel.DM,
      // The person, matching how the adapters key a direct-message thread.
      externalId: String(participantId),
      participantExternalId: participantId,
      messages: [
        {
          externalId: String(message.mid),
          text: message.text,
          authorExternalId: senderId,
          fromMe,
          mediaUrls: (message.attachments || [])
            .map((attachment: any) => attachment?.payload?.url)
            .filter(Boolean),
          sentAt: event.timestamp ? new Date(Number(event.timestamp)) : new Date(),
        },
      ],
    };
  }
}
