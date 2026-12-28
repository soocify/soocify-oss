import { Entity, Column, ManyToOne, JoinColumn, Index, Unique } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { ContentCategory } from './content-category.entity';

/**
 * "This category publishes on Tuesdays at 09:30."
 *
 * A slot is a standing appointment, not a post: when it comes round, the queue
 * takes whatever is next in the category and publishes that. Day 0 is Sunday, to
 * match `Date.getDay()`.
 */
@Entity('category_time_slots')
@Unique('uq_category_time_slots_slot', ['categoryId', 'dayOfWeek', 'timeOfDay'])
@Index('idx_category_time_slots_category', ['categoryId'])
export class CategoryTimeSlot extends BaseEntity {
  @Column({ type: 'uuid', name: 'category_id' })
  categoryId: string;

  @ManyToOne(() => ContentCategory, (category) => category.slots, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'category_id' })
  category: ContentCategory;

  /** 0 = Sunday … 6 = Saturday. */
  @Column({ type: 'int', name: 'day_of_week' })
  dayOfWeek: number;

  /** Local time of day, "HH:MM", read in the organization's timezone. */
  @Column({ type: 'varchar', length: 5, name: 'time_of_day' })
  timeOfDay: string;

  @Column({ type: 'boolean', default: true, name: 'is_active' })
  isActive: boolean;

  /** The last slot occurrence already filled, so a run never fills it twice. */
  @Column({ type: 'timestamptz', nullable: true, name: 'last_filled_for' })
  lastFilledFor: Date | null;
}
