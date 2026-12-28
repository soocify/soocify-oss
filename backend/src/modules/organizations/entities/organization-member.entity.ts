import { Entity, Column, ManyToOne, JoinColumn, Index, Unique } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { UserRole } from '../../../common/enums';

export enum MembershipStatus {
  PENDING = 'pending',
  ACCEPTED = 'accepted',
  REJECTED = 'rejected',
}
import { Organization } from './organization.entity';
import { User } from '../../users/entities/user.entity';

/**
 * One person's place in one organization.
 *
 * An account is global (one row per email) and its memberships say where it can
 * work and as what — the same address can be a content_creator in one agency and
 * an admin in another. `users.organization_id` remains the account's home
 * organization: the one it was created in and the one it lands in at login.
 *
 * The role lives here, not on the user, because it differs per organization. The
 * user's `role` column is kept in step with whichever membership is active for the
 * current request, so the 53 `@Roles()` endpoints and every comparison against the
 * enum keep working untouched.
 */
@Entity('organization_members')
@Unique('uq_organization_members_user_org', ['userId', 'organizationId'])
@Index('idx_organization_members_user', ['userId'])
@Index('idx_organization_members_organization', ['organizationId'])
export class OrganizationMember extends BaseEntity {
  /**
   * Null while an invitation is outstanding for someone with no account.
   *
   * Filled in when they accept, at which point invitedEmail is cleared: a row identifies
   * a person either by account or by address, never by neither.
   */
  @Column({ type: 'uuid', nullable: true, name: 'user_id' })
  userId: string | null;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user: User;

  @Column({ type: 'uuid', name: 'organization_id' })
  organizationId: string;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization: Organization;

  // Shares the users table's enum type rather than declaring a second copy of it.
  @Column({ type: 'enum', enum: UserRole, enumName: 'users_role_enum', default: UserRole.VIEWER })
  role: UserRole;

  /** The organization's own role row, when it has one. Mirrors `users.role_id`. */
  @Column({ type: 'uuid', nullable: true, name: 'role_id' })
  roleId: string | null;

  @Column({ type: 'boolean', default: true, name: 'is_active' })
  isActive: boolean;

  /**
   * Where the invitation stands.
   *
   * A pending row grants nothing: isActive stays false until it is accepted, so every
   * existing access check keeps working without knowing this column exists.
   */
  @Column({ type: 'varchar', length: 20, default: MembershipStatus.ACCEPTED })
  status: MembershipStatus;

  /** Who sent it, so they can be told the answer. */
  @Column({ type: 'uuid', nullable: true, name: 'invited_by_user_id' })
  invitedByUserId: string | null;

  /** Identifies the invitation from an emailed link, with no session to rely on. */
  @Column({ type: 'varchar', length: 64, nullable: true, name: 'invitation_token' })
  invitationToken: string | null;

  /** Who was invited, before there is an account to point at. */
  @Column({ type: 'varchar', length: 255, nullable: true, name: 'invited_email' })
  invitedEmail: string | null;

  @Column({ type: 'timestamptz', nullable: true, name: 'invited_at' })
  invitedAt: Date | null;

  /**
   * When the invitation token stops working.
   *
   * The token is a bearer credential — whoever holds the link can accept, and for an
   * address with no account that creates one — so it should not outlive the invitation
   * itself. Null only on rows that predate this.
   */
  @Column({ type: 'timestamptz', nullable: true, name: 'invitation_expires_at' })
  invitationExpiresAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true, name: 'responded_at' })
  respondedAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true, name: 'joined_at' })
  joinedAt: Date | null;
}
