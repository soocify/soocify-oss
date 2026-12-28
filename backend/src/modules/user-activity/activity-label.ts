/**
 * Turns a recorded route into something a person would recognise.
 *
 * The table stores the method and path because that is what an interceptor can
 * know reliably, but "POST auth/login" is a developer's sentence, not an
 * account holder's. Everything reaching the client goes through here first.
 *
 * Unmapped routes fall back to a generated phrase rather than the raw path, so
 * an endpoint added later reads as "Updated a social account" instead of
 * leaking the route into somebody's activity list.
 */

export type ActivityCategory =
  | 'security'
  | 'posts'
  | 'accounts'
  | 'media'
  | 'billing'
  | 'workspace'
  | 'other';

export interface ActivityDescription {
  title: string;
  category: ActivityCategory;
}

const s = (title: string): ActivityDescription => ({ title, category: 'security' });
const p = (title: string): ActivityDescription => ({ title, category: 'posts' });
const a = (title: string): ActivityDescription => ({ title, category: 'accounts' });
const m = (title: string): ActivityDescription => ({ title, category: 'media' });
const b = (title: string): ActivityDescription => ({ title, category: 'billing' });
const w = (title: string): ActivityDescription => ({ title, category: 'workspace' });

/** Keyed by `METHOD path`, with the global prefix already stripped. */
const EXACT: Record<string, ActivityDescription> = {
  // ---- signing in and account security ----
  'POST auth/login': s('Signed in'),
  'POST auth/logout': s('Signed out'),
  'POST auth/refresh': s('Session renewed'),
  'POST auth/register': s('Created your account'),
  'POST auth/register/request-otp': s('Requested a verification code'),
  'POST auth/register/verify-otp': s('Verified your email and created your account'),
  'POST auth/change-password': s('Changed your password'),
  'POST auth/forgot-password': s('Requested a password reset'),
  'POST auth/reset-password': s('Reset your password'),
  'PATCH auth/security-settings': s('Updated your security settings'),
  'POST auth/2fa/setup': s('Started two-factor setup'),
  'POST auth/2fa/enable': s('Turned on two-factor authentication'),
  'POST auth/2fa/disable': s('Turned off two-factor authentication'),
  'DELETE auth/sessions/others': s('Signed out all other devices'),
  'DELETE auth/sessions/:id': s('Signed out a device'),
  'POST auth/switch-organization': w('Switched workspace'),

  // ---- posts ----
  'POST posts': p('Created a post'),
  'POST posts/schedule': p('Scheduled a post'),
  'PATCH posts/scheduled/:postId': p('Edited a scheduled post'),
  'DELETE posts/scheduled/:postId': p('Deleted a scheduled post'),
  'PATCH posts/:postId': p('Edited a post'),
  'POST posts/:postId/publish': p('Published a post'),
  'POST posts/:postId/submit-approval': p('Sent a post for approval'),
  'POST posts/:postId/approve': p('Approved a post'),
  'POST posts/:postId/reject': p('Rejected a post'),
  'POST posts/:postId/video': p('Added a video to a post'),
  'POST posts/:postId/cancel': p('Cancelled a post'),

  // ---- inbox leads ----
  'POST inbox/leads': w('Added a lead'),
  'POST inbox/threads/:id/lead': w('Saved a conversation as a lead'),
  'PATCH inbox/leads/:id': w('Updated a lead'),
  'DELETE inbox/leads/:id': w('Deleted a lead'),
  'GET inbox/leads/export': w('Downloaded leads'),
  'PATCH inbox/leads/settings': w('Changed lead capture settings'),

  // ---- inbox email ----
  'POST inbox/email/accounts': w('Connected a mailbox'),
  'PATCH inbox/email/accounts/:id': w('Changed a mailbox'),
  'DELETE inbox/email/accounts/:id': w('Disconnected a mailbox'),
  'POST inbox/email/send': w('Sent an email'),
  'POST inbox/email/accounts/:id/import': w('Imported past emails'),
  'DELETE inbox/email/accounts/:id/import': w('Stopped an email import'),
  'POST inbox/email/draft': w('Wrote an email with AI'),

  // ---- connected accounts ----
  'POST social-accounts': a('Connected a social account'),
  'DELETE social-accounts/:id': a('Disconnected a social account'),
  'POST social-accounts/facebook/connect-page': a('Connected a Facebook Page'),
  'POST social-accounts/instagram/via-facebook': a('Connected an Instagram account'),
  'POST social-accounts/instagram/connect-account': a('Connected an Instagram account'),
  'POST social-accounts/instagram/save-selected-account': a('Connected an Instagram account'),
  'POST social-accounts/linkedin/connect-account': a('Connected a LinkedIn account'),
  'POST social-accounts/linkedin/save-selected-account': a('Connected a LinkedIn account'),
  'POST social-accounts/bluesky/connect': a('Connected a Bluesky account'),
  'POST social-accounts/whatsapp/connect': a('Connected WhatsApp'),
  'POST social-accounts/:platform/manual-connect': a('Connected an account manually'),
  'POST social-accounts/:id/refresh': a('Refreshed an account connection'),
  'POST social-accounts/:id/validate': a('Checked an account connection'),
  'POST social-accounts/:id/sync': a('Synced an account'),
  'POST social-accounts/:id/sync-posts': a('Imported posts from an account'),
  'POST social-accounts/sync/all': a('Synced all connected accounts'),
  'POST social-accounts/post': p('Published to a social account'),
  'POST social-accounts/posts/create': p('Published to a social account'),
  'POST social-accounts/snapshot': a('Recorded an account snapshot'),
  'POST social-accounts/:id/snapshot': a('Recorded an account snapshot'),

  // ---- media ----
  'POST media/upload': m('Uploaded a file'),
  'POST media/upload-multiple': m('Uploaded files'),
  'DELETE media/file': m('Deleted a file'),
  'DELETE media/files/:subdir/:filename': m('Deleted a file'),
  'POST media/templates': m('Saved a template'),
  'POST media/templates/:id': m('Updated a template'),
  'DELETE media/templates/:id': m('Deleted a template'),
  'POST media/captions/transcribe': m('Generated captions'),
  'POST media/captions/translate': m('Translated captions'),
  'POST media/captions/burn': m('Added captions to a video'),
  'POST media/video/variants': m('Created video variants'),
  'POST media/video/trim': m('Trimmed a video'),
  'POST media/video/cover': m('Changed a video cover'),
  'POST media/video/filmstrip': m('Generated a video preview'),
  'POST media/stock/import': m('Imported a stock file'),
  'POST media/audio/import': m('Imported audio'),
  'POST media/music': m('Added a music track'),
  'DELETE media/music/:id': m('Removed a music track'),

  // ---- workspace and people ----
  'POST invitations': w('Invited someone to the workspace'),
  'POST organizations': w('Created a workspace'),
  'POST branding': w('Updated branding'),
};

