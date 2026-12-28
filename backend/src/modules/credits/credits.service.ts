import { Injectable } from '@nestjs/common';
import { TransactionReason } from './entities/credit-transaction.entity';

/**
 * Platform credits, self-hosted edition: there is no wallet, so the balance is
 * unlimited and spending is a no-op. Kept as one place to add metering in a fork.
 */
@Injectable()
export class CreditsService {
  async getCreditBalance(_organizationId: string): Promise<{
    balance: number;
    totalEarned: number;
    totalUsed: number;
    isExhausted: boolean;
  }> {
    return { balance: Number.MAX_SAFE_INTEGER, totalEarned: 0, totalUsed: 0, isExhausted: false };
  }

  async deductCredits(
    _organizationId: string,
    _amount: number,
    _reason: TransactionReason,
    _userId?: string,
    _description?: string,
    _metadata?: Record<string, any>,
  ): Promise<void> {}
}
