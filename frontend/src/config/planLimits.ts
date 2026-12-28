/**
 * Plan limits configuration
 * Defines the limits for each subscription plan
 */

export interface PlanLimits {
  name: string;
  maxSocialAccounts: number;
  maxPostsPerMonth: number;
  maxUsers: number;
  maxClients?: number; // For agency plans
  /**
   * How far back analytics may be queried, in days. -1 keeps them for good.
   *
   * The server clamps every analytics request to this, so the pickers only need
   * to say why an option is unavailable — they are not the enforcement.
   */
  analyticsDays?: number;
  /** Tagging posts with hashtags at all. Absent means included. */
  hasHashtags?: boolean;
  hasAdvancedAnalytics: boolean;
  hasApiAccess: boolean;
  hasWhiteLabel: boolean;
  hasPrioritySupport: boolean;
  hasApprovalWorkflows: boolean;
  /** The unified inbox. Absent means included, matching the server's rule. */
  hasInbox?: boolean;
  trialDays: number;
}

// Company Plans
export const COMPANY_PLANS: Record<string, PlanLimits> = {
  free: {
    name: 'Free',
    maxSocialAccounts: 2,
    maxPostsPerMonth: 10,
    maxUsers: 1,
    hasHashtags: false,
    hasAdvancedAnalytics: false,
    hasApiAccess: false,
    hasWhiteLabel: false,
    hasPrioritySupport: false,
    hasApprovalWorkflows: false,
    analyticsDays: 7,
    trialDays: 0,
  },
  starter: {
    name: 'Starter',
    maxSocialAccounts: 5,
    maxPostsPerMonth: 100,
    maxUsers: 3,
    hasAdvancedAnalytics: true,
    hasApiAccess: false,
    hasWhiteLabel: false,
    hasPrioritySupport: false,
    hasApprovalWorkflows: false,
    analyticsDays: 365,
    trialDays: 14,
  },
  professional: {
    name: 'Professional',
    maxSocialAccounts: 15,
    maxPostsPerMonth: -1, // Unlimited
    maxUsers: 10,
    hasAdvancedAnalytics: true,
    hasApiAccess: true,
    hasWhiteLabel: false,
    hasPrioritySupport: true,
    hasApprovalWorkflows: true,
    analyticsDays: -1,
    trialDays: 14,
  },
  enterprise: {
    name: 'Enterprise',
    maxSocialAccounts: -1, // Unlimited
    maxPostsPerMonth: -1, // Unlimited
    maxUsers: -1, // Unlimited
    hasAdvancedAnalytics: true,
    hasApiAccess: true,
    hasWhiteLabel: true,
    hasPrioritySupport: true,
    hasApprovalWorkflows: true,
    analyticsDays: -1,
    trialDays: 14,
  },
};

// Agency Plans
export const AGENCY_PLANS: Record<string, PlanLimits> = {
  'starter-agency': {
    name: 'Starter Agency',
    maxSocialAccounts: 10, // Per client
    maxPostsPerMonth: 500,
    maxUsers: 5, // Per client
    maxClients: 5,
    hasAdvancedAnalytics: false,
    hasApiAccess: false,
    hasWhiteLabel: false,
    hasPrioritySupport: false,
    hasApprovalWorkflows: false,
    analyticsDays: 365,
    trialDays: 14,
  },
  'professional-agency': {
    name: 'Professional Agency',
    maxSocialAccounts: 25, // Per client
    maxPostsPerMonth: -1, // Unlimited
    maxUsers: 10, // Per client
    maxClients: 20,
    hasAdvancedAnalytics: true,
    hasApiAccess: true,
    hasWhiteLabel: true,
    hasPrioritySupport: true,
    hasApprovalWorkflows: true,
    analyticsDays: -1,
    trialDays: 14,
  },
  'agency-plus': {
    name: 'Agency Plus',
    maxSocialAccounts: -1, // Unlimited per client
    maxPostsPerMonth: -1, // Unlimited
    maxUsers: -1, // Unlimited per client
    maxClients: 50,
    hasAdvancedAnalytics: true,
    hasApiAccess: true,
    hasWhiteLabel: true,
    hasPrioritySupport: true,
    hasApprovalWorkflows: true,
    analyticsDays: -1,
    trialDays: 14,
  },
  'enterprise-agency': {
    name: 'Enterprise Agency',
    maxSocialAccounts: -1, // Unlimited
    maxPostsPerMonth: -1, // Unlimited
    maxUsers: -1, // Unlimited
    maxClients: -1, // Unlimited
    hasAdvancedAnalytics: true,
    hasApiAccess: true,
    hasWhiteLabel: true,
    hasPrioritySupport: true,
    hasApprovalWorkflows: true,
    analyticsDays: -1,
    trialDays: 14,
  },
};

/**
 * Get plan limits by plan name
 */
export function getPlanLimits(planName: string, accountType: 'company' | 'agency' = 'company'): PlanLimits {
  const normalizedPlanName = planName.toLowerCase().replace(/\s+/g, '-');

  if (accountType === 'agency') {
    return AGENCY_PLANS[normalizedPlanName] || AGENCY_PLANS['starter-agency'];
  }

  return COMPANY_PLANS[normalizedPlanName] || COMPANY_PLANS['free'];
}

/**
 * Check if a limit is unlimited
 */
export function isUnlimited(limit: number): boolean {
  return limit === -1;
}

/**
 * Get the next plan upgrade option
 */
export function getNextPlan(currentPlan: string, accountType: 'company' | 'agency' = 'company'): string | null {
  const planOrder = accountType === 'company'
    ? ['free', 'starter', 'professional', 'enterprise']
    : ['starter-agency', 'professional-agency', 'agency-plus', 'enterprise-agency'];

  const normalizedPlanName = currentPlan.toLowerCase().replace(/\s+/g, '-');
  const currentIndex = planOrder.indexOf(normalizedPlanName);

  // An unrecognised plan means "no plan we know about", not "the top plan" —
  // treat it as the entry tier, matching the fallback getPlanLimits() uses.
  const effectiveIndex = currentIndex === -1 ? 0 : currentIndex;

  if (effectiveIndex === planOrder.length - 1) {
    return null;
  }

  return planOrder[effectiveIndex + 1];
}
