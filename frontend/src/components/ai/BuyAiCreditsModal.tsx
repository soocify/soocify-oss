'use client';

/**
 * AI usage as the server reports it. In the self-hosted edition AI runs on your
 * own provider keys, so `unlimited` is always true and nothing is bought.
 */
export interface AiCreditBalance {
  monthlyAllowance: number;
  monthlyUsed: number;
  monthlyRemaining: number;
  purchasedBalance: number;
  totalAvailable: number;
  unlimited: boolean;
  totalUsed: number;
  totalPurchased: number;
  period: string;
  resetsAt?: string;
  costs: {
    compose: number;
    trainAccount: number;
    text: number;
    image: number;
    enhance: number;
    video: number;
  };
}

/** Kept so callers compile; there is nothing to buy in the self-hosted edition. */
export function BuyAiCreditsModal(_props: {
  open: boolean;
  onClose: () => void;
  balance: AiCreditBalance | null;
  onPurchased?: (updated: AiCreditBalance) => void;
}) {
  return null;
}
