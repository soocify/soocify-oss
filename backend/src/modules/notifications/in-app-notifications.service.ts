import { Injectable, Logger, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Cron, CronExpression } from '@nestjs/schedule';
import { OnEvent } from '@nestjs/event-emitter';
import { In, IsNull, LessThan, Repository } from 'typeorm';
import { InAppNotification } from './entities/in-app-notification.entity';
import { User } from '../users/entities/user.entity';
import {
  MembershipStatus,
  OrganizationMember,
} from '../organizations/entities/organization-member.entity';
import { UserRole } from '../../common/enums';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  NotificationPreferences,
} from './notification-preferences.service';
import { getErrorMessage } from '../../common/utils';

export type InAppNotificationType =
  | 'post_published'
  | 'post_failed'
  | 'post_missed'
  | 'approval_requested'
  | 'approval_decided'
  | 'credits_exhausted'
  | 'advocacy_request'
  | 'advocacy_pending'
  | 'ai_assistant_reply';

/** Who receives it: named people, everyone in the organization, or those who can approve. */
export type Audience = { userIds: string[] } | 'members' | 'approvers';

export interface NotifyInput {
  organizationId: string;
  audience: Audience;
  type: InAppNotificationType;
  title: string;
  body?: string | null;
  link?: string | null;
  data?: Record<string, unknown>;
  /** Left out of the recipients (usually whoever caused it). */
  exceptUserId?: string;
}

/** The per-event preference that also governs the in-app copy, where there is one. */
const PREFERENCE_FOR: Partial<Record<InAppNotificationType, keyof NotificationPreferences>> = {
  post_published: 'postPublished',
  post_failed: 'postFailed',
  post_missed: 'postFailed',
};

const APPROVER_ROLES = [UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER];
const KEEP_DAYS = 90;

/**
 * The in-app notification centre.
 *
 * Each notification is stored per recipient (so read state is per person) and
 * pushed to that person's open tabs over the socket as `notification:new`. The
 * client never polls: it loads the list once and then only receives pushes,
 * re-reading after a reconnect in case it missed some.
 */
@Injectable()
export class InAppNotificationsService {
  private readonly logger = new Logger(InAppNotificationsService.name);

  constructor(
    @InjectRepository(InAppNotification)
    private readonly repo: Repository<InAppNotification>,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    @InjectRepository(OrganizationMember)
    private readonly memberRepository: Repository<OrganizationMember>,
    private readonly gateway: RealtimeGateway,
  ) {}

  /**
   * Store and push a notification. Never throws: a notification that could not be
   * delivered must not fail the publish, approval or charge that caused it.
   */
  async notify(input: NotifyInput): Promise<void> {
    try {
      const recipients = await this.recipients(input);
      if (recipients.length === 0) return;

      const rows = await this.repo.save(
        recipients.map((userId) =>
          this.repo.create({
            userId,
            organizationId: input.organizationId,
            type: input.type,
            title: input.title.slice(0, 200),
            body: input.body ?? null,
            link: input.link ?? null,
            data: input.data ?? {},
            readAt: null,
          }),
        ),
      );

      for (const row of rows) this.gateway.emitNotification(row.userId, this.toDto(row));
    } catch (error) {
      this.logger.error(`Could not create ${input.type} notification: ${getErrorMessage(error)}`);
    }
  }

  async list(userId: string, organizationId: string, opts: { limit?: number; before?: string } = {}) {
    const limit = Math.min(Math.max(Number(opts.limit) || 20, 1), 50);
    const qb = this.repo
      .createQueryBuilder('n')
      .where('n.user_id = :userId AND n.organization_id = :organizationId', { userId, organizationId })
      .orderBy('n.created_at', 'DESC')
      .take(limit + 1);
    if (opts.before) {
      const before = new Date(opts.before);
      if (Number.isNaN(before.getTime())) throw new BadRequestException('before must be a valid ISO date');
      qb.andWhere('n.created_at < :before', { before });
    }

    const rows = await qb.getMany();
    const page = rows.slice(0, limit);
    return {
      items: page.map((row) => this.toDto(row)),
      nextCursor: rows.length > limit ? page[page.length - 1].createdAt.toISOString() : null,
      unreadCount: await this.unreadCount(userId, organizationId),
    };
  }

