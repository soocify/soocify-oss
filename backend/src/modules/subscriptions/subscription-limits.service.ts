import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SocialAccountSyncRun } from '../social-accounts/entities/social-account-sync-run.entity';
import { Organization } from '../organizations/entities/organization.entity';

export enum SubscriptionLimitType {
  POSTS = 'posts',
  CLIENTS = 'clients',
  SOCIAL_ACCOUNTS = 'social_accounts',
  USERS = 'users',
}

/**
 * Plan limits, self-hosted edition.
 *
 * The open-source build has no plans, billing or quotas: every workspace can use
 * every feature without limits. The methods keep the shape the rest of the app
 * calls, so a fork can add its own limits here in one place.
 */
@Injectable()
export class SubscriptionLimitsService {
  constructor(
    @InjectRepository(SocialAccountSyncRun)
    private readonly syncRunRepository: Repository<SocialAccountSyncRun>,
    @InjectRepository(Organization)
    private readonly organizationRepository: Repository<Organization>,
  ) {}

  async overPlanLimitAccountIds(_organizationId: string): Promise<Set<string>> {
    return new Set();
  }

  async overPlanLimitChannelIds(_organizationId: string): Promise<Set<string>> {
    return new Set();
  }

  async hasCapability(_organizationId: string, _capability: string): Promise<boolean> {
    return true;
  }

  async assertCapability(_organizationId: string, _capability: string, _featureName: string): Promise<void> {}
  /** Self-hosted: no plan limits. */
  async limitFor(_organizationId: string, _key: string): Promise<number> {
    return -1;
  }

  async getAnalyticsWindow(_organizationId: string): Promise<{
    analyticsDays: number;
    earliest: Date | null;
    planName: string | null;
  }> {
    return { analyticsDays: -1, earliest: null, planName: null };
  }

  async clampAnalyticsStart(_organizationId: string, requested?: Date): Promise<Date | undefined> {
    return requested;
  }

  async checkSubscriptionExpiration(_organizationId: string): Promise<void> {}
  async checkPostCreationLimit(_organizationId: string): Promise<void> {}
  async assertChannelsWithinPlan(_organizationId: string, _socialAccountIds: string[]): Promise<void> {}
  async checkChannelQueueLimit(_organizationId: string, _socialAccountIds: string[]): Promise<void> {}
  async checkMonthlyPostLimit(_organizationId: string): Promise<void> {}
  async checkLibraryLimit(_organizationId: string, _kind: 'categories' | 'hashtagSets' | 'feeds'): Promise<void> {}
  async checkClientCreationLimit(_organizationId: string): Promise<void> {}
  async checkSocialAccountLimit(_organizationId: string, _platform?: string): Promise<void> {}
  async checkUserLimit(_organizationId: string, _roleId?: string | null): Promise<void> {}
  async checkLimit(_organizationId: string, _limitType: SubscriptionLimitType): Promise<void> {}

  /** No plan in the self-hosted edition. */
  async myPlan(_organizationId: string): Promise<Record<string, any> | null> {
    return null;
  }

  async maxDailySyncs(_organizationId: string): Promise<number> {
    return -1;
  }

  async syncQuota(_organizationId: string): Promise<{
    max: number;
    used: number;
    remaining: number;
    unlimited: boolean;
    resetsOn: string;
  }> {
    const tomorrow = new Date();
    tomorrow.setUTCHours(24, 0, 0, 0);
    return { max: -1, used: 0, remaining: -1, unlimited: true, resetsOn: tomorrow.toISOString() };
  }

  async assertSyncQuota(_organizationId: string): Promise<void> {}

  /** Kept: the sync history is shown on the channel page. */
  async recordSyncRun(input: {
    organizationId: string;
    socialAccountId?: string | null;
    userId?: string | null;
    trigger: 'manual' | 'automatic';
    scope: 'account' | 'organization';
    kind: 'posts' | 'profile' | 'snapshot';
    status?: 'succeeded' | 'failed';
    accountsSynced?: number;
    postsImported?: number;
    error?: string | null;
  }): Promise<void> {
    try {
      const organization = await this.organizationRepository.findOne({
        where: { id: input.organizationId },
        select: ['id', 'timezone'],
      });
      const localDate = new Intl.DateTimeFormat('en-CA', {
        timeZone: organization?.timezone || 'UTC',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date());
      await this.syncRunRepository.save(
        this.syncRunRepository.create({
          organizationId: input.organizationId,
          socialAccountId: input.socialAccountId ?? null,
          userId: input.userId ?? null,
          trigger: input.trigger,
          scope: input.scope,
          kind: input.kind,
          status: input.status ?? 'succeeded',
          accountsSynced: input.accountsSynced ?? 0,
          postsImported: input.postsImported ?? 0,
          error: input.error ?? null,
          localDate,
        }),
      );
    } catch {
      // History only; never fail a sync over it.
    }
  }
}
