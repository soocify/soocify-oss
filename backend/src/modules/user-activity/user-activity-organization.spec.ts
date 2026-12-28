import { UserActivityService } from './user-activity.service';

describe('UserActivityService workspace view', () => {
  const rows = [
    {
      id: '1', userId: 'u1', method: 'POST', path: 'posts', ipAddress: '1.2.3.4',
      userAgent: 'Chrome', createdAt: new Date('2026-12-25T10:00:00Z'),
      firstName: '=HYPERLINK("evil")', lastName: '', email: 'maya@example.com', avatarUrl: null,
    },
  ];

  function serviceWith(capture: { wheres: any[] }) {
    const qb: any = {
      leftJoin: () => qb, innerJoin: () => qb, select: () => qb, addSelect: () => qb,
      where: (sql: string, p: any) => { capture.wheres.push([sql, p]); return qb; },
      andWhere: (sql: string, p: any) => { capture.wheres.push([sql, p]); return qb; },
      orderBy: () => qb, offset: () => qb, limit: () => qb, groupBy: () => qb, addGroupBy: () => qb,
      clone: () => qb, getCount: async () => rows.length, getRawMany: async () => rows,
    };
    return new UserActivityService({ createQueryBuilder: () => qb } as any);
  }

  it('reads only the given workspace and leaves personal security actions out', async () => {
    const capture = { wheres: [] as any[] };
    const result = await serviceWith(capture).listForOrganization('org-1');
    expect(capture.wheres[0]).toEqual(['activity.organization_id = :organizationId', { organizationId: 'org-1' }]);
    const personal = capture.wheres[1];
    expect(personal[0]).toContain('NOT LIKE');
    expect(Object.values(personal[1])).toEqual(expect.arrayContaining(['auth/2fa%', 'auth/change-password%', 'users/me%']));
    expect(result.data[0]).toMatchObject({ user: { id: 'u1', email: 'maya@example.com' }, ipAddress: '1.2.3.4' });
    expect(result.data[0]).not.toHaveProperty('details');
  });

  it('neutralises spreadsheet formulas in the CSV', async () => {
    const csv = await serviceWith({ wheres: [] }).exportForOrganization('org-1');
    const [header, line] = csv.split('\n');
    expect(header).toContain('"Person"');
    expect(line).toContain(`"'=HYPERLINK(""evil"")"`);
  });
});
