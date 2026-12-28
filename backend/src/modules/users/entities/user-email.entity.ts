import { Entity, Column, ManyToOne, JoinColumn, Index } from 'typeorm';
import { Exclude } from 'class-transformer';
import { BaseEntity } from '../../../common/entities/base.entity';
import { User } from './user.entity';

/**
 * One address belonging to a user account.
 *
 * The primary row mirrors `users.email`, which remains the sign-in address — the
 * two are written together so authentication keeps reading a single column. Any
 * other row is a verified contact address: it receives notifications and can be
 * promoted to primary, but it cannot be used to sign in or reset a password.
 */
@Entity('user_emails')
@Index('idx_user_emails_user', ['userId'])
@Index('idx_user_emails_token', ['verificationToken'])
export class UserEmail extends BaseEntity {
  @Column({ type: 'uuid', name: 'user_id' })
  userId: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user: User;

  @Column({ type: 'varchar', length: 255 })
  email: string;

  @Column({ type: 'boolean', default: false, name: 'is_primary' })
  isPrimary: boolean;

  @Column({ type: 'boolean', default: false, name: 'is_verified' })
  isVerified: boolean;

  // Hashed, never the token itself: a leaked database row should not be a working
  // link to take over an address.
  @Column({ type: 'varchar', length: 255, nullable: true, name: 'verification_token' })
  @Exclude()
  verificationToken: string | null;

  @Column({ type: 'timestamptz', nullable: true, name: 'verification_expires_at' })
  verificationExpiresAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true, name: 'verification_sent_at' })
  verificationSentAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true, name: 'verified_at' })
  verifiedAt: Date | null;

  /** Optional note from the user — "work", "billing". */
  @Column({ type: 'varchar', length: 50, nullable: true })
  label: string | null;
}
