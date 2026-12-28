'use client';

import { useEffect, useState } from 'react';
import { fetchOrganization } from '@/services/identity';
import { usePermissions } from '@/hooks/usePermissions';
import { usePlanLimits } from '@/hooks/usePlanLimits';
import { useUser } from '@/hooks/useUser';

/**
 * Whether what this person writes has to be approved before it goes out.
 *
 * Mirrors the server (PostsService.requiresApproval): the workspace has the setting on,
 * the plan includes approval workflows, and this person cannot publish on their own
 * (they lack `posts:publish`, which a Content Creator does). While the plan is not yet
 * known it counts as included, the safer reading: the server refuses a direct publish
 * either way, and offering "Publish now" only to fail is the thing this prevents.
 */
export function useNeedsApproval(): boolean {
  const { hasPermission } = usePermissions();
  const { limits, isActual } = usePlanLimits();
  const { user } = useUser();
  const [required, setRequired] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchOrganization()
      .then((organization) => {
        if (!cancelled) setRequired(Boolean(organization?.settings?.approval?.requireApproval));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  // A Content Creator (hired or invited) always needs approval, whatever the setting or plan.
  if (user?.role === 'content_creator') return true;

  const planAllows = !isActual || limits.hasApprovalWorkflows !== false;
  return required && planAllows && !hasPermission('posts', 'publish');
}
