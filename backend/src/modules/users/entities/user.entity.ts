import { Entity, Column, ManyToOne, JoinColumn, Index, BeforeInsert, BeforeUpdate } from 'typeorm';
import { Exclude } from 'class-transformer';
import * as bcrypt from 'bcrypt';
import { BaseEntity } from '../../../common/entities/base.entity';
import { UserRole } from '../../../common/enums';
import { Organization } from '../../organizations/entities/organization.entity';

// Database column names (snake_case)
type UserColumns = {
  readonly ORGANIZATION_ID: 'organization_id';
  readonly ROLE: 'role';
  readonly IS_ACTIVE: 'is_active';
  readonly IS_VERIFIED: 'is_verified';
  readonly VERIFICATION_TOKEN: 'verification_token';
  readonly RESET_TOKEN: 'reset_token';
  readonly RESET_TOKEN_EXPIRES: 'reset_token_expires';
  readonly LAST_LOGIN_AT: 'last_login_at';
  readonly AVATAR_URL: 'avatar_url';
  readonly FIRST_NAME: 'first_name';
  readonly LAST_NAME: 'last_name';
  readonly PASSWORD_HASH: 'password_hash';
  readonly EMAIL: 'email';
  readonly VERIFIED_AT: 'verified_at';
  readonly TWO_FACTOR_ENABLED: 'two_factor_enabled';
  readonly TWO_FACTOR_SECRET: 'two_factor_secret';
  readonly TWO_FACTOR_RECOVERY_CODES: 'two_factor_recovery_codes';
  readonly SESSION_TIMEOUT_MINUTES: 'session_timeout_minutes';
  readonly NOTIFICATION_PREFERENCES: 'notification_preferences';
  readonly MUST_CHANGE_PASSWORD: 'must_change_password';
  readonly INVITATION_EXPIRES_AT: 'invitation_expires_at';
  readonly IS_DELETED: 'is_deleted';
};

const COLUMNS: UserColumns = {
  ORGANIZATION_ID: 'organization_id',
  ROLE: 'role',
  IS_ACTIVE: 'is_active',
  IS_VERIFIED: 'is_verified',
  VERIFICATION_TOKEN: 'verification_token',
  RESET_TOKEN: 'reset_token',
  RESET_TOKEN_EXPIRES: 'reset_token_expires',
  LAST_LOGIN_AT: 'last_login_at',
  AVATAR_URL: 'avatar_url',
  FIRST_NAME: 'first_name',
  LAST_NAME: 'last_name',
  PASSWORD_HASH: 'password_hash',
  EMAIL: 'email',
  VERIFIED_AT: 'verified_at',
  TWO_FACTOR_ENABLED: 'two_factor_enabled',
  TWO_FACTOR_SECRET: 'two_factor_secret',
  TWO_FACTOR_RECOVERY_CODES: 'two_factor_recovery_codes',
  SESSION_TIMEOUT_MINUTES: 'session_timeout_minutes',
  NOTIFICATION_PREFERENCES: 'notification_preferences',
  MUST_CHANGE_PASSWORD: 'must_change_password',
  INVITATION_EXPIRES_AT: 'invitation_expires_at',
  IS_DELETED: 'is_deleted',
};

@Entity('users')
@Index('idx_users_organization', ['organizationId'])
@Index('idx_users_email', ['email'])
export class User extends BaseEntity {
  @Column({ type: 'uuid', name: COLUMNS.ORGANIZATION_ID })
  organizationId: string;

  @ManyToOne(() => Organization)
  @JoinColumn({ name: COLUMNS.ORGANIZATION_ID })
  organization: Organization;

  @Column({ type: 'varchar', length: 255, unique: true, name: COLUMNS.EMAIL })
  email: string;

  @Column({ type: 'varchar', length: 255, name: COLUMNS.PASSWORD_HASH })
  @Exclude()
  passwordHash: string;

  @Column({ type: 'varchar', length: 100, name: COLUMNS.FIRST_NAME })
  firstName: string;

  @Column({ type: 'varchar', length: 100, name: COLUMNS.LAST_NAME })
  lastName: string;

  @Column({ type: 'text', nullable: true, name: COLUMNS.AVATAR_URL })
  avatarUrl: string;

  /**
   * What this account may do in the organization it is currently acting in.
   *
   * Not stored. An account can belong to several organizations with a different role in
   * each, so a single column on the user could only ever be right for one of them — it
   * was a home-organization default that looked authoritative and was not. The value is
   * filled in from `organization_members` on every request.
   *
   * Kept as a property because 73 `@Roles()` guards and the code around them read it. It
   * is the coarse gate; what a role may do in detail comes from the role row below.
   */
  role: UserRole = UserRole.VIEWER;

