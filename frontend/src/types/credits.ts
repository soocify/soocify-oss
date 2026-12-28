export interface CreditBalance {
  balance: number;
  totalEarned: number;
  totalUsed: number;
  isExhausted: boolean;
}

export interface Voucher {
  id: string;
  code: string;
  creditAmount: number;
  status: 'active' | 'used' | 'expired' | 'disabled';
  description?: string;
  maxUses: number;
  timesUsed: number;
  expiresAt?: string;
  usedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreditTransaction {
  id: string;
  type: 'credit' | 'debit';
  reason: string;
  amount: number;
  balanceAfter: number;
  description?: string;
  createdAt: string;
  user?: {
    id: string;
    name: string;
    email: string;
  };
}

export interface ApplyVoucherResponse {
  voucher: Voucher;
  transaction: CreditTransaction;
  organization: {
    creditBalance: number;
  };
}
