import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { CompetitorAccount } from './competitor-account.entity';

/**
 * A public post by a tracked competitor.
 *
 * Only public engagement is stored — likes, comments, shares, and views where the
 * platform publishes them. Impressions, reach, saves and clicks are deliberately absent:
 * they come from insights endpoints that require the account owner's own token, so they
 * are unobtainable for any account you do not own, on every platform.
 */
@Entity('competitor_posts')
@Index('idx_competitor_posts_account_published', ['competitorAccountId', 'publishedAt'])
@Index('idx_competitor_posts_unique', ['competitorAccountId', 'platformPostId'], { unique: true })
export class CompetitorPost extends BaseEntity {
  @Column({ type: 'uuid', name: 'competitor_account_id' })
  competitorAccountId: string;

  @ManyToOne(() => CompetitorAccount, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'competitor_account_id' })
  competitorAccount: CompetitorAccount;

  @Column({ type: 'uuid', name: 'organization_id' })
  organizationId: string;

  @Column({ type: 'varchar', length: 255, name: 'platform_post_id' })
  platformPostId: string;

  @Column({ type: 'text', nullable: true })
  content: string | null;

  @Column({ type: 'text', nullable: true })
  url: string | null;

  @Column({ type: 'jsonb', nullable: true, default: [], name: 'media_urls' })
  mediaUrls: string[];

  /** text | image | video | carousel, inferred from the media the platform reports. */
  @Column({ type: 'varchar', length: 20, nullable: true, name: 'content_type' })
  contentType: string | null;

  @Column({ type: 'integer', default: 0 })
  likes: number;

  @Column({ type: 'integer', default: 0 })
  comments: number;

  @Column({ type: 'integer', default: 0 })
  shares: number;

  @Column({ type: 'bigint', nullable: true })
  views: string | null;

  /**
   * Followers at the time the post was captured.
   *
   * Engagement rate is only meaningful against the audience size of the moment, and the
   * competitor's follower count moves. Storing it with the post keeps historic rates
   * stable instead of drifting as they gain followers.
   */
  @Column({ type: 'integer', nullable: true, name: 'follower_count_at_capture' })
  followerCountAtCapture: number | null;

  @Column({ type: 'timestamptz', name: 'published_at' })
  publishedAt: Date;

  @Column({ type: 'jsonb', nullable: true, default: {} })
  raw: Record<string, any>;
}
