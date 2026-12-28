import { backgroundJobsDecision } from './background-jobs';

describe('backgroundJobsDecision', () => {
  const on = (env: Record<string, string>) => backgroundJobsDecision(env as NodeJS.ProcessEnv).enabled;

  it('keeps jobs on for servers, whatever the database or NODE_ENV', () => {
    expect(on({ DB_HOST: 'db.example.com' })).toBe(true);
    expect(on({ DB_HOST: 'db.example.com', NODE_ENV: 'development' })).toBe(true);
    expect(on({ DB_HOST: 'localhost', NODE_ENV: 'production' })).toBe(true);
  });

  it('turns jobs off for a local dev server on a remote database', () => {
    expect(on({ LOCAL_DEV: '1', DB_HOST: 'db.example.com' })).toBe(false);
  });

  it('keeps jobs on for a local dev server on a local database', () => {
    expect(on({ LOCAL_DEV: '1', DB_HOST: 'localhost' })).toBe(true);
    expect(on({ LOCAL_DEV: '1', DB_HOST: '127.0.0.1' })).toBe(true);
    expect(on({ LOCAL_DEV: '1' })).toBe(true);
  });

  it('lets SCHEDULERS_ENABLED override either way', () => {
    expect(on({ LOCAL_DEV: '1', DB_HOST: 'db.example.com', SCHEDULERS_ENABLED: 'true' })).toBe(true);
    expect(on({ DB_HOST: 'localhost', SCHEDULERS_ENABLED: 'false' })).toBe(false);
  });
});