/** Nouns whose plural does not simply lose an "s". */
const SINGULARS: Record<string, string> = {
  categories: 'category',
  'content-categories': 'content category',
  'social-accounts': 'social account',
  media: 'media item',
  analytics: 'analytics',
};

function humaniseResource(segment: string): string {
  if (!segment) return 'item';
  if (SINGULARS[segment]) return SINGULARS[segment];

  const spaced = segment.replace(/-/g, ' ');
  if (spaced.endsWith('ies')) return `${spaced.slice(0, -3)}y`;
  if (spaced.endsWith('s') && !spaced.endsWith('ss')) return spaced.slice(0, -1);
  return spaced;
}

export function describeActivity(method: string, path: string): ActivityDescription {
  const key = `${method} ${path}`;
  const exact = EXACT[key];
  if (exact) return exact;

  const resource = humaniseResource(path.split('/')[0] ?? '');
  const verb = method === 'DELETE' ? 'Deleted' : method === 'POST' ? 'Created' : 'Updated';
  const article = /^[aeiou]/i.test(resource) ? 'an' : 'a';

  const category: ActivityCategory = path.startsWith('auth')
    ? 'security'
    : path.startsWith('posts')
      ? 'posts'
      : path.startsWith('social-accounts')
        ? 'accounts'
        : path.startsWith('media')
          ? 'media'
          : path.startsWith('billing') || path.startsWith('payments')
            ? 'billing'
            : 'other';

  return { title: `${verb} ${article} ${resource}`, category };
}
