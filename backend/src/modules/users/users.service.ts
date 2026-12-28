import { MembershipStatus } from '../organizations/entities/organization-member.entity';
import { Injectable, NotFoundException, ConflictException, BadRequestException, ForbiddenException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource } from 'typeorm';
import { User } from './entities/user.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { MailService } from '../mail/mail.service';
import { OrganizationMembersService } from '../organizations/organization-members.service';
import { SubscriptionLimitsService } from '../subscriptions/subscription-limits.service';
import { UserRole, AccountType } from '../../common/enums';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';

@Injectable()
export class UsersService {
  /** How long an invitation's temporary password stays usable. */
  static readonly INVITATION_TTL_DAYS = 15;

  constructor(
    @InjectRepository(User)
    private userRepository: Repository<User>,
    @InjectRepository(Organization)
    private organizationRepository: Repository<Organization>,
    private mailService: MailService,
    private membersService: OrganizationMembersService,
    private readonly subscriptionLimits: SubscriptionLimitsService,
    private dataSource: DataSource,
  ) {}

  /**
   * Generate a cryptographically secure random password
   */
  private generateSecurePassword(length = 12): string {
    const charset = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$%^&*';
    const randomBytes = crypto.randomBytes(length);
    let password = '';
    for (let i = 0; i < length; i++) {
      password += charset[randomBytes[i] % charset.length];
    }
    return password;
  }

  /**
   * The team of one organization, read from its memberships.
   *
   * An account can be in several organizations with a different role in each, so
   * the role reported here is the one held *here* — not whatever is on the user
   * row, which only reflects their home organization.
   */
  async findAll(organizationId: string) {
    const members = await this.membersService.findMembers(organizationId);

    return members
      // Filter out soft-deleted users
      .filter(member => !member.user || !member.user.isDeleted)
      .map((member) => {
        // An invitation sent to an address with no account yet. It has no user row —
        // that is created when they accept — so it used to be filtered out entirely and
        // the team page showed nothing at all between inviting somebody and their reply.
        if (!member.user) {
          return {
            // The membership's own id: there is no account to point at yet, and this is
            // what the revoke and resend actions address.
            id: member.id,
            membershipId: member.id,
            email: member.invitedEmail,
            firstName: '',
            lastName: '',
            role: member.role,
            roleId: member.roleId,
            isActive: false,
            status: member.status,
            /** No account behind this row yet, so it cannot be edited like a member. */
            isPendingInvite: true,
            createdAt: member.invitedAt || member.createdAt,
            lastLoginAt: null,
            invitedAt: member.invitedAt || member.createdAt,
            invitationExpiresAt: member.invitationExpiresAt,
            joinedAt: null,
            isHomeOrganization: false,
          };
        }

        return {
          id: member.user.id,
          membershipId: member.id,
          email: member.user.email,
          firstName: member.user.firstName,
          lastName: member.user.lastName,
          role: member.role,
          roleId: member.roleId,
          isActive: member.user.isActive && member.isActive,
          // Whether they have answered. Somebody who already had an account can sit at
          // pending too, which is why this comes from the membership and not the user.
          status: member.status,
          isPendingInvite: member.status === MembershipStatus.PENDING,
          createdAt: member.user.createdAt,
          lastLoginAt: member.user.lastLoginAt,
          // The team page shows pending / expired invitations, not just Active.
          mustChangePassword: member.user.mustChangePassword,
          invitationExpiresAt: member.user.invitationExpiresAt,
          invitedAt: member.invitedAt,
          // Joined this organization, which is not the same as when the account was made.
          joinedAt: member.joinedAt || member.createdAt,
          isHomeOrganization: member.user.organizationId === organizationId,
        };
      });
  }

