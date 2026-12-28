/**
 * Trial tracking utilities
 * Handles trial period calculations and status checks
 */

export interface TrialStatus {
  isActive: boolean;
  isExpired: boolean;
  daysRemaining: number;
  expiryDate: Date | null;
  startDate: Date | null;
}

/**
 * Calculate trial status based on subscription data
 */
export function getTrialStatus(
  subscriptionStatus: string,
  trialStartDate: string | Date | null,
  trialEndDate: string | Date | null
): TrialStatus {
  const now = new Date();

  // If no trial dates provided, return inactive trial
  if (!trialStartDate || !trialEndDate) {
    return {
      isActive: false,
      isExpired: false,
      daysRemaining: 0,
      expiryDate: null,
      startDate: null,
    };
  }

  const startDate = new Date(trialStartDate);
  const endDate = new Date(trialEndDate);

  // Calculate days remaining
  const timeDiff = endDate.getTime() - now.getTime();
  const daysRemaining = Math.ceil(timeDiff / (1000 * 60 * 60 * 24));

  const isActive = subscriptionStatus === 'trial' && daysRemaining > 0;
  const isExpired = subscriptionStatus === 'trial' && daysRemaining <= 0;

  return {
    isActive,
    isExpired,
    daysRemaining: Math.max(0, daysRemaining),
    expiryDate: endDate,
    startDate,
  };
}

/**
 * Check if subscription is active (paid or within trial period)
 */
export function isSubscriptionActive(
  subscriptionStatus: string,
  trialStatus: TrialStatus
): boolean {
  return (
    subscriptionStatus === 'active' ||
    subscriptionStatus === 'paid' ||
    (subscriptionStatus === 'trial' && trialStatus.isActive)
  );
}

/**
 * Get trial warning level based on days remaining
 */
export function getTrialWarningLevel(daysRemaining: number): 'info' | 'warning' | 'error' {
  if (daysRemaining <= 0) return 'error';
  if (daysRemaining <= 3) return 'error';
  if (daysRemaining <= 7) return 'warning';
  return 'info';
}

/**
 * Format trial message based on days remaining
 */
export function formatTrialMessage(daysRemaining: number, planName: string): string {
  if (daysRemaining <= 0) {
    return `Your ${planName} trial has expired. Please upgrade to continue using all features.`;
  }
  if (daysRemaining === 1) {
    return `Your ${planName} trial ends tomorrow. Upgrade now to continue!`;
  }
  return `Your ${planName} trial expires in ${daysRemaining} days.`;
}

/**
 * Check if user should be redirected to billing
 */
export function shouldRedirectToBilling(
  subscriptionStatus: string,
  trialStatus: TrialStatus,
  currentPath: string
): boolean {
  // Don't redirect if already on billing or subscribe page
  if (currentPath.includes('/billing') || currentPath.includes('/subscribe')) {
    return false;
  }

  // Redirect if subscription is expired or trial is expired
  return (
    subscriptionStatus === 'expired' ||
    subscriptionStatus === 'cancelled' ||
    (subscriptionStatus === 'trial' && trialStatus.isExpired)
  );
}

/**
 * Calculate trial end date from start date
 */
export function calculateTrialEndDate(startDate: Date, trialDays: number): Date {
  const endDate = new Date(startDate);
  endDate.setDate(endDate.getDate() + trialDays);
  return endDate;
}
