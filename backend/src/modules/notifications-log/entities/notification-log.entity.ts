import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

export enum NotificationStatus {
  SENT = 'sent',
  FAILED = 'failed',
}

/** The notifications this system sends. One value per template, not per template file. */
export enum NotificationType {
  CONTENT_PLAN_DAY_BEFORE = 'content_plan_day_before',
  CONTENT_PLAN_TWO_HOUR = 'content_plan_two_hour',
}

/**
 * One attempt to send one notification.
 *
 * Written for failures as well as successes: a rejected address and a reminder that was
 * never due look identical without a row, and a retry needs something to retry from.
 */
@Entity('notification_logs')
@Index('idx_notification_logs_org_time', ['organizationId', 'createdAt'])
export class NotificationLog {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt: Date;

  @Column({ type: 'uuid', name: 'organization_id', nullable: true })
  organizationId: string | null;

  @Column({ type: 'uuid', name: 'user_id', nullable: true })
  userId: string | null;

  @Column({ type: 'varchar', length: 320 })
  recipient: string;

  @Column({ type: 'varchar', length: 64 })
  type: NotificationType | string;

  @Column({ type: 'varchar', length: 500, nullable: true })
  subject: string | null;

  @Column({ type: 'varchar', length: 40, name: 'related_type', nullable: true })
  relatedType: string | null;

  @Column({ type: 'uuid', name: 'related_id', nullable: true })
  relatedId: string | null;

  /**
   * Which occurrence of a repeating thing this was for.
   *
   * A weekly plan is one row in content_plans and a different reminder every week;
   * without this, last week's send makes this week's look already done.
   */
  @Column({ type: 'timestamptz', name: 'occurrence_at', nullable: true })
  occurrenceAt: Date | null;

  @Column({ type: 'varchar', length: 16 })
  status: NotificationStatus;

  @Column({ type: 'int', default: 1 })
  attempts: number;

  @Column({ type: 'text', name: 'error_message', nullable: true })
  errorMessage: string | null;

  @Column({ type: 'timestamptz', name: 'sent_at', nullable: true })
  sentAt: Date | null;
}
