'use client';

import React from 'react';
import Link from 'next/link';
import { Alert } from '@/components/ui';
import { useUser } from '@/hooks/useUser';

/**
 * Tells an account still in platform review why publishing is unavailable.
 *
 * Account types the platform owner marked as needing review (creator, out of
 * the box) can draft and schedule from day one; nothing goes out to a social
 * account until an admin approves them.
 */
export default function ApprovalStatusBanner({
  status: statusFromServer,
  rejectionReason: reasonFromServer,
}: {
  /** The organization as the server last described it, which the cached user may predate. */
  status?: string | null;
  rejectionReason?: string | null;
} = {}) {
  const { user } = useUser();
  const organization = user?.organization as
    | { approvalStatus?: string; rejectionReason?: string | null }
    | undefined;

  // The cached user is written at sign-in and is not refreshed when an admin
  // approves an account, so the freshly fetched value wins where there is one.
  const status = statusFromServer ?? organization?.approvalStatus;
  const rejectionReason = reasonFromServer ?? organization?.rejectionReason;

  if (status === 'pending') {
    return (
      <Alert tone="info" title="Your account is being reviewed" className="mb-4">
        Connect your social accounts so we can review them, and draft your posts in the
        meantime. Scheduling and publishing unlock once your account is approved.
        <Link
          href="/social-accounts"
          className="mt-2 block font-medium underline underline-offset-2"
        >
          Connect a channel account
        </Link>
      </Alert>
    );
  }

  if (status === 'rejected') {
    return (
      <Alert tone="danger" title="Publishing is disabled for this account" className="mb-4">
        {rejectionReason ||
          'Your account was not approved for publishing. Contact support if you think this is a mistake.'}
      </Alert>
    );
  }

  return null;
}
