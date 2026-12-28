import { Entity, Column, ManyToOne, JoinColumn, Index, OneToMany } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Organization } from '../../organizations/entities/organization.entity';
import { Client } from '../../clients/entities/client.entity';
import { CategoryTimeSlot } from './category-time-slot.entity';
import { HashtagCollection } from '../../content-sources/entities/hashtag-collection.entity';

/**
 * A bucket of posts that share a purpose — "Blog posts", "Testimonials",
 * "Promotions" — and the times of week they go out.
 *
 * This is the piece that turns a calendar into a queue: instead of picking a
 * moment for every post, you tell the category when it publishes and drop posts
 * into it. The queue keeps the slots filled.
 *
 * `recycle` is what makes a category evergreen: a published post goes back to the
 * end of the queue instead of being finished with, until its own expiry date
 * passes.
 */
@Entity('content_categories')
@Index('idx_content_categories_organization', ['organizationId'])
export class ContentCategory extends BaseEntity {
  @Column({ type: 'uuid', name: 'organization_id' })
  organizationId: string;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization: Organization;

  /** Agencies keep a separate set of categories per client. */
  @Column({ type: 'uuid', nullable: true, name: 'client_id' })
  clientId: string | null;

  @ManyToOne(() => Client, { onDelete: 'CASCADE', nullable: true })
  @JoinColumn({ name: 'client_id' })
  client: Client | null;

  @Column({ type: 'varchar', length: 120 })
  name: string;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  /** Shown on the calendar so a week's mix is readable at a glance. */
  @Column({ type: 'varchar', length: 20, default: '#1976d2' })
  color: string;

  /** Evergreen: published posts return to the queue rather than being spent. */
  @Column({ type: 'boolean', default: false })
  recycle: boolean;

  @Column({ type: 'boolean', default: true, name: 'is_active' })
  isActive: boolean;

  @Column({ type: 'int', default: 0, name: 'sort_order' })
  sortOrder: number;

  /**
   * Hashtags applied to posts in this category by default.
   *
   * A category already means "this kind of post", so its tags belong to it rather than
   * to whatever created the post — which is what lets an imported item and one written
   * by hand come out tagged the same way.
   */
  @Column({ type: 'uuid', nullable: true, name: 'hashtag_collection_id' })
  hashtagCollectionId: string | null;

  @ManyToOne(() => HashtagCollection, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'hashtag_collection_id' })
  hashtagCollection: HashtagCollection | null;

  @OneToMany(() => CategoryTimeSlot, (slot) => slot.category)
  slots: CategoryTimeSlot[];
}
