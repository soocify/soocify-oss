import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import axios from 'axios';
import { In, Repository } from 'typeorm';
import { InboxThread, InboxChannel, InboxThreadStatus } from './entities/inbox-thread.entity';
import {
  InboxMessage,
  InboxMessageDirection,
  InboxMessageStatus,
} from './entities/inbox-message.entity';
import { SocialAccount } from '../social-accounts/entities/social-account.entity';
import { PostPlatform } from '../posts/entities/post-platform.entity';
import { PlatformAdapterFactory } from '../social-accounts/adapters/platform-adapter.factory';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { SyncLogsService } from '../sync-logs/sync-logs.service';
import {
  SyncOperation,
  SyncStatus,
  SyncTrigger,
} from '../sync-logs/entities/channel-sync-log.entity';
import { InboxCapableAdapter, PlatformReplyResult, PlatformThread, isInboxCapable } from './inbox-capability';

/** Sends one reply in an email conversation; threads and files it. */
export type EmailReplySender = (
  thread: InboxThread,
  text: string,
  userId: string | null,
  pendingMessageId: string,
) => Promise<PlatformReplyResult>;
import { PlatformType } from '../../common/enums';
import { isConnectionBroken } from '../sync-logs/sync-logs.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { INBOX_INBOUND_EVENT, INBOX_OUTBOUND_EVENT, InboxInboundEvent, InboxOutboundEvent } from './inbox-auto-reply.events';

export interface ThreadFilters {
  page?: number;
  limit?: number;
  channel?: InboxChannel;
  platform?: PlatformType;
  status?: InboxThreadStatus;
  unreadOnly?: boolean;
  assignedToUserId?: string;
  search?: string;
}

export interface LinkedPostSummary {
  id: string;
  title: string | null;
  thumbnailUrl: string | null;
  contentType: string | null;
}

/**
 * The inbox: every comment, direct message and review from every connected
 * account, and the replies sent back out.
 *
 * Ingestion is idempotent — a webhook and the periodic sync both write through
 * `ingestThread`, keyed on the platform's own ids, so the same comment arriving
 * twice updates one row instead of creating two.
 */
@Injectable()
export class InboxService {
  private readonly logger = new Logger(InboxService.name);

  /** How far back a newly connected account is filled in from. */
  private static readonly BACKFILL_DAYS = 90;

  /** When each account was last checked, for the inbox's "last checked" line. */
  private readonly lastCheckedAt = new Map<string, Date>();
  /** Webhook nudges waiting to run, one per account, so a burst becomes one fetch. */
  private readonly pendingNudges = new Map<string, NodeJS.Timeout>();

  constructor(
    @InjectRepository(InboxThread)
    private readonly threadRepository: Repository<InboxThread>,
    @InjectRepository(InboxMessage)
    private readonly messageRepository: Repository<InboxMessage>,
    @InjectRepository(SocialAccount)
    private readonly accountRepository: Repository<SocialAccount>,
    @InjectRepository(PostPlatform)
    private readonly postPlatformRepository: Repository<PostPlatform>,
    private readonly adapterFactory: PlatformAdapterFactory,
    private readonly realtime: RealtimeGateway,
    private readonly syncLogs: SyncLogsService,
    private readonly events: EventEmitter2,
  ) {}

  /**
   * Sends replies in email conversations. Registered by InboxEmailService at start-up
   * (it needs this service too, so it cannot be injected here without a cycle).
   */
  private emailSender: EmailReplySender | null = null;

  registerEmailSender(sender: EmailReplySender): void {
    this.emailSender = sender;
  }

  // ---------------------------------------------------------------------------
  // Reading
  // ---------------------------------------------------------------------------

