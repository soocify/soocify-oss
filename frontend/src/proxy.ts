import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

/**
 * Which pages need a session, and where to send someone who has not got one.
 *
 * That is the whole job now. This used to also route organizations onto their own
 * subdomains, which is where nearly all of its complexity came from: parsing hostnames,
 * deciding what counted as a reserved subdomain, and bouncing people between origins
 * with their tokens in the query string so the session could follow them.
 *
 * Everything is served from one origin instead. The organization a session is acting in
 * comes from the token, and the switcher changes it in place. That removes a class of
 * problems which had nothing to do with the product: sessions invisible across origins,
 * cookies browsers reject on localhost, and access tokens sitting in browser history.
 */

/** Pages that work without a session. */
const PUBLIC_PATHS = [
  '/',
  '/login',
  '/register',
  '/forgot-password',
  '/reset-password',
  '/verify-email',
  '/docs',
  '/api',
  // Where Meta sends someone to check on a data deletion request.
  '/data-deletion',
  // Crawler rules, so a bot is told to stay out rather than sent to sign in.
  '/robots.txt',
  // Answering an invitation. Public because the recipient usually has no account yet:
  // sending them to the login page is a dead end, since there is nothing to log in to
  // until they accept. The token in the URL is the credential.
  '/invitations/',
];

export async function proxy(request: NextRequest) {
  const url = request.nextUrl.clone();
  const { pathname } = url;

  // The access-token cookie expires with the access JWT (7d). The refresh-token cookie
  // lives longer (30d), so treat its presence as "still authenticated" — the client
  // interceptor renews the access token (and its cookie) on the first API 401, avoiding
  // a forced re-login just because the access token lapsed.
  const hasAnyAuth = Boolean(request.cookies.get('token') || request.cookies.get('refreshToken'));

  const isPublicPath = PUBLIC_PATHS.some(path => {
    if (path === pathname) return true;
    // A trailing slash marks a prefix: '/invitations/' covers '/invitations/<token>'.
    return path !== '/' && path.endsWith('/') && pathname.startsWith(path);
  });

  if (isPublicPath || hasAnyAuth) {
    return NextResponse.next();
  }

  // Somewhere to come back to once they have signed in, so a link into the app does not
  // simply evaporate. Relative, because there is only one origin to return to.
  const login = url.clone();
  login.pathname = '/login';
  login.search = '';
  login.searchParams.set('next', `${pathname}${url.search}`);

  return NextResponse.redirect(login);
}

export const config = {
  matcher: [
    /*
     * Match all request paths except for the ones starting with:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     * - public folder
     * - api routes
     * - files served straight from public/ that people download, such as the
     *   packaged browser extension: sending those through the session check
     *   turns a download into an HTML login page saved under a .zip name.
     */
    '/((?!_next/static|_next/image|favicon\\.ico|(?:public|api)(?:/|$)|.*\\.(?:png|jpg|jpeg|gif|svg|zip|webmanifest)$).*)',
  ],
};
