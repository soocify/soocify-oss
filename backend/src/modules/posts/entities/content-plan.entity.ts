import { Entity, Column, ManyToOne, JoinColumn, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Organization } from '../../organizations/entities/organization.entity';
import { Client } from '../../clients/entities/client.entity';
import { User } from '../../users/entities/user.entity';
import { Post } from './post.entity';
import { ScheduleFrequency } from '../../../common/enums';

// Database column names (snake_case)
type ContentPlanColumns = {
  readonly ORGANIZATION_ID: 'organization_id';
  readonly CLIENT_ID: 'client_id';
  readonly CREATED_BY_ID: 'created_by_id';
  readonly PLANNED_DATE: 'planned_date';
  readonly IS_FULFILLED: 'is_fulfilled';
  readonly FULFILLED_BY_POST_ID: 'fulfilled_by_post_id';
  readonly FULFILLED_AT: 'fulfilled_at';
  readonly FREQUENCY_DETAILS: 'frequency_details';
  readonly END_DATE: 'end_date';
  readonly IS_ACTIVE: 'is_active';
  readonly DAY_BEFORE_REMINDER_SENT: 'day_before_reminder_sent';
  readonly DAY_BEFORE_REMINDER_SENT_AT: 'day_before_reminder_sent_at';
  readonly TWO_HOUR_REMINDERS_SENT: 'two_hour_reminders_sent';
  readonly LAST_REMINDER_SENT_AT: 'last_reminder_sent_at';
};

const COLUMNS: ContentPlanColumns = {
  ORGANIZATION_ID: 'organization_id',
  CLIENT_ID: 'client_id',
  CREATED_BY_ID: 'created_by_id',
  PLANNED_DATE: 'planned_date',
  IS_FULFILLED: 'is_fulfilled',
  FULFILLED_BY_POST_ID: 'fulfilled_by_post_id',
  FULFILLED_AT: 'fulfilled_at',
  FREQUENCY_DETAILS: 'frequency_details',
  END_DATE: 'end_date',
  IS_ACTIVE: 'is_active',
  DAY_BEFORE_REMINDER_SENT: 'day_before_reminder_sent',
  DAY_BEFORE_REMINDER_SENT_AT: 'day_before_reminder_sent_at',
  TWO_HOUR_REMINDERS_SENT: 'two_hour_reminders_sent',
  LAST_REMINDER_SENT_AT: 'last_reminder_sent_at',
};

@Entity('content_plans')
@Index('idx_content_plans_organization', ['organizationId'])
@Index('idx_content_plans_client', ['clientId'])
@Index('idx_content_plans_planned_date', ['plannedDate'])
@Index('idx_content_plans_fulfilled', ['isFulfilled'])
export class ContentPlan extends BaseEntity {
  @Column({ type: 'uuid', name: COLUMNS.ORGANIZATION_ID })
  organizationId: string;

  @ManyToOne(() => Organization)
  @JoinColumn({ name: COLUMNS.ORGANIZATION_ID })
  organization: Organization;

  @Column({ type: 'uuid', nullable: true, name: COLUMNS.CLIENT_ID })
  clientId: string;

  @ManyToOne(() => Client, { nullable: true })
  @JoinColumn({ name: COLUMNS.CLIENT_ID })
  client: Client;

  @Column({ type: 'uuid', name: COLUMNS.CREATED_BY_ID })
  createdById: string;

  @ManyToOne(() => User)
  @JoinColumn({ name: COLUMNS.CREATED_BY_ID })
  createdBy: User;

  // Timestamp rather than a date: recurring plans take their time of day from this
  // value, and the two-hour reminder measures against it.
  @Column({ type: 'timestamptz', name: COLUMNS.PLANNED_DATE })
  plannedDate: Date;

  @Column({ type: 'varchar', length: 255, nullable: true })
  title: string;

  @Column({ type: 'text', nullable: true })
  description: string;

  @Column({ type: 'jsonb', default: [] })
  platforms: string[]; // Array of platform names or social account IDs

  @Column({ type: 'boolean', default: false, name: COLUMNS.IS_FULFILLED })
  isFulfilled: boolean;

  @Column({ type: 'uuid', nullable: true, name: COLUMNS.FULFILLED_BY_POST_ID })
  fulfilledByPostId: string;

  @ManyToOne(() => Post, { nullable: true })
  @JoinColumn({ name: COLUMNS.FULFILLED_BY_POST_ID })
  fulfilledByPost: Post;

  @Column({ type: 'timestamptz', nullable: true, name: COLUMNS.FULFILLED_AT })
  fulfilledAt: Date;

  @Column({ type: 'varchar', length: 50, default: 'UTC' })
  timezone: string;

  // Recurring plan settings
  @Column({
    type: 'enum',
    enum: ScheduleFrequency,
    default: ScheduleFrequency.ONCE,
  })
  frequency: ScheduleFrequency;

  @Column({ type: 'jsonb', default: {}, name: COLUMNS.FREQUENCY_DETAILS })
  frequencyDetails: Record<string, any>; // e.g., { dayOfWeek: 'Monday', dayOfMonth: 15 }

  @Column({ type: 'date', nullable: true, name: COLUMNS.END_DATE })
  endDate: Date | null; // When to stop creating recurring plans

  @Column({ type: 'boolean', default: true, name: COLUMNS.IS_ACTIVE })
  isActive: boolean; // Can be used to pause a recurring plan

  // Reminder tracking
  @Column({ type: 'boolean', default: false, name: COLUMNS.DAY_BEFORE_REMINDER_SENT })
  dayBeforeReminderSent: boolean;

  @Column({ type: 'timestamptz', nullable: true, name: COLUMNS.DAY_BEFORE_REMINDER_SENT_AT })
  dayBeforeReminderSentAt: Date;

  @Column({ type: 'jsonb', default: [], name: COLUMNS.TWO_HOUR_REMINDERS_SENT })
  twoHourRemindersSent: Date[]; // Array of timestamps when 2-hour reminders were sent

  @Column({ type: 'timestamptz', nullable: true, name: COLUMNS.LAST_REMINDER_SENT_AT })
  lastReminderSentAt: Date;

  @Column({ type: 'jsonb', default: {} })
  metadata: Record<string, any>;
}
