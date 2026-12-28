'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { Alert, Button, IconButton, Input, Loading } from '@/components/ui';
import { Visibility, VisibilityOff } from '@/components/icons';
import { CheckCircle as CheckCircleIcon } from '@/components/icons';
import { SwitchAccount as SwitchAccountIcon } from '@/components/icons';
import { Logout as LogoutIcon } from '@/components/icons';
import { Groups as GroupsIcon } from '@/components/icons';
import api from '@/services/api';
import { getSession, getUser, signOut } from '@/services/auth';

/** The same mark the sign-in and registration pages carry, so this reads as Soocify. */
function Brand() {
  return (
    <div className="mb-6 flex items-center justify-center gap-3">
      <span className="flex size-10 items-center justify-center rounded-lg bg-brand text-2xl font-bold text-white shadow-md">
        S
      </span>
      <p className="text-lg font-bold text-text">Soocify</p>
    </div>
  );
}

interface InvitationPreview {
  organizationName: string;
  role: string;
  invitedAt: string;
  email: string | null;
  /** Who sent it, so the recipient can place the invitation. */
  invitedBy: { name: string | null; email: string | null } | null;
  /** Whether accepting has to create an account first. */
  needsAccount: boolean;
}

/**
 * Answering an invitation from the link in the email.
 *
 * Deliberately outside every layout that requires a session. Whoever opens this may have
 * no account at all — that is the ordinary case — so sending them to the login page,
 * which is what happened while this route did not exist, is a dead end: there is nothing
 * for them to log in to yet.
 *
 * The token in the URL is the credential. It names exactly one invitation and is cleared
 * once answered, so the link cannot be replayed.
 */
