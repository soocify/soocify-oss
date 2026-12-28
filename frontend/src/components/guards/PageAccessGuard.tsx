'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Alert, Button, Card, CardBody, Loading } from '@/components/ui';
import { Block as BlockIcon } from '@/components/icons';
import { usePermissions } from '@/hooks/usePermissions';
import { useUser } from '@/hooks/useUser';

/**
 * Route-level counterpart to the sidebar.
 *
 * Hiding a menu entry is not access control — the page is still one typed URL
 * away, and the API then refuses it, which reads as a broken page rather than a
 * closed door. This guards on exactly the source the menu is built from, so the
 * URL and the menu can never disagree.
 */
interface PageAccessGuardProps {
  /** First path segment of the page, as it appears in the sidebar (e.g. 'settings'). */
  page: string;
  children: React.ReactNode;
}

export default function PageAccessGuard({ page, children }: PageAccessGuardProps) {
  const router = useRouter();
  const { user } = useUser();
  const { canAccessPage, loading } = usePermissions();

  // An organization's administrators are never locked out of their own organization:
  // there would be nobody left to grant the permission back.
  //
  // Note this is the *membership* role for the organization being used, not a property of
  // the account — the same person can be an admin here and a viewer elsewhere.
  const isAdmin = user?.role === 'admin' || user?.role === 'super_admin';

  const allowed = isAdmin || canAccessPage(page);

  // Which page the user was let into. If access is revoked while they are on it
  // (an owner changes their role mid-session), the page stays put with a notice
  // instead of being swapped out, so unsaved work is not lost. The server still
  // refuses anything the new role may not do. Navigating away ends the grace.
  const [enteredPage, setEnteredPage] = useState<string | null>(null);
  useEffect(() => {
    if (loading) return;
    if (allowed) setEnteredPage(page);
    else if (enteredPage !== page) setEnteredPage(null);
  }, [loading, allowed, page, enteredPage]);

  if (loading) {
    return <Loading label="Checking access…" />;
  }

  if (allowed) {
    return <>{children}</>;
  }

  if (enteredPage === page) {
    return (
      <>
        <Alert
          tone="warning"
          title="Your access changed"
          className="mb-4"
          action={
            <Button size="sm" onClick={() => router.push('/dashboard')}>
              Go to dashboard
            </Button>
          }
        >
          An administrator removed your access to this page. You can finish reading or
          copy anything you need, but changes may no longer save.
        </Alert>
        {children}
      </>
    );
  }

  return (
    <div className="flex min-h-[60vh] items-center justify-center">
      <Card className="max-w-md text-center">
        <CardBody>
          <BlockIcon className="mb-4 text-danger" style={{ fontSize: 64 }} />
          <h2 className="mb-2 text-xl font-semibold text-text">Access denied</h2>
          <p className="mb-6 text-text-muted">
            Your role does not have access to this page. If you need it, ask an administrator
            to add the permission to your role.
          </p>
          <Button onClick={() => router.push('/dashboard')}>Go to dashboard</Button>
        </CardBody>
      </Card>
    </div>
  );
}