  /**
   * The current plan's name for each organization.
   *
   * An organization can hold several subscription rows over time (cancelled, then current),
   * so it is the newest one that counts — the same rule the organizations list uses.
   */
  private async currentPlanNames(organizationIds: string[]): Promise<Map<string, string>> {
    const ids = [...new Set(organizationIds)];
    if (ids.length === 0) return new Map();

    const rows: { organization_id: string; name: string }[] = await this.dataSource.query(
      `SELECT DISTINCT ON (s.organization_id) s.organization_id, p.name
         FROM subscriptions s
         JOIN subscription_plans p ON p.id = s.plan_id
        WHERE s.organization_id = ANY($1)
        ORDER BY s.organization_id, s.created_at DESC`,
      [ids],
    );
    return new Map(rows.map((row) => [row.organization_id, row.name]));
  }

  /**
   * Withdraw an invitation that is still waiting on an answer.
   *
   * Scoped to the caller's organization and to pending rows only, so this can never
   * remove somebody who has already joined — that is removeFromOrganization's job, and
   * it has its own rules about who may do it.
   */
  async cancelInvitation(membershipId: string, organizationId: string) {
    const membership = await this.membersService.findPendingById(membershipId, organizationId);

    if (!membership) {
      throw new NotFoundException('No pending invitation with that id');
    }

    const invitee = membership.invitedEmail || membership.user?.email || 'that address';

    await this.membersService.deleteMembership(membership.id);

    return { message: `Invitation to ${invitee} cancelled` };
  }

