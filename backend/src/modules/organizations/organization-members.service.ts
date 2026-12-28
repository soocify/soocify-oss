import { Injectable, ForbiddenException, ConflictException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { randomBytes } from 'crypto';
import { MembershipStatus, OrganizationMember } from './entities/organization-member.entity';
import { Role } from '../permissions/entities/role.entity';
import { Organization } from './entities/organization.entity';
import { User } from '../users/entities/user.entity';
import { AccountType, UserRole } from '../../common/enums';

/** One organization an account can work in, as the client needs to render it. */
export interface MembershipSummary {
  organizationId: string;
  name: string;
  slug: string;
  role: UserRole;
  /** True for the account's home organization — where login lands by default. */
  isHome: boolean;
}

/**
 * Reads and writes the account ↔ organization links.
 *
 * Everything that needs to know "may this person work here, and as what?" goes
 * through here, so the answer is derived in one place rather than inferred from
 * `users.organization_id` in a dozen others.
 */
@Injectable()
export class OrganizationMembersService {
  constructor(
    @InjectRepository(OrganizationMember)
    private readonly memberRepository: Repository<OrganizationMember>,
    @InjectRepository(Organization)
    private readonly organizationRepository: Repository<Organization>,
  ) {}

  /** The active membership for this account in this organization, if any. */
  async findMembership(userId: string, organizationId: string): Promise<OrganizationMember | null> {
    if (!userId || !organizationId) return null;
    return this.memberRepository.findOne({
      where: { userId, organizationId, isActive: true },
    });
  }

  /** Every organization the account can currently work in. */
  /**
   * How long an invitation link stays usable.
   *
   * Long enough to survive a holiday, short enough that a forwarded or logged link stops
   * working. Re-sending an invitation issues a new token and a new window, so this is a
   * default rather than a hard limit on how long someone has to decide.
   */
  static readonly INVITATION_TTL_DAYS = 14;

  static invitationExpiry(): Date {
    return new Date(Date.now() + OrganizationMembersService.INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000);
  }

  async findMemberships(userId: string): Promise<OrganizationMember[]> {
    return this.memberRepository.find({
      where: { userId, isActive: true },
      relations: ['organization'],
      order: { createdAt: 'ASC' },
    });
  }

  /** The membership list in the shape the client renders the switcher from. */
  async listForUser(user: User): Promise<MembershipSummary[]> {
    const memberships = await this.findMemberships(user.id);
    return memberships
      .filter((m) => m.organization)
      .map((m) => ({
        organizationId: m.organizationId,
        name: m.organization.name,
        slug: m.organization.slug,
        role: m.role,
        isHome: m.organizationId === user.organizationId,
      }));
  }

  /** Members of one organization, newest last. Used by the team page. */
  async findMembers(organizationId: string): Promise<OrganizationMember[]> {
    return this.memberRepository.find({
      where: { organizationId },
      relations: ['user'],
      order: { createdAt: 'ASC' },
    });
  }

  /**
   * Add an account to an organization, or reactivate a membership it used to
   * have. Returns the membership either way.
   */
  /**
   * Create a membership that is waiting on the invitee's answer.
   *
   * Deliberately not active: an invitation grants nothing until it is accepted, so the
   * row is inert to every existing access check. Re-inviting somebody who already has a
   * pending invitation refreshes it rather than creating a second.
   */
  async inviteMember(
    userId: string,
    organizationId: string,
    role: UserRole,
    roleId: string | null,
    invitedByUserId: string | null,
  ): Promise<OrganizationMember> {
    await this.assertRoleAllowed(organizationId, role);

    const existing = await this.memberRepository.findOne({
      where: { userId, organizationId },
    });

    if (existing?.status === MembershipStatus.ACCEPTED) {
      throw new ConflictException('This user is already a member of your organization');
    }

    const member = existing ?? this.memberRepository.create({ userId, organizationId });

    member.role = role;
    member.roleId = roleId;
    member.status = MembershipStatus.PENDING;
    // Nothing is granted while pending; accepting is what turns this on.
    member.isActive = false;
    member.invitedByUserId = invitedByUserId;
    member.invitationToken = randomBytes(24).toString('hex');
    member.invitedAt = new Date();
    member.invitationExpiresAt = OrganizationMembersService.invitationExpiry();
    member.respondedAt = null;

    return this.memberRepository.save(member);
  }

  /**
   * The organization's own role row standing for an enum value.
   *
   * A membership carries both: the enum for the coarse guards, and the row for the
   * fine-grained grants. Leaving the row null means permission checks silently fall back
   * to the enum defaults, so an organization's edits to that role would not apply to
   * anyone invited into it.
   */
  async findRoleFor(organizationId: string, role: UserRole): Promise<string | null> {
    const match = await this.memberRepository.manager
      .getRepository(Role)
      .findOne({ where: { organizationId, baseRole: role, isSystem: true } });

    if (match) return match.id;

    // No system role for that enum — an organization that renamed or removed one. Any
    // role standing for the same enum is closer than nothing.
    const fallback = await this.memberRepository.manager
      .getRepository(Role)
      .findOne({ where: { organizationId, baseRole: role } });

    return fallback?.id ?? null;
  }

  /**
   * Invite an address that has no account yet.
   *
   * No user is created here. Making a placeholder account is what forced the inviter to
   * type somebody else's name and to be handed a password on their behalf; the account is
   * created when they accept, from what they tell us themselves.
   */
  async inviteEmail(
    email: string,
    organizationId: string,
    role: UserRole,
    roleId: string | null,
    invitedByUserId: string | null,
  ): Promise<OrganizationMember> {
    await this.assertRoleAllowed(organizationId, role);

    const address = email.trim().toLowerCase();

    const existing = await this.memberRepository
      .createQueryBuilder('member')
      .where('member.organization_id = :organizationId', { organizationId })
      .andWhere('member.user_id IS NULL')
      .andWhere('lower(member.invited_email) = :address', { address })
      .getOne();

    const member = existing ?? this.memberRepository.create({ organizationId, userId: null });

    member.invitedEmail = address;
    member.role = role;
    member.roleId = roleId;
    member.status = MembershipStatus.PENDING;
    member.isActive = false;
    member.invitedByUserId = invitedByUserId;
    member.invitationToken = randomBytes(24).toString('hex');
    member.invitedAt = new Date();
    member.invitationExpiresAt = OrganizationMembersService.invitationExpiry();
    member.respondedAt = null;

    return this.memberRepository.save(member);
  }

  /**
   * Attach a newly created account to the invitation raised for its address.
   *
   * The relation is set alongside the column. The row was loaded when no account existed,
   * so `user` is null on it; saving with only `userId` changed lets TypeORM apply that
   * stale relation and write user_id back to null — which then fails the constraint
   * requiring a row to identify somebody.
   */
  async claimInvitation(member: OrganizationMember, userId: string): Promise<OrganizationMember> {
    member.userId = userId;
    member.user = { id: userId } as User;
    member.invitedEmail = null;

    return this.memberRepository.save(member);
  }

  /** An invitation by its emailed token, or null when it is unknown or already answered. */
  async findPendingByToken(token: string): Promise<OrganizationMember | null> {
    const invitation = await this.memberRepository.findOne({
      where: { invitationToken: token, status: MembershipStatus.PENDING },
      relations: ['organization', 'user'],
    });

    if (!invitation) return null;

    // Expiry is enforced here rather than at each caller, so previewing, accepting and
    // declining cannot disagree about whether a link is still good. A null expiry is a
    // row that predates the column and is left alone.
    if (invitation.invitationExpiresAt && invitation.invitationExpiresAt.getTime() < Date.now()) {
      return null;
    }

    return invitation;
  }

  /**
   * Invitations sent to an address that has no account yet.
   *
   * Only these: a pending invitation to somebody who *does* have an account already
   * appears in the user list through their user row, and returning it here as well
   * would show them twice.
   */
  async findPendingEmailInvites(organizationId: string): Promise<OrganizationMember[]> {
    return this.memberRepository.find({
      where: {
        organizationId,
        status: MembershipStatus.PENDING,
        userId: IsNull(),
      },
      order: { invitedAt: 'DESC' },
    });
  }

  /** One unanswered invitation, addressed by its own id and scoped to an organization. */
  async findPendingById(
    membershipId: string,
    organizationId: string,
  ): Promise<OrganizationMember | null> {
    return this.memberRepository.findOne({
      where: { id: membershipId, organizationId, status: MembershipStatus.PENDING },
      relations: ['user'],
    });
  }

  /**
   * Issue a new token and a new window for an invitation already sent.
   *
   * The old token stops working, which is the point: a re-send exists because
   * the first link expired or went astray, and leaving it live would keep a
   * stale link valid for another fifteen days.
   */
  async refreshInvitation(member: OrganizationMember): Promise<OrganizationMember> {
    member.invitationToken = randomBytes(24).toString('hex');
    member.invitationExpiresAt = OrganizationMembersService.invitationExpiry();
    member.invitedAt = new Date();

    return this.memberRepository.save(member);
  }

  /** Remove a membership row outright. Used to withdraw an unanswered invitation. */
  async deleteMembership(membershipId: string): Promise<void> {
    await this.memberRepository.delete({ id: membershipId });
  }

  /** Invitations awaiting this person's answer, for showing in the app. */
  async findPendingForUser(userId: string): Promise<OrganizationMember[]> {
    return this.memberRepository.find({
      where: { userId, status: MembershipStatus.PENDING },
      relations: ['organization'],
      order: { invitedAt: 'DESC' },
    });
  }

  /**
   * Record the invitee's answer.
   *
   * The token is cleared either way, so a link cannot be replayed — including to flip a
   * rejection into an acceptance later.
   */
  async respondToInvitation(
    member: OrganizationMember,
    accepted: boolean,
  ): Promise<OrganizationMember> {
    member.status = accepted ? MembershipStatus.ACCEPTED : MembershipStatus.REJECTED;
    member.isActive = accepted;
    member.joinedAt = accepted ? member.joinedAt || new Date() : null;
    member.respondedAt = new Date();
    member.invitationToken = null;

    return this.memberRepository.save(member);
  }

  async addMember(
    userId: string,
    organizationId: string,
    role: UserRole,
    roleId: string | null = null,
  ): Promise<OrganizationMember> {
    const existing = await this.memberRepository.findOne({
      where: { userId, organizationId },
    });

    if (existing) {
      existing.role = role;
      existing.roleId = roleId;
      existing.isActive = true;
      existing.joinedAt = existing.joinedAt || new Date();
      return this.memberRepository.save(existing);
    }

    return this.memberRepository.save(
      this.memberRepository.create({
        userId,
        organizationId,
        role,
        roleId,
        isActive: true,
        joinedAt: new Date(),
      }),
    );
  }

  /** Change what someone may do in one organization, leaving the others alone. */
  async setRole(userId: string, organizationId: string, role: UserRole, roleId?: string | null) {
    const membership = await this.findMembership(userId, organizationId);
    if (!membership) return null;
    // Saving someone with the role they already have is not a promotion.
    if (membership.role !== role) await this.assertRoleAllowed(organizationId, role);
    // Permissions follow role_id, not the enum. Leaving the old row in place when only
    // the enum changed kept the person on their previous role's permissions, so the
    // organization's own row for the new role is looked up when none was given.
    if (roleId !== undefined) {
      membership.roleId = roleId;
    } else if (membership.role !== role || !membership.roleId) {
      membership.roleId = await this.findRoleFor(organizationId, role);
    }
    membership.role = role;
    return this.memberRepository.save(membership);
  }

  /**
   * Switch someone's membership in one organization off or back on, leaving the
   * account and every other membership alone. Only accepted memberships move: a
   * pending invitation is inactive because it has not been answered, and switching
   * it "on" would accept it on the invitee's behalf.
   */
  async setMembershipActive(userId: string, organizationId: string, isActive: boolean): Promise<OrganizationMember | null> {
    const membership = await this.memberRepository.findOne({ where: { userId, organizationId } });
    if (!membership || membership.status !== MembershipStatus.ACCEPTED) return null;
    membership.isActive = isActive;
    return this.memberRepository.save(membership);
  }

  /**
   * Take someone out of one organization. Their account and any other
   * memberships are untouched — removing a colleague here must not delete them
   * from an organization this admin has nothing to do with.
   */
  /** Their row in this organization whatever its state, switched off or pending included. */
  findAnyMembership(userId: string, organizationId: string): Promise<OrganizationMember | null> {
    return this.memberRepository.findOne({ where: { userId, organizationId } });
  }

  async removeMember(userId: string, organizationId: string): Promise<void> {
    await this.memberRepository.delete({ userId, organizationId });
  }

  /**
   * Remove every membership an account holds except the one in its own workspace,
   * whatever its state (active, switched off, pending). Returns the workspaces it
   * was removed from.
   */
  async removeAllExcept(userId: string, keepOrganizationId: string): Promise<string[]> {
    const rows = await this.memberRepository.find({ where: { userId } });
    const removed = rows.filter((row) => row.organizationId !== keepOrganizationId);
    if (removed.length) {
      await this.memberRepository.delete(removed.map((row) => row.id));
    }
    return removed.map((row) => row.organizationId);
  }

  /** Count of organizations the account still belongs to. */
  /** How many people can currently administer this organization. */
  async countAdmins(organizationId: string): Promise<number> {
    return this.memberRepository.count({
      where: [
        {
          organizationId,
          isActive: true,
          status: MembershipStatus.ACCEPTED,
          role: UserRole.ADMIN,
        },
        {
          organizationId,
          isActive: true,
          status: MembershipStatus.ACCEPTED,
          role: UserRole.SUPER_ADMIN,
        },
      ],
    });
  }

  async countMemberships(userId: string): Promise<number> {
    return this.memberRepository.count({ where: { userId, isActive: true } });
  }

  /**
   * Resolve which organization a request should act in.
   *
   * `requested` comes from the JWT (or an explicit switch); falling back to the
   * home organization keeps tokens issued before multi-org kept working. Throws
   * rather than silently downgrading, so a revoked membership cannot leave someone
   * quietly acting in the wrong place.
   */
  async resolveActive(user: User, requested?: string): Promise<OrganizationMember> {
    const wanted = requested || user.organizationId;
    const membership = await this.findMembership(user.id, wanted);
    if (membership) return membership;

    // Token points at an organization they are no longer in: fall back to any
    // organization they do belong to, so they land somewhere usable.
    const [fallback] = await this.findMemberships(user.id);
    if (!fallback) {
      throw new ForbiddenException('Your account is not a member of any organization.');
    }
    return fallback;
  }

  /**
   * Memberships a deleted account still held, put away as it comes back.
   *
   * Deleting an account never touched its memberships, so they were all still active.
   * Kept: its own workspace and the invitation being accepted. The old row in the
   * inviting workspace is removed, since the invitation takes its place (one row per
   * person per workspace). Every other one is switched off.
   */
  async retireStaleMemberships(
    userId: string,
    keep: { homeOrganizationId: string; invitation: OrganizationMember },
  ): Promise<void> {
    const rows = await this.memberRepository.find({ where: { userId } });

    for (const row of rows) {
      if (row.id === keep.invitation.id || row.organizationId === keep.homeOrganizationId) continue;

      if (row.organizationId === keep.invitation.organizationId) {
        await this.memberRepository.delete(row.id);
      } else {
        row.isActive = false;
        await this.memberRepository.save(row);
      }
    }
  }

  /**
   * In a creator workspace the creator is the only administrator: everyone else is
   * a Content Creator or a Viewer. Checked wherever a role is handed out (both invite
   * paths and every role change), so nobody can be invited or promoted past it. With
   * no other admin, the creator is also the only one who can invite. addMember is not
   * checked: it is how the creator joins as admin at signup.
   */
  private static readonly CREATOR_TEAM_ROLES = [UserRole.CONTENT_CREATOR, UserRole.VIEWER];

  private async assertRoleAllowed(organizationId: string, role: UserRole): Promise<void> {
    if (OrganizationMembersService.CREATOR_TEAM_ROLES.includes(role)) return;
    const organization = await this.findOrganization(organizationId);
    if (organization?.accountType === AccountType.CREATOR) {
      throw new ForbiddenException(
        'In a creator workspace, people you add can be a Content Creator or a Viewer.',
      );
    }
  }

  /** The organization row for a membership, for building a login response. */
  async findOrganization(organizationId: string): Promise<Organization | null> {
    // `where: { id: undefined }` matches every row in TypeORM, so a missing id would
    // hand back whichever organization the database returned first.
    if (!organizationId) return null;
    return this.organizationRepository.findOne({ where: { id: organizationId } });
  }
}
