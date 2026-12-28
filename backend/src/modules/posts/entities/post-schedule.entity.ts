import { Entity, Column, ManyToOne, JoinColumn, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { ScheduleFrequency } from '../../../common/enums';
import { Post } from './post.entity';

// Database column names (snake_case)
type PostScheduleColumns = {
  readonly POST_ID: 'post_id';
  readonly SCHEDULED_FOR: 'scheduled_for';
  readonly FREQUENCY_DETAILS: 'frequency_details';
  readonly END_DATE: 'end_date';
  readonly IS_ACTIVE: 'is_active';
  readonly LAST_RUN_AT: 'last_run_at';
  readonly NEXT_RUN_AT: 'next_run_at';
};

const COLUMNS: PostScheduleColumns = {
  POST_ID: 'post_id',
  SCHEDULED_FOR: 'scheduled_for',
  FREQUENCY_DETAILS: 'frequency_details',
  END_DATE: 'end_date',
  IS_ACTIVE: 'is_active',
  LAST_RUN_AT: 'last_run_at',
  NEXT_RUN_AT: 'next_run_at',
};

@Entity('post_schedules')
@Index('idx_post_schedules_post', ['postId'])
@Index('idx_post_schedules_scheduled', ['scheduledFor'])
@Index('idx_post_schedules_next_run', ['nextRunAt'])
export class PostSchedule extends BaseEntity {
  @Column({ type: 'uuid', name: COLUMNS.POST_ID })
  postId: string;

  @ManyToOne(() => Post, (post) => post.schedules, { onDelete: 'CASCADE' })
  @JoinColumn({ name: COLUMNS.POST_ID })
  post: Post;

  @Column({ type: 'timestamptz', name: COLUMNS.SCHEDULED_FOR })
  scheduledFor: Date;

  @Column({ type: 'varchar', length: 50, default: 'UTC' })
  timezone: string;

  @Column({
    type: 'enum',
    enum: ScheduleFrequency,
    default: ScheduleFrequency.ONCE,
  })
  frequency: ScheduleFrequency;

  @Column({ type: 'jsonb', default: {}, name: COLUMNS.FREQUENCY_DETAILS })
  frequencyDetails: Record<string, any>;

  @Column({ type: 'date', nullable: true, name: COLUMNS.END_DATE })
  endDate: Date;

  @Column({ type: 'boolean', default: true, name: COLUMNS.IS_ACTIVE })
  isActive: boolean;

  @Column({ type: 'timestamptz', nullable: true, name: COLUMNS.LAST_RUN_AT })
  lastRunAt: Date;

  @Column({ type: 'timestamptz', nullable: true, name: COLUMNS.NEXT_RUN_AT })
  nextRunAt: Date;
}