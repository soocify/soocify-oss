'use client';

import React, { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Alert, Button, IconButton, Input } from '@/components/ui';
import { Lock, Visibility, VisibilityOff } from '@/components/icons';
import api from '@/services/api';
import AuthCard from '@/components/AuthCard';

/**
 * Read the token out of the query string.
 *
 * Some mail clients (Gmail among them) percent-encode the "=" of the first query
 * parameter when they rewrite a link, so the token arrives as `?token%3D<value>` —
 * a parameter *named* "token=<value>" with no value of its own. Falling back to a
 * scan of the raw query means a mangled link still works instead of telling the
 * user their link is broken when it is not.
 */
function readToken(params: URLSearchParams, search: string): string {
  const direct = params.get('token');
  if (direct) return direct;

  const match = decodeURIComponent(search || '').match(/token=([A-Za-z0-9._-]+)/);
  return match?.[1] || '';
}

function ResetPasswordForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  // null while the query has not been read yet, '' when there is genuinely no token.
  const [token, setToken] = useState<string | null>(null);

  // window.location is not available while the page prerenders, so read the raw
  // query once the component is on the client.
  useEffect(() => {
    setToken(readToken(searchParams, typeof window === 'undefined' ? '' : window.location.search));
  }, [searchParams]);

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (token === null) {
    return (
      <AuthCard title="Reset your password">
        <p className="text-sm text-text-muted">Loading…</p>
      </AuthCard>
    );
  }

  if (!token) {
    return (
      <AuthCard title="Reset link not valid">
        <Alert tone="danger" className="mb-6">
          This link is missing its token. Request a new one and use the most recent email.
        </Alert>
        <Button fullWidth variant="primary" onClick={() => router.push('/forgot-password')}>
          Request a new link
        </Button>
      </AuthCard>
    );
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password.length < 8) {
      setError('Your new password must be at least 8 characters');
      return;
    }
    if (password !== confirmPassword) {
      setError('The two passwords do not match');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      await api.resetPassword(token, password);
      setDone(true);
    } catch (err: any) {
      setError(err.response?.data?.message || err.message || 'Could not reset your password');
    } finally {
      setLoading(false);
    }
  };

  if (done) {
    return (
      <AuthCard title="Password updated">
        <Alert tone="success" className="mb-6">
          Your password has been reset. Any other devices you were signed in on have been
          signed out.
        </Alert>
        <Button fullWidth variant="primary" size="lg" onClick={() => router.push('/login')}>
          Sign in
        </Button>
      </AuthCard>
    );
  }

  return (
    <AuthCard title="Choose a new password" subtitle="Pick something you have not used here before.">
      {error && (
        <Alert tone="danger" className="mb-6" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      <form onSubmit={handleSubmit}>
        <Input
          label="New password"
          type={showPassword ? 'text' : 'password'}
          autoComplete="new-password"
          autoFocus
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          hint="At least 8 characters"
          icon={<Lock fontSize="small" />}
          trailing={
            <IconButton
              label={showPassword ? 'Hide password' : 'Show password'}
              onClick={() => setShowPassword(!showPassword)}
            >
              {showPassword ? <VisibilityOff fontSize="small" /> : <Visibility fontSize="small" />}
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
          icon={<Lock fontSize="small" />}
          fieldClassName="mb-6"
        />

        <Button type="submit" fullWidth variant="primary" size="lg" loading={loading}>
          Save new password
        </Button>

        <div className="mt-4 text-center">
          <Link href="/login" className="text-sm text-brand hover:underline">
            Back to sign in
          </Link>
        </div>
      </form>
    </AuthCard>
  );
}

export default function ResetPasswordPage() {
  // useSearchParams needs a Suspense boundary for the static shell to prerender.
  return (
    <Suspense
      fallback={
        <AuthCard title="Reset your password">
          <p className="text-sm text-text-muted">Loading…</p>
        </AuthCard>
      }
    >
      <ResetPasswordForm />
    </Suspense>
  );
}
