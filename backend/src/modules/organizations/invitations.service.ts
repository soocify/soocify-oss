import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { UserRole } from '../../common/enums';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { getErrorMessage } from '../../common/utils';
import { MailService } from '../mail/mail.service';
import { User } from '../users/entities/user.entity';
import { UserSession } from '../users/entities/user-session.entity';
import { Role } from '../permissions/entities/role.entity';
import { assertCanGrantRole } from '../../common/authorization/role-rank';
import { MembershipStatus, OrganizationMember } from './entities/organization-member.entity';
import { OrganizationMembersService } from './organization-members.service';
import { InvitedAccountsService } from './invited-accounts.service';
import { SubscriptionLimitsService } from '../subscriptions/subscription-limits.service';

/**
 * Answering an invitation, and telling the person who sent it.
 *
 * Separate from OrganizationMembersService because answering is a conversation between
 * two people — it sends mail, and it is reachable without a session — while membership
 * itself is plain data. Keeping the mail out of the data layer means a failed send cannot
 * lose somebody's answer.
 */
@Injectable()
export class InvitationsService {
  private readonly logger = new Logger(InvitationsService.name);

  constructor(
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    @InjectRepository(Role)
    private readonly roleRepository: Repository<Role>,
    private readonly members: OrganizationMembersService,
    private readonly mailService: MailService,
    private readonly config: ConfigService,
    private readonly accounts: InvitedAccountsService,
    private readonly subscriptionLimits: SubscriptionLimitsService,
  ) {}

  /**
   * Invite an address, whether or not it has an account.
   *
   * Only the address and the role are needed. When there is no account the invitation
   * stands on its own until accepted; when there is, it is attached to that account
   * straight away so accepting is one click.
   */
  async invite(input: {
    email: string;
    role: UserRole;
    /** The organization's own role row, when the inviter picked a specific one. */
    roleId?: string;
    organizationId: string;
    invitedByUserId: string;
    /** The role the person doing the inviting holds. Nothing above it may be granted. */
    invitedByRole: UserRole;
    invitedByName?: string;
  }) {
    const email = input.email.trim().toLowerCase();

    if (!email) {
      throw new BadRequestException('An email address is required');
    }

    // A deleted account counts as no account: its password was wiped, so "accept with
    // your existing login" could only end at a sign-in that fails. Invited as a new
    // address instead, they choose a password and the account is revived on accepting.
    //
    // So does an account nobody has proved the address of. Anyone can type an address
    // into a signup form; attaching the invitation to that account would let whoever
    // typed it accept on the real owner's behalf. Invited as a new address, the
    // person who opens the emailed link claims it (see acceptAsNewUser).
    const foundUser = await this.userRepository.findOne({ where: { email, isDeleted: false } });
    const existingUser = foundUser?.isVerified ? foundUser : null;

    // The chosen role wins. Looking it up from the enum instead is only a fallback for
    // callers that send no id, and it cannot tell a custom role from the built-in one
    // it is based on — which is how "Social Editor" used to arrive as Content Creator.
    const chosenRole = await this.roleFor(input.roleId, input.organizationId);

    // When a role row was named, its own base_role is the answer — never the enum sent
    // alongside it. Trusting both let the two disagree: a manager could pass
    // `role: manager` past the caller's check while pointing `roleId` at Administrator,
    // and every permission lookup follows the row, not the enum.
    const role = chosenRole ? (chosenRole.baseRole as UserRole) : input.role;

    // Nobody hands out more access than they hold, whichever way the role arrived. This
    // is the check the invite path never had: `role` comes from the request body, so
    // without it an administrator could invite an address of their own as super_admin
    // and come back as the platform operator.
    const organization = await this.members.findOrganization(input.organizationId);
    assertCanGrantRole(role, input.invitedByRole, organization?.accountType);

    // The plan's seat allowance. Checked here, not just on `UsersService.inviteUser`
    // (which this endpoint never calls) — otherwise a 1-seat plan invited without limit.
    const roleId =
      chosenRole?.id ?? (await this.members.findRoleFor(input.organizationId, role));

    // Advocates take no seat, so the role decides whether one is needed.
    await this.subscriptionLimits.checkUserLimit(input.organizationId, roleId);

    if (existingUser) {
      const membership = await this.members.findMembership(
        existingUser.id,
        input.organizationId,
      );

      if (membership?.status === MembershipStatus.ACCEPTED) {
        throw new ConflictException('This person is already a member of your organization');
      }
    }

    const invitation = existingUser
      ? await this.members.inviteMember(
          existingUser.id,
          input.organizationId,
          role,
          roleId,
          input.invitedByUserId,
        )
      : await this.members.inviteEmail(
          email,
          input.organizationId,
          role,
          roleId,
          input.invitedByUserId,
        );

    await this.sendInvitationEmail({
      to: email,
      token: invitation.invitationToken!,
      organizationName: organization?.name ?? 'an organization',
      roleName: String(role).replace(/_/g, ' '),
      invitedByName: input.invitedByName,
      hasAccount: Boolean(existingUser),
    });

    return {
      email,
      status: invitation.status,
      hasAccount: Boolean(existingUser),
      message: existingUser
        ? `Invitation sent to ${email}. They can accept with their existing login.`
        : `Invitation sent to ${email}. They will choose their name and password when they accept.`,
    };
  }

