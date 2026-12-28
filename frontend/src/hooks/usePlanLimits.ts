'use client';

import { useUser } from '@/hooks/useUser';
import { PlanLimits } from '@/config/planLimits';

/**
 * Plan limits, self-hosted edition: there are no plans, so every workspace gets
 * every feature with no limits (-1 means unlimited). The shape is kept so the
 * screens that read it need no changes, and so a fork can add limits here.
 */
export const UNLIMITED: PlanLimits = {
  name: 'Self-hosted',
  maxSocialAccounts: -1,
  maxPostsPerMonth: -1,
  maxUsers: -1,
  maxClients: -1,
  analyticsDays: -1,
  hasHashtags: true,
  hasAdvancedAnalytics: true,
  hasApiAccess: true,
  hasWhiteLabel: true,
  hasPrioritySupport: false,
  hasApprovalWorkflows: true,
  hasInbox: true,
  trialDays: 0,
};

export interface ResolvedPlan {
  limits: PlanLimits;
  nextPlanLimits: PlanLimits | null;
  nextPlanName: string | null;
  accountType: 'company' | 'agency' | 'creator';
  isLoading: boolean;
  /** Always true: there is no plan to wait for. */
  isActual: boolean;
}

export function usePlanLimits(_options?: { withNextPlan?: boolean }): ResolvedPlan {
  const { user } = useUser();
  const accountType = (user?.organization?.accountType || 'company') as ResolvedPlan['accountType'];
  return {
    limits: UNLIMITED,
    nextPlanLimits: null,
    nextPlanName: null,
    accountType,
    isLoading: false,
    isActual: true,
  };
}
