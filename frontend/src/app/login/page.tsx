'use client';

import React, { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { prefetchPermissions } from '@/hooks/usePermissions';
import Link from 'next/link';
import { Alert, Button, IconButton, Input, Loading } from '@/components/ui';
import {
  Visibility,
  VisibilityOff,
  Email,
  Lock,
} from '@/components/icons';
import { useForm } from 'react-hook-form';
import { yupResolver } from '@hookform/resolvers/yup';
import * as yup from 'yup';
import api from '@/services/api';
import { saveSession, saveOrganizations, setAuthCookies, signOut } from '@/services/auth';
import { AuthDivider, GOOGLE_SIGNUP_KEY, GoogleButton } from '@/components/auth/GoogleButton';
import ThemeToggle from '@/components/ThemeToggle';
import { safeInternalRedirect } from '@/utils/safeUrl';
import { eeRoutes } from '@/ee-slots';

const schema = yup.object({
  email: yup.string().email('Invalid email').required('Email is required'),
  password: yup.string().required('Password is required'),
});

interface LoginForm {
  email: string;
  password: string;
}

/* The card's entrance lives in globals.css as soocify-fade-up / soocify-slide-in. */

export default function LoginPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Whether the stored-session check has finished. Until it has, the form is held
  // back so somebody already signed in is not shown a login page for an instant.
  const [checkingOrg, setCheckingOrg] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const [requires2FA, setRequires2FA] = useState(false);
  const [twoFactorCode, setTwoFactorCode] = useState('');
  const [pendingCreds, setPendingCreds] = useState<{ email: string; password: string } | null>(null);
  // A Google sign-in waiting on its 2FA code.
  const [pendingGoogle, setPendingGoogle] = useState<string | null>(null);
  const [mustChangePassword, setMustChangePassword] = useState(false);
  const [pendingToken, setPendingToken] = useState<string | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<LoginForm>({
    resolver: yupResolver(schema),
  });

  useEffect(() => {
    const resumeOrClear = () => {
      // `?switch` means "let me sign in as someone else". Stored tokens outlive the
      // session that issued them, so without this a signed-out visitor is bounced
      // straight back into an organization they can no longer get into.
      //
      // `signedout` used to matter more than it does: storage was per-origin, so a
      // subdomain signing out left this origin's copy behind. One origin now, but the
      // flag still means "clear what is stored before rendering", which is right.
      const params = new URLSearchParams(window.location.search);

      if (params.has('switch') || params.has('signedout')) {
        signOut();
        // Drop the flags so a refresh does not look like a fresh sign-out.
        window.history.replaceState({}, document.title, window.location.pathname);
        setCheckingOrg(false);
        return;
      }

      const accessToken =
        sessionStorage.getItem('socify_access_token') || localStorage.getItem('socify_access_token');
      const userStr = sessionStorage.getItem('socify_user') || localStorage.getItem('socify_user');

      if (accessToken && userStr) {
        try {
          JSON.parse(userStr);

          // Re-hydrate the cookies the middleware reads from the stored tokens before
          // redirecting, so the two cannot disagree and bounce /dashboard → /login.
          const refreshTokenStored =
            sessionStorage.getItem('socify_refresh_token') ||
            localStorage.getItem('socify_refresh_token');

          setAuthCookies(accessToken, refreshTokenStored || undefined);
          router.push('/dashboard');
          return;
        } catch {
          // Corrupt stored user: fall through and show the form.
        }
      }

      setCheckingOrg(false);
    };

    resumeOrClear();

    // Signing in on another tab should let this one through too.
    //
    // The check above runs once, on mount. A tab left sitting on the login page
    // while someone signs in elsewhere kept showing the form, even though the
    // session was there in localStorage the whole time — which reads as "the
    // same browser is logged in twice over and disagrees with itself".
    //
    // `storage` fires in every *other* tab of the origin when localStorage
    // changes, so this is exactly the signal. The token appearing is the event
    // worth acting on; a sign-out elsewhere leaves this page where it should be.
    const onStorage = (event: StorageEvent) => {
      if (event.key === 'socify_access_token' && event.newValue) {
        router.push('/dashboard');
      }
    };

    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [router]);

  const proceedWithLogin = async (response: any) => {
      const { user, organization, organizations, accessToken, refreshToken } = response.data;

      // Invited accounts sign in with a password we mailed them. Keep them on this
      // page until they replace it. The session is deliberately not saved yet —
      // the token is held in memory only for the change-password call, so a
      // reload cannot slip past the step into the app.
      if (user?.mustChangePassword) {
        setPendingToken(accessToken);
        setMustChangePassword(true);
        setLoading(false);
        return;
      }

      // Ensure user has organization data
      const userWithOrg = {
        ...user,
        organization: {
          ...organization,
          accountType: organization.accountType || 'agency'
        }
      };

      saveSession({ accessToken, refreshToken }, userWithOrg);
      if (organizations) saveOrganizations(organizations);

      // Load permissions + sidebar once, now. They stay cached (memory and
      // localStorage) until the server pushes `permissions:updated`.
      void prefetchPermissions(queryClient, userWithOrg.id, userWithOrg.organizationId).catch(() => {});

      // Check if user is a platform owner - redirect to platform admin
      const isPlatformOwner =
        organization.slug === 'platform' ||
        organization.name === 'Platform Administration' ||
        userWithOrg.role === 'super_admin' ||
        userWithOrg.role === 'SUPER_ADMIN' ||
        userWithOrg.role === 'platform_admin';

      const hasPlatformAdminRoute = eeRoutes.some((r) => r.path === '/platform-admin');
      if (isPlatformOwner && hasPlatformAdminRoute) {
        router.push('/platform-admin');
        return;
      }

      // Straight in. This used to hand the session to the organization's subdomain by
      // putting the access and refresh tokens in the query string — which left working
      // credentials in browser history, in the referrer, and in any proxy log along the
      // way. One origin makes the handoff unnecessary rather than merely safer.
      //
      // Where they were headed before being sent here, when they were sent here.
      //
      // A single leading slash is not enough to prove it is ours: "//evil.example" is a
      // protocol-relative URL, and "/\\evil.example" is treated the same way by some
      // browsers — either would turn this into an open redirect that carries a freshly
      // signed-in user off the site. Requiring the second character to be a normal path
      // character keeps it to paths on this origin.
      const next = new URLSearchParams(window.location.search).get('next');
      const fallback = safeInternalRedirect(response.data?.landingPage, '/dashboard');
      router.push(safeInternalRedirect(next, fallback));
  };

  const onSubmit = async (data: LoginForm) => {
    setLoading(true);
    setError(null);

    try {
      const response = await api.login(data.email, data.password);
      // Held for the follow-up steps (2FA, forced password change), both of which
      // need the credentials that were just typed.
      setPendingCreds({ email: data.email, password: data.password });
      // Account has 2FA enabled — prompt for the code instead of logging in.
      if (response.data?.requiresTwoFactor) {
        setRequires2FA(true);
        setLoading(false);
        return;
      }
      await proceedWithLogin(response);
    } catch (err: any) {
      // Error toast is already shown by API interceptor
      // Set local error state for inline display
      const errorMessage = err.response?.data?.message || err.message || 'Invalid email or password';
      setError(errorMessage);
    } finally {
      setLoading(false);
    }
  };

  /** "Continue with Google": signs in, or hands a new person to the sign-up page. */
  const handleGoogle = async (credential: string) => {
    setLoading(true);
    setError(null);
    try {
      const response = await api.googleSignIn(credential);
      const data = response.data;
      if (data?.needsSignup) {
        sessionStorage.setItem(
          GOOGLE_SIGNUP_KEY,
          JSON.stringify({ signupToken: data.signupToken, profile: data.profile }),
        );
        router.push('/register?google=1');
        return;
      }
      if (data?.requiresTwoFactor) {
        setPendingGoogle(credential);
        setRequires2FA(true);
        setLoading(false);
        return;
      }
      await proceedWithLogin(response);
    } catch (err: any) {
      setError(err.response?.data?.message || err.message || 'Google sign-in failed. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleVerify2FA = async () => {
    if (pendingGoogle) {
      const code = twoFactorCode.trim();
      if (!code) {
        setError('Enter your authentication code');
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const response = await api.googleSignIn(pendingGoogle, code);
        if (response.data?.requiresTwoFactor) {
          setError('Invalid authentication code');
          return;
        }
        await proceedWithLogin(response);
      } catch (err: any) {
        setError(err.response?.data?.message || err.message || 'Invalid authentication code');
      } finally {
        setLoading(false);
      }
      return;
    }
    if (!pendingCreds) return;
    const code = twoFactorCode.trim();
    if (!code) {
      setError('Enter your authentication code');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const response = await api.login(pendingCreds.email, pendingCreds.password, code);
      if (response.data?.requiresTwoFactor) {
        setError('Invalid authentication code');
        setLoading(false);
        return;
      }
      await proceedWithLogin(response);
    } catch (err: any) {
      setError(err.response?.data?.message || err.message || 'Invalid authentication code');
    } finally {
      setLoading(false);
    }
  };

  const handleChangePassword = async () => {
    if (!pendingCreds) return;
    if (newPassword.length < 8) {
      setError('Your new password must be at least 8 characters');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('The two passwords do not match');
      return;
    }
    if (newPassword === pendingCreds.password) {
      setError('Choose a password different from the temporary one');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      await api.changePassword(
        { currentPassword: pendingCreds.password, newPassword },
        pendingToken || undefined,
      );

      // Changing the password revokes every session, including the one we just
      // saved, so sign in again with the new password and continue as normal.
      const response = await api.login(pendingCreds.email, newPassword);
      setMustChangePassword(false);
      setPendingToken(null);
      setPendingCreds(null);
      setNewPassword('');
      setConfirmPassword('');
      await proceedWithLogin(response);
    } catch (err: any) {
      setError(err.response?.data?.message || err.message || 'Could not change your password');
    } finally {
      setLoading(false);
    }
  };

  const cancel2FA = () => {
    setRequires2FA(false);
    setPendingCreds(null);
    setPendingGoogle(null);
    setTwoFactorCode('');
    setError(null);
  };

  /** The mark and the theme toggle, on both the loading and the signed-out views. */
  const chrome = (
    <>
      <div className="absolute left-4 top-4 z-10">
        <Link href="/" className="flex items-center gap-2 no-underline">
          <span className="flex size-8 items-center justify-center rounded-lg bg-accent text-lg font-bold text-white">
            S
          </span>
          <span className="hidden text-base font-semibold tracking-tight text-text sm:block">Soocify</span>
        </Link>
      </div>
      <div className="absolute right-4 top-4 z-10">
        <ThemeToggle />
      </div>
    </>
  );

  if (checkingOrg) {
    return (
      <div className="relative flex min-h-screen items-center justify-center bg-canvas">
        {chrome}
        <div className="text-center text-text-muted">
          <Loading label="Loading…" />
        </div>
      </div>
    );
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center bg-canvas">
      {chrome}

      <main className="relative mx-auto w-full max-w-[420px] px-4">
        <div className="rounded-2xl border border-border bg-surface p-6 shadow-sm [animation:soocify-fade-up_0.4s_ease-out] sm:p-8">
          <div className="mb-7">
            <h1 className="mb-1.5 text-2xl font-semibold tracking-tight text-text">
              Welcome back
            </h1>
            <p className="text-sm text-text-muted">
              {/* One sign-in page for everybody. It used to name the organization
                  whose subdomain you had arrived on; there is no such thing now, and
                  which organization you land in comes from your account. */}
              Sign in to continue to Soocify
            </p>
          </div>

          {error && (
            <Alert tone="danger" className="mb-6" onClose={() => setError(null)}>
              {error}
            </Alert>
          )}

          {mustChangePassword ? (
            <div>
              <h2 className="mb-2 text-lg font-semibold text-text">Choose a new password</h2>
              <p className="mb-6 text-sm text-text-muted">
                You signed in with the temporary password from your invitation. Replace it
                before you continue.
              </p>
              <Input
                label="New password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                autoFocus
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                hint="At least 8 characters"
                icon={<Lock fontSize="small" />}
                trailing={
                  <IconButton
                    label={showPassword ? 'Hide password' : 'Show password'}
                    onClick={() => setShowPassword(!showPassword)}
                  >
                    {showPassword ? (
                      <VisibilityOff fontSize="small" />
                    ) : (
                      <Visibility fontSize="small" />
                    )}
                  </IconButton>
                }
                fieldClassName="mb-4"
              />
              <Input
                label="Confirm new password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleChangePassword();
                  }
                }}
                icon={<Lock fontSize="small" />}
                fieldClassName="mb-4"
              />
              <Button
                fullWidth
                variant="primary"
                size="lg"
                loading={loading}
                onClick={handleChangePassword}
              >
                Save &amp; Continue
              </Button>
            </div>
          ) : requires2FA ? (
            <div>
              <h2 className="mb-2 text-lg font-semibold text-text">Two-factor authentication</h2>
              <p className="mb-6 text-sm text-text-muted">
                Enter the 6-digit code from your authenticator app. You can also use one of your
                recovery codes.
              </p>
              <Input
                label="Authentication code"
                value={twoFactorCode}
                onChange={(e) => setTwoFactorCode(e.target.value)}
                autoFocus
                inputMode="text"
                autoComplete="one-time-code"
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleVerify2FA();
                  }
                }}
                fieldClassName="mb-4"
              />
              <Button
                fullWidth
                variant="primary"
                size="lg"
                loading={loading}
                onClick={handleVerify2FA}
              >
                Verify and sign in
              </Button>
              <Button fullWidth className="mt-3" onClick={cancel2FA} disabled={loading}>
                Back to login
              </Button>
            </div>
          ) : (
            <form onSubmit={handleSubmit(onSubmit)}>
              <GoogleButton
                onCredential={handleGoogle}
                text="continue_with"
                disabled={loading}
                after={<AuthDivider label="or sign in with email" />}
              />
              <Input
                label="Email"
                type="email"
                autoComplete="email"
                autoFocus
                {...register('email')}
                error={errors.email?.message}
                icon={<Email fontSize="small" />}
                fieldClassName="mb-6"
              />

              <Input
                label="Password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                {...register('password')}
                error={errors.password?.message}
                icon={<Lock fontSize="small" />}
                trailing={
                  <IconButton
                    label={showPassword ? 'Hide password' : 'Show password'}
                    onClick={() => setShowPassword(!showPassword)}
                  >
                    {showPassword ? (
                      <VisibilityOff fontSize="small" />
                    ) : (
                      <Visibility fontSize="small" />
                    )}
                  </IconButton>
                }
                fieldClassName="mb-4"
              />

              {/* "Remember me" used to sit here. It was bound to state nothing ever
                  read, so ticking it changed nothing — the session is stored in
                  localStorage either way, which means every tab in this browser,
                  and it survives the browser closing. A control that promises a
                  choice it does not make is worse than no control. */}
              <div className="mb-6 flex items-center justify-end">
                <Link href="/forgot-password" className="text-sm text-brand no-underline hover:underline">
                  Forgot password?
                </Link>
              </div>

              <Button type="submit" fullWidth variant="primary" size="lg" loading={loading}>
                Sign in
              </Button>

              <p className="pt-4 text-center text-sm text-text-muted">
                Don&apos;t have an account?{' '}
                <Link href="/register" className="font-semibold text-brand no-underline hover:underline">
                  Sign up
                </Link>
              </p>
            </form>
          )}
        </div>

        <p className="mt-6 text-center text-xs text-text-subtle">
          © {new Date().getFullYear()} Soocify. All rights reserved.
        </p>
      </main>
    </div>
  );
}
