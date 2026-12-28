/**
 * Per-organization settings stored in `organizations.settings` (jsonb).
 *
 * Everything is optional on the way in — an organization that has never saved
 * settings has `{}` — so always read through `resolveApprovalSettings()`, which
 * fills in the defaults.
 */

/** What to do with a post still awaiting approval when its scheduled time passes. */
export type MissedApprovalAction = 'reject' | 'publish';

export interface ApprovalSettings {
  /**
   * When true, a user without the `posts:publish` permission cannot schedule
   * directly: their post is created as a draft awaiting approval, keeping the
   * date and time they chose.
   */
  requireApproval: boolean;

  /**
   * The scheduled moment arrives and the post is still unapproved. Either drop
   * it (`reject`) or let it go out late once approved is no longer required
   * (`publish`).
   */
  onMissedSchedule: MissedApprovalAction;
}

export interface AiCreditsState {
  /** AI credits bought using platform credit balance (never expire). */
  purchasedBalance: number;
  /** Monthly plan AI credits consumed during `monthlyPeriod` (YYYY-MM). */
  monthlyUsed: number;
  /** Current YYYY-MM period for the monthly plan AI credit allowance. */
  monthlyPeriod: string;
  /** Lifetime AI credits spent across all AI features. */
  totalUsed: number;
  /** Lifetime AI credits purchased using platform credits. */
  totalPurchased: number;
  /**
   * What the purchased credits still in the wallet were paid for, in USD.
   * Packs are discounted, so a purchased credit is worth anything from $0.06
   * to $0.10; spending takes value out at the wallet's average, which is how
   * revenue per generation is known.
   */
  purchasedValueUsd: number;
}

export interface OrganizationSettings {
  approval?: Partial<ApprovalSettings>;
  aiCredits?: Partial<AiCreditsState>;
  /**
   * Someone picked the timezone in Settings. Until then it may be filled in from
   * the device of whoever signs in; afterwards it is never changed automatically.
   */
  timezoneChosen?: boolean;
}

/** Approval defaults: nothing is gated, and a missed window rejects rather than posting late. */
export const DEFAULT_APPROVAL_SETTINGS: ApprovalSettings = {
  requireApproval: false,
  onMissedSchedule: 'reject',
};

export function resolveApprovalSettings(settings?: OrganizationSettings | null): ApprovalSettings {
  return { ...DEFAULT_APPROVAL_SETTINGS, ...(settings?.approval || {}) };
}
