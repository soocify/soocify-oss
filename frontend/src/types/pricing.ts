/**
 * Pricing plan types and interfaces
 */

export interface PricingPlan {
  id: string;
  name: string;
  slug: string;
  description: string;
  tier: string;
  accountType: 'company' | 'agency' | 'creator';
  priceMonthly: number;
  priceYearly: number;
  isPopular: boolean;
  isCustomPrice: boolean;
  isActive: boolean;
  features: string[];
  limits: {
    maxSocialAccounts: number;
    maxPostsPerMonth: number;
    maxUsers: number;
    maxClients?: number;
  };
  capabilities: {
    hasAdvancedAnalytics: boolean;
    hasApiAccess: boolean;
    hasWhiteLabel: boolean;
    hasPrioritySupport: boolean;
    hasApprovalWorkflows: boolean;
  };
  displayOrder: number;
  trialDays: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreatePricingPlanDto {
  name: string;
  slug: string;
  description: string;
  tier: string;
  accountType: 'company' | 'agency' | 'creator';
  monthlyPrice: number;
  yearlyPrice: number;
  isPopular: boolean;
  features: string[];
  limits: {
    maxSocialAccounts: number;
    maxPostsPerMonth: number;
    maxUsers: number;
    maxClients?: number;
  };
  capabilities: {
    hasAdvancedAnalytics: boolean;
    hasApiAccess: boolean;
    hasWhiteLabel: boolean;
    hasPrioritySupport: boolean;
    hasApprovalWorkflows: boolean;
  };
  displayOrder: number;
  trialDays: number;
}

export interface UpdatePricingPlanDto extends Partial<CreatePricingPlanDto> {
  isActive?: boolean;
}

export interface PricingPlanFilters {
  accountType?: 'company' | 'agency' | 'creator' | 'all';
  isActive?: boolean;
}
