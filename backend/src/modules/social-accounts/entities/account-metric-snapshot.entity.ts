import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { PlatformType } from '../../../common/enums';
import { SocialAccount } from './social-account.entity';

/**
 * A point-in-time capture of a connected account's audience metrics.
 *
 * Social platforms expose current totals but almost never history, so growth is
 * derived by differencing consecutive snapshots. One row per account per sync.
 */
@Entity('account_metric_snapshots')
@Index('idx_metric_snapshots_account_captured', ['socialAccountId', 'capturedAt'])
@Index('idx_metric_snapshots_org_captured', ['organizationId', 'capturedAt'])
export class AccountMetricSnapshot extends BaseEntity {
  @Column({ type: 'uuid', name: 'social_account_id' })
  socialAccountId: string;

  @ManyToOne(() => SocialAccount, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'social_account_id' })
  socialAccount: SocialAccount;

  @Column({ type: 'uuid', name: 'organization_id' })
  organizationId: string;

  @Column({ type: 'varchar', length: 50 })
  platform: PlatformType;

  @Column({ type: 'integer', nullable: true })
  followers: number | null;

  @Column({ type: 'integer', nullable: true })
  following: number | null;

  @Column({ type: 'integer', nullable: true, name: 'posts_count' })
  postsCount: number | null;

  @Column({ type: 'bigint', nullable: true })
  views: string | null;

  @Column({ type: 'bigint', nullable: true })
  likes: string | null;

  @Column({ type: 'timestamptz', name: 'captured_at' })
  capturedAt: Date;

  @Column({ type: 'jsonb', nullable: true, default: {} })
  raw: Record<string, any>;
}
