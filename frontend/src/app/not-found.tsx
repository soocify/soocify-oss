'use client';

import { SearchOff as SearchOffIcon } from '@/components/icons';
import { Home as HomeIcon } from '@/components/icons';
import { ArrowBack as ArrowBackIcon } from '@/components/icons';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui';

export default function NotFound() {
  const router = useRouter();

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-16">
      <div className="rounded-2xl border border-border bg-surface p-8 text-center shadow-md">
        <SearchOffIcon className="mb-4 text-warning" style={{ fontSize: 100 }} />

        <h1 className="mb-2 text-6xl font-bold text-text">404</h1>

        <h2 className="mb-2 text-2xl font-semibold text-text">Page Not Found</h2>

        <p className="mb-8 text-text-muted">
          The page you&apos;re looking for doesn&apos;t exist or has been moved.
        </p>

        <div className="flex flex-wrap justify-center gap-3">
          <Button variant="secondary" icon={<ArrowBackIcon fontSize="small" />} onClick={() => router.back()}>
            Go Back
          </Button>
          <Button variant="primary" icon={<HomeIcon fontSize="small" />} onClick={() => router.push('/')}>
            Go Home
          </Button>
        </div>
      </div>
    </div>
  );
}
