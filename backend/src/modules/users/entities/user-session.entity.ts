import { Entity, Column, ManyToOne, JoinColumn, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { User } from './user.entity';

// Database column names (snake_case)
type UserSessionColumns = {
  readonly USER_ID: 'user_id';
  readonly REFRESH_TOKEN: 'refresh_token';
  readonly IP_ADDRESS: 'ip_address';
  readonly USER_AGENT: 'user_agent';
  readonly EXPIRES_AT: 'expires_at';
  readonly LAST_ACTIVE_AT: 'last_active_at';
};

const COLUMNS: UserSessionColumns = {
  USER_ID: 'user_id',
  REFRESH_TOKEN: 'refresh_token',
  IP_ADDRESS: 'ip_address',
  USER_AGENT: 'user_agent',
  EXPIRES_AT: 'expires_at',
  LAST_ACTIVE_AT: 'last_active_at',
};

@Entity('user_sessions')
@Index('idx_user_sessions_user', ['userId'])
@Index('idx_user_sessions_token', ['token'])
export class UserSession extends BaseEntity {
  @Column({ type: 'uuid', name: COLUMNS.USER_ID })
  userId: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: COLUMNS.USER_ID })
  user: User;

  @Column({ type: 'text', unique: true })
  token: string;

  @Column({ type: 'text', unique: true, nullable: true, name: COLUMNS.REFRESH_TOKEN })
  refreshToken: string;

  @Column({ type: 'inet', nullable: true, name: COLUMNS.IP_ADDRESS })
  ipAddress: string | null;

  @Column({ type: 'text', nullable: true, name: COLUMNS.USER_AGENT })
  userAgent: string | null;

  @Column({ type: 'timestamptz', name: COLUMNS.EXPIRES_AT })
  expiresAt: Date;

  /**
   * When a request last used this session.
   *
   * Distinct from `updatedAt`, which only moves when the refresh token rotates —
   * reading that as activity reported every device's login time as its last use.
   * Written at most once every few minutes, so activity costs roughly one write
   * per session rather than one per request.
   */
  @Column({ type: 'timestamptz', nullable: true, name: COLUMNS.LAST_ACTIVE_AT })
  lastActiveAt: Date | null;
}