export default function InvitationPage() {
  const router = useRouter();
  const params = useParams<{ token: string }>();
  const token = params?.token as string;

  const [loading, setLoading] = useState(true);
  const [invitation, setInvitation] = useState<InvitationPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState<'accepted' | 'declined' | null>(null);

  const [details, setDetails] = useState({ firstName: '', lastName: '', password: '' });
  const [showPassword, setShowPassword] = useState(false);

  // Whoever this browser is currently signed in as, which may well not be the person
  // the invitation was sent to — a link forwarded to a colleague, or a shared machine.
  const [signedInAs, setSignedInAs] = useState<string | null>(null);

  useEffect(() => {
    // localStorage is per-origin, and this page is on the apex domain while a signed-in
    // session lives on that organization's subdomain — so the stored user is usually
    // invisible here, which is why opening someone else's link showed no warning at all.
    // The token cookie is set on the parent domain, so asking the API who it belongs to
    // is the only reading that works from both.
    const stored = getUser()?.email ?? null;

    if (stored) {
      setSignedInAs(stored);
      return;
    }

    // No stored user, but a token may still be readable from the shared cookie. Asking
    // the API who it belongs to is the only way to know; skipping the call when there is
    // no token at all keeps an anonymous visit — the ordinary case — free of a 401.
    if (!getSession()) {
      setSignedInAs(null);
      return;
    }

    api
      .getMe()
      .then(({ data }) => setSignedInAs(data?.email ?? data?.user?.email ?? null))
      .catch(() => setSignedInAs(null));
  }, []);

  const load = useCallback(async () => {
    if (!token) return;

    try {
      setLoading(true);
      setError(null);

      const { data } = await api.previewInvitation(token);
      setInvitation(data);
    } catch (err: any) {
      setError(
        err?.response?.data?.message ||
          'This invitation is no longer valid. It may have already been answered.',
      );
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    load();
  }, [load]);

  const roleName = invitation ? String(invitation.role).replace(/_/g, ' ') : '';

  /**
   * Signed in, but as somebody else.
   *
   * This matters because the token, not the session, decides who joins: accepting here
   * would add the invited person to the organization while telling the person actually
   * sitting at the browser that *they* had joined. Neither of them would be right.
   */
  const wrongAccount = Boolean(
    signedInAs &&
      invitation?.email &&
      signedInAs.toLowerCase() !== invitation.email.toLowerCase(),
  );

  const handleAccept = async () => {
    if (!invitation) return;

    try {
      setSubmitting(true);
      setError(null);

      if (invitation.needsAccount) {
        if (details.password.length < 8) {
          setError('Choose a password of at least 8 characters');
          setSubmitting(false);
          return;
        }

        await api.acceptInvitationAsNewUser(token, details);
      } else {
        await api.acceptInvitation(token);
      }

      setDone('accepted');
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Could not accept this invitation');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDecline = async () => {
    try {
      setSubmitting(true);
      setError(null);

      await api.rejectInvitation(token);
      setDone('declined');
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Could not decline this invitation');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="mx-auto flex w-full max-w-lg justify-center px-4 py-20">
        <Loading />
      </div>
    );
  }

  // Answered, one way or the other. Both endings say what to do next rather than
  // leaving someone on a page with nowhere to go.
  if (done) {
    return (
      <div className="mx-auto w-full max-w-lg px-4 py-20">
        <Brand />
        <div className="rounded-xl border border-border bg-surface p-8 text-center">
          {done === 'accepted' ? (
            <>
              <CheckCircleIcon className="mb-4 text-success" style={{ fontSize: 56 }} />
              <h1 className="mb-2 text-xl font-semibold text-text">
                You have joined {invitation?.organizationName}
              </h1>
              {invitation?.needsAccount ? (
                <>
                  <p className="mb-6 text-text-muted">
                    Your account is ready. Sign in with the email and password you just chose.
                  </p>
                  <Button variant="primary" onClick={() => router.push('/login')}>
                    Go to sign in
                  </Button>
                </>
              ) : signedInAs ? (
                // Already signed in as the invitee — no reason to send them through
                // login again. A content-creator invite almost always means the
                // engagement that caused it, so that is where "done" actually leads.
                <>
                  <p className="mb-6 text-text-muted">
                    {invitation?.role === 'content_creator'
                      ? 'You can see their channels now. The work itself is on your Engagements page.'
                      : 'Use the organization switcher to move between your teams.'}
                  </p>
                  <Button
                    variant="primary"
                    onClick={() =>
                      router.push(invitation?.role === 'content_creator' ? '/engagements' : '/dashboard')
                    }
                  >
                    {invitation?.role === 'content_creator' ? 'Go to your engagements' : 'Go to your dashboard'}
                  </Button>
                </>
              ) : (
                <>
                  <p className="mb-6 text-text-muted">
                    Sign in and use the organization switcher to move between your teams.
                  </p>
                  <Button variant="primary" onClick={() => router.push('/login')}>
                    Go to sign in
                  </Button>
                </>
              )}
            </>
          ) : (
            <>
              <h1 className="mb-2 text-xl font-semibold text-text">Invitation declined</h1>
              <p className="text-text-muted">
                We have let {invitation?.organizationName} know. Nothing has been shared
                with them.
              </p>
            </>
          )}
        </div>
      </div>
    );
  }

  // A dead link. Nothing to answer, so no form — just what happened and why.
  if (!invitation) {
    return (
      <div className="mx-auto w-full max-w-lg px-4 py-20">
        <Brand />
        <div className="rounded-xl border border-border bg-surface p-8 text-center">
          <h1 className="mb-2 text-xl font-semibold text-text">
            This invitation is no longer valid
          </h1>
          <p className="mb-6 text-text-muted">
            {error || 'It may have already been answered, or been withdrawn.'}
          </p>
          <Button onClick={() => router.push('/login')}>Go to sign in</Button>
        </div>
      </div>
    );
  }

  // Signed in as somebody else: this is the whole page, not a warning above a form
  // nobody can submit. There is exactly one useful action, so that is what is offered.
  if (wrongAccount) {
    return (
      <div className="mx-auto w-full max-w-lg px-4 py-20">
        <Brand />
        <div className="flex flex-col items-center gap-4 rounded-xl border border-border bg-surface p-8 text-center">
          <SwitchAccountIcon className="text-warning" style={{ fontSize: 48 }} />
          <h1 className="text-xl font-semibold text-text">
            This invitation is not for this account
          </h1>

          <p className="text-text-muted">
            {invitation.invitedBy?.name
              ? `${invitation.invitedBy.name} invited`
              : 'It was sent to'}{' '}
            <strong className="text-text">{invitation.email}</strong> to join{' '}
            <strong className="text-text">{invitation.organizationName}</strong>. You are
            signed in as <strong className="text-text">{signedInAs}</strong>.
          </p>

          <p className="text-sm text-text-muted">
            Accepting would add {invitation.email} to {invitation.organizationName}, not
            you — so sign out and open this link again, or pass it on to them.
          </p>

          <div className="flex gap-3 pt-2">
            <Button onClick={() => router.push('/dashboard')}>Back to Soocify</Button>
            <Button
              variant="primary"
              icon={<LogoutIcon fontSize="small" />}
              onClick={() => {
                // Sign out and land back here, so they carry on with the invitation
                // instead of being dropped on a login page with no idea why.
                signOut();
                window.location.reload();
              }}
            >
              Sign out and continue
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-lg px-4 py-16">
      <Brand />
      <div className="rounded-xl border border-border bg-surface p-8">
        <div className="mb-6 flex flex-col items-center gap-1 text-center">
          <GroupsIcon className="text-brand" style={{ fontSize: 48 }} />
          <h1 className="text-xl font-semibold text-text">
            Join {invitation.organizationName}
          </h1>
          <p className="text-text-muted">
            {invitation.invitedBy?.name ? (
              <>
                <strong className="text-text">{invitation.invitedBy.name}</strong> has
                invited you to{' '}
                <strong className="text-text">{invitation.organizationName}</strong> as{' '}
                <strong className="text-text">{roleName}</strong>.
              </>
            ) : (
              <>
                You have been invited to{' '}
                <strong className="text-text">{invitation.organizationName}</strong> as{' '}
                <strong className="text-text">{roleName}</strong>.
              </>
            )}
          </p>
          {invitation.invitedBy?.email && (
            <p className="text-sm text-text-muted">From {invitation.invitedBy.email}</p>
          )}
          {invitation.email && (
            // So the recipient can tell whether the invitation is really for them.
            <p className="text-sm text-text-muted">Sent to {invitation.email}</p>
          )}
        </div>

        {error && (
          <Alert tone="danger" className="mb-4" onClose={() => setError(null)}>
            {error}
          </Alert>
        )}

        {invitation.needsAccount ? (
          <>
            <div className="mb-6 flex items-center gap-3">
              <span className="h-px flex-1 bg-border" />
              <span className="text-xs text-text-muted">Create your account</span>
              <span className="h-px flex-1 bg-border" />
            </div>

            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-4 sm:flex-row">
                <Input
                  fieldClassName="flex-1"
                  label="First name"
                  autoComplete="given-name"
                  value={details.firstName}
                  onChange={(e) => setDetails({ ...details, firstName: e.target.value })}
                  required
                  autoFocus
                />
                <Input
                  fieldClassName="flex-1"
                  label="Last name"
                  autoComplete="family-name"
                  value={details.lastName}
                  onChange={(e) => setDetails({ ...details, lastName: e.target.value })}
                  required
                />
              </div>

              <Input
                label="Password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                value={details.password}
                onChange={(e) => setDetails({ ...details, password: e.target.value })}
                required
                trailing={
                  <IconButton
                    label={showPassword ? 'Hide password' : 'Show password'}
                    onClick={() => setShowPassword(!showPassword)}
                  >
                    {showPassword ? <VisibilityOff fontSize="small" /> : <Visibility fontSize="small" />}
                  </IconButton>
                }
                hint="At least 8 characters. Nobody else sees this, including whoever invited you."
              />
            </div>

            <p className="mt-4 text-xs text-text-muted">
              You also get a personal workspace of your own, so you can move between it and{' '}
              {invitation.organizationName}.
            </p>
          </>
        ) : (
          <Alert tone="info">
            You already have a Soocify account, so nothing changes about how you sign in.
            Accepting adds {invitation.organizationName} to the organizations you can
            switch between.
          </Alert>
        )}

        <div className="mt-8 flex justify-end gap-3">
          <Button variant="ghost" onClick={handleDecline} disabled={submitting}>
            Decline
          </Button>
          <Button
            variant="primary"
            onClick={handleAccept}
            loading={submitting}
            disabled={
              invitation.needsAccount &&
              (!details.firstName.trim() || !details.lastName.trim() || !details.password)
            }
          >
            {submitting ? 'Working…' : 'Accept invitation'}
          </Button>
        </div>

        <p className="mt-6 text-center text-xs text-text-muted">
          If you were not expecting this, you can decline — nothing is shared with{' '}
          {invitation.organizationName} either way.
        </p>
      </div>
    </div>
  );
}
