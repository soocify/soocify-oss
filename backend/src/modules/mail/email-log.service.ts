import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, Between, LessThan } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import { EmailLog, EmailLogStatus } from './entities/email-log.entity';

/** 1×1 transparent GIF, served for every open request. */
export const TRACKING_PIXEL = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
  'base64',
);

/** Marks the injected pixel so it can be found and removed again. */
const PIXEL_MARKER = 'data-soocify-pixel';

export interface RecordEmailInput {
  recipient: string;
  subject?: string;
  template?: string | null;
  category?: string;
  organizationId?: string | null;
  userId?: string | null;
  relatedType?: string | null;
  relatedId?: string | null;
  metadata?: Record<string, any>;
}

/**
 * The record of what this system emailed, and whether it was opened.
 *
 * Open tracking is a pixel, so it is evidence and not proof: a client that
 * blocks remote images reports nothing, and a proxy that prefetches images
 * reports an open nobody made. "Not opened" therefore means "no open recorded",
 * which is how the admin screen words it.
 */
@Injectable()
export class EmailLogService {
  private readonly logger = new Logger(EmailLogService.name);
  /** So the deployment warning below is logged once rather than per message. */
  private warnedAboutLocalPixel = false;

  constructor(
    @InjectRepository(EmailLog)
    private readonly repository: Repository<EmailLog>,
    private readonly config: ConfigService,
  ) {}

  /**
   * Open a row before the send is attempted, so a message that throws still
   * leaves a trace. Returns null if logging itself fails — mail must go out
   * whether or not we managed to write the row.
   */
  async open(input: RecordEmailInput): Promise<EmailLog | null> {
    try {
      return await this.repository.save(
        this.repository.create({
          recipient: input.recipient,
          subject: input.subject ?? null,
          template: input.template ?? null,
          category: input.category ?? 'transactional',
          organizationId: input.organizationId ?? null,
          userId: input.userId ?? null,
          relatedType: input.relatedType ?? null,
          relatedId: input.relatedId ?? null,
          metadata: input.metadata ?? {},
          status: 'sent',
        }),
      );
    } catch (err: any) {
      this.logger.error(`Could not open email log row: ${err.message}`);
      return null;
    }
  }

  async close(
    log: EmailLog | null,
    status: EmailLogStatus,
    extra: { bodyHtml?: string; error?: string } = {},
  ): Promise<void> {
    if (!log) return;
    try {
      await this.repository.update(
        { id: log.id },
        {
          status,
          sentAt: status === 'sent' ? new Date() : null,
          bodyHtml: extra.bodyHtml ?? null,
          errorMessage: extra.error ?? null,
        },
      );
    } catch (err: any) {
      this.logger.error(`Could not close email log row ${log.id}: ${err.message}`);
    }
  }

  /**
   * Append the tracking pixel just before </body>, or at the end for a fragment
   * that has no body tag.
   */
  injectPixel(html: string, logId: string): string {
    const base = (
      this.config.get<string>('PUBLIC_API_URL') ||
      this.config.get<string>('API_URL') ||
      'http://localhost:3001'
    ).replace(/\/+$/, '');

    // A pixel on a loopback address is fetched by nobody: the recipient's mail
    // client — or Gmail's image proxy — resolves it on its own machine and the
    // open is never recorded. Said once, because it is a deployment setting and
    // not a per-message problem.
    if (!this.warnedAboutLocalPixel && /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(base)) {
      this.warnedAboutLocalPixel = true;
      this.logger.warn(
        `Open tracking is pointed at ${base}, which no mail client can reach. ` +
          'Set PUBLIC_API_URL to the public address of this API for opens to be recorded.',
      );
    }

    const pixel =
      `<img ${PIXEL_MARKER}="1" src="${base}/email-events/open/${logId}.gif" ` +
      `width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0;" />`;

    return html.includes('</body>')
      ? html.replace('</body>', `${pixel}</body>`)
      : html + pixel;
  }

  /**
   * Remove the pixel from stored HTML.
   *
   * This is what keeps an administrator reading a message out of the open
   * figures: the preview never carries the beacon, so it cannot fire. Belt and
   * braces alongside the read-only endpoint — the image simply is not there.
   */
  stripPixel(html: string | null): string | null {
    if (!html) return html;
    return html.replace(new RegExp(`<img[^>]*${PIXEL_MARKER}[^>]*>`, 'gi'), '');
  }

