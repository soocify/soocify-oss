import { ForbiddenException } from '@nestjs/common';
import { UserPermissionsService } from './user-permissions.service';
import { UserRole } from '../../common/enums';

describe('UserPermissionsService.assertCanEditAccess', () => {
  const roles: Record<string, UserRole> = { 'admin-2': UserRole.ADMIN, 'member-1': UserRole.VIEWER };
  const service = new UserPermissionsService(
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    { findOne: jest.fn(async ({ where }) => ({ userId: where.userId, role: roles[where.userId] })) } as any,
    {} as any,
    {} as any,
    {} as any,
  );
  const admin = { id: 'admin-1', role: UserRole.ADMIN };

  it('refuses your own permissions', async () => {
    await expect(service.assertCanEditAccess(admin, 'admin-1', 'org')).rejects.toThrow(ForbiddenException);
  });

  it("refuses an admin changing another admin's permissions", async () => {
    await expect(service.assertCanEditAccess(admin, 'admin-2', 'org')).rejects.toThrow('Only super admins');
  });

  it('allows an admin to change a member, and a super admin to change an admin', async () => {
    await expect(service.assertCanEditAccess(admin, 'member-1', 'org')).resolves.toBeUndefined();
    await expect(
      service.assertCanEditAccess({ id: 'platform', role: UserRole.SUPER_ADMIN }, 'admin-2', 'org'),
    ).resolves.toBeUndefined();
  });
});