  /**
   * The organization's own role row for this account, in whichever organization it is
   * acting in. Also derived from the membership rather than stored.
   */
  roleId: string | null = null;

  @Column({ type: 'boolean', default: true, name: COLUMNS.IS_ACTIVE })
  isActive: boolean;

  /**
   * Goes up by one whenever anything that decides what this account may do changes.
   * Returned on /auth/me so a client that missed the realtime push (tab closed)
   * can tell its cached permissions are out of date.
   */
  @Column({ type: 'integer', default: 0, name: 'permissions_version' })
  permissionsRevision: number;

  @Column({ type: 'boolean', default: false, name: COLUMNS.IS_VERIFIED })
  isVerified: boolean;

  @Column({ type: 'varchar', length: 255, nullable: true, name: COLUMNS.VERIFICATION_TOKEN })
  @Exclude()
  verificationToken: string;

  @Column({ type: 'varchar', length: 255, nullable: true, name: COLUMNS.RESET_TOKEN })
  @Exclude()
  resetToken: string | null;

  @Column({ type: 'timestamptz', nullable: true, name: COLUMNS.RESET_TOKEN_EXPIRES })
  resetTokenExpires: Date | null;

  @Column({ type: 'timestamptz', nullable: true, name: COLUMNS.LAST_LOGIN_AT })
  lastLoginAt: Date;

  @Column({ type: 'boolean', default: false, name: COLUMNS.TWO_FACTOR_ENABLED })
  twoFactorEnabled: boolean;

  @Column({ type: 'text', nullable: true, name: COLUMNS.TWO_FACTOR_SECRET })
  @Exclude()
  twoFactorSecret: string | null;

  // Array of bcrypt-hashed one-time recovery codes.
  @Column({ type: 'jsonb', nullable: true, name: COLUMNS.TWO_FACTOR_RECOVERY_CODES })
  @Exclude()
  twoFactorRecoveryCodes: string[] | null;

  /** Wrong 2FA codes at sign-in since the last success or lock. */
  @Column({ type: 'int', default: 0, name: 'two_factor_failed_attempts' })
  @Exclude()
  twoFactorFailedAttempts: number;

  /** Sign-in refuses 2FA codes for this account until then. */
  @Column({ type: 'timestamptz', nullable: true, name: 'two_factor_locked_until' })
  @Exclude()
  twoFactorLockedUntil: Date | null;

  @Column({ type: 'int', default: 30, name: COLUMNS.SESSION_TIMEOUT_MINUTES })
  sessionTimeoutMinutes: number;

  // Per-user email notification preferences (null = defaults).
  @Column({ type: 'jsonb', nullable: true, name: COLUMNS.NOTIFICATION_PREFERENCES })
  notificationPreferences: Record<string, boolean> | null;

  /**
   * True while the account still holds the temporary password mailed with an
   * invitation. The login response carries it so the client can force the user
   * through the change-password step; changing the password clears it.
   */
  @Column({ type: 'boolean', default: false, name: COLUMNS.MUST_CHANGE_PASSWORD })
  mustChangePassword: boolean;

  /**
   * When the mailed temporary password stops working. Null once the user has set
   * their own password — only a pending invitation can expire.
   */
  @Column({ type: 'timestamptz', nullable: true, name: COLUMNS.INVITATION_EXPIRES_AT })
  invitationExpiresAt: Date | null;

  /**
   * Soft delete flag. When true, the user and their data are marked as deleted but
   * not physically removed from the database, preserving referential integrity.
   */
  @Column({ type: 'boolean', default: false, name: COLUMNS.IS_DELETED })
  isDeleted: boolean;

  /** True while the invitation is still outstanding and past its deadline. */
  get invitationExpired(): boolean {
    return Boolean(
      this.mustChangePassword && this.invitationExpiresAt && this.invitationExpiresAt < new Date(),
    );
  }

  // Hooks
  @BeforeInsert()
  @BeforeUpdate()
  async hashPassword() {
    if (this.passwordHash && !this.passwordHash.startsWith('$2b$')) {
      this.passwordHash = await bcrypt.hash(this.passwordHash, 10);
    }
  }

  async validatePassword(password: string): Promise<boolean> {
    return bcrypt.compare(password, this.passwordHash);
  }

  get fullName(): string {
    return `${this.firstName} ${this.lastName}`;
  }
}