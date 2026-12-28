import { Injectable, CanActivate, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { SubscriptionLimitsService, SubscriptionLimitType } from '../../modules/subscriptions/subscription-limits.service';
import { CHECK_SUBSCRIPTION_LIMIT_KEY } from '../decorators/check-subscription-limit.decorator';

@Injectable()
export class SubscriptionLimitGuard implements CanActivate {
  constructor(
    private reflector: Reflector,
    private subscriptionLimitsService: SubscriptionLimitsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const limitType = this.reflector.getAllAndOverride<SubscriptionLimitType>(
      CHECK_SUBSCRIPTION_LIMIT_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!limitType) {
      // No subscription check required
      return true;
    }

    const request = context.switchToHttp().getRequest();
    const user = request.user;

    if (!user || !user.organizationId) {
      // This should be caught by JwtAuthGuard first
      return false;
    }

    // Check subscription limit
    await this.subscriptionLimitsService.checkLimit(user.organizationId, limitType);

    return true;
  }
}
