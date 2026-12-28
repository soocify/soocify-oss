export enum CouponType {
  DISCOUNT = 'discount',
  CREDIT = 'credit',
  TRIAL = 'trial',
}

export enum DiscountType {
  PERCENTAGE = 'percentage',
  FIXED = 'fixed',
}

export enum CouponStatus {
  ACTIVE = 'active',
  EXPIRED = 'expired',
  DISABLED = 'disabled',
  DEPLETED = 'depleted',
}

export enum AccountType {
  COMPANY = 'company',
  AGENCY = 'agency',
}

export interface Coupon {
  id: string;
  code: string;
  couponType: CouponType;
  status: CouponStatus;
  description?: string;

  // Discount fields
  discountType?: DiscountType;
  discountValue?: number;
  minPurchaseAmount?: number;
  maxDiscountAmount?: number;

  // Credit fields
  creditAmount?: number;

  // Trial fields
  trialPlanId?: string;
  trialPlan?: {
    id: string;
    name: string;
    tier: string;
  };
  trialDurationMonths?: number;

  // Usage limits
  maxUses?: number;
  timesUsed: number;
  perUserLimit?: number;

  // Validity
  validFrom?: string;
  expiresAt?: string;
  isActive: boolean;

  // Restrictions
  appliesToPlans?: string[];
  appliesToAccountTypes?: AccountType[];
  firstTimeOnly: boolean;

  // Metadata
  metadata?: Record<string, any>;
  createdAt: string;
  updatedAt: string;
}

export interface CouponUsage {
  id: string;
  couponId: string;
  organizationId: string;
  userId: string;
  subscriptionId?: string;

  // What was applied
  discountApplied?: number;
  creditAwarded?: number;
  trialGranted: boolean;
  originalAmount?: number;
  finalAmount?: number;

  // When redeemed
  redeemedAt: string;

  // Relations
  coupon?: Coupon;
  organization?: {
    id: string;
    name: string;
    planType: string;
  };
  user?: {
    id: string;
    name: string;
    email: string;
  };
  metadata?: Record<string, any>;
}

export interface CreateCouponDto {
  code: string;
  couponType: CouponType;
  description?: string;

  // Discount
  discountType?: DiscountType;
  discountValue?: number;
  minPurchaseAmount?: number;
  maxDiscountAmount?: number;

  // Credit
  creditAmount?: number;

  // Trial
  trialPlanId?: string;
  trialDurationMonths?: number;

  // Usage limits
  maxUses?: number;
  perUserLimit?: number;

  // Validity
  validFrom?: string;
  expiresAt?: string;
  isActive?: boolean;

  // Restrictions
  appliesToPlans?: string[];
  appliesToAccountTypes?: AccountType[];
  firstTimeOnly?: boolean;

  metadata?: Record<string, any>;
}

export interface UpdateCouponDto extends Partial<CreateCouponDto> {
  status?: CouponStatus;
}

export interface ApplyCouponDto {
  code: string;
  organizationId: string;
  subscriptionId?: string;
  purchaseAmount?: number;
}

export interface ValidateCouponDto {
  code: string;
  organizationId?: string;
  planId?: string;
  purchaseAmount?: number;
}

export interface ValidateCouponResponse {
  valid: boolean;
  couponType?: CouponType;
  discountAmount?: number;
  creditAmount?: number;
  trialDurationMonths?: number;
  trialPlanName?: string;
  message?: string;
  error?: string;
}

export interface ApplyCouponResponse {
  success: boolean;
  type: 'credit' | 'discount' | 'trial';
  creditAwarded?: number;
  newBalance?: number;
  discountAmount?: number;
  originalAmount?: number;
  finalAmount?: number;
  discountPercentage?: number;
  trialDurationMonths?: number;
  planName?: string;
  trialStartDate?: string;
  trialEndDate?: string;
  transaction?: any;
  subscription?: any;
}

export interface CouponStatistics {
  coupon: Coupon;
  totalRedemptions: number;
  remainingUses: number | 'Unlimited';
  totalDiscount: number;
  totalCredits: number;
  totalTrials: number;
  usages: CouponUsage[];
  // Analytics by account type
  usagesByAccountType: {
    company: number;
    agency: number;
  };
  // Top organizations using this coupon
  topOrganizations: {
    organizationId: string;
    organizationName: string;
    planType: string;
    usageCount: number;
    totalValue: number;
  }[];
}

export interface QueryCouponDto {
  couponType?: CouponType;
  status?: CouponStatus;
  search?: string;
  isActive?: boolean;
  includeExpired?: boolean;
}
