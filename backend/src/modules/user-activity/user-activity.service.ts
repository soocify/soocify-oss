import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThan, Repository } from 'typeorm';
import { Cron, CronExpression } from '@nestjs/schedule';
import { UserActivity } from './entities/user-activity.entity';
import { getErrorMessage } from '@/common/utils';
import { ActivityCategory, describeActivity } from './activity-label';

export interface RecordActivityInput {
  userId: string;
  organizationId?: string | null;
  method: string;
  path: string;
  entityType?: string | null;
  entityId?: string | null;
  statusCode?: number | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  details?: Record<string, any> | null;
}

@Injectable()
export class UserActivityService {
  private readonly logger = new Logger(UserActivityService.name);

  /** How long a person's own history is kept. */
  private static readonly RETENTION_DAYS = 90;

  constructor(
    @InjectRepository(UserActivity)
    private readonly repository: Repository<UserActivity>,
  ) {}

  /**
   * Write one row. Never throws: this is called from an interceptor on the
   * request path, and a history that fails the action it was recording is worse
   * than no history at all.
   */
  async record(input: RecordActivityInput): Promise<void> {
    try {
      await this.repository.insert({
        userId: input.userId,
        organizationId: input.organizationId ?? null,
        method: input.method,
        path: input.path,
        action: `${input.method} ${input.path}`.slice(0, 220),
        entityType: input.entityType ?? null,
        entityId: input.entityId ?? null,
        statusCode: input.statusCode ?? null,
        ipAddress: input.ipAddress ?? null,
        userAgent: input.userAgent?.slice(0, 300) ?? null,
        details: input.details ?? null,
      });
    } catch (error) {
      this.logger.error(`Could not record activity: ${getErrorMessage(error)}`);
    }
  }