  async findThreads(organizationId: string, filters: ThreadFilters = {}) {
    const rawPage = filters.page ?? 1;
    const rawLimit = filters.limit ?? 25;
    if (!Number.isInteger(rawPage) || rawPage < 1) throw new BadRequestException('page must be a positive integer');
    if (!Number.isInteger(rawLimit) || rawLimit < 1) throw new BadRequestException('limit must be a positive integer');
    const page = rawPage;
    const limit = Math.min(rawLimit, 100);

    const query = this.threadRepository
      .createQueryBuilder('thread')
      .leftJoinAndSelect('thread.socialAccount', 'account')
      .leftJoinAndSelect('thread.assignedTo', 'assignee')
      .where('thread.organizationId = :organizationId', { organizationId });

    if (filters.channel) query.andWhere('thread.channel = :channel', { channel: filters.channel });
    if (filters.platform) query.andWhere('thread.platform = :platform', { platform: filters.platform });
    if (filters.status) query.andWhere('thread.status = :status', { status: filters.status });
    if (filters.unreadOnly) query.andWhere('thread.unreadCount > 0');
    if (filters.assignedToUserId) {
      query.andWhere('thread.assignedToUserId = :assignedToUserId', {
        assignedToUserId: filters.assignedToUserId,
      });
    }
    if (filters.search) {
      query.andWhere(
        '(thread.participantName ILIKE :search OR thread.lastMessagePreview ILIKE :search OR thread.subject ILIKE :search)',
        { search: `%${filters.search}%` },
      );
    }

    // Nulls last so a thread whose messages failed to load does not sit on top.
    query
      .orderBy('thread.lastMessageAt', 'DESC', 'NULLS LAST')
      .skip((page - 1) * limit)
      .take(limit);

    const [threads, total] = await query.getManyAndCount();
    const linkedPosts = await this.resolveLinkedPosts(threads);

    return {
      data: threads.map((thread) =>
        this.toThreadSummary(thread, linkedPosts.get(thread.id) ?? null),
      ),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  /** Unread counts per channel, for the badges on the inbox filters. */
  async unreadSummary(organizationId: string) {
    const rows = await this.threadRepository
      .createQueryBuilder('thread')
      .select('thread.channel', 'channel')
      .addSelect('COUNT(*)', 'threads')
      .addSelect('SUM(thread.unread_count)', 'messages')
      .where('thread.organizationId = :organizationId', { organizationId })
      .andWhere('thread.unreadCount > 0')
      .groupBy('thread.channel')
      .getRawMany();

    const summary = { total: 0, comment: 0, dm: 0, review: 0 } as Record<string, number>;
    for (const row of rows) {
      summary[row.channel] = Number(row.threads);
      summary.total += Number(row.threads);
    }
    return summary;
  }

  async findThread(organizationId: string, threadId: string) {
    const thread = await this.threadRepository.findOne({
      where: { id: threadId, organizationId },
      relations: ['socialAccount', 'assignedTo'],
    });

    if (!thread) {
      throw new NotFoundException('Conversation not found');
    }

    const [messages, linkedPosts] = await Promise.all([
      this.messageRepository.find({
        where: { threadId: thread.id },
        order: { sentAt: 'ASC' },
      }),
      this.resolveLinkedPosts([thread]),
    ]);

    return {
      ...this.toThreadSummary(thread, linkedPosts.get(thread.id) ?? null),
      messages,
    };
  }

  private extractPlatformPostId(thread: InboxThread): string | null {
    if (thread.channel !== InboxChannel.COMMENT) return null;
    const meta = thread.metadata || {};
    const fromMeta = meta.videoId || meta.mediaId || meta.postId;
    if (fromMeta) return String(fromMeta);

    if (thread.platform === PlatformType.YOUTUBE && thread.permalinkUrl) {
      const match = thread.permalinkUrl.match(/[?&]v=([A-Za-z0-9_-]+)/);
      if (match?.[1]) return match[1];
    }

    if (thread.platform !== PlatformType.YOUTUBE && thread.externalId) {
      return String(thread.externalId);
    }
    return null;
  }

  /**
   * Match comment threads back to their synced/published Soocify Post rows in one
   * batched query so the Inbox UI can show which post a comment belongs to and link to it.
   */
  private async resolveLinkedPosts(
    threads: InboxThread[],
  ): Promise<Map<string, LinkedPostSummary>> {
    const result = new Map<string, LinkedPostSummary>();
    const threadKeys = new Map<string, { accountId: string; candidates: string[] }>();
    const accountIds = new Set<string>();
    const allCandidateIds = new Set<string>();

    for (const thread of threads) {
      const platformPostId = this.extractPlatformPostId(thread);
      if (!platformPostId || !thread.socialAccountId) continue;

      const candidates = [platformPostId];
      // Facebook comments may reference pageId_postId while older publishes stored just postId.
      if (thread.platform === PlatformType.FACEBOOK && platformPostId.includes('_')) {
        const suffix = platformPostId.split('_').pop();
        if (suffix) candidates.push(suffix);
      }

      threadKeys.set(thread.id, { accountId: thread.socialAccountId, candidates });
      accountIds.add(thread.socialAccountId);
      candidates.forEach((id) => allCandidateIds.add(id));
    }

    if (!accountIds.size || !allCandidateIds.size) return result;

    const rows = await this.postPlatformRepository.find({
      where: {
        socialAccountId: In(Array.from(accountIds)),
        platformPostId: In(Array.from(allCandidateIds)),
      },
      relations: ['post'],
    });

    const byKey = new Map<string, LinkedPostSummary>();
    for (const row of rows) {
      if (!row.post || !row.platformPostId || !row.socialAccountId) continue;
      const firstImage = (row.post.mediaUrls || []).find(
        (url) => url && !/\.(mp4|mov|m4v|webm|avi|mkv)(\?|$)/i.test(url),
      );
      const rawTitle =
        row.post.title && row.post.title.trim() !== 'Untitled Post'
          ? row.post.title.trim()
          : row.post.content?.trim().split(/\r?\n/)[0]?.slice(0, 140) || null;

      byKey.set(`${row.socialAccountId}:${row.platformPostId}`, {
        id: row.post.id,
        title: rawTitle,
        thumbnailUrl: row.post.metadata?.thumbnailUrl || firstImage || null,
        contentType: row.post.contentType || null,
      });
    }

    for (const [threadId, { accountId, candidates }] of threadKeys.entries()) {
      for (const candidate of candidates) {
        const matched = byKey.get(`${accountId}:${candidate}`);
        if (matched) {
          result.set(threadId, matched);
          break;
        }
      }
    }

    return result;
  }

  private toThreadSummary(thread: InboxThread, linkedPost: LinkedPostSummary | null = null) {
    const rawSubject = thread.subject;
    const isPlaceholderVideoSubject = !!rawSubject && /^Video [A-Za-z0-9_-]+$/.test(rawSubject);
    const subject =
      linkedPost?.title && (!rawSubject || isPlaceholderVideoSubject)
        ? linkedPost.title
        : rawSubject;
    const baseMetadata = thread.metadata || null;
    const metadata =
      linkedPost?.thumbnailUrl && !baseMetadata?.mediaUrl
        ? { ...(baseMetadata || {}), mediaUrl: linkedPost.thumbnailUrl }
        : baseMetadata;

    return {
      id: thread.id,
      platform: thread.platform,
      channel: thread.channel,
      externalId: thread.externalId,
      participantName: thread.participantName,
      participantAvatarUrl: thread.participantAvatarUrl,
      subject,
      permalinkUrl: thread.permalinkUrl,
      rating: thread.rating,
      status: thread.status,
      unreadCount: thread.unreadCount,
      lastMessagePreview: thread.lastMessagePreview,
      lastMessageAt: thread.lastMessageAt,
      metadata,
      post: linkedPost,
      assignedToUserId: thread.assignedToUserId,
      assignedToName: thread.assignedTo
        ? `${thread.assignedTo.firstName} ${thread.assignedTo.lastName}`
        : null,
      account: thread.socialAccount
        ? { id: thread.socialAccount.id, name: thread.socialAccount.accountName }
        : null,
    };
  }

  // ---------------------------------------------------------------------------
  // Thread state
  // ---------------------------------------------------------------------------

  async markRead(organizationId: string, threadId: string) {
    const thread = await this.requireThread(organizationId, threadId);
    thread.unreadCount = 0;
    await this.threadRepository.save(thread);
    return { message: 'Conversation marked as read' };
  }

  async setStatus(organizationId: string, threadId: string, status: InboxThreadStatus) {
    if (!(Object.values(InboxThreadStatus) as string[]).includes(status as any)) {
      throw new BadRequestException(`status must be one of: ${Object.values(InboxThreadStatus).join(', ')}`);
    }
    const thread = await this.requireThread(organizationId, threadId);
    thread.status = status;
    await this.threadRepository.save(thread);
    return this.toThreadSummary(thread);
  }

  async assign(organizationId: string, threadId: string, userId: string | null) {
    if (userId !== null) {
      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      if (typeof userId !== 'string' || !uuid.test(userId)) {
        throw new BadRequestException('userId must be a user id or null');
      }
    }
    const thread = await this.requireThread(organizationId, threadId);
    if (userId !== null) {
      // Only someone who works in this organization: an outsider's name would
      // otherwise be shown on the thread to everyone here.
      const [member] = await this.threadRepository.manager.query(
        `SELECT 1 FROM users u
          WHERE u.id = $1 AND u.is_active = true
            AND (u.organization_id = $2 OR EXISTS (
                  SELECT 1 FROM organization_members m
                   WHERE m.user_id = u.id AND m.organization_id = $2
                     AND m.is_active = true AND m.status = 'accepted'))
          LIMIT 1`,
        [userId, organizationId],
      );
      if (!member) throw new BadRequestException('That person is not a member of this organization');
    }
    thread.assignedToUserId = userId;
    await this.threadRepository.save(thread);
    return this.toThreadSummary(thread);
  }

  private async requireThread(organizationId: string, threadId: string): Promise<InboxThread> {
    const thread = await this.threadRepository.findOne({
      where: { id: threadId, organizationId },
    });
    if (!thread) {
      throw new NotFoundException('Conversation not found');
    }
    return thread;
  }

  // ---------------------------------------------------------------------------
  // Replying
  // ---------------------------------------------------------------------------

  /**
   * Send a reply out to the platform the thread came from.
   *
   * The message is stored as `sending` first, so a reply that the platform
   * rejects leaves a visible failed message with the reason rather than
   * disappearing.
   */
  async reply(
    organizationId: string,
    threadId: string,
    text: string,
    userId: string | null,
    options: { autoReply?: boolean; aiGenerationId?: string | null } = {},
  ) {
    if (!text?.trim()) {
      throw new BadRequestException('A reply cannot be empty');
    }

    const thread = await this.threadRepository.findOne({
      where: { id: threadId, organizationId },
      relations: ['socialAccount', 'emailAccount'],
    });

    if (!thread) {
      throw new NotFoundException('Conversation not found');
    }

    const isEmail = thread.platform === PlatformType.EMAIL;
    if (isEmail && !this.emailSender) {
      throw new BadRequestException('Email is not available on this server.');
    }
    const adapter = isEmail ? null : this.adapterFactory.getAdapter(thread.platform);
    if (!isEmail && (!isInboxCapable(adapter) || !(adapter as unknown as InboxCapableAdapter).supportsInboxChannel(thread.channel))) {
      throw new BadRequestException(
        `${thread.platform} does not support replying to ${thread.channel}s from Soocify.`,
      );
    }

    const pending = await this.messageRepository.save(
      this.messageRepository.create({
        threadId: thread.id,
        organizationId,
        direction: InboxMessageDirection.OUTBOUND,
        text: text.trim(),
        status: InboxMessageStatus.SENDING,
        sentByUserId: userId,
        sentAt: new Date(),
        authorName: thread.socialAccount?.accountName ?? thread.emailAccount?.displayName ?? thread.emailAccount?.emailAddress,
        metadata: options.autoReply
          ? { autoReply: true, aiGenerationId: options.aiGenerationId ?? null }
          : {},
      }),
    );

    try {
      // Comment platforms thread a reply under the newest inbound comment.
      const lastInbound = await this.messageRepository.findOne({
        where: { threadId: thread.id, direction: InboxMessageDirection.INBOUND },
        order: { sentAt: 'DESC' },
      });

      const replyTargetId =
        thread.channel === InboxChannel.COMMENT && thread.metadata?.commentId
          ? String(thread.metadata.commentId)
          : lastInbound?.externalId || undefined;

      const result = isEmail
        ? await this.emailSender!(thread, text.trim(), userId, pending.id)
        : await (adapter as unknown as InboxCapableAdapter).sendReply(
        thread.socialAccount!,
        thread.channel,
        thread.externalId,
        text.trim(),
        replyTargetId,
      );

      pending.externalId = result.externalId;
      pending.status = InboxMessageStatus.SENT;
      pending.sentAt = result.sentAt;
      await this.messageRepository.save(pending);

      thread.lastMessageAt = result.sentAt;
      thread.lastMessagePreview = text.trim().slice(0, 200);
      thread.unreadCount = 0;
      // Answered — it moves out of the open queue until they write back.
      thread.status = InboxThreadStatus.PENDING;
      await this.threadRepository.save(thread);
      // Whatever the AI drafted is answered now, by it or by a person.
      if (thread.metadata?.aiSuggestion) {
        await this.threadRepository.query(
          `UPDATE inbox_threads SET metadata = COALESCE(metadata, '{}'::jsonb) - 'aiSuggestion' WHERE id = $1`,
          [thread.id],
        );
      }
      this.events.emit(INBOX_OUTBOUND_EVENT, {
        organizationId,
        threadId: thread.id,
        leadId: thread.metadata?.leadId ?? null,
      } satisfies InboxOutboundEvent);

      return pending;
    } catch (error: any) {
      const metaError = error?.response?.data?.error;
      const rawReason = metaError?.message || error.message;
      const metaDetail = metaError
        ? ` (code=${metaError.code}, subcode=${metaError.error_subcode})`
        : '';

      const reason =
        thread.platform === PlatformType.INSTAGRAM &&
        thread.channel === InboxChannel.DM &&
        metaError?.code === 10 &&
        metaError?.error_subcode === 2534022
          ? 'Instagram blocked this reply (outside allowed window). Check that the user messaged within 24 hours, the thread is not in Message Requests, and "Allow access to messages" is enabled under Instagram Settings → Messages and story replies → Message controls → Connected tools.'
          : rawReason;

      pending.status = InboxMessageStatus.FAILED;
      pending.errorMessage = reason;
      await this.messageRepository.save(pending);

      // A dead or under-permissioned token (Meta 190 and the like) will refuse every
      // reply, so flag the account: the Social accounts page then offers Reconnect.
      // Code 10 is left out here, since in the inbox it is usually the 24-hour window.
      if (thread.socialAccountId && metaError?.code !== 10 && isConnectionBroken(error)) {
        await this.accountRepository
          .update(
            { id: thread.socialAccountId, needsReconnect: false },
            { needsReconnect: true, reconnectReason: String(rawReason).slice(0, 500), reconnectSince: new Date() },
          )
          .catch(() => undefined);
      }

      this.logger.error(
        `Reply to ${thread.platform} thread ${thread.id} failed: ${rawReason}${metaDetail}`,
      );
      throw new BadRequestException(`The reply could not be sent: ${reason}`);
    }
  }

  /** Remove a failed outbound attempt so it no longer clutters the thread. */
  async deleteFailedMessage(organizationId: string, messageId: string) {
    const message = await this.messageRepository.findOne({
      where: { id: messageId, organizationId },
    });
    if (!message) {
      throw new NotFoundException('Message not found');
    }
    if (message.status !== InboxMessageStatus.FAILED) {
      throw new BadRequestException('Only failed messages can be deleted.');
    }
    await this.messageRepository.remove(message);
    return { deleted: true, id: messageId };
  }

  // ---------------------------------------------------------------------------
  // Ingestion
  // ---------------------------------------------------------------------------

  /**
   * Pull recent conversations for one account and store what is new.
   *
   * Returns how many messages were actually new, so the scheduler can log
   * something meaningful and the webhook path can tell whether a backfill helped.
   */
  async syncAccount(
    account: SocialAccount,
    since: Date,
    /** Who asked. Recorded per run, so a scheduler failing quietly is still visible. */
    by: {
      trigger?: SyncTrigger;
      userId?: string | null;
      /** Skip the log row for a run that found nothing: the 2-minute checks would flood it. */
      quietWhenEmpty?: boolean;
    } = {},
  ): Promise<number> {
    const adapter = this.adapterFactory.getAdapter(account.platform);
    const checkedAt = new Date();
    this.lastCheckedAt.set(account.id, checkedAt);
    // The inbox's "checked N min ago" line follows this push rather than polling for it.
    this.realtime.emitInboxChecked(account.organizationId, {
      platform: account.platform,
      checkedAt: checkedAt.toISOString(),
    });

    const log = (fields: {
      channel?: string | null;
      status: SyncStatus;
      items?: number;
      error?: unknown;
      durationMs?: number;
    }) =>
      this.syncLogs.record({
        organizationId: account.organizationId,
        socialAccountId: account.id,
        platform: account.platform,
        operation: SyncOperation.INBOX,
        trigger: by.trigger ?? SyncTrigger.SYSTEM,
        triggeredByUserId: by.userId ?? null,
        ...fields,
      });

    if (!isInboxCapable(adapter)) {
      await log({ status: SyncStatus.SKIPPED });
      return 0;
    }

    // First sweep for this account: reach back far enough to pick up the
    // conversations that already exist. The routine window is minutes wide, which
    // on a freshly connected account finds nothing and reads as "the inbox is
    // broken" when in fact everything simply predates the connection.
    const seen = await this.threadRepository.count({ where: { socialAccountId: account.id } });
    const from = seen ? since : new Date(Date.now() - InboxService.BACKFILL_DAYS * 86400000);

    let ingested = 0;
    // Per channel, not just the total: the fallback below has to know which half came
    // back empty. Comments arrive on an Instagram Login token and direct messages do
    // not, so a total of "some" hid the fact that messages were still missing.
    const emptyChannels: InboxChannel[] = [];

    for (const channel of [InboxChannel.COMMENT, InboxChannel.DM, InboxChannel.REVIEW]) {
      if (!adapter.supportsInboxChannel(channel)) continue;

      const startedAt = Date.now();

      try {
        const threads = await adapter.fetchThreads(account, channel, from);
        let fromChannel = 0;
        for (const thread of threads) {
          fromChannel += await this.ingestThread(account, thread);
        }

        if (fromChannel === 0) emptyChannels.push(channel);
        ingested += fromChannel;

        // Recorded on success too: "nothing new" and "we were refused" look identical
        // from the inbox, and this row is what tells them apart afterwards.
        if (!(by.quietWhenEmpty && fromChannel === 0)) await log({
          channel,
          status: SyncStatus.SUCCESS,
          items: fromChannel,
          durationMs: Date.now() - startedAt,
        });
      } catch (error: any) {
        // A channel that threw returned nothing, which is exactly the case the
        // fallback exists for — a refused permission on one route should not stop
        // the other route being tried.
        emptyChannels.push(channel);
        this.logger.warn(
          `Inbox sync failed for ${account.platform} ${channel} on account ${account.id}: ${error.message}`,
        );
        await log({
          channel,
          status: SyncStatus.FAILED,
          error,
          durationMs: Date.now() - startedAt,
        });
      }
    }

    if (account.platform === PlatformType.INSTAGRAM && emptyChannels.length) {
      ingested += await this.syncInstagramViaPage(account, from, emptyChannels);
    }

    return ingested;
  }

  /**
   * Instagram conversations read through the Facebook Page that owns the account.
   *
   * An Instagram Login token gets an empty list for direct messages and comments —
   * no error, just nothing — because Meta serves them to the Page instead. When the
   * organization has a Facebook Page connected, this is the route that actually
   * returns them; the threads are still filed under the Instagram account, so the
   * inbox looks the same either way.
   */
  private async syncInstagramViaPage(
    instagramAccount: SocialAccount,
    since: Date,
    /** Only the channels the direct route came back empty on. */
    channels: InboxChannel[] = [InboxChannel.DM, InboxChannel.COMMENT],
  ): Promise<number> {
    const pages = await this.accountRepository.find({
      where: {
        organizationId: instagramAccount.organizationId,
        platform: PlatformType.FACEBOOK,
        isActive: true,
      },
    });
    if (!pages.length) return 0;

    // The Instagram graph id, asked of Instagram itself. Reading it off the Page
    // would need instagram_basic, which the app may not hold.
    const igUserId = await this.instagramGraphId(instagramAccount);

    let ingested = 0;

    for (const page of pages) {
      const adapter = this.adapterFactory.getAdapter(PlatformType.FACEBOOK) as any;
      if (typeof adapter.fetchInstagramThreads !== 'function') continue;

      for (const channel of channels) {
        if (channel === InboxChannel.REVIEW) continue;

        try {
          const threads = await adapter.fetchInstagramThreads(page, channel, since, igUserId);
          for (const thread of threads) {
            // Filed against the Instagram account, not the Page: the reply goes back
            // out on Instagram and the inbox groups it with Instagram.
            ingested += await this.ingestThread(instagramAccount, thread);
          }
        } catch (error: any) {
          this.logger.warn(
            `Instagram ${channel} via Page ${page.accountId} failed: ${error.message}`,
          );
          // Filed against the Instagram account, since that is the channel someone is
          // looking at when they wonder why it is empty — but named as the Page route,
          // because the fix is on the Page and not on Instagram.
          await this.syncLogs.record({
            organizationId: instagramAccount.organizationId,
            socialAccountId: instagramAccount.id,
            platform: instagramAccount.platform,
            operation: SyncOperation.INBOX,
            channel: `${channel}-via-page`,
            status: SyncStatus.FAILED,
            error,
          });
        }
      }
    }

    return ingested;
  }

  /**
   * The Instagram account's graph id (the 178414… one), which is not what the
   * connection stores — that is the app-scoped id. Asked of Instagram directly, so
   * no Page permission is involved.
   */
  private async instagramGraphId(account: SocialAccount): Promise<string | null> {
    try {
      const response = await axios.get('https://graph.instagram.com/v23.0/me', {
        params: { fields: 'user_id', access_token: account.accessToken },
      });
      return response.data?.user_id || null;
    } catch (error: any) {
      this.logger.warn(`Could not read the Instagram account id: ${error.message}`);
      return null;
    }
  }

  /**
   * Write one platform conversation into the inbox, creating what is missing and
   * leaving alone what is already there. Safe to call repeatedly with the same
   * data — that is what makes webhooks and polling able to coexist.
   */
  async ingestThread(
    account: Pick<SocialAccount, 'id' | 'organizationId' | 'platform'>,
    incoming: PlatformThread,
    /** historical: old mail from a history import (not unread, never auto-answered). */
    options: { email?: boolean; historical?: boolean } = {},
  ): Promise<number> {
    // Email conversations hang off a mailbox rather than a social account.
    const owner = options.email ? { emailAccountId: account.id } : { socialAccountId: account.id };
    let thread = await this.threadRepository.findOne({
      where: { ...owner, externalId: incoming.externalId },
    });

    if (!thread) {
      thread = this.threadRepository.create({
        organizationId: account.organizationId,
        ...owner,
        platform: account.platform,
        channel: incoming.channel,
        externalId: incoming.externalId,
        status: InboxThreadStatus.OPEN,
        unreadCount: 0,
        metadata: incoming.metadata || {},
      });
    }

    // Details can arrive later than the first message (a webhook carries less than
    // a sync does), so fill in whatever this delivery knows.
    thread.participantExternalId = incoming.participantExternalId ?? thread.participantExternalId;
    thread.participantName = incoming.participantName ?? thread.participantName;
    thread.participantAvatarUrl = incoming.participantAvatarUrl ?? thread.participantAvatarUrl;
    thread.subject = incoming.subject ?? thread.subject;
    thread.permalinkUrl = incoming.permalinkUrl ?? thread.permalinkUrl;
    thread.rating = incoming.rating ?? thread.rating;
    if (incoming.metadata) {
      thread.metadata = { ...(thread.metadata || {}), ...incoming.metadata };
    }

    thread = await this.threadRepository.save(thread);

    const externalIds = incoming.messages.map((message) => message.externalId).filter(Boolean);
    const known = externalIds.length
      ? await this.messageRepository.find({
          where: { threadId: thread.id, externalId: In(externalIds) },
          select: ['id', 'externalId', 'direction', 'status'],
        })
      : [];
    const knownIds = new Set(known.map((message) => message.externalId));

    // Reconcile any existing messages whose direction was misclassified earlier
    // (e.g. an inbound comment previously saved as outbound before fromMe was fixed).
    const knownByExternal = new Map(
      known.filter((m) => m.externalId).map((m) => [m.externalId!, m]),
    );
    for (const incomingMsg of incoming.messages) {
      const existingMsg = knownByExternal.get(incomingMsg.externalId);
      if (!existingMsg) continue;
      const expectedDirection = incomingMsg.fromMe
        ? InboxMessageDirection.OUTBOUND
        : InboxMessageDirection.INBOUND;
      if (existingMsg.direction !== expectedDirection) {
        await this.messageRepository.update(
          { id: existingMsg.id },
          {
            direction: expectedDirection,
            status: incomingMsg.fromMe
              ? InboxMessageStatus.SENT
              : InboxMessageStatus.RECEIVED,
          },
        );
      }
    }

    const seenFreshIds = new Set<string>();
    const fresh = incoming.messages.filter((message) => {
      if (knownIds.has(message.externalId)) return false;
      if (message.externalId && seenFreshIds.has(message.externalId)) return false;
      if (message.externalId) seenFreshIds.add(message.externalId);
      return true;
    });
    if (!fresh.length) return 0;

    const saved = await this.messageRepository.save(
      fresh.map((message) =>
        this.messageRepository.create({
          threadId: thread!.id,
          organizationId: account.organizationId,
          externalId: message.externalId,
          direction: message.fromMe
            ? InboxMessageDirection.OUTBOUND
            : InboxMessageDirection.INBOUND,
          authorExternalId: message.authorExternalId,
          authorName: message.authorName,
          text: message.text,
          mediaUrls: message.mediaUrls || [],
          parentExternalId: message.parentExternalId,
          status: message.fromMe ? InboxMessageStatus.SENT : InboxMessageStatus.RECEIVED,
          sentAt: message.sentAt,
          metadata: message.metadata || {},
        }),
      ),
    );

    const inbound = saved.filter((message) => message.direction === InboxMessageDirection.INBOUND);
    const latest = saved.reduce((a, b) => (a.sentAt > b.sentAt ? a : b));

    if (!thread.lastMessageAt || latest.sentAt > thread.lastMessageAt) {
      thread.lastMessageAt = latest.sentAt;
      thread.lastMessagePreview = (latest.text || '').slice(0, 200);
    }

    if (inbound.length && !options.historical) {
      thread.unreadCount += inbound.length;
      // They wrote back, so it belongs in the open queue again.
      thread.status = InboxThreadStatus.OPEN;
    }

    await this.threadRepository.save(thread);

    if (inbound.length && options.historical) {
      // Lead capture only; the importer refreshes the inbox once per batch.
      this.events.emit(INBOX_INBOUND_EVENT, {
        organizationId: account.organizationId,
        threadId: thread.id,
        historical: true,
      } satisfies InboxInboundEvent);
    } else if (inbound.length) {
      // AI replies (when switched on) pick it up from here, off the ingest path.
      this.events.emit(INBOX_INBOUND_EVENT, {
        organizationId: account.organizationId,
        threadId: thread.id,
      } satisfies InboxInboundEvent);
      this.realtime.emitInboxMessage(account.organizationId, {
        threadId: thread.id,
        platform: thread.platform,
        channel: thread.channel,
        participantName: thread.participantName,
        preview: thread.lastMessagePreview,
        unreadCount: thread.unreadCount,
        receivedAt: thread.lastMessageAt,
      });
    }

    return saved.length;
  }

  /**
   * What each platform can do in the inbox, so the client can explain an absence
   * rather than leave someone waiting for messages that will never arrive.
   */
  capabilities(): Array<{ platform: PlatformType; channels: InboxChannel[] }> {
    return Object.values(PlatformType).map((platform) => {
      let adapter: unknown;
      try {
        adapter = this.adapterFactory.getAdapter(platform);
      } catch {
        return { platform, channels: [] };
      }

      if (!isInboxCapable(adapter)) return { platform, channels: [] };

      const channels = [InboxChannel.COMMENT, InboxChannel.DM, InboxChannel.REVIEW].filter(
        (channel) => adapter.supportsInboxChannel(channel),
      );

      return { platform, channels };
    });
  }

  /** Connected accounts of an organization, or all of them for the scheduler. */
  findSyncableAccounts(organizationId?: string, platform?: PlatformType): Promise<SocialAccount[]> {
    return this.accountRepository.find({
      where: {
        ...(organizationId ? { organizationId } : {}),
        ...(platform ? { platform } : {}),
        isActive: true,
        // The timed sweep (no organization) skips an account whose login was
        // refused: it was failing every ten minutes. The Sync button still tries.
        ...(organizationId ? {} : { needsReconnect: false }),
      },
    });
  }

  /**
   * A webhook said something new happened on this account: fetch it now.
   *
   * Used for platforms whose push carries too little to store on its own (Threads,
   * X), and as a safe path for any push: the regular fetch fills in the details,
   * and ingestion skips whatever is already stored. Deliveries within a second and
   * a half of each other become one fetch.
   */
  nudgeAccount(account: SocialAccount): void {
    const existing = this.pendingNudges.get(account.id);
    if (existing) clearTimeout(existing);
    this.pendingNudges.set(
      account.id,
      setTimeout(() => {
        this.pendingNudges.delete(account.id);
        this.syncAccount(account, new Date(Date.now() - 2 * 3600 * 1000), { quietWhenEmpty: true })
          .then((count) => {
            if (count) this.logger.log(`Webhook fetch stored ${count} new message(s) for ${account.platform} account ${account.id}`);
          })
          .catch((error) => this.logger.warn(`Webhook fetch failed for account ${account.id}: ${error?.message}`));
      }, 1500),
    );
  }

  /**
   * For the inbox header: per connected platform, whether new messages arrive by
   * push or by timed check, how often, and when it was last checked.
   */
  async deliveryStatus(
    organizationId: string,
    deliveryOf: (platform: PlatformType) => 'webhook' | 'polling',
    pollMinutes: number,
  ) {
    const accounts = await this.findSyncableAccounts(organizationId);
    const byPlatform = new Map<PlatformType, SocialAccount[]>();
    for (const account of accounts) {
      const adapter = (() => {
        try {
          return this.adapterFactory.getAdapter(account.platform);
        } catch {
          return null;
        }
      })();
      if (!isInboxCapable(adapter)) continue;
      byPlatform.set(account.platform, [...(byPlatform.get(account.platform) || []), account]);
    }

    const result = [];
    for (const [platform, list] of byPlatform) {
      let last: Date | null = null;
      for (const account of list) {
        const checked = this.lastChecked(account.id);
        if (checked && (!last || checked > last)) last = checked;
      }
      if (!last) {
        // Not checked in this process yet (just restarted): the last logged run.
        const row = await this.threadRepository.query(
          `SELECT max(created_at) AS at FROM channel_sync_logs
            WHERE organization_id = $1 AND platform = $2 AND operation = $3`,
          [organizationId, platform, SyncOperation.INBOX],
        );
        last = row?.[0]?.at ? new Date(row[0].at) : null;
      }
      const delivery = deliveryOf(platform);
      result.push({
        platform,
        delivery,
        intervalMinutes: delivery === 'webhook' ? null : pollMinutes,
        lastCheckedAt: last,
      });
    }
    return result;
  }

  /** When the account was last checked in this process, if it has been. */
  lastChecked(accountId: string): Date | null {
    return this.lastCheckedAt.get(accountId) ?? null;
  }

  /** Active accounts of organizations that have AI replies switched on. */
  findAutoReplyAccounts(): Promise<SocialAccount[]> {
    return this.accountRepository
      .createQueryBuilder('account')
      .innerJoin('account.organization', 'org')
      .where('account.isActive = true')
      .andWhere('account.needsReconnect = false')
      .andWhere(`org.settings->'inboxAutoReply'->>'enabled' = 'true'`)
      .getMany();
  }

  /**
   * Every active account a webhook is talking about, found by the platform's own id.
   *
   * The same Page, Instagram account or number can be connected in more than one
   * workspace (an agency and its client). Delivering to whichever row the database
   * happened to return first sent one tenant's messages to another; each connected
   * workspace gets its own copy instead.
   */
  async findAccountsByExternalId(platform: PlatformType, accountId: string): Promise<SocialAccount[]> {
    if (!accountId) return [];
    const direct = await this.accountRepository.find({
      where: { platform, accountId, isActive: true },
      order: { createdAt: 'ASC' },
    });
    if (direct.length) return direct;

    return this.accountRepository
      .createQueryBuilder('account')
      .where('account.platform = :platform', { platform })
      .andWhere('account.isActive = true')
      .andWhere("account.metadata->>'id' = :accountId", { accountId })
      .orderBy('account.createdAt', 'ASC')
      .getMany();
  }
}
