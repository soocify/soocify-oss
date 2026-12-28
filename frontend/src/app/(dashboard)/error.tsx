'use client';

import { useEffect } from 'react';
import { Alert, Button, Card, CardBody } from '@/components/ui';
import { ErrorOutline as ErrorOutlineIcon } from '@/components/icons';
import { Dashboard as DashboardIcon } from '@/components/icons';
import { Refresh as RefreshIcon } from '@/components/icons';
import { useRouter } from 'next/navigation';
import { useAutoRecover } from '@/hooks/useAutoRecover';

interface DashboardErrorProps {
  error: Error & { digest?: string };
  reset: () => void;
}

export default function DashboardError({ error, reset }: DashboardErrorProps) {
  const router = useRouter();
  const { secondsLeft, gaveUp } = useAutoRecover(error, reset);

  useEffect(() => {
    // Log the error to error reporting service
    if (process.env.NODE_ENV === 'development') {
      console.error('Dashboard Error:', error);
    }
    // TODO: Send to error tracking service
  }, [error]);

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-12">
      <Card>
        <CardBody className="text-center">
          <ErrorOutlineIcon className="mb-2 text-danger" style={{ fontSize: 80 }} />

          <h1 className="mb-2 text-2xl font-bold text-danger">Dashboard error</h1>

          <p className="mb-4 text-text-muted">
            We encountered an error while loading your dashboard. This could be due to:
          </p>

          <Alert tone="info" className="mb-4 text-left">
            <ul className="list-disc pl-5">
              <li>A temporary connection issue</li>
              <li>Invalid or expired session data</li>
              <li>Missing permissions or access rights</li>
              <li>A problem with the requested resource</li>
            </ul>
          </Alert>

          {process.env.NODE_ENV === 'development' && (
            <div className="mb-4 overflow-auto rounded-lg bg-surface-sunken p-4 text-left">
              <p className="mb-1 text-sm font-semibold text-danger">
                Error details (development only):
              </p>
              <pre className="whitespace-pre-wrap break-words font-mono text-xs text-text">
                {error.message}
                {error.digest && `\nError ID: ${error.digest}`}
              </pre>
            </div>
          )}

          <div className="flex flex-wrap justify-center gap-2">
            <Button onClick={reset}>
              <RefreshIcon fontSize="small" />
              Try again
              {/* The countdown the hook provides was never shown, so an
                  auto-recovering page looked frozen. */}
              {!gaveUp && secondsLeft ? ` (${secondsLeft}s)` : ''}
            </Button>
            <Button variant="secondary" onClick={() => router.push('/dashboard')}>
              <DashboardIcon fontSize="small" />
              Go to dashboard
            </Button>
          </div>
        </CardBody>
      </Card>
    </div>
  );
}