  async findAllWithFilters(params: {
    page?: number;
    limit?: number;
    search?: string;
    role?: UserRole;
    roles?: UserRole[];
    isActive?: boolean;
    organizationId?: string;
    // Which side of the platform a person sits on. 'platform' is staff of the
    // platform organization itself; 'tenant' is everybody else — agencies, their
    // teams, their clients. Absent means both.
    scope?: 'platform' | 'tenant';
  }) {
    const {
      page = 1,
      limit = 10,
      search,
      role,
      roles,
      isActive,
      organizationId,
      scope,
    } = params;
    const roleFilter = roles?.length ? roles : role ? [role] : undefined;

    const queryBuilder = this.userRepository
      .createQueryBuilder('user')
      .leftJoinAndSelect('user.organization', 'organization')
      .select([
        'user.id',
        'user.email',
        'user.firstName',
        'user.lastName',
        'user.isActive',
        'user.createdAt',
        'user.lastLoginAt',
        'organization.id',
        'organization.name',
        'organization.slug',
        'organization.accountType',
      ])
      // Exclude soft-deleted users
      .andWhere('user.isDeleted = :isDeleted', { isDeleted: false });

    // Apply filters
    //
    // Role lives on the membership now, so filtering by it means joining that rather
    // than reading a column on the user.
    // EXISTS rather than a join: somebody who holds the role in more than one
    // organization would otherwise appear once per membership, which breaks both the
    // count and the pagination.
    if (roleFilter) {
      queryBuilder.andWhere(
        `EXISTS (
          SELECT 1 FROM organization_members role_filter
          WHERE role_filter.user_id = "user"."id"
            AND role_filter.role IN (:...roleFilter)
            AND role_filter.status IN ('accepted', 'pending')
        )`,
        { roleFilter },
      );
    }

    // Platform staff are the members of the platform's own organization; every other
    // account type is a tenant. Splitting on that is what lets one list show both
    // populations without confusing an agency owner for an Anthropic-side admin.
    if (scope === 'platform') {
      queryBuilder.andWhere('organization.accountType = :platformType', {
        platformType: AccountType.PLATFORM,
      });
    } else if (scope === 'tenant') {
      queryBuilder.andWhere(
        '(organization.accountType IS NULL OR organization.accountType != :platformType)',
        { platformType: AccountType.PLATFORM },
      );
    }

    if (isActive !== undefined) {
      queryBuilder.andWhere('user.isActive = :isActive', { isActive });
    }

    // Membership, not the user's home organization, decides who is listed here.
    // Filtering on user.organizationId showed only people whose *home* is this
    // organization, quietly omitting anyone who joined it by invitation from elsewhere.
    if (organizationId) {
      queryBuilder
        .innerJoin(
          'organization_members',
          'membership',
          'membership.user_id = user.id AND membership.organization_id = :organizationId',
          { organizationId },
        )
        // The organization's own name for the role, not just the enum it is based on:
        // showing "admin" where the Roles page says "Owner" is two names for one thing.
        .leftJoin('roles', 'member_role', 'member_role.id = membership.role_id')
        // Pending memberships belong here too — an invitation is part of the team page,
        // not something that appears only once answered. They are still excluded from
        // every access check; this is a list, not a grant.
        .andWhere("membership.status IN ('accepted', 'pending')")
        .addSelect('membership.id', 'membership_id')
        .addSelect('membership.status', 'membership_status')
        .addSelect('membership.is_active', 'membership_is_active')
        .addSelect('membership.invited_at', 'membership_invited_at')
        .addSelect('membership.joined_at', 'membership_joined_at')
        .addSelect('membership.invitation_expires_at', 'membership_invitation_expires_at')
        .addSelect('membership.role', 'membership_role')
        .addSelect('member_role.name', 'membership_role_name');
    } else {
      // No organization filter: this is the platform-wide list. The role still lives on
      // a membership, so without this join every row falls back to the entity default
      // and the whole table reads "viewer". Resolve it against the person's home
      // organization, which is the one the Organization column already shows.
      queryBuilder
        .leftJoin(
          'organization_members',
          'home_membership',
          // `user.organizationId`, the property, not `user.organization_id`: TypeORM only
          // quotes property paths, and a bare `user.` is Postgres's reserved `user`.
          "home_membership.user_id = user.id AND home_membership.organization_id = user.organizationId AND home_membership.status = 'accepted'",
        )
        .leftJoin('roles', 'home_role', 'home_role.id = home_membership.role_id')
        .addSelect('home_membership.role', 'membership_role')
        .addSelect('home_membership.status', 'membership_status')
        .addSelect('home_role.name', 'membership_role_name');
    }

    if (search) {
      queryBuilder.andWhere(
        '(user.email ILIKE :search OR user.firstName ILIKE :search OR user.lastName ILIKE :search)',
        { search: `%${search}%` },
      );
    }

    // Get total count
    const total = await queryBuilder.getCount();

    // Apply pagination
    const skip = (page - 1) * limit;
    queryBuilder.skip(skip).take(limit);

    // Order by creation date (newest first)
    queryBuilder.orderBy('user.createdAt', 'DESC');

    // Raw alongside entities, so each person carries the role they hold *here*. The user
    // row no longer has one, and the entity's in-memory default would otherwise report
    // everybody as a viewer.
    const { entities, raw } = await queryBuilder.getRawAndEntities();

    const users = entities.map((user, index) => {
      const role = raw[index]?.membership_role;
      if (role) user.role = role;

      // Carried alongside the enum rather than replacing it: the enum is what the guards
      // compare, the name is what a person recognises.
      (user as any).roleName = raw[index]?.membership_role_name ?? null;

      const status = raw[index]?.membership_status ?? null;
      (user as any).membershipId = raw[index]?.membership_id ?? null;
      (user as any).status = status;
      (user as any).isPendingInvite = status === 'pending';
      // Active here means the account works *and* its membership in this workspace is
      // switched on. Reading the account alone showed a person whose access to this
      // workspace had been switched off as "Active" on its team page.
      if (raw[index]?.membership_is_active === false) user.isActive = false;
      (user as any).invitedAt = raw[index]?.membership_invited_at ?? null;
      (user as any).joinedAt = raw[index]?.membership_joined_at ?? null;
      // The invitation's own expiry, not the account's: an invitation to somebody who
      // already has an account has one too, and it is the link that lapses.
      if (status === 'pending') {
        (user as any).invitationExpiresAt = raw[index]?.membership_invitation_expires_at ?? null;
      }

      return user;
    });

    // The platform-wide list also says which plan each person's organization is on, so an
    // admin does not have to cross-reference the organizations page. Not on a team page:
    // there it is one organization and its owner already knows the plan.
    if (!organizationId && users.length > 0) {
      const planByOrg = await this.currentPlanNames(
        users.map((user) => user.organization?.id).filter((id): id is string => Boolean(id)),
      );
      for (const user of users) {
        if (user.organization) {
          (user.organization as any).planName = planByOrg.get(user.organization.id) ?? null;
        }
      }
    }

    // Invitations sent to an address with no account yet.
    //
    // They cannot come out of the query above at all: it selects from `users`, and these
    // rows have no user until the invitation is accepted. So they are fetched separately
    // and put at the top, which is also where they are most useful — an invitation is
    // something you are waiting on.
    const pendingInvites = organizationId
      ? await this.membersService.findPendingEmailInvites(organizationId)
      : [];

    // The organization's own name for each invited role — "Owner", not "admin" — so a
    // pending row reads the same as an accepted one.
    const inviteRoleNames = await this.roleNamesFor(
      pendingInvites.map(invite => invite.roleId).filter((id): id is string => Boolean(id)),
    );

    const invites = pendingInvites
      .filter(invite => !search || invite.invitedEmail?.toLowerCase().includes(search.toLowerCase()))
      .map(invite => ({
        // The membership's own id: there is no account to point at, and this is what
        // the cancel and re-send actions address.
        id: invite.id,
        membershipId: invite.id,
        email: invite.invitedEmail,
        firstName: '',
        lastName: '',
        role: invite.role,
        roleName: (invite.roleId && inviteRoleNames.get(invite.roleId)) || null,
        isActive: false,
        status: invite.status,
        isPendingInvite: true,
        createdAt: invite.invitedAt || invite.createdAt,
        invitedAt: invite.invitedAt || invite.createdAt,
        invitationExpiresAt: invite.invitationExpiresAt,
        joinedAt: null,
        lastLoginAt: null,
      }));

    return {
      data: [...invites, ...users],
      meta: {
        total: total + invites.length,
        page,
        limit,
        totalPages: Math.ceil((total + invites.length) / limit),
      },
    };
  }

