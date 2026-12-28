import { BadRequestException } from '@nestjs/common';
import { InvitationsService } from './invitations.service';
import { MembershipStatus } from './entities/organization-member.entity';

/**
 * A deleted account (password wiped, inactive) being invited again: it must sign up
 * again and come back as a working login, without the access it had before.
 */
describe('InvitationsService: inviting a deleted account', () => {
  let deleted: any;
  let invitation: any;
  let members: any;
  let service: InvitationsService;

  beforeEach(() => {
    deleted = {
      id: 'u1',
      email: 'a@b.co',
      organizationId: 'home',
      isDeleted: true,
      isActive: false,
      passwordHash: '',
    };
    invitation = {
      id: 'inv',
      organizationId: 'creator-ws',
      userId: null,
      invitedEmail: 'a@b.co',
      status: MembershipStatus.PENDING,
    };
    members = {
      findPendingByToken: jest.fn(async () => invitation),
      claimInvitation: jest.fn(async (row: any, userId: string) => Object.assign(row, { userId })),
      respondToInvitation: jest.fn(async (row: any) => ({ ...row, status: MembershipStatus.ACCEPTED })),
      retireStaleMemberships: jest.fn(async () => undefined),
    };
    service = new InvitationsService(
      {
        findOne: jest.fn(async ({ where }) =>
          where.email === 'a@b.co' && where.isDeleted !== false ? deleted : null,
        ),
        save: jest.fn(async (row: any) => row),
      } as any,
      {} as any,
      members,
      {} as any,
      {} as any,
      { createInvitedAccount: jest.fn() } as any,
      {} as any,
    );
  });

  it('revives the account with the new password and only the invited access', async () => {
    const result = await service.acceptAsNewUser('t', {
      firstName: 'Aakriti',
      lastName: 'Adh',
      password: 'longenough',
    });

    expect(result.accountCreated).toBe(true);
    expect(deleted).toMatchObject({ isDeleted: false, isActive: true, passwordHash: 'longenough' });
    expect(members.retireStaleMemberships).toHaveBeenCalledWith('u1', {
      homeOrganizationId: 'home',
      invitation,
    });
    expect(members.claimInvitation).toHaveBeenCalledWith(invitation, 'u1');
  });

  it('asks a deleted account to create its login rather than sign in', async () => {
    invitation.userId = 'u1';
    invitation.user = deleted;

    await expect(service.respond('t', true)).rejects.toThrow(BadRequestException);
    expect((await service.preview('t')).needsAccount).toBe(true);
  });
});
