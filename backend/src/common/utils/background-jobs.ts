/**
 * Whether this process runs background jobs: the cron schedulers (publishing, token
 * refresh, inbox sync, analytics) and the work some services start at boot.
 *
 * A developer's machine pointed at the shared (production) database must not run
 * them. Two processes refreshing the same OAuth tokens break X's single-use refresh
 * tokens (and others), with different app credentials every refresh fails outright,
 * and boot-time clean-ups would mark posts production is publishing as failed.
 *
 * The local dev commands (`start:dev`, `start:debug`) set LOCAL_DEV=1. Production
 * never runs them, so production always keeps its jobs whatever else its env says.
 *
 *   SCHEDULERS_ENABLED=true|false   always wins (e.g. to test a scheduler locally)
 *   LOCAL_DEV=1 + remote DB_HOST    off
 *   anything else                   on
 */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', 'postgres', 'db', 'host.docker.internal']);

export interface BackgroundJobsDecision {
  enabled: boolean;
  reason: string;
}

export function backgroundJobsDecision(env: NodeJS.ProcessEnv = process.env): BackgroundJobsDecision {
  const explicit = env.SCHEDULERS_ENABLED?.trim().toLowerCase();
  if (explicit === 'true' || explicit === '1') {
    return { enabled: true, reason: 'SCHEDULERS_ENABLED is set' };
  }
  if (explicit === 'false' || explicit === '0') {
    return { enabled: false, reason: 'SCHEDULERS_ENABLED=false' };
  }

  const localDev = env.LOCAL_DEV === '1' || env.LOCAL_DEV === 'true';
  const dbHost = (env.DB_HOST || 'localhost').trim().toLowerCase();
  if (localDev && !LOCAL_HOSTS.has(dbHost)) {
    return {
      enabled: false,
      reason:
        'local dev server on a remote database: production runs the jobs ' +
        '(set SCHEDULERS_ENABLED=true to run them here anyway)',
    };
  }
  return { enabled: true, reason: localDev ? 'local dev server on a local database' : 'server' };
}

export const backgroundJobsEnabled = (env: NodeJS.ProcessEnv = process.env): boolean =>
  backgroundJobsDecision(env).enabled;
