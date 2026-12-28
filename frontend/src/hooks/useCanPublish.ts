'use client';

import { useEffect, useState } from 'react';
import { fetchOrganization } from '@/services/identity';

/**
 * Whether this account is cleared to schedule and publish.
 *
 * A creator or company still under platform review (or turned down) can draft posts and
 * connect accounts, but scheduling and publishing unlock only once approved, so those
 * buttons are not offered. Open until the answer arrives: an approved account should not see
 * its buttons flicker away, and the server enforces the rule either way.
 */
export function useCanPublish(): boolean {
  const [allowed, setAllowed] = useState(true);

  useEffect(() => {
    let cancelled = false;
    fetchOrganization()
      .then((organization) => {
        const status = organization?.approvalStatus;
        if (!cancelled) setAllowed(status === undefined || status === null || status === 'approved');
      })
      .catch(() => undefined); // unknown: leave the buttons, the server decides
    return () => {
      cancelled = true;
    };
  }, []);

  return allowed;
}