  unreadCount(userId: string, organizationId: string): Promise<number> {
    return this.repo.count({ where: { userId, organizationId, readAt: IsNull() } });
  }

  async markRead(userId: string, organizationId: string, id: string) {
    await this.repo.update({ id, userId, organizationId, readAt: IsNull() }, { readAt: new Date() });
    return this.syncCount(userId, organizationId);
  }

  async markAllRead(userId: string, organizationId: string) {
    await this.repo.update({ userId, organizationId, readAt: IsNull() }, { readAt: new Date() });
    return this.syncCount(userId, organizationId);
  }

  /** The new count, also pushed so the person's other tabs clear their badge too. */
  private async syncCount(userId: string, organizationId: string) {
    const unreadCount = await this.unreadCount(userId, organizationId);
    this.gateway.emitNotificationsRead(userId, { organizationId, unreadCount });
    return { unreadCount };
  }

  /** Platform credits ran out (raised by CreditsService). */
  @OnEvent('credits.exhausted', { async: true })
  async onCreditsExhausted(payload: { organizationId: string }) {
    await this.notify({
      organizationId: payload.organizationId,
      audience: 'approvers',
      type: 'credits_exhausted',
      title: 'Your credits have run out',
      body: 'Top up to keep publishing and using paid features.',
      link: '/billing?reason=credits_exhausted',
    });
  }

  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async pruneOld() {
    const cutoff = new Date(Date.now() - KEEP_DAYS * 24 * 60 * 60 * 1000);
    try {
      await this.repo.delete({ createdAt: LessThan(cutoff) });
    } catch (error) {
      this.logger.warn(`Pruning old notifications failed: ${getErrorMessage(error)}`);
    }
  }

  private async recipients(input: NotifyInput): Promise<string[]> {
    let ids: string[];

    if (typeof input.audience === 'object') {
      ids = input.audience.userIds;
    } else {
      const roleFilter = input.audience === 'approvers' ? { role: In(APPROVER_ROLES) } : {};
      const [members, homeUsers] = await Promise.all([
        this.memberRepository.find({
          where: {
            organizationId: input.organizationId,
            isActive: true,
            status: MembershipStatus.ACCEPTED,
            ...roleFilter,
          },
          select: ['userId'],
        }),
        // Accounts whose own organization this is, in case a membership row was never made.
        this.userRepository.find({
          where: { organizationId: input.organizationId, isActive: true, ...roleFilter },
          select: ['id'],
        }),
      ]);
      ids = [...members.map((m) => m.userId), ...homeUsers.map((u) => u.id)].filter(
        (id): id is string => Boolean(id),
      );
    }

    ids = [...new Set(ids)].filter((id) => id !== input.exceptUserId);
    if (ids.length === 0) return [];

    // Honour the per-event toggle where one exists (the email master switch does not apply).
    const prefKey = PREFERENCE_FOR[input.type];
    const users = await this.userRepository.find({
      where: { id: In(ids), isActive: true },
      select: ['id', 'notificationPreferences'],
    });
    return users
      .filter((u) => {
        if (!prefKey) return true;
        const prefs = { ...DEFAULT_NOTIFICATION_PREFERENCES, ...(u.notificationPreferences || {}) };
        return prefs[prefKey] !== false;
      })
      .map((u) => u.id);
  }

  private toDto(row: InAppNotification) {
    return {
      id: row.id,
      organizationId: row.organizationId,
      type: row.type,
      title: row.title,
      body: row.body,
      link: row.link,
      data: row.data,
      readAt: row.readAt ? row.readAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
    };
  }
}
