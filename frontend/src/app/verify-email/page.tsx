'use client';

import React, { Suspense, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  CheckCircleRounded as CheckCircleIcon,
  ErrorOutlineRounded as ErrorIcon,
  MarkEmailReadRounded as MailIcon,
} from '@/components/icons';
import api from '@/services/api';
import { Button, Loading } from '@/components/ui';

type State =
  | { status: 'verifying' }
  | { status: 'done'; email: string; message: string }
  | { status: 'failed'; message: string };

/**
 * The token, however the link arrives.
 *
 * Gmail rewrites links through its own redirector and hands back a query where
 * the `=` has stayed encoded: `?token%3Dabc123&source=gmail&ust=...`. A browser
 * reads that as a parameter *named* `token=abc123` with an empty value, so
 * `get('token')` returns null and a perfectly good link reports itself as
 * missing its token.
 *
 * So: try the parameter first, then look for a key that begins with `token=`
 * and take the rest of it. Nothing else in the query can look like that.
 */
function readToken(params: URLSearchParams): string | null {
  const direct = params.get('token');
  if (direct) return direct;

  for (const key of Array.from(params.keys())) {
    if (key.startsWith('token=')) {
      const value = key.slice('token='.length).trim();
      if (value) return value;
    }
  }
  return null;
}

function VerifyEmailContent() {
  const router = useRouter();
  const params = useSearchParams();
  const token = readToken(params as unknown as URLSearchParams);
  const [state, setState] = useState<State>({ status: 'verifying' });
  // React runs effects twice in development; without this the second run reports
  // the token as already used, which is true but misleading.
  const attempted = useRef(false);

  useEffect(() => {
    if (attempted.current) return;
    attempted.current = true;

    if (!token) {
      setState({ status: 'failed', message: 'This link is missing its token.' });
      return;
    }

    api
      .verifyEmailToken(token)
      .then(response =>
        setState({
          status: 'done',
          email: response.data.email,
          message: response.data.message,
        }),
      )
      .catch(err =>
        setState({
          status: 'failed',
          message:
            err.response?.data?.message ||
            'This link is not valid or has already been used.',
        }),
      );
  }, [token]);

  return (
    <div className="mx-auto w-full max-w-lg px-4 py-12 md:py-24">
      <div className="rounded-3xl border border-border bg-surface p-6 text-center md:p-10">
        {state.status === 'verifying' && (
          <div className="flex flex-col items-center gap-5">
            <Loading />
            <h1 className="text-lg font-bold text-text">Confirming your address</h1>
            <p className="text-sm text-text-muted">This takes a moment.</p>
          </div>
        )}

        {state.status === 'done' && (
          <div className="flex flex-col items-center gap-5">
            <span className="grid size-16 place-items-center rounded-full bg-success text-white">
              <CheckCircleIcon style={{ fontSize: 36 }} />
            </span>
            <h1 className="text-xl font-bold text-text">Address confirmed</h1>
            <p className="text-text-muted">{state.message}</p>
            <p className="text-sm font-semibold text-text">{state.email}</p>
            <div className="flex gap-3 pt-2">
              <Button variant="primary" onClick={() => router.push('/settings')}>
                Back to settings
              </Button>
              <Button onClick={() => router.push('/dashboard')}>Go to dashboard</Button>
            </div>
          </div>
        )}

        {state.status === 'failed' && (
          <div className="flex flex-col items-center gap-5">
            <span className="grid size-16 place-items-center rounded-full bg-danger text-white">
              <ErrorIcon style={{ fontSize: 36 }} />
            </span>
            <h1 className="text-xl font-bold text-text">We could not confirm this link</h1>
            <p className="text-text-muted">{state.message}</p>
            <Button
              variant="primary"
              icon={<MailIcon fontSize="small" />}
              onClick={() => router.push('/settings')}
            >
              Send a new link from Settings
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

export default function VerifyEmailPage() {
  // useSearchParams needs a Suspense boundary for this route to stay static.
  return (
    <Suspense
      fallback={
        <div className="mx-auto w-full max-w-lg px-4 py-24 text-center">
          <Loading />
        </div>
      }
    >
      <VerifyEmailContent />
    </Suspense>
  );
}
