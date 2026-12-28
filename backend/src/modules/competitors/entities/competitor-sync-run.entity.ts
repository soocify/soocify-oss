import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Organization } from '../../organizations/entities/organization.entity';
import { CompetitorAccount } from './competitor-account.entity';

export enum SyncTrigger {
  MANUAL = 'manual',
  SCHEDULED = 'scheduled',
}

export enum SyncRunStatus {
  SUCCESS = 'success',
  FAILED = 'failed',
  /** Refused before any scraping happened, because the balance would not cover it. */
  SKIPPED_NO_CREDITS = 'skipped_no_credits',
  /**
   * The fetch broke partway — a timeout, a block, a rename — but posts had
   * already come back. Those are kept and charged for; the bandwidth was spent.
   */
  PARTIAL = 'partial',
}

/**
 * One attempt to refresh one competitor.
 *
 * Written for every attempt including the failures and the refusals, because the useful
 * questions are about the ones that did not work: whether a competitor has quietly
 * stopped being readable, and why a balance moved. A row that only recorded successes
 * would answer neither.
 */
@Entity('competitor_sync_runs')
@Index('idx_competitor_sync_runs_account', ['competitorAccountId', 'createdAt'])
@Index('idx_competitor_sync_runs_org', ['organizationId', 'createdAt'])
export class CompetitorSyncRun extends BaseEntity {
  @Column({ type: 'uuid', name: 'competitor_account_id' })
  competitorAccountId: string;

  @ManyToOne(() => CompetitorAccount, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'competitor_account_id' })
  competitorAccount: CompetitorAccount;

  @Column({ type: 'uuid', name: 'organization_id' })
  organizationId: string;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization: Organization;

  /** Who triggered it, or null for a scheduled run. */
  @Column({ type: 'uuid', nullable: true, name: 'user_id' })
  userId: string | null;

  @Column({ type: 'varchar', length: 20 })
  trigger: SyncTrigger;

  @Column({ type: 'varchar', length: 20 })
  status: SyncRunStatus;

  /** The window requested, since it drives how much work the run does. */
  @Column({ type: 'integer' })
  days: number;

  @Column({ type: 'integer', default: 0, name: 'posts_found' })
  postsFound: number;

  /**
   * How many of those were new or changed.
   *
   * Differs from postsFound on every run after the first: a competitor's timeline is
   * re-read in full, but most of it is already stored.
   */
  @Column({ type: 'integer', default: 0, name: 'posts_stored' })
  postsStored: number;

  /** Numeric rather than float — this is money, and it is summed for billing. */
  @Column({ type: 'numeric', precision: 10, scale: 4, default: 0, name: 'credits_charged' })
  creditsCharged: string;

  @Column({ type: 'integer', nullable: true, name: 'duration_ms' })
  durationMs: number | null;

  /** Which proxy exit served it, for correlating failures with a bad exit. */
  @Column({ type: 'varchar', length: 120, nullable: true })
  via: string | null;

  @Column({ type: 'text', nullable: true })
  error: string | null;
}
