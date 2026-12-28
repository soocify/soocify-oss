import { createHmac } from 'crypto';
import { ThreadsDeauthService } from './threads-deauth.service';

const secret = 'threads-secret';
const config = { get: (k: string) => ({ THREADS_APP_SECRET: secret, FRONTEND_URL: 'https://soocify.com' } as any)[k] } as any;

function signed(payload: object, key = secret) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = createHmac('sha256', key).update(body).digest('base64url');
  return `${sig}.${body}`;
}

function setup() {
  const manager = { query: jest.fn(async (sql: string) => (sql.startsWith('SELECT') ? [{ id: 'a1' }] : [])) };
  const saved: any[] = [];
  const repo = { create: (x: any) => x, save: jest.fn(async (x: any) => saved.push(x)), findOne: jest.fn() };
  const dataSource = {
    query: jest.fn().mockResolvedValue([[], 1]),
    transaction: (fn: any) => fn(manager),
    getRepository: () => repo,
  } as any;
  return { svc: new ThreadsDeauthService(config, dataSource), dataSource, manager, saved, repo };
}

describe('ThreadsDeauthService', () => {
  it('accepts a request signed with the Threads app secret', () => {
    const { svc } = setup();
    expect(svc.parseSignedRequest(signed({ user_id: 42, algorithm: 'HMAC-SHA256' })).user_id).toBe('42');
  });

  it('refuses a wrong signature, a tampered payload, or nothing', () => {
    const { svc } = setup();
    expect(() => svc.parseSignedRequest(signed({ user_id: '1' }, 'other'))).toThrow();
    const [sig] = signed({ user_id: '1' }).split('.');
    const forged = Buffer.from(JSON.stringify({ user_id: '999' })).toString('base64url');
    expect(() => svc.parseSignedRequest(`${sig}.${forged}`)).toThrow();
    expect(() => svc.parseSignedRequest(undefined)).toThrow();
  });

  it('uninstall marks the account for reconnect and wipes its token', async () => {
    const { svc, dataSource } = setup();
    expect(await svc.uninstall(signed({ user_id: '777' }))).toEqual({ accounts: 1 });
    const [sql, params] = dataSource.query.mock.calls[0];
    expect(sql).toMatch(/needs_reconnect = true/);
    expect(sql).toMatch(/access_token = ''/);
    expect(params[0]).toBe('777');
  });

  it('delete removes Threads inbox data, clears the profile and returns a status link', async () => {
    const { svc, manager, saved } = setup();
    const result = await svc.deleteData(signed({ user_id: '777' }));
    const sqls = manager.query.mock.calls.map((c: any[]) => c[0]);
    expect(sqls.some((q: string) => q.startsWith('DELETE FROM inbox_threads'))).toBe(true);
    expect(sqls.some((q: string) => /profile_image_url = NULL/.test(q))).toBe(true);
    expect(result.url).toBe(`https://soocify.com/data-deletion?code=${result.confirmation_code}`);
    expect(saved[0].key).toBe(`data_deletion:${result.confirmation_code}`);
  });
});
