'use client';

import React, { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import api from '@/services/api';
import { Alert, Loading } from '@/components/ui';

interface DeletionStatus {
  code: string;
  platform: string;
  status: string;
  requestedAt: string;
  completedAt: string;
}

const PLATFORM_NAMES: Record<string, string> = { threads: 'Threads', facebook: 'Facebook', instagram: 'Instagram' };

function DataDeletionStatus() {
  const code = useSearchParams().get('code') || '';
  const [status, setStatus] = useState<DeletionStatus | null>(null);
  const [state, setState] = useState<'loading' | 'found' | 'missing' | 'none'>(code ? 'loading' : 'none');

  useEffect(() => {
    if (!code) return;
    api
      .getDataDeletionStatus(code)
      .then((response) => {
        setStatus(response.data?.data ?? response.data);
        setState('found');
      })
      .catch(() => setState('missing'));
  }, [code]);

  return (
    <main className="mx-auto max-w-xl px-4 py-16">
      <Link href="/" className="mb-8 inline-flex items-center gap-2 no-underline">
        <span className="flex size-8 items-center justify-center rounded-lg bg-accent text-lg font-bold text-white">S</span>
        <span className="text-base font-semibold text-text">Soocify</span>
      </Link>
      <h1 className="mb-2 text-2xl font-semibold tracking-tight text-text">Data deletion request</h1>
      <p className="mb-6 text-sm text-text-muted">
        When you remove Soocify from your account settings on Threads and ask for your data to be deleted,
        Soocify deletes what it received from that account: the account&apos;s profile details, its access
        token and the comments and replies collected for the inbox.
      </p>

      {state === 'loading' && <Loading />}

      {state === 'found' && status && (
        <div className="rounded-xl border border-border bg-surface p-5">
          <Alert tone="success" className="mb-4">
            {status.status === 'completed'
              ? 'Your data has been deleted.'
              : 'Your request is being processed.'}
          </Alert>
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
            <dt className="text-text-muted">Confirmation code</dt>
            <dd className="font-mono text-text">{status.code}</dd>
            <dt className="text-text-muted">Account type</dt>
            <dd className="text-text">{PLATFORM_NAMES[status.platform] ?? status.platform}</dd>
            <dt className="text-text-muted">Requested</dt>
            <dd className="text-text">{new Date(status.requestedAt).toLocaleString()}</dd>
            <dt className="text-text-muted">Completed</dt>
            <dd className="text-text">{new Date(status.completedAt).toLocaleString()}</dd>
          </dl>
        </div>
      )}

      {state === 'missing' && (
        <Alert tone="warning">
          We could not find a request with the code <strong className="font-mono">{code}</strong>. Check the code,
          or contact <a href="mailto:support@soocify.com">support@soocify.com</a>.
        </Alert>
      )}

      {state === 'none' && (
        <Alert tone="info">
          To delete the data Soocify received from your Threads account, remove Soocify under Threads
          Settings → Account → Website permissions and choose to delete your data. You can also email{' '}
          <a href="mailto:support@soocify.com">support@soocify.com</a>.
        </Alert>
      )}

      <p className="mt-8 text-xs text-text-muted">
        See our <Link href={process.env.NEXT_PUBLIC_PRIVACY_URL || '#'} className="text-brand">Privacy Policy</Link> for how Soocify handles data.
      </p>
    </main>
  );
}

export default function DataDeletionPage() {
  return (
    <div className="min-h-screen bg-canvas">
      <Suspense fallback={null}>
        <DataDeletionStatus />
      </Suspense>
    </div>
  );
}
