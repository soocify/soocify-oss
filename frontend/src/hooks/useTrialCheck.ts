/**
 * Trial and subscription state, self-hosted edition: there are no trials or
 * plans, so every workspace is active and nothing is ever locked.
 */
export function useTrialCheck() {
  return {
    isActive: true,
    isExpired: false,
    daysRemaining: 0,
    expiryDate: null as Date | null,
    startDate: null as Date | null,
    subscriptionActive: true,
    subscriptionStatus: 'active',
    locked: false,
  };
}
