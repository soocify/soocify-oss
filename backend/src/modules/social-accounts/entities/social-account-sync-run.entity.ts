import { Entity, Column, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

/**
 * One record per refresh of a channel, however it was started.
 *
 * A plan's sync allowance is shared between the schedule and the button — a
 * customer given one sync a day has had it whether the automatic run used it or
 * they pressed Sync themselves. That is only answerable with a record of runs;
 * a flag on the account would say "something synced today" but not how many
 * times or on whose behalf.
 *
 * `localDate` is the organization's own date, stored rather than derived. The
 * allowance resets at the customer's midnight, not UTC's, and recomputing that
 * at query time would mean converting every row before it could be counted.
 */
@Entity('social_account_sync_runs')
@Index('idx_social_sync_runs_org_day', ['organizationId', 'localDate'])
export class SocialAccountSyncRun extends BaseEntity {
  @Column({ type: 'uuid', name: 'organization_id' })
  organizationId: string;

  /** Null for a run that covered the whole organization rather than one channel. */
  @Column({ type: 'uuid', nullable: true, name: 'social_account_id' })
  socialAccountId: string | null;

  /** Who pressed it. Null when the scheduler started it. */
  @Column({ type: 'uuid', nullable: true, name: 'user_id' })
  userId: string | null;

  /** manual | automatic — both spend the same allowance. */
  @Column({ type: 'varchar', length: 16 })
  trigger: string;

  /** account | organization — what the run covered. */
  @Column({ type: 'varchar', length: 16 })
  scope: string;

  /** posts | profile | snapshot — which kind of refresh ran. */
  @Column({ type: 'varchar', length: 16 })
  kind: string;

  @Column({ type: 'varchar', length: 16, default: 'succeeded' })
  status: string;

  @Column({ type: 'int', default: 0, name: 'accounts_synced' })
  accountsSynced: number;

  @Column({ type: 'int', default: 0, name: 'posts_imported' })
  postsImported: number;

  @Column({ type: 'text', nullable: true })
  error: string | null;

  /** The organization-local date this run counts against, as YYYY-MM-DD. */
  @Column({ type: 'date', name: 'local_date' })
  localDate: string;
}
