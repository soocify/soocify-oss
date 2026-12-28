/**
 * Access control utilities
 * Checks user permissions and plan limits
 */

import { isUnlimited, PlanLimits } from '@/config/planLimits';

/**
 * These checks take resolved limits rather than a plan name so that the caller
 * decides where the numbers come from — in the app that is the backend
 * subscription_plans table, via `usePlanLimits()`.
 */

export interface AccessCheckResult {
  allowed: boolean;
  reason?: string;
  currentUsage: number;
  limit: number;
  isAtLimit: boolean;
  upgradeRequired: boolean;
}

/**
 * Check if user can add more social accounts
 */
export function canAddSocialAccount(
  currentAccountCount: number,
  limits: PlanLimits
): AccessCheckResult {
  const limit = limits.maxSocialAccounts;

  if (isUnlimited(limit)) {
    return {
      allowed: true,
      currentUsage: currentAccountCount,
      limit: -1,
      isAtLimit: false,
      upgradeRequired: false,
    };
  }

  const allowed = currentAccountCount < limit;
  const isAtLimit = currentAccountCount >= limit;

  return {
    allowed,
    reason: allowed
      ? undefined
      : `You've reached the limit of ${limit} social accounts for your ${limits.name} plan.`,
    currentUsage: currentAccountCount,
    limit,
    isAtLimit,
    upgradeRequired: !allowed,
  };
}

/**
 * Check if user can add more clients (for agency plans)
 */
export function canAddClient(
  currentClientCount: number,
  limits: PlanLimits
): AccessCheckResult {
  const limit = limits.maxClients ?? 0;

  if (isUnlimited(limit)) {
    return {
      allowed: true,
      currentUsage: currentClientCount,
      limit: -1,
      isAtLimit: false,
      upgradeRequired: false,
    };
  }

  const allowed = currentClientCount < limit;
  const isAtLimit = currentClientCount >= limit;

  return {
    allowed,
    reason: allowed
      ? undefined
      : `You've reached the limit of ${limit} clients for your ${limits.name} plan.`,
    currentUsage: currentClientCount,
    limit,
    isAtLimit,
    upgradeRequired: !allowed,
  };
}

/**
 * Check if user can create more posts this month
 */
export function canCreatePost(
  postsThisMonth: number,
  limits: PlanLimits
): AccessCheckResult {
  const limit = limits.maxPostsPerMonth;

  if (isUnlimited(limit)) {
    return {
      allowed: true,
      currentUsage: postsThisMonth,
      limit: -1,
      isAtLimit: false,
      upgradeRequired: false,
    };
  }

  const allowed = postsThisMonth < limit;
  const isAtLimit = postsThisMonth >= limit;

  return {
    allowed,
    reason: allowed
      ? undefined
      : `You've reached the limit of ${limit} posts per month for your ${limits.name} plan.`,
    currentUsage: postsThisMonth,
    limit,
    isAtLimit,
    upgradeRequired: !allowed,
  };
}

/**
 * Check if user can add more team members
 */
export function canAddUser(
  currentUserCount: number,
  limits: PlanLimits
): AccessCheckResult {
  const limit = limits.maxUsers;

  if (isUnlimited(limit)) {
    return {
      allowed: true,
      currentUsage: currentUserCount,
      limit: -1,
      isAtLimit: false,
      upgradeRequired: false,
    };
  }

  const allowed = currentUserCount < limit;
  const isAtLimit = currentUserCount >= limit;

  return {
    allowed,
    reason: allowed
      ? undefined
      : `You've reached the limit of ${limit} users for your ${limits.name} plan.`,
    currentUsage: currentUserCount,
    limit,
    isAtLimit,
    upgradeRequired: !allowed,
  };
}

/**
 * Get usage percentage
 */
export function getUsagePercentage(current: number, limit: number): number {
  if (isUnlimited(limit)) {
    return 0;
  }
  return Math.min(100, (current / limit) * 100);
}

/**
 * Check if nearing limit (80% or more)
 */
export function isNearingLimit(current: number, limit: number): boolean {
  if (isUnlimited(limit)) {
    return false;
  }
  return getUsagePercentage(current, limit) >= 80;
}

/**
 * Get plan limits for display
 */
export function getPlanLimitsForDisplay(limits: PlanLimits) {
  return {
    socialAccounts: isUnlimited(limits.maxSocialAccounts) ? 'Unlimited' : limits.maxSocialAccounts,
    posts: isUnlimited(limits.maxPostsPerMonth) ? 'Unlimited' : `${limits.maxPostsPerMonth}/month`,
    users: isUnlimited(limits.maxUsers) ? 'Unlimited' : limits.maxUsers,
    clients: limits.maxClients ? (isUnlimited(limits.maxClients) ? 'Unlimited' : limits.maxClients) : 'N/A',
  };
}
