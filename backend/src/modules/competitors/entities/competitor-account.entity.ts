import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { PlatformType } from '../../../common/enums';
import { Organization } from '../../organizations/entities/organization.entity';
import { Client } from '../../clients/entities/client.entity';

/**
 * A competitor's public account being tracked for benchmarking.
 *
 * Nothing is connected here — there is no OAuth and no token. Everything is read from
 * whatever the platform exposes publicly, which is why only some channels are supported
 * (see IPlatformAdapter.supportsPublicLookup).
 *
 * `clientId` is nullable on purpose. Competitor tracking is a company-account feature
 * today, where competitors belong to the organization itself. If it is later opened to
 * agencies, a competitor belongs to a specific client's brand rather than to the agency,
 * and that distinction cannot be reconstructed after the fact.
 */
@Entity('competitor_accounts')
@Index('idx_competitor_accounts_org', ['organizationId'])
@Index('idx_competitor_accounts_client', ['clientId'])
// Uniqueness is enforced by two partial indexes created in the migration (SQL treats
// every NULL as distinct, so a single index over the nullable clientId would not hold).
// Declared there rather than here so TypeORM does not try to recreate it differently.
export class CompetitorAccount extends BaseEntity {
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

  @Column({ type: 'varchar', length: 50 })
  platform: PlatformType;

  /** The public handle as the platform knows it — @name, channel id, or did. */
  @Column({ type: 'varchar', length: 255 })
  handle: string;

  /**
   * The platform's own identifier, resolved on first sync.
   *
   * Handles are renameable on most platforms; the id is what keeps history attached to
   * the same competitor after a rename.
   */
  @Column({ type: 'varchar', length: 255, nullable: true, name: 'platform_account_id' })
  platformAccountId: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true, name: 'display_name' })
  displayName: string | null;

  @Column({ type: 'text', nullable: true, name: 'profile_image_url' })
  profileImageUrl: string | null;

  @Column({ type: 'integer', nullable: true, name: 'follower_count' })
  followerCount: number | null;

  @Column({ type: 'boolean', default: true, name: 'is_active' })
  isActive: boolean;

  @Column({ type: 'timestamptz', nullable: true, name: 'last_synced_at' })
  lastSyncedAt: Date | null;

  /**
   * Why the most recent sync failed, or null when it succeeded.
   *
   * A competitor can become unreadable at any time — the account goes private, is
   * renamed, or is deleted — and that is normal rather than exceptional, so it is
   * recorded against the row instead of only being logged.
   */
  @Column({ type: 'text', nullable: true, name: 'last_sync_error' })
  lastSyncError: string | null;

  /**
   * Whether this competitor refreshes on its own.
   *
   * Off by default and opt-in per account, because a run spends credits — switching it
   * on for everything that already exists would bill people for a schedule they never
   * chose.
   */
  @Column({ type: 'boolean', default: false, name: 'auto_sync_enabled' })
  autoSyncEnabled: boolean;

  /** Local time of day as "HH:MM", read in the organization's timezone. */
  @Column({ type: 'varchar', length: 5, nullable: true, name: 'auto_sync_at' })
  autoSyncAt: string | null;

  /**
   * Days between automatic runs: 1 daily, 2 every other day, 7 weekly.
   *
   * Counted from the last run rather than from a fixed calendar anchor, so a weekly
   * schedule stays on the weekday it was set to and a missed run does not shift the
   * whole series forward.
   */
  @Column({ type: 'integer', default: 1, name: 'auto_sync_interval_days' })
  autoSyncIntervalDays: number;

  /** The window an automatic run asks for. Manual runs pass their own. */
  @Column({ type: 'integer', default: 30, name: 'auto_sync_days' })
  autoSyncDays: number;

  /**
   * The organization-local date this last ran automatically.
   *
   * The scheduler ticks more often than once a day, so without this a run would repeat
   * on every tick inside its window.
   */
  @Column({ type: 'date', nullable: true, name: 'last_auto_sync_on' })
  lastAutoSyncOn: string | null;

  @Column({ type: 'jsonb', nullable: true, default: {} })
  metadata: Record<string, any>;
}
