import { Entity, Column, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

/**
 * A registration held in escrow until its email is verified.
 *
 * The organization and user rows are only created once the code is confirmed,
 * so an unverified signup leaves nothing behind — no half-real tenant, and no
 * slug or email squatted on by someone who cannot receive mail at it.
 */
@Entity('pending_registrations')
@Index('idx_pending_registrations_email', ['email'])
export class PendingRegistration extends BaseEntity {
  @Column({ type: 'varchar', length: 255 })
  email: string;

  /** The whole RegisterDto, with the password already hashed. */
  @Column({ type: 'jsonb', name: 'payload' })
  payload: Record<string, any>;

  /** bcrypt hash of the code — never the code itself. */
  @Column({ type: 'varchar', length: 255, name: 'code_hash' })
  codeHash: string;

  @Column({ type: 'timestamp with time zone', name: 'expires_at' })
  expiresAt: Date;

  @Column({ type: 'integer', default: 0 })
  attempts: number;

  /** Rate-limits resends so the endpoint cannot be used to spam an address. */
  @Column({ type: 'timestamp with time zone', name: 'last_sent_at' })
  lastSentAt: Date;
}
