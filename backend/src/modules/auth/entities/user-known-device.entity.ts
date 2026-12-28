import { Entity, Column, Index, Unique } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

/**
 * A device this account has signed in from before.
 *
 * Kept apart from `user_sessions` on purpose. A session is deleted when it
 * expires and the nightly prune sweeps it away, so asking "have we seen this
 * device?" of the sessions table would call somebody's own laptop new again
 * after a week away — and an alert that cries wolf is one people learn to
 * ignore. This table only ever grows a row per real device.
 *
 * `signature` deliberately holds no version numbers: Chrome updates itself
 * every few weeks, and treating 140 and 141 as different machines would alert
 * on the browser updating rather than on anything a person did.
 */
@Entity('user_known_devices')
@Unique('uq_user_known_devices_user_signature', ['userId', 'signature'])
@Index('idx_user_known_devices_user', ['userId'])
export class UserKnownDevice extends BaseEntity {
  @Column({ type: 'uuid', name: 'user_id' })
  userId: string;

  /** Stable hash of browser family + OS + device type. */
  @Column({ type: 'varchar', length: 64 })
  signature: string;

  @Column({ type: 'varchar', length: 100, nullable: true })
  browser: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  os: string | null;

  @Column({ type: 'varchar', length: 40, nullable: true, name: 'device_type' })
  deviceType: string | null;

  @Column({ type: 'inet', nullable: true, name: 'last_ip_address' })
  lastIpAddress: string | null;

  @Column({ type: 'varchar', length: 200, nullable: true, name: 'last_location' })
  lastLocation: string | null;

  @Column({ type: 'timestamptz', name: 'first_seen_at' })
  firstSeenAt: Date;

  @Column({ type: 'timestamptz', name: 'last_seen_at' })
  lastSeenAt: Date;

  /** Whether the "new device" email actually went out for this row. */
  @Column({ type: 'boolean', default: false, name: 'alert_sent' })
  alertSent: boolean;
}