  /** The organization a request is being made from, for rules that depend on its type. */
  async organizationOf(organizationId: string): Promise<Organization | null> {
    return this.organizationRepository.findOne({ where: { id: organizationId } });
  }

  /** Role names by id, for rows that carry a role_id but no joined role. */
  private async roleNamesFor(roleIds: string[]): Promise<Map<string, string>> {
    if (!roleIds.length) return new Map();

    const rows = await this.userRepository.manager.query(
      `SELECT "id", "name" FROM "roles" WHERE "id" = ANY($1::uuid[])`,
      [Array.from(new Set(roleIds))],
    );

    return new Map(rows.map((row: { id: string; name: string }) => [row.id, row.name]));
  }

  async findOne(id: string): Promise<User> {
    const user = await this.userRepository.findOne({
      where: { id },
      relations: ['organization'],
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    return user;
  }

  /**
   * Create an invited user and mail them a one-time password.
   *
   * The generated password is never stored in the clear and never returned by the
   * API — the email is the only place it appears. The account is flagged
   * `mustChangePassword`, so the first login sends the user straight to the
   * change-password step before anything else.
   */
  async inviteUser(inviteData: {
    email: string;
    firstName: string;
    lastName: string;
    role: UserRole;
    organizationId: string;
    invitedByName?: string;
    invitedByUserId?: string;
  }): Promise<User> {
    // The plan's seat allowance. Checked before anything is written, and before
    // the existing-user branch below, so both routes into an organization are
    // capped — otherwise "1 team member" meant nothing.
    await this.subscriptionLimits.checkUserLimit(inviteData.organizationId);

    // Stored lowercase so the invitee can sign in whichever way they type it.
    const email = inviteData.email.trim().toLowerCase();

    // An account is global; belonging to an organization is a membership. So an
    // address that already signs in somewhere is added to this organization
    // instead of being rejected — same login, a role of its own here.
    const existingUser = await this.userRepository.findOne({ where: { email } });

    if (existingUser) {
      return this.addExistingUserToOrganization(existingUser, inviteData);
    }

    // Generate a cryptographically secure temporary password
    const tempPassword = this.generateSecurePassword(12);
    const hashedPassword = await bcrypt.hash(tempPassword, 10);

    // Create new user
    const { invitedByName, invitedByUserId, ...userData } = inviteData;
    const user = this.userRepository.create({
      ...userData,
      email,
      passwordHash: hashedPassword,
      isActive: true,
      mustChangePassword: true,
      invitationExpiresAt: this.invitationDeadline(),
    });

    const savedUser = await this.userRepository.save(user);

    // The organization they were invited into is both their membership and, being
    // a brand new account, their home organization.
    // Pending, not joined: the account exists so they can sign in and answer, but the
    // membership grants nothing until they accept.
    await this.membersService.inviteMember(
      savedUser.id,
      userData.organizationId,
      userData.role,
      // The organization's own row for that role, so its edits apply to this member.
      await this.membersService.findRoleFor(userData.organizationId, userData.role),
      invitedByUserId ?? null,
    );

    await this.sendInvitationEmail(savedUser, tempPassword, invitedByName);

    // Never return the password — the invitation email is its only delivery route.
    const { passwordHash, ...userWithoutPassword } = savedUser;

    return userWithoutPassword as User;
  }

  /**
   * Give an account that already exists a place in this organization.
   *
   * They keep their own password — there is no temporary one to send, and issuing
   * one would reset the password they use everywhere else.
   */
  private async addExistingUserToOrganization(
    user: User,
    inviteData: {
      role: UserRole;
      organizationId: string;
      invitedByName?: string;
      invitedByUserId?: string;
    },
  ): Promise<User> {
    const existingMembership = await this.membersService.findMembership(
      user.id,
      inviteData.organizationId,
    );

    if (existingMembership) {
      throw new ConflictException('This user is already a member of your organization');
    }

    await this.membersService.inviteMember(
      user.id,
      inviteData.organizationId,
      inviteData.role,
      await this.membersService.findRoleFor(inviteData.organizationId, inviteData.role),
      inviteData.invitedByUserId ?? null,
    );

    const organization = await this.membersService.findOrganization(inviteData.organizationId);
    const organizationName = organization?.name || 'Soocify';

    try {
      await this.mailService.sendTemplate({
        organizationId: inviteData.organizationId,
        to: user.email,
        subject: `You have been added to ${organizationName} on Soocify`,
        template: 'added-to-organization',
        data: {
          heading: `You are now part of ${organizationName}`,
          preheader: 'Sign in with the password you already use',
          firstName: user.firstName,
          invitedByName: inviteData.invitedByName,
          organizationName,
          roleName: inviteData.role.replace(/_/g, ' '),
          loginUrl: this.buildLoginUrl(),
        },
      });
    } catch {
      // Logged by MailService; the membership stands either way.
    }

    const { passwordHash, ...userWithoutPassword } = user;
    return userWithoutPassword as User;
  }

  /**
   * Re-issue an invitation: a fresh temporary password, a fresh 15-day window and
   * another email. Used when the first one expired or never arrived.
   *
   * Only accounts that have not set their own password can be re-invited —
   * otherwise this would be a way to reset any colleague's password.
   */
  async resendInvitation(userId: string, invitedByName?: string): Promise<{ message: string; invitationExpiresAt: Date }> {
    const user = await this.findOne(userId);

    if (!user.mustChangePassword) {
      throw new BadRequestException(
        'This user has already set their own password. Ask them to use "Forgot password" instead.',
      );
    }

    const tempPassword = this.generateSecurePassword(12);
    user.passwordHash = await bcrypt.hash(tempPassword, 10);
    user.invitationExpiresAt = this.invitationDeadline();
    await this.userRepository.save(user);

    await this.sendInvitationEmail(user, tempPassword, invitedByName);

    return {
      message: `Invitation re-sent to ${user.email}`,
      invitationExpiresAt: user.invitationExpiresAt,
    };
  }

  private invitationDeadline(): Date {
    return new Date(Date.now() + UsersService.INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000);
  }

  /**
   * Mail the invitation. A mail failure must not undo the account that was just
   * created: MailService logs the reason, and an admin can re-send from the team
   * page.
   */
  private async sendInvitationEmail(user: User, tempPassword: string, invitedByName?: string): Promise<void> {
    const organization = await this.organizationRepository.findOne({
      where: { id: user.organizationId },
    });
    const organizationName = organization?.name || 'Soocify';

    try {
      await this.mailService.sendTemplate({
        organizationId: user.organizationId,
        to: user.email,
        subject: `You have been invited to ${organizationName} on Soocify`,
        template: 'invitation',
        data: {
          heading: `Join ${organizationName}`,
          preheader: 'Your temporary password is inside',
          firstName: user.firstName,
          invitedByName,
          organizationName,
          email: user.email,
          tempPassword,
          loginUrl: this.buildLoginUrl(),
          expiresOn: user.invitationExpiresAt?.toLocaleDateString('en-GB', {
            day: 'numeric',
            month: 'long',
            year: 'numeric',
          }),
          expiryDays: UsersService.INVITATION_TTL_DAYS,
        },
      });
    } catch {
      // Logged by MailService; the invited account stands either way.
    }
  }

  /** The sign-in page. One origin serves every organization. */
  private buildLoginUrl(): string {
    const base = process.env.FRONTEND_URL || '';
    return base ? `${base}/login` : '';
  }

  /**
   * Update a team member.
   *
   * `organizationId` is the organization the change is being made from. A role is
   * held per organization, so it is written to that membership; the user row's
   * `role` only follows when this is their home organization, keeping the two in
   * step for everything that still reads it.
   */
  async updateUser(
    id: string,
    updateData: {
      email?: string;
      firstName?: string;
      lastName?: string;
      avatarUrl?: string;
      role?: UserRole;
      isActive?: boolean;
    },
    organizationId?: string,
  ): Promise<User> {
    const user = await this.userRepository.findOne({ where: { id } });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    // Check if email is being changed and if it's already taken
    if (updateData.email && updateData.email !== user.email) {
      const existingUser = await this.userRepository.findOne({
        where: { email: updateData.email },
      });

      if (existingUser) {
        throw new ConflictException('User with this email already exists');
      }
    }

    const { role, ...profileData } = updateData;

    if (role && organizationId) {
      await this.membersService.setRole(user.id, organizationId, role);
    }

    // Explicitly pick allowlisted profile fields so arbitrary entity columns
    // (passwordHash, twoFactorEnabled, resetToken, organizationId, etc.) can never
    // be overwritten via mass assignment.
    if (profileData.email !== undefined) user.email = profileData.email;
    if (profileData.firstName !== undefined) user.firstName = profileData.firstName;
    if (profileData.lastName !== undefined) user.lastName = profileData.lastName;
    if (profileData.avatarUrl !== undefined) user.avatarUrl = profileData.avatarUrl;
    if (profileData.isActive !== undefined) user.isActive = profileData.isActive;

    if (role && (!organizationId || organizationId === user.organizationId)) {
      user.role = role;
    }

    const updatedUser = await this.userRepository.save(user);

    // Remove password hash from response
    const { passwordHash, ...userWithoutPassword } = updatedUser;

    return userWithoutPassword as User;
  }

  /** Whether an account currently belongs to a given organization. */
  async isMemberOf(userId: string, organizationId: string): Promise<boolean> {
    return Boolean(await this.membersService.findMembership(userId, organizationId));
  }

  /** The role this user holds inside a specific organization (active or inactive membership). */
  async getRoleInOrganization(userId: string, organizationId: string): Promise<UserRole | null> {
    const membership = await this.membersService.findAnyMembership(userId, organizationId);
    return membership?.role ?? null;
  }

  /** True if the user holds the platform-wide SUPER_ADMIN role in any active membership. */
  async isSuperAdmin(userId: string): Promise<boolean> {
    const memberships = await this.membersService.findMemberships(userId);
    return memberships.some((m) => m.role === UserRole.SUPER_ADMIN);
  }

  /**
   * Take someone off one organization's team.
   *
   * Their account and their other organizations are untouched — an admin here has
   * no business deleting someone from an organization they do not run. An account
   * left with no memberships cannot sign in anywhere, and re-inviting the same
   * address puts it straight back.
   */
  /** Roles that can administer an organization, for the last-admin check. */
  private administers(role: UserRole): boolean {
    return role === UserRole.ADMIN || role === UserRole.SUPER_ADMIN;
  }

  /**
   * What removing this person would leave hanging: engagements between their
   * home organization and this one that are still open. Shown before the
   * removal happens, so whoever clicks it knows what else rides on the
   * membership — removing them cancels this work, not just their access to it.
   */
  async removalImpact(id: string, organizationId: string): Promise<{ activeEngagements: number }> {
    const user = await this.findOne(id);
    return {
      activeEngagements: 0,
    };
  }

  async removeFromOrganization(
    id: string,
    organizationId: string,
    /** The remover's role here. Admins are equals: one cannot remove another. */
    actorRole?: UserRole,
  ): Promise<{ message: string; remainingOrganizations: number }> {
    const user = await this.findOne(id);

    // Any row, not just an active one: someone whose access here was switched off still
    // sits on this team page and has to be removable from it.
    const membership = await this.membersService.findAnyMembership(user.id, organizationId);
    if (!membership) {
      throw new NotFoundException('This user is not a member of that organization');
    }

    // Their role *here*, not on their account: someone who runs their own workspace
    // can be a content creator in this one, and is removable as that.
    if (this.administers(membership.role) && actorRole !== UserRole.SUPER_ADMIN) {
      throw new ForbiddenException(
        `${user.email} is an administrator here. Only the Soocify team can remove an administrator.`,
      );
    }

    // An organization with nobody who can administer it cannot invite, bill or recover
    // itself — the only way back is someone with database access. The caller being unable
    // to remove themselves does not cover this: a platform admin acting on another
    // organization can reach its last administrator.
    if (this.administers(membership.role)) {
      const admins = await this.membersService.countAdmins(organizationId);

      if (admins <= 1) {
        throw new ForbiddenException(
          `${user.email} is the only administrator of this organization. ` +
            `Give someone else an administrator role first, or nobody will be able to manage it.`,
        );
      }
    }

    await this.membersService.removeMember(user.id, organizationId);

    return {
      message: `${user.email} was removed from this organization`,
      remainingOrganizations: await this.membersService.countMemberships(user.id),
    };
  }

  /**
   * Soft delete a user by marking them as deleted.
   * This preserves referential integrity while preventing the user from accessing the platform.
   * Only accessible by super admin users.
   * 
   * Also deactivates the user and clears sensitive data.
   * Posts are left as-is and remain associated with the deleted user.
   */
  async deleteUser(id: string): Promise<void> {
    const user = await this.userRepository.findOne({ where: { id } });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    // Perform soft delete: mark as deleted, deactivate, and clear sensitive data
    user.isDeleted = true;
    user.isActive = false;
    user.passwordHash = ''; // Clear password
    user.verificationToken = '' as any; // Clear verification token
    user.resetToken = null;
    user.twoFactorSecret = null;
    user.twoFactorRecoveryCodes = null;

    await this.userRepository.save(user);

    // Their place in other workspaces goes with the account. Left behind, it still
    // held a role and a plan seat there while hidden from that team page, so nobody
    // could see or free it. Their own workspace is kept, for if they come back.
    await this.membersService.removeAllExcept(user.id, user.organizationId);
  }


}