  /**
   * Send an invitation again, with a fresh link.
   *
   * Addressed by the membership id, because an invitation to someone with no
   * account yet has no user to address it by — which is what made the old
   * `/users/:id/resend-invitation` answer "User not found" for exactly the rows
   * that most need re-sending.
   *
   * The previous link stops working. A new token is issued rather than the existing one
   * being given a later date, because re-sending usually means the first link went
   * astray — forwarded, sitting in a shared inbox, or caught in a mail gateway's logs.
   * Extending the one already out there would leave every copy of it live. Each re-send
   * therefore leaves exactly one usable link, the most recent, with the window starting
   * again from now.
   */
  async resend(input: {
    membershipId: string;
    organizationId: string;
    invitedByName?: string;
  }) {
    const invitation = await this.members.findPendingById(
      input.membershipId,
      input.organizationId,
    );

    if (!invitation) {
      throw new NotFoundException('No pending invitation with that id');
    }

    const email = invitation.invitedEmail || invitation.user?.email;

    if (!email) {
      throw new BadRequestException('This invitation has no address to send to');
    }

    const refreshed = await this.members.refreshInvitation(invitation);
    const organization = await this.members.findOrganization(input.organizationId);

    await this.sendInvitationEmail({
      to: email,
      token: refreshed.invitationToken!,
      organizationName: organization?.name ?? 'an organization',
      roleName: String(refreshed.role).replace(/_/g, ' '),
      invitedByName: input.invitedByName,
      hasAccount: Boolean(invitation.userId) && !invitation.user?.isDeleted,
    });

    return {
      email,
      invitationExpiresAt: refreshed.invitationExpiresAt,
      message: `Invitation re-sent to ${email}`,
    };
  }

