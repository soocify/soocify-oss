import { InAppNotificationsService } from './in-app-notifications.service';

function setup(opts: {
  members?: string[];
  homeUsers?: string[];
  prefs?: Record<string, Record<string, boolean>>;
}) {
  const saved: any[] = [];
  const repo = {
    create: jest.fn((x) => x),
    save: jest.fn(async (rows: any[]) =>
      rows.map((r, i) => {
        const row = { ...r, id: `n${i}`, createdAt: new Date('2026-12-22T10:00:00Z') };
        saved.push(row);
        return row;
      }),
    ),
    count: jest.fn(async () => 3),
    update: jest.fn(async () => ({ affected: 1 })),
  };
  const users = {
    find: jest.fn(async ({ where }: any) => {
      if (where.id) {
        // the preference lookup
        const ids: string[] = where.id._value ?? where.id.value ?? [];
        return ids.map((id) => ({ id, notificationPreferences: opts.prefs?.[id] ?? null }));
      }
      return (opts.homeUsers ?? []).map((id) => ({ id }));
    }),
  };
  const members = { find: jest.fn(async () => (opts.members ?? []).map((userId) => ({ userId }))) };
  const gateway = { emitNotification: jest.fn(), emitNotificationsRead: jest.fn() };
  const service = new InAppNotificationsService(repo as any, users as any, members as any, gateway as any);
  return { service, saved, gateway, repo };
}

describe('InAppNotificationsService', () => {
  it('stores one row per member and pushes each to that person', async () => {
    const { service, saved, gateway } = setup({ members: ['u1', 'u2'], homeUsers: ['u2', 'u3'] });
    await service.notify({ organizationId: 'o1', audience: 'members', type: 'post_failed', title: 'Failed' });

    expect(saved.map((r) => r.userId).sort()).toEqual(['u1', 'u2', 'u3']);
    expect(gateway.emitNotification).toHaveBeenCalledTimes(3);
    expect(gateway.emitNotification).toHaveBeenCalledWith('u1', expect.objectContaining({ title: 'Failed', readAt: null }));
  });

  it('leaves out whoever caused it and anyone who turned that event off', async () => {
    const { service, saved } = setup({
      members: ['u1', 'u2', 'u3'],
      prefs: { u3: { postPublished: false } },
    });
    await service.notify({
      organizationId: 'o1',
      audience: 'members',
      type: 'post_published',
      title: 'Live',
      exceptUserId: 'u1',
    });
    expect(saved.map((r) => r.userId)).toEqual(['u2']);
  });

  it('never throws, so a notification cannot fail the action behind it', async () => {
    const { service, repo } = setup({ members: ['u1'] });
    repo.save.mockRejectedValueOnce(new Error('db down'));
    await expect(
      service.notify({ organizationId: 'o1', audience: 'members', type: 'post_failed', title: 'x' }),
    ).resolves.toBeUndefined();
  });

  it('marking read pushes the new count to the person\'s other tabs', async () => {
    const { service, gateway } = setup({});
    const res = await service.markAllRead('u1', 'o1');
    expect(res).toEqual({ unreadCount: 3 });
    expect(gateway.emitNotificationsRead).toHaveBeenCalledWith('u1', { organizationId: 'o1', unreadCount: 3 });
  });
});
