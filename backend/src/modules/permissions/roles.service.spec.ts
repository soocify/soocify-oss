import { ForbiddenException } from '@nestjs/common';
import { RolesService } from './roles.service';
import { UserRole } from '../../common/enums';

describe('RolesService.assignToUser safety checks', () => {
  const viewerRole = { id: 'role-viewer', organizationId: 'org', baseRole: UserRole.VIEWER, name: 'Viewer', slug: 'viewer' };
  const advocateRole = { id: 'role-advocate', organizationId: 'org', baseRole: UserRole.VIEWER, name: 'Advocate', slug: 'advocate' };
  const roles: Record<string, any> = { 'role-viewer': viewerRole, 'role-advocate': advocateRole };
  let admins: number;
  let setRole: jest.Mock;
  let checkUserLimit: jest.Mock;
  let service: RolesService;

  beforeEach(() => {
    admins = 1;
    setRole = jest.fn();
    checkUserLimit = jest.fn(async () => undefined);
    service = new RolesService(
      { findOne: jest.fn(async ({ where }) => roles[where.id]) } as any,
      {} as any,
      {} as any,
      {} as any,
      { findOne: jest.fn(async ({ where }) => ({ id: where.id, email: `${where.id}@x.com`, organizationId: 'org' })), save: jest.fn() } as any,
      {} as any,
      {
        findMembership: jest.fn(async (userId: string) => ({
          userId,
          role: userId.startsWith('admin') ? UserRole.ADMIN : UserRole.VIEWER,
          roleId: userId.startsWith('advocate') ? 'role-advocate' : 'role-viewer',
        })),
        countAdmins: jest.fn(async () => admins),
        setRole,
      } as any,
      { emitToOrganization: jest.fn() } as any,
      { get: jest.fn(() => ({ checkUserLimit })) } as any,
    );
    jest.spyOn(service as any, 'accountTypeOf').mockResolvedValue('company');
    jest.spyOn(service as any, 'announce').mockImplementation(() => undefined);
  });

  it('refuses changing your own role', async () => {
    await expect(
      service.assignToUser('admin-1', 'role-viewer', 'org', { id: 'admin-1', role: UserRole.ADMIN }),
    ).rejects.toThrow('You cannot change your own role');
    expect(setRole).not.toHaveBeenCalled();
  });

  it("refuses an admin changing another admin's role", async () => {
    admins = 2;
    await expect(
      service.assignToUser('admin-2', 'role-viewer', 'org', { id: 'admin-1', role: UserRole.ADMIN }),
    ).rejects.toThrow('Only super admins');
    expect(setRole).not.toHaveBeenCalled();
  });

  it('lets an admin change a non-admin', async () => {
    await service.assignToUser('member-1', 'role-viewer', 'org', { id: 'admin-1', role: UserRole.ADMIN });
    expect(setRole).toHaveBeenCalled();
  });

  it('refuses demoting the last administrator', async () => {
    await expect(
      service.assignToUser('admin-1', 'role-viewer', 'org', { id: 'platform', role: UserRole.SUPER_ADMIN }),
    ).rejects.toThrow(ForbiddenException);
    expect(setRole).not.toHaveBeenCalled();
  });

  it('allows demoting an administrator when another remains', async () => {
    admins = 2;
    await service.assignToUser('admin-1', 'role-viewer', 'org', { id: 'platform', role: UserRole.SUPER_ADMIN });
    expect(setRole).toHaveBeenCalled();
  });

  it('needs a free seat to move an Advocate onto another role', async () => {
    await service.assignToUser('advocate-1', 'role-viewer', 'org', { id: 'admin-1', role: UserRole.ADMIN });
    expect(checkUserLimit).toHaveBeenCalledWith('org', 'role-viewer');
    expect(setRole).toHaveBeenCalled();
  });

  it('refuses the move when the plan has no seat left', async () => {
    checkUserLimit.mockRejectedValueOnce(new Error('Your plan covers 5 team members'));
    await expect(
      service.assignToUser('advocate-1', 'role-viewer', 'org', { id: 'admin-1', role: UserRole.ADMIN }),
    ).rejects.toThrow('Your plan covers');
    expect(setRole).not.toHaveBeenCalled();
  });

  it('does not check seats when making someone an Advocate', async () => {
    await service.assignToUser('member-1', 'role-advocate', 'org', { id: 'admin-1', role: UserRole.ADMIN });
    expect(checkUserLimit).not.toHaveBeenCalled();
    expect(setRole).toHaveBeenCalled();
  });
});
