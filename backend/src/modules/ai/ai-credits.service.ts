import { Injectable } from '@nestjs/common';
import { AI_CREDIT_COST } from './ai-pricing';

/**
 * AI usage, self-hosted edition.
 *
 * AI calls go to the provider keys you configure, so there is no credit wallet:
 * every action is allowed and nothing is charged. The shape is kept so a fork can
 * add metering here without touching the callers.
 */

/** What an AI action cost, recorded with each generation. Always zero here. */
export interface AiCreditCharge {
  included: number;
  purchased: number;
  revenueUsd: number;
}

export function billingRecord(charge?: AiCreditCharge | null) {
  return {
    creditsIncluded: charge?.included ?? 0,
    creditsPurchased: charge?.purchased ?? 0,
    revenueUsd: charge?.revenueUsd ?? 0,
  };
}

/** Relative cost of each action, shown in the UI for reference. */
export const AI_ACTION_COSTS = {
  compose: 1,
  trainAccount: 3,
  text: AI_CREDIT_COST.text,
  image: AI_CREDIT_COST.image,
  enhance: AI_CREDIT_COST.enhance,
  video: AI_CREDIT_COST.video,
} as const;

export interface AiCreditBalanceSummary {
  monthlyAllowance: number;
  monthlyUsed: number;
  monthlyRemaining: number;
  purchasedBalance: number;
  totalAvailable: number;
  unlimited: boolean;
  totalUsed: number;
  totalPurchased: number;
  period: string;
  periodStart: string;
  resetsAt: string;
  costs: typeof AI_ACTION_COSTS;
}

@Injectable()
export class AiCreditsService {
  async getBalance(_organizationId: string): Promise<AiCreditBalanceSummary> {
    const now = new Date();
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    return {
      monthlyAllowance: -1,
      monthlyUsed: 0,
      monthlyRemaining: -1,
      purchasedBalance: 0,
      totalAvailable: -1,
      unlimited: true,
      totalUsed: 0,
      totalPurchased: 0,
      period: `${start.getUTCFullYear()}-${String(start.getUTCMonth() + 1).padStart(2, '0')}`,
      periodStart: start.toISOString(),
      resetsAt: end.toISOString(),
      costs: AI_ACTION_COSTS,
    };
  }

  async assertAffordable(organizationId: string, _cost: number): Promise<AiCreditBalanceSummary> {
    return this.getBalance(organizationId);
  }

  async spend(
    organizationId: string,
    _cost: number,
  ): Promise<AiCreditBalanceSummary & { charge: AiCreditCharge }> {
    return { ...(await this.getBalance(organizationId)), charge: { included: 0, purchased: 0, revenueUsd: 0 } };
  }
}
