import { ForbiddenException } from '@nestjs/common';
import { OrganizationMembersService } from './organization-members.service';
import { AccountType, UserRole } from '../../common/enums';

describe('OrganizationMembersService: roles in a creator workspace', () => {
  const save = jest.fn(async (row: any) => row);
  let membership: any;
  const service = new OrganizationMembersService(
    {
      findOne: jest.fn(async () => membership),
      manager: { getRepository: () => ({ findOne: async () => ({ id: 'role-row' }) }) },
      create: jest.fn((row: any) => ({ ...row })),
      save,
      createQueryBuilder: () => {
        const qb: any = { where: () => qb, andWhere: () => qb, getOne: async () => null };
        return qb;
      },
    } as any,
    {
      findOne: jest.fn(async ({ where }) => ({
        id: where.id,
        accountType: where.id === 'creator' ? AccountType.CREATOR : AccountType.COMPANY,
      })),
    } as any,
  );

  beforeEach(() => {
    save.mockClear();
    membership = null;
  });

  it('only invites Content Creators and Viewers', async () => {
    await expect(service.inviteMember('u', 'creator', UserRole.ADMIN, null, 'owner')).rejects.toThrow(
      ForbiddenException,
    );
    await expect(service.inviteEmail('a@b.co', 'creator', UserRole.MANAGER, null, 'owner')).rejects.toThrow(
      ForbiddenException,
    );
    await expect(
      service.inviteMember('u', 'creator', UserRole.CONTENT_CREATOR, null, 'owner'),
    ).resolves.toBeDefined();
    await expect(service.inviteEmail('a@b.co', 'creator', UserRole.VIEWER, null, 'owner')).resolves.toBeDefined();
  });

  it('does not let anyone be promoted to admin there, but leaves companies alone', async () => {
    membership = { userId: 'u', organizationId: 'creator', role: UserRole.VIEWER };
    await expect(service.setRole('u', 'creator', UserRole.ADMIN)).rejects.toThrow(ForbiddenException);

    // Saving an existing admin with the role they already have is not a promotion.
    membership = { userId: 'owner', organizationId: 'creator', role: UserRole.ADMIN };
    await expect(service.setRole('owner', 'creator', UserRole.ADMIN)).resolves.toBeDefined();

    membership = { userId: 'u', organizationId: 'company', role: UserRole.VIEWER };
    await expect(service.setRole('u', 'company', UserRole.ADMIN)).resolves.toBeDefined();
  });
});
