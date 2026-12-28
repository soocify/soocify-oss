import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { CompetitorAccount } from './competitor-account.entity';

/**
 * A point-in-time capture of a competitor's public audience numbers.
 *
 * Same reasoning as AccountMetricSnapshot: platforms report current totals, never
 * history, so growth is the difference between consecutive rows.
 */
@Entity('competitor_snapshots')
@Index('idx_competitor_snapshots_captured', ['competitorAccountId', 'capturedAt'])
export class CompetitorSnapshot extends BaseEntity {
  @Column({ type: 'uuid', name: 'competitor_account_id' })
  competitorAccountId: string;

  @ManyToOne(() => CompetitorAccount, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'competitor_account_id' })
  competitorAccount: CompetitorAccount;

  @Column({ type: 'uuid', name: 'organization_id' })
  organizationId: string;

  @Column({ type: 'integer', nullable: true, name: 'follower_count' })
  followerCount: number | null;

  @Column({ type: 'integer', nullable: true, name: 'following_count' })
  followingCount: number | null;

  @Column({ type: 'integer', nullable: true, name: 'posts_count' })
  postsCount: number | null;

  /** Lifetime views where the platform reports them, as a string — YouTube exceeds int4. */
  @Column({ type: 'bigint', nullable: true, name: 'total_views' })
  totalViews: string | null;

  @Column({ type: 'timestamptz', name: 'captured_at' })
  capturedAt: Date;

  @Column({ type: 'jsonb', nullable: true, default: {} })
  raw: Record<string, any>;
}