  /**
   * Accept an invitation that has no account behind it yet.
   *
   * Creates the person's account from what they supply, gives them their own workspace,
   * and attaches them to the inviting organization. The personal workspace matters: an
   * account whose only membership belongs to somebody else has nowhere of its own to go
   * if that membership is ever removed.
   */
  async acceptAsNewUser(
    token: string,
    details: { firstName: string; lastName: string; password: string },
  ) {
    const invitation = await this.members.findPendingByToken(token);

    if (!invitation) {
      throw new NotFoundException('This invitation is no longer valid. It may have already been answered.');
    }

    // Already claimed but still pending: a previous attempt created the account and then
    // failed before recording the answer. Finish it rather than dead-ending someone whose
    // account exists but whose membership never activated.
    if (invitation.userId) {
      const owner = await this.userRepository.findOne({ where: { id: invitation.userId } });

      if (owner?.isDeleted) {
        await this.reviveDeletedAccount(owner, details, invitation);
        const finished = await this.members.respondToInvitation(invitation, true);
        await this.notifyInviter(invitation, true);

        return { status: finished.status, accountCreated: true, email: owner.email };
      }

      if (owner && owner.email.toLowerCase() === (invitation.invitedEmail || owner.email).toLowerCase()) {
        if (!owner.isVerified) {
          await this.claimUnverifiedAccount(owner, details);
        }
        const finished = await this.members.respondToInvitation(invitation, true);
        await this.notifyInviter(invitation, true);

        return { status: finished.status, accountCreated: false, email: owner.email };
      }

      throw new BadRequestException('This invitation already belongs to an account. Sign in to accept it.');
    }

    const email = (invitation.invitedEmail || '').toLowerCase();
    const firstName = (details.firstName || '').trim();
    const lastName = (details.lastName || '').trim();

    if (!firstName || !lastName) {
      throw new BadRequestException('Please give your first and last name');
    }

    if (!details.password || details.password.length < 8) {
      throw new BadRequestException('Choose a password of at least 8 characters');
    }

    // Somebody may have signed up between the invitation being sent and answered.
    const alreadyRegistered = await this.userRepository.findOne({ where: { email } });

    if (alreadyRegistered?.isDeleted) {
      await this.reviveDeletedAccount(alreadyRegistered, details, invitation);
      await this.members.claimInvitation(invitation, alreadyRegistered.id);
      const updated = await this.members.respondToInvitation(invitation, true);
      await this.notifyInviter(invitation, true);

      return { status: updated.status, accountCreated: true, email };
    }

    if (alreadyRegistered) {
      // An account nobody proved the address of may have been made by someone else
      // entirely. Whoever holds this link does control the inbox, so the account
      // becomes theirs, starting from the details they give now.
      if (!alreadyRegistered.isVerified) {
        await this.claimUnverifiedAccount(alreadyRegistered, details);
      }
      await this.members.claimInvitation(invitation, alreadyRegistered.id);
      const updated = await this.members.respondToInvitation(invitation, true);
      await this.notifyInviter(invitation, true);

      return { status: updated.status, accountCreated: false, email };
    }

    const user = await this.accounts.createInvitedAccount({
      email,
      firstName,
      lastName,
      password: details.password,
    });

    await this.members.claimInvitation(invitation, user.id);
    const updated = await this.members.respondToInvitation(invitation, true);
    await this.notifyInviter(invitation, true);

    return { status: updated.status, accountCreated: true, email };
  }

  /**
   * Bring a deleted account back for someone accepting an invitation to it.
   *
   * Deleting wiped the password, so it is set from what they choose now (hashed by
   * the entity's update hook). Access it held when it was deleted does not come back
   * with it: only its own workspace and this invitation. Any other workspace has to
   * invite them again.
   */
  private async reviveDeletedAccount(
    user: User,
    details: { firstName: string; lastName: string; password: string },
    invitation: OrganizationMember,
  ): Promise<void> {
    const firstName = (details.firstName || '').trim();
    const lastName = (details.lastName || '').trim();
    if (!firstName || !lastName) {
      throw new BadRequestException('Please give your first and last name');
    }
    if (!details.password || details.password.length < 8) {
      throw new BadRequestException('Choose a password of at least 8 characters');
    }

    user.firstName = firstName;
    user.lastName = lastName;
    user.passwordHash = details.password;
    user.isDeleted = false;
    user.isActive = true;
    user.mustChangePassword = false;
    // They proved the address by opening the invitation sent to it.
    user.isVerified = true;
    await this.userRepository.save(user);

    await this.members.retireStaleMemberships(user.id, {
      homeOrganizationId: user.organizationId,
      invitation,
    });
  }

