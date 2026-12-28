import { SetMetadata } from '@nestjs/common';
import { SubscriptionLimitType } from '../../modules/subscriptions/subscription-limits.service';

export const CHECK_SUBSCRIPTION_LIMIT_KEY = 'checkSubscriptionLimit';

/**
 * Decorator to check subscription limits before executing endpoint
 * Usage: @CheckSubscriptionLimit(SubscriptionLimitType.POSTS)
 */
export const CheckSubscriptionLimit = (limitType: SubscriptionLimitType) =>
  SetMetadata(CHECK_SUBSCRIPTION_LIMIT_KEY, limitType);