  /**
   * Record an open. Idempotent in spirit rather than in fact: the first open is
   * kept as `openedAt` and never moves, later ones only bump the counter.
   */
  async recordOpen(id: string, userAgent?: string): Promise<void> {
    try {
      const log = await this.repository.findOne({ where: { id } });
      if (!log) return;

      const now = new Date();
      await this.repository.update(
        { id },
        {
          openedAt: log.openedAt ?? now,
          lastOpenedAt: now,
          openCount: (log.openCount ?? 0) + 1,
          openedUserAgent: userAgent?.slice(0, 500) ?? log.openedUserAgent,
        },
      );
    } catch (err: any) {
      this.logger.error(`Could not record open for ${id}: ${err.message}`);
    }
  }

  /**
   * Has this exact reminder already gone out for this thing?
   *
   * What makes the trial reminders safe to re-run: the cron can fire twice in a
   * day, or be replayed after a deploy, without mailing anybody twice.
   */
  async alreadySent(params: {
    template: string;
    relatedType: string;
    relatedId: string;
    since?: Date;
  }): Promise<boolean> {
    const where: any = {
      template: params.template,
      relatedType: params.relatedType,
      relatedId: params.relatedId,
      status: 'sent' as EmailLogStatus,
    };
    if (params.since) where.createdAt = Between(params.since, new Date());

    return (await this.repository.count({ where })) > 0;
  }

  /** Paged listing for the platform admin screen. Bodies are never included here. */
  async list(params: {
    page?: number;
    limit?: number;
    search?: string;
    template?: string;
    status?: string;
    category?: string;
    opened?: boolean;
    organizationId?: string;
  }) {
    const { page = 1, limit = 25 } = params;

    const query = this.repository
      .createQueryBuilder('log')
      .select([
        'log.id',
        'log.createdAt',
        'log.recipient',
        'log.subject',
        'log.template',
        'log.category',
        'log.status',
        'log.errorMessage',
        'log.sentAt',
        'log.openedAt',
        'log.lastOpenedAt',
        'log.openCount',
        'log.organizationId',
      ])
      .orderBy('log.createdAt', 'DESC');

    if (params.search) {
      query.andWhere('(log.recipient ILIKE :q OR log.subject ILIKE :q)', {
        q: `%${params.search}%`,
      });
    }
    if (params.template) query.andWhere('log.template = :template', { template: params.template });
    if (params.status) query.andWhere('log.status = :status', { status: params.status });
    if (params.category) query.andWhere('log.category = :category', { category: params.category });
    if (params.organizationId) {
      query.andWhere('log.organizationId = :organizationId', {
        organizationId: params.organizationId,
      });
    }
    if (params.opened !== undefined) {
      query.andWhere(params.opened ? 'log.openedAt IS NOT NULL' : 'log.openedAt IS NULL');
    }

    const [data, total] = await query
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    return { data, meta: { total, page, limit } };
  }

  /** One message, with the pixel taken out of the body. */
  async detail(id: string): Promise<EmailLog | null> {
    const log = await this.repository.findOne({ where: { id } });
    if (!log) return null;
    log.bodyHtml = this.stripPixel(log.bodyHtml);
    return log;
  }

  /** Headline counts for the admin screen. */
  async stats() {
    const rows = await this.repository
      .createQueryBuilder('log')
      .select('COUNT(*)', 'total')
      .addSelect("COUNT(*) FILTER (WHERE log.status = 'sent')", 'sent')
      .addSelect("COUNT(*) FILTER (WHERE log.status = 'failed')", 'failed')
      .addSelect('COUNT(*) FILTER (WHERE log.opened_at IS NOT NULL)', 'opened')
      .getRawOne();

    const sent = Number(rows.sent) || 0;
    const opened = Number(rows.opened) || 0;

    return {
      total: Number(rows.total) || 0,
      sent,
      failed: Number(rows.failed) || 0,
      opened,
      openRate: sent > 0 ? Math.round((opened / sent) * 100) : 0,
    };
  }

  /** The distinct templates actually in the log, for the filter dropdown. */
  async templates(): Promise<string[]> {
    const rows = await this.repository
      .createQueryBuilder('log')
      .select('DISTINCT log.template', 'template')
      .where('log.template IS NOT NULL')
      .orderBy('template', 'ASC')
      .getRawMany();
    return rows.map(row => row.template);
  }

  /** Drop stored bodies past their retention window, keeping the metadata. */
  async pruneBodies(olderThan: Date): Promise<number> {
    const result = await this.repository.update(
      { createdAt: LessThan(olderThan) },
      { bodyHtml: null },
    );
    return result.affected ?? 0;
  }
}
