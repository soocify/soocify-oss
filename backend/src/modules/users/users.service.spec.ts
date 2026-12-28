import { ForbiddenException } from '@nestjs/common';
import { UsersService } from './users.service';
import { UserRole } from '../../common/enums';
import { OrganizationMembersService } from '../organizations/organization-members.service';

describe('UsersService.deleteUser', () => {
  it('removes the account from every other workspace, keeping its own', async () => {
    const user: any = { id: 'u1', email: 'a@b.co', organizationId: 'home', isDeleted: false };
    // Active, switched-off and pending rows: all of them hold a seat somewhere.
    const rows = [
      { id: 'm-home', userId: 'u1', organizationId: 'home' },
      { id: 'm-a', userId: 'u1', organizationId: 'company-a', isActive: true },
      { id: 'm-b', userId: 'u1', organizationId: 'company-b', isActive: false },
      { id: 'm-c', userId: 'u1', organizationId: 'creator-c', status: 'pending' },
    ];
    const deleted: string[] = [];
    const members = new OrganizationMembersService(
      {
        find: jest.fn(async () => rows),
        delete: jest.fn(async (ids: string[]) => deleted.push(...ids)),
      } as any,
      {} as any,
    );

    const service = new UsersService(
      { findOne: jest.fn(async () => user), save: jest.fn(async (row: any) => row) } as any,
      {} as any,
      {} as any,
      members,
      {} as any,
      {} as any,
    );

    await service.deleteUser('u1');

    expect(user).toMatchObject({ isDeleted: true, isActive: false, passwordHash: '' });
    expect(deleted).toEqual(['m-a', 'm-b', 'm-c']);
  });
});

describe('UsersService.removeFromOrganization', () => {
  const build = (membership: any) => {
    const removeMember = jest.fn(async () => undefined);
    const service = new UsersService(
      {
        findOne: jest.fn(async () => ({ id: 'u1', email: 'a@b.co', organizationId: 'their-home' })),
      } as any,
      {} as any,
      {} as any,
      {
        findAnyMembership: jest.fn(async () => membership),
        removeMember,
        countAdmins: jest.fn(async () => 2),
        countMemberships: jest.fn(async () => 1),
      } as any,
      {} as any,
      {} as any,
    );
    return { service, removeMember };
  };

  it('removes someone whose access here was already switched off', async () => {
    const { service, removeMember } = build({ role: UserRole.CONTENT_CREATOR, isActive: false });
    await service.removeFromOrganization('u1', 'pace-code', UserRole.ADMIN);
    expect(removeMember).toHaveBeenCalledWith('u1', 'pace-code');
  });

  it('does not let one admin remove another', async () => {
    const { service, removeMember } = build({ role: UserRole.ADMIN, isActive: true });
    await expect(
      service.removeFromOrganization('u1', 'pace-code', UserRole.ADMIN),
    ).rejects.toThrow(ForbiddenException);
    expect(removeMember).not.toHaveBeenCalled();
  });
});