  /**
   * Hand an unverified account to the person who has just proved the address by
   * opening the invitation sent to it. Everything set up before that proof — the
   * password, two-factor, any signed-in device — could belong to someone who only
   * typed the address, so it is replaced or revoked (as Google sign-in does).
   */
  private async claimUnverifiedAccount(
    user: User,
    details: { firstName: string; lastName: string; password: string },
  ): Promise<void> {
    const firstName = (details.firstName || '').trim();
    const lastName = (details.lastName || '').trim();
    if (!firstName || !lastName) {
      throw new BadRequestException('Please give your first and last name');
    }
    if (!details.password || details.password.length < 8) {
      throw new BadRequestException('Choose a password of at least 8 characters');
    }

    user.firstName = firstName;
    user.lastName = lastName;
    user.passwordHash = details.password; // hashed by the entity hook
    user.isVerified = true;
    user.mustChangePassword = false;
    user.invitationExpiresAt = null;
    user.twoFactorEnabled = false;
    user.twoFactorSecret = null;
    user.twoFactorRecoveryCodes = null;
    user.twoFactorFailedAttempts = 0;
    user.twoFactorLockedUntil = null;
    user.resetToken = null;
    user.resetTokenExpires = null;
    await this.userRepository.save(user);

    await this.userRepository.manager.delete(UserSession, { userId: user.id });
  }

  /** A role row, but only if it really belongs to this organization. */
  private async roleFor(roleId: string | undefined, organizationId: string): Promise<Role | null> {
    if (!roleId) return null;

    const role = await this.roleRepository.findOne({ where: { id: roleId, organizationId } });

    if (!role) {
      throw new BadRequestException('That role does not belong to your organization');
    }

    return role;
  }

  /** The invitation email: a link, and no password. */
  private async sendInvitationEmail(input: {
    to: string;
    token: string;
    organizationName: string;
    roleName: string;
    invitedByName?: string;
    hasAccount: boolean;
  }): Promise<void> {
    const base = (this.config.get<string>('FRONTEND_URL') || '').replace(/\/+$/, '');

    try {
      await this.mailService.sendTemplate({
        to: input.to,
        subject: `You have been invited to join ${input.organizationName} on Soocify`,
        template: 'invitation-link',
        data: {
          heading: `Join ${input.organizationName}`,
          preheader: `${input.invitedByName ?? 'Someone'} invited you to ${input.organizationName}`,
          invitedByName: input.invitedByName,
          organizationName: input.organizationName,
          roleName: input.roleName,
          hasAccount: input.hasAccount,
          acceptUrl: `${base}/invitations/${input.token}`,
        },
      });
    } catch (error) {
      // The invitation exists either way; it can be re-sent. Failing the request would
      // suggest nothing happened, which is not true.
      this.logger.warn(`Could not send the invitation email: ${getErrorMessage(error)}`);
    }
  }

  /**
   * What an invitation link points at, before anyone commits to an answer.
   *
   * Public: the recipient may not be signed in, and may not even have decided whether to
   * be. Only what they need to recognise the invitation is returned — never the id of
   * anyone involved.
   */
  async preview(token: string) {
    const invitation = await this.members.findPendingByToken(token);

    if (!invitation) {
      throw new NotFoundException('This invitation is no longer valid. It may have already been answered.');
    }

    // Who sent it, so the recipient can place the invitation. Their name only — never
    // their id, and the address only because it is the one thing that distinguishes two
    // colleagues with the same name.
    let invitedBy: { name: string | null; email: string | null } | null = null;

    if (invitation.invitedByUserId) {
      const inviter = await this.userRepository.findOne({
        where: { id: invitation.invitedByUserId },
      });

      if (inviter) {
        invitedBy = {
          name: [inviter.firstName, inviter.lastName].filter(Boolean).join(' ') || null,
          email: inviter.email ?? null,
        };
      }
    }

    return {
      organizationName: invitation.organization?.name ?? 'an organization',
      role: invitation.role,
      invitedAt: invitation.invitedAt,
      invitedBy,
      // The address it was sent to, so the recipient can confirm it is really for them.
      email: invitation.user?.email ?? invitation.invitedEmail ?? null,
      // Whether accepting needs an account to be created first.
      // A deleted account has no password left, so it signs up again too.
      // So does an unverified one: accepting claims it with the details given then.
      needsAccount:
        !invitation.userId || Boolean(invitation.user?.isDeleted) || invitation.user?.isVerified === false,
    };
  }

