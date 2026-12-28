import { Entity, Column, ManyToOne, JoinColumn, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { User } from '../../users/entities/user.entity';

export enum DevicePlatform {
  IOS = 'ios',
  ANDROID = 'android',
  WEB = 'web',
}

/**
 * One installation of the app that can be sent a push notification.
 *
 * Per device, not per user: somebody with a phone and a tablet gets the alert on
 * both, and signing out of one must not silence the other.
 *
 * The token is the address FCM delivers to, and it is not stable — the platform
 * rotates it, and a reinstall produces a new one. Two consequences shape this
 * table: the token is unique so re-registering updates rather than duplicates,
 * and `lastSeenAt` exists so tokens nothing has used for months can be pruned
 * instead of accumulating as permanent failed deliveries.
 */
@Entity('device_tokens')
@Index('idx_device_tokens_user', ['userId'])
@Index('idx_device_tokens_token', ['token'], { unique: true })
export class DeviceToken extends BaseEntity {
  @Column({ type: 'uuid', name: 'user_id' })
  userId: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user: User;

  /** The workspace this device was last registered under, for org-wide sends. */
  @Column({ type: 'uuid', nullable: true, name: 'organization_id' })
  organizationId: string | null;

  @Column({ type: 'text' })
  token: string;

  @Column({ type: 'enum', enum: DevicePlatform })
  platform: DevicePlatform;

  /** Which build, so a payload can avoid a field an older app cannot read. */
  @Column({ type: 'varchar', length: 32, nullable: true, name: 'app_version' })
  appVersion: string | null;

  /** The device's own name, so a person can recognise it in a session list. */
  @Column({ type: 'varchar', length: 120, nullable: true, name: 'device_name' })
  deviceName: string | null;

  /**
   * How many consecutive sends have failed.
   *
   * A token FCM rejects as unregistered is deleted outright. This counts the
   * softer failures, so a device that has stopped accepting delivery without
   * ever saying so is eventually dropped rather than retried forever.
   */
  @Column({ type: 'integer', default: 0, name: 'failure_count' })
  failureCount: number;

  @Column({ type: 'timestamptz', nullable: true, name: 'last_seen_at' })
  lastSeenAt: Date | null;
}
