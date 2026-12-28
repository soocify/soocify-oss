import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** What was being synced when this row was written. */
export enum SyncOperation {
  /** Comments, direct messages and reviews into the shared inbox. */
  INBOX = 'inbox',
  /** Published posts pulled back from the platform. */
  POSTS = 'posts',
  ANALYTICS = 'analytics',
  FOLLOWERS = 'followers',
}

export enum SyncStatus {
  /** The call returned. `items` says how much came back, and zero is a real answer. */
  SUCCESS = 'success',
  FAILED = 'failed',
  /** Not attempted — the platform has no such channel, or the account is inactive. */
  SKIPPED = 'skipped',
}

export enum SyncTrigger {
  /** The scheduler. Nobody is watching, so a failure here goes unnoticed by default. */
  SYSTEM = 'system',
  /** Somebody pressed Sync now and is waiting for the answer. */
  USER = 'user',
}

/**
 * One sync attempt: which account, which channel, what came back, and why not.
 *
 * Written on success as well as failure, deliberately. "Nothing new" and "we were
 * refused" look identical from the outside, and the only way to tell them apart after
 * the fact is a row that says the call succeeded and returned nothing.
 *
 * Never updated — a log entry that changes is not a log entry — so this does not extend
 * BaseEntity and carries no `updated_at`.
 */
@Entity('channel_sync_logs')
@Index('idx_channel_sync_logs_org_time', ['organizationId', 'createdAt'])
@Index('idx_channel_sync_logs_account_time', ['socialAccountId', 'createdAt'])
export class ChannelSyncLog {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt: Date;

  @Column({ type: 'uuid', name: 'organization_id' })
  organizationId: string;

  /** Null once the account it describes has been disconnected. */
  @Column({ type: 'uuid', name: 'social_account_id', nullable: true })
  socialAccountId: string | null;

  @Column({ type: 'varchar', length: 40 })
  platform: string;

  @Column({ type: 'varchar', length: 24 })
  operation: SyncOperation;

  /** 'comment', 'dm', 'review' for inbox runs; null for everything else. */
  @Column({ type: 'varchar', length: 24, nullable: true })
  channel: string | null;

  @Column({ type: 'varchar', length: 16 })
  status: SyncStatus;

  /** Threads, messages or posts actually taken in. */
  @Column({ type: 'int', default: 0 })
  items: number;

  @Column({ type: 'text', name: 'error_message', nullable: true })
  errorMessage: string | null;

  /**
   * The provider's own codes, kept beside the message because the message is prose the
   * platform rewrites at will, while the codes are what its documentation is indexed by.
   */
  @Column({ type: 'varchar', length: 40, name: 'error_code', nullable: true })
  errorCode: string | null;

  @Column({ type: 'varchar', length: 40, name: 'error_subcode', nullable: true })
  errorSubcode: string | null;

  @Column({ type: 'varchar', length: 16, default: SyncTrigger.SYSTEM })
  trigger: SyncTrigger;

  @Column({ type: 'uuid', name: 'triggered_by_user_id', nullable: true })
  triggeredByUserId: string | null;

  @Column({ type: 'int', name: 'duration_ms', nullable: true })
  durationMs: number | null;
}