  /** One person's own history, newest first. */
  async listForUser(userId: string, params: { page?: number; limit?: number } = {}) {
    const page = Math.max(1, params.page ?? 1);
    const limit = Math.min(100, Math.max(1, params.limit ?? 25));

    const [rows, total] = await this.repository.findAndCount({
      where: { userId },
      order: { createdAt: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });

    // The route is how this is recorded, not how it should be read. Callers get
    // a sentence; method and path stay on the row for support and debugging.
    const data = rows.map((row) => ({
      ...row,
      ...describeActivity(row.method, row.path),
    }));

    return { data, meta: { total, page, limit } };
  }

  /**
   * A person's own security housekeeping is theirs, not the workspace's: it is
   * left out of the owner's view even though it happened while in the workspace.
   */
  private static readonly PERSONAL_PREFIXES = [
    'auth/2fa',
    'auth/change-password',
    'auth/security-settings',
    'auth/sessions',
    'auth/logout',
    'auth/refresh',
    'users/me',
    'emails',
    'notifications',
  ];

  private personalClause(alias: string) {
    const params: Record<string, string> = {};
    const parts = UserActivityService.PERSONAL_PREFIXES.map((prefix, i) => {
      params[`personal${i}`] = `${prefix}%`;
      return `${alias}.path NOT LIKE :personal${i}`;
    });
    return { sql: parts.join(' AND '), params };
  }

  /**
   * What was done in one workspace, for its owner. Who did it, when, from where;
   * not the request contents, which can carry message text and personal data.
   */
  async listForOrganization(
    organizationId: string,
    params: {
      page?: number;
      limit?: number;
      userId?: string;
      category?: ActivityCategory;
      from?: Date;
      to?: Date;
    } = {},
  ) {
    const page = Math.max(1, params.page ?? 1);
    const limit = Math.min(200, Math.max(1, params.limit ?? 50));
    const query = await this.organizationQuery(organizationId, params);
    if (!query) return { data: [], meta: { total: 0, page, limit } };

    const total = await query.clone().getCount();
    const rows = await query
      .orderBy('activity.created_at', 'DESC')
      .offset((page - 1) * limit)
      .limit(limit)
      .getRawMany();

    return { data: rows.map((row) => this.toOrganizationEntry(row)), meta: { total, page, limit } };
  }

  /** The same view as CSV, capped so one request cannot pull the whole table. */
  async exportForOrganization(
    organizationId: string,
    params: { userId?: string; category?: ActivityCategory; from?: Date; to?: Date } = {},
  ): Promise<string> {
    const query = await this.organizationQuery(organizationId, params);
    const rows = query ? await query.orderBy('activity.created_at', 'DESC').limit(10_000).getRawMany() : [];
    const cell = (value: unknown) => {
      let text = value == null ? '' : String(value);
      // A cell starting with = + - @ would run as a formula when opened in a spreadsheet.
      if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
      return `"${text.replace(/"/g, '""')}"`;
    };
    const lines = [['Time (UTC)', 'Person', 'Email', 'Action', 'Category', 'IP address', 'Device'].map(cell).join(',')];
    for (const raw of rows) {
      const entry = this.toOrganizationEntry(raw);
      lines.push(
        [entry.createdAt, entry.user.name, entry.user.email, entry.title, entry.category, entry.ipAddress, entry.userAgent]
          .map(cell)
          .join(','),
      );
    }
    return lines.join('\n');
  }

  /** People who have activity in this workspace, for the filter. */
  async organizationPeople(organizationId: string) {
    return this.repository
      .createQueryBuilder('activity')
      .innerJoin('users', 'u', 'u.id = activity.user_id')
      .select('u.id', 'id')
      .addSelect(`TRIM(CONCAT(u.first_name, ' ', u.last_name))`, 'name')
      .addSelect('u.email', 'email')
      .where('activity.organization_id = :organizationId', { organizationId })
      .groupBy('u.id')
      .addGroupBy('u.first_name')
      .addGroupBy('u.last_name')
      .addGroupBy('u.email')
      .orderBy('name', 'ASC')
      .getRawMany();
  }

  private async organizationQuery(
    organizationId: string,
    params: { userId?: string; category?: ActivityCategory; from?: Date; to?: Date },
  ) {
    const personal = this.personalClause('activity');
    const query = this.repository
      .createQueryBuilder('activity')
      .leftJoin('users', 'u', 'u.id = activity.user_id')
      .select([
        'activity.id AS id',
        'activity.user_id AS "userId"',
        'activity.method AS method',
        'activity.path AS path',
        'activity.entity_type AS "entityType"',
        'activity.entity_id AS "entityId"',
        'activity.ip_address AS "ipAddress"',
        'activity.user_agent AS "userAgent"',
        'activity.created_at AS "createdAt"',
        'u.first_name AS "firstName"',
        'u.last_name AS "lastName"',
        'u.email AS email',
        'u.avatar_url AS "avatarUrl"',
      ])
      .where('activity.organization_id = :organizationId', { organizationId })
      .andWhere(personal.sql, personal.params);

    if (params.userId) query.andWhere('activity.user_id = :userId', { userId: params.userId });
    if (params.from) query.andWhere('activity.created_at >= :from', { from: params.from });
    if (params.to) query.andWhere('activity.created_at <= :to', { to: params.to });

    // Category is worked out from the route, not stored, so match the routes that
    // fall in it among those this workspace actually has.
    if (params.category) {
      const routes: { method: string; path: string }[] = await this.repository
        .createQueryBuilder('activity')
        .select('DISTINCT activity.method', 'method')
        .addSelect('activity.path', 'path')
        .where('activity.organization_id = :organizationId', { organizationId })
        .getRawMany();
      const keys = routes
        .filter((r) => describeActivity(r.method, r.path).category === params.category)
        .map((r) => `${r.method} ${r.path}`);
      if (!keys.length) return null;
      query.andWhere('activity.action IN (:...keys)', { keys });
    }
    return query;
  }

  private toOrganizationEntry(row: any) {
    const name = [row.firstName, row.lastName].filter(Boolean).join(' ').trim() || row.email || 'Former member';
    return {
      id: row.id,
      ...describeActivity(row.method, row.path),
      entityType: row.entityType,
      entityId: row.entityId,
      ipAddress: row.ipAddress,
      userAgent: row.userAgent,
      createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : row.createdAt,
      user: { id: row.userId, name, email: row.email ?? null, avatarUrl: row.avatarUrl ?? null },
    };
  }

  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  async pruneOld(): Promise<void> {
    try {
      const cutoff = new Date(Date.now() - UserActivityService.RETENTION_DAYS * 24 * 60 * 60 * 1000);
      const result = await this.repository.delete({ createdAt: LessThan(cutoff) });
      if (result.affected) {
        this.logger.log(`Pruned ${result.affected} activity row(s) older than ${UserActivityService.RETENTION_DAYS} days.`);
      }
    } catch (error) {
      this.logger.error(`Activity prune failed: ${getErrorMessage(error)}`);
    }
  }
}
