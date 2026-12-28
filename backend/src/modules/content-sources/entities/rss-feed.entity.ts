import { Entity, Column, ManyToOne, JoinColumn, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Organization } from '../../organizations/entities/organization.entity';
import { Client } from '../../clients/entities/client.entity';
import { ContentCategory } from '../../content-categories/entities/content-category.entity';

/**
 * A feed that turns into posts.
 *
 * A blog, a podcast, a YouTube channel: anything with an RSS or Atom feed becomes
 * a stream of drafts, or goes straight into a category queue and publishes on that
 * category's schedule.
 */
@Entity('rss_feeds')
@Index('idx_rss_feeds_organization', ['organizationId'])
export class RssFeed extends BaseEntity {
  @Column({ type: 'uuid', name: 'organization_id' })
  organizationId: string;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization: Organization;

  @Column({ type: 'uuid', nullable: true, name: 'client_id' })
  clientId: string | null;

  @ManyToOne(() => Client, { onDelete: 'CASCADE', nullable: true })
  @JoinColumn({ name: 'client_id' })
  client: Client | null;

  @Column({ type: 'varchar', length: 200 })
  name: string;

  @Column({ type: 'text' })
  url: string;

  /**
   * How each item becomes a post. Takes `{title}`, `{link}`, `{description}` and
   * `{author}`; anything else in the template is kept as written.
   */
  @Column({ type: 'text', default: '{title} {link}' })
  template: string;

  /** Queue new items here. Without a category they are saved as drafts. */
  @Column({ type: 'uuid', nullable: true, name: 'category_id' })
  categoryId: string | null;

  @ManyToOne(() => ContentCategory, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'category_id' })
  category: ContentCategory | null;

  /** The accounts an imported post is aimed at. */
  @Column({ type: 'jsonb', default: () => "'[]'", name: 'social_account_ids' })
  socialAccountIds: string[];

  /** Items older than this at import time are ignored, so a new feed does not flood. */
  @Column({ type: 'int', default: 7, name: 'max_age_days' })
  maxAgeDays: number;

  @Column({ type: 'boolean', default: true, name: 'is_active' })
  isActive: boolean;

  @Column({ type: 'timestamptz', nullable: true, name: 'last_fetched_at' })
  lastFetchedAt: Date | null;

  @Column({ type: 'text', nullable: true, name: 'last_error' })
  lastError: string | null;

  @Column({ type: 'int', default: 0, name: 'imported_count' })
  importedCount: number;
}
