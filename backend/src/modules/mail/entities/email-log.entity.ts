import { Entity, Column, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

export type EmailLogStatus = 'sent' | 'failed' | 'skipped';

/**
 * One email this system sent, or tried to.
 *
 * Written by MailService itself rather than by each caller, so nothing can send
 * mail without leaving a row. `bodyHtml` is the rendered message exactly as the
 * recipient received it — including the tracking pixel, which is stripped again
 * whenever an administrator reads it back.
 */
@Entity('email_logs')
@Index('idx_email_logs_organization', ['organizationId'])
@Index('idx_email_logs_template', ['template'])
@Index('idx_email_logs_status', ['status'])
@Index('idx_email_logs_related', ['relatedType', 'relatedId'])
export class EmailLog extends BaseEntity {
  @Column({ type: 'uuid', name: 'organization_id', nullable: true })
  organizationId: string | null;

  @Column({ type: 'uuid', name: 'user_id', nullable: true })
  userId: string | null;

  @Column({ type: 'varchar', length: 320 })
  recipient: string;

  @Column({ type: 'varchar', length: 500, nullable: true })
  subject: string | null;

  /** Pug template name, or null for a message built without one. */
  @Column({ type: 'varchar', length: 100, nullable: true })
  template: string | null;

  /** Coarse grouping for the admin filter: transactional, marketing, system. */
  @Column({ type: 'varchar', length: 40, default: 'transactional' })
  category: string;

  @Column({ type: 'varchar', length: 16, default: 'sent' })
  status: EmailLogStatus;

  @Column({ type: 'text', name: 'error_message', nullable: true })
  errorMessage: string | null;

  @Column({ type: 'timestamptz', name: 'sent_at', nullable: true })
  sentAt: Date | null;

  @Column({ type: 'text', name: 'body_html', nullable: true })
  bodyHtml: string | null;

  /** First open. Kept separate from the last so "opened once" stays visible. */
  @Column({ type: 'timestamptz', name: 'opened_at', nullable: true })
  openedAt: Date | null;

  @Column({ type: 'timestamptz', name: 'last_opened_at', nullable: true })
  lastOpenedAt: Date | null;

  @Column({ type: 'int', name: 'open_count', default: 0 })
  openCount: number;

  @Column({ type: 'varchar', length: 500, name: 'opened_user_agent', nullable: true })
  openedUserAgent: string | null;

  @Column({ type: 'varchar', length: 40, name: 'related_type', nullable: true })
  relatedType: string | null;

  @Column({ type: 'uuid', name: 'related_id', nullable: true })
  relatedId: string | null;

  @Column({ type: 'jsonb', nullable: true, default: {} })
  metadata: Record<string, any> | null;
}
