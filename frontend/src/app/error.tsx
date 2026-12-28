'use client';

import { useEffect } from 'react';
import { ErrorOutline as ErrorOutlineIcon } from '@/components/icons';
import { Home as HomeIcon } from '@/components/icons';
import { Refresh as RefreshIcon } from '@/components/icons';
import { useRouter } from 'next/navigation';
import { useAutoRecover } from '@/hooks/useAutoRecover';
import { Button } from '@/components/ui';

interface ErrorProps {
  error: Error & { digest?: string };
  reset: () => void;
}

export default function Error({ error, reset }: ErrorProps) {
  const router = useRouter();
  const { secondsLeft, gaveUp } = useAutoRecover(error, reset);

  useEffect(() => {
    // Log the error to error reporting service
    if (process.env.NODE_ENV === 'development') {
      console.error('Application Error:', error);
    }
    // TODO: Send to error tracking service
  }, [error]);

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-16">
      <div className="rounded-2xl border border-border bg-surface p-8 text-center shadow-md">
        <ErrorOutlineIcon className="mb-4 text-danger" style={{ fontSize: 80 }} />

        <h1 className="mb-2 text-2xl font-semibold text-danger">Something went wrong</h1>

        <p className="mb-2 text-text-muted">
          We&apos;re sorry for the inconvenience. An unexpected error has occurred.
        </p>

        {/* The page retries on its own; saying so stops people from hammering the button. */}
        <p className="mb-6 text-sm text-text-muted">
          {gaveUp
            ? 'Retrying did not help. Try again yourself, or head back home.'
            : secondsLeft !== null
              ? `Trying again in ${secondsLeft}s…`
              : 'Trying again…'}
        </p>

        {process.env.NODE_ENV === 'development' && (
          <div className="mb-6 overflow-auto rounded-lg bg-surface-muted p-4 text-left">
            <p className="mb-1 text-sm font-semibold text-danger">
              Error Details (Development Only):
            </p>
            <pre className="whitespace-pre-wrap break-words font-mono text-xs text-text">
              {error.message}
              {error.digest && `\nError ID: ${error.digest}`}
            </pre>
          </div>
        )}

        <div className="flex flex-wrap justify-center gap-3">
          <Button variant="primary" icon={<RefreshIcon fontSize="small" />} onClick={reset}>
            Try Again
          </Button>
          <Button icon={<HomeIcon fontSize="small" />} onClick={() => router.push('/')}>
            Go Home
          </Button>
        </div>
      </div>
    </div>
  );
}
