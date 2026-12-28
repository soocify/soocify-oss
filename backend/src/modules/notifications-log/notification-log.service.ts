import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, LessThan, Repository } from 'typeorm';
import { MailService } from '../mail/mail.service';
import {
  NotificationLog,
  NotificationStatus,
  NotificationType,
} from './entities/notification-log.entity';

export interface NotificationSend {
  to: string;
  subject: string;
  html: string;
  type: NotificationType | string;
  organizationId?: string | null;
  userId?: string | null;
  relatedType?: string | null;
  relatedId?: string | null;
  /** Which occurrence of a repeating thing this is for. */
  occurrenceAt?: Date | null;
}

/**
 * Sending a notification and writing down what happened, in one call.
 *
 * The two used to be separate, which meant they could disagree — a plan row could say
 * a reminder had been sent while the mail provider had rejected it, and nothing
 * anywhere knew. Here the record is the outcome of the send, not a claim made beside it.
 */
@Injectable()
export class NotificationLogService {
  private readonly logger = new Logger(NotificationLogService.name);

  /** Give up after this many tries; a permanently bad address is not worth forever. */
  private static readonly MAX_ATTEMPTS = 4;

  constructor(
    @InjectRepository(NotificationLog)
    private readonly repository: Repository<NotificationLog>,
    private readonly mailService: MailService,
  ) {}

  /**
   * Send it, unless this exact notification already went out.
   *
   * Returns whether anything was sent, so a caller can tell "delivered" from
   * "already had been" without inspecting the table itself.
   */
  async send(input: NotificationSend): Promise<boolean> {
    if (await this.alreadySent(input)) return false;

    try {
      await this.mailService.sendMail({ to: input.to, subject: input.subject, html: input.html });

      await this.repository.insert({
        organizationId: input.organizationId ?? null,
        userId: input.userId ?? null,
        recipient: input.to,
        type: input.type,
        subject: input.subject,
        relatedType: input.relatedType ?? null,
        relatedId: input.relatedId ?? null,
        occurrenceAt: input.occurrenceAt ?? null,
        status: NotificationStatus.SENT,
        attempts: 1,
        sentAt: new Date(),
      });

      return true;
    } catch (error: any) {
      // The failure is the thing worth keeping. Everything needed to try again lives
      // on the row, so the retry sweep does not have to reconstruct the plan.
      await this.repository.insert({
        organizationId: input.organizationId ?? null,
        userId: input.userId ?? null,
        recipient: input.to,
        type: input.type,
        subject: input.subject,
        relatedType: input.relatedType ?? null,
        relatedId: input.relatedId ?? null,
        occurrenceAt: input.occurrenceAt ?? null,
        status: NotificationStatus.FAILED,
        attempts: 1,
        errorMessage: String(error?.message || error).slice(0, 2000),
      });

      this.logger.warn(`Notification ${input.type} to ${input.to} failed: ${error?.message}`);
      return false;
    }
  }

  /** Has this exact notification, for this occurrence, already gone to this address? */
  async alreadySent(input: {
    type: NotificationType | string;
    relatedId?: string | null;
    occurrenceAt?: Date | null;
    to: string;
  }): Promise<boolean> {
    const count = await this.repository.count({
      where: {
        type: input.type,
        relatedId: input.relatedId ?? IsNull(),
        occurrenceAt: input.occurrenceAt ?? IsNull(),
        recipient: input.to,
        status: NotificationStatus.SENT,
      },
    });

    return count > 0;
  }

  /**
   * Failed sends still worth another attempt.
   *
   * Excludes anything already sent afterwards — a later success settles the matter, and
   * retrying past it would deliver a second copy of something that arrived.
   */
  async retryable(limit = 50): Promise<NotificationLog[]> {
    const failures = await this.repository.find({
      where: { status: NotificationStatus.FAILED },
      order: { createdAt: 'ASC' },
      take: limit,
    });

    const open: NotificationLog[] = [];

    for (const failure of failures) {
      if (failure.attempts >= NotificationLogService.MAX_ATTEMPTS) continue;
      if (
        await this.alreadySent({
          type: failure.type,
          relatedId: failure.relatedId,
          occurrenceAt: failure.occurrenceAt,
          to: failure.recipient,
        })
      ) {
        continue;
      }
      open.push(failure);
    }

    return open;
  }

  async markAttempt(log: NotificationLog, error?: unknown): Promise<void> {
    await this.repository.update(log.id, {
      attempts: log.attempts + 1,
      errorMessage: error ? String((error as any)?.message || error).slice(0, 2000) : null,
      status: error ? NotificationStatus.FAILED : NotificationStatus.SENT,
      sentAt: error ? null : new Date(),
    });
  }

  /** Recent notifications for one organization, newest first. */
  async recent(
    organizationId: string,
    options: { relatedId?: string; failuresOnly?: boolean; limit?: number } = {},
  ): Promise<NotificationLog[]> {
    const query = this.repository
      .createQueryBuilder('log')
      .where('log.organizationId = :organizationId', { organizationId })
      .orderBy('log.createdAt', 'DESC')
      .limit(Math.min(Math.max(Math.trunc(Number(options.limit)) || 100, 1), 500));

    if (options.relatedId) {
      query.andWhere('log.relatedId = :relatedId', { relatedId: options.relatedId });
    }
    if (options.failuresOnly) {
      query.andWhere('log.status = :status', { status: NotificationStatus.FAILED });
    }

    return query.getMany();
  }

  /** Failures older than this are stale enough that resending would confuse. */
  async pruneStale(olderThan: Date): Promise<void> {
    await this.repository.delete({
      status: NotificationStatus.FAILED,
      createdAt: LessThan(olderThan),
    });
  }
}