  /** Accept or decline, then tell the sender either way. */
  async respond(token: string, accepted: boolean) {
    const invitation = await this.members.findPendingByToken(token);

    if (!invitation) {
      throw new NotFoundException('This invitation is no longer valid. It may have already been answered.');
    }

    // Accepting into an account nobody can sign in to would only end at "invalid
    // credentials". The accept page offers the create-account form instead.
    // The same for an account nobody has proved the address of: accepting must go
    // through the create-account form, which claims the account for the link holder.
    if (accepted && invitation.user && (invitation.user.isDeleted || !invitation.user.isVerified)) {
      throw new BadRequestException('Create your account to accept this invitation.');
    }

    const updated = await this.members.respondToInvitation(invitation, accepted);
    await this.notifyInviter(invitation, accepted);

    return {
      status: updated.status,
      organizationName: invitation.organization?.name ?? null,
      message: accepted
        ? `You have joined ${invitation.organization?.name ?? 'the organization'}.`
        : 'Invitation declined.',
    };
  }

  /** The same answer, given from inside the app by the signed-in invitee. */
  async respondAsUser(userId: string, membershipId: string, accepted: boolean) {
    const pending = await this.members.findPendingForUser(userId);
    const invitation = pending.find(member => member.id === membershipId);

    if (!invitation) {
      throw new BadRequestException('No pending invitation to answer');
    }

    const updated = await this.members.respondToInvitation(invitation, accepted);
    await this.notifyInviter(invitation, accepted);

    return { status: updated.status, organizationName: invitation.organization?.name ?? null };
  }

  /**
   * Tell whoever sent the invitation what happened.
   *
   * Never throws. The answer is already recorded; failing the request because an email
   * bounced would leave the invitee thinking their decision did not register, and the
   * decision is the part that matters.
   */
  private async notifyInviter(invitation: OrganizationMember, accepted: boolean): Promise<void> {
    if (!invitation.invitedByUserId) return;

    try {
      const inviter = await this.userRepository.findOne({
        where: { id: invitation.invitedByUserId },
      });

      if (!inviter?.email) return;

      const invitee = invitation.user;
      const inviteeName =
        [invitee?.firstName, invitee?.lastName].filter(Boolean).join(' ') ||
        invitee?.email ||
        'Someone you invited';

      const organizationName = invitation.organization?.name ?? 'your organization';
      const verb = accepted ? 'accepted' : 'declined';

      await this.mailService.sendTemplate({
        to: inviter.email,
        subject: `${inviteeName} ${verb} your invitation to ${organizationName}`,
        template: 'invitation-answered',
        data: {
          heading: `${inviteeName} ${verb} your invitation`,
          preheader: `${inviteeName} ${verb} joining ${organizationName}`,
          inviterName: inviter.firstName,
          inviteeName,
          inviteeEmail: invitee?.email ?? null,
          organizationName,
          accepted,
          roleName: String(invitation.role).replace(/_/g, ' '),
        },
      });
    } catch (error) {
      this.logger.warn(
        `Could not notify the inviter about a ${accepted ? 'accepted' : 'declined'} invitation: ${getErrorMessage(error)}`,
      );
    }
  }
}
