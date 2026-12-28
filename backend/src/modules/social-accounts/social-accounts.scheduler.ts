import { Injectable, Logger } from '@nestjs/common';
import { getErrorMessage } from '@/common/utils';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SocialAccount } from './entities/social-account.entity';
import { SocialAccountSyncRun } from './entities/social-account-sync-run.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { SubscriptionLimitsService } from '../subscriptions/subscription-limits.service';
import { SocialAccountsService } from './social-accounts.service';
import { ChannelInsightsService } from './channel-insights.service';

@Injectable()
export class SocialAccountsScheduler {
  private readonly logger = new Logger(SocialAccountsScheduler.name);
  constructor(
    @InjectRepository(SocialAccount)
    private socialAccountRepository: Repository<SocialAccount>,
    @InjectRepository(Organization)
    private organizationRepository: Repository<Organization>,
    @InjectRepository(SocialAccountSyncRun)
    private syncRunRepository: Repository<SocialAccountSyncRun>,
    private readonly limits: SubscriptionLimitsService,
    private socialAccountsService: SocialAccountsService,
    private readonly channelInsights: ChannelInsightsService,
  ) {}
  /**
   * Sync all social accounts every 24 hours
   * Runs daily at 2:00 AM
   */
  /**
   * Refresh the organizations that chose their own times.
   *
   * Ticks every half hour rather than at the minute a schedule names, because a
   * time is read in the customer's timezone and those are not all whole hours
   * apart. A schedule set to 05:15 runs at 05:30.
   *
   * What stops a slot running twice is the count of automatic runs already
   * recorded today: if two times have passed and two runs exist, nothing is
   * due. That also means a missed tick catches up rather than being skipped.
   */
  @Cron(CronExpression.EVERY_30_MINUTES)
  async handleScheduledSync() {
    const organizations = await this.organizationRepository.find({
      where: { autoSyncEnabled: true },
      select: ['id', 'timezone', 'autoSyncTimes'],
    });

    for (const organization of organizations) {
      try {
        const times = (organization.autoSyncTimes || []).filter(Boolean).sort();
        if (times.length === 0) continue;

        const timezone = organization.timezone || 'UTC';
        const localDate = this.localDate(timezone);
        const localTime = this.localTime(timezone);

        const slotsPassed = times.filter((time) => time <= localTime).length;
        if (slotsPassed === 0) continue;

        const alreadyRun = await this.syncRunRepository.count({
          where: { organizationId: organization.id, localDate, trigger: 'automatic' },
        });
        if (alreadyRun >= slotsPassed) continue;

        // The allowance is shared with the button, so a customer who already
        // refreshed by hand has spent this slot.
        const quota = await this.limits.syncQuota(organization.id);
        if (!quota.unlimited && quota.remaining <= 0) continue;

        const result = await this.syncAllAccounts(organization.id, { automatic: true });
        await this.limits.recordSyncRun({
          organizationId: organization.id,
          trigger: 'automatic',
          scope: 'organization',
          kind: 'profile',
          accountsSynced: result.success,
        });
      } catch (error) {
        this.logger.error(
          `Scheduled sync failed for organization ${organization.id}: ${getErrorMessage(error)}`,
        );
      }
    }
  }

  /** "YYYY-MM-DD" in the given timezone. */
  private localDate(timezone: string): string {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  }

  /** "HH:MM", 24-hour, in the given timezone. */
  private localTime(timezone: string): string {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date());
    const hour = parts.find((part) => part.type === 'hour')?.value ?? '00';
    const minute = parts.find((part) => part.type === 'minute')?.value ?? '00';
    return `${hour}:${minute}`;
  }

  /**
   * The nightly fallback, for organizations that never set a schedule.
   *
   * Kept rather than removed: dropping it would silently stop automatic syncing
   * for every organization already relying on it. Organizations that chose
   * their own times are skipped here — they are served above — and the run is
   * counted against the plan like any other.
   */
  @Cron(CronExpression.EVERY_DAY_AT_2AM)
  async handleDailyAccountSync() {
    this.logger.log('Starting nightly social account sync for unscheduled organizations...');

    const organizations = await this.organizationRepository.find({
      where: { autoSyncEnabled: false },
      select: ['id'],
    });

    for (const organization of organizations) {
      try {
        const quota = await this.limits.syncQuota(organization.id);
        if (!quota.unlimited && quota.remaining <= 0) continue;

        const result = await this.syncAllAccounts(organization.id, { automatic: true });
        await this.limits.recordSyncRun({
          organizationId: organization.id,
          trigger: 'automatic',
          scope: 'organization',
          kind: 'profile',
          accountsSynced: result.success,
        });
      } catch (error) {
        this.logger.error(
          `Nightly sync failed for organization ${organization.id}: ${getErrorMessage(error)}`,
        );
      }
    }
  }

  /**
   * Sync posts from all social accounts every 24 hours
   * Runs daily at 3:00 AM (after account sync)
   */
  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async handleDailyPostSync() {
    this.logger.log('Starting daily post sync for all accounts...');
    await this.syncAllAccountPosts(undefined, { automatic: true });
  }

  /**
   * Record where every channel stands today.
   *
   * Growth cannot be computed from the live counts alone: a platform reports what a
   * channel has now, never what it had last week. One row per account per day is what
   * makes "+120 followers this month" answerable at all, and it is only ever gathered
   * going forwards — a day not captured is a day that cannot be reconstructed later.
   *
   * Runs after the account sync at 2AM, so the follower counts it stores are the ones
   * just refreshed rather than yesterday's.
   */
  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  async handleDailyMetricSnapshot() {
    const organizations = await this.socialAccountRepository
      .createQueryBuilder('account')
      .select('DISTINCT account.organization_id', 'organizationId')
      .where('account.is_active = true')
      .getRawMany();

    let synced = 0;
    let failed = 0;

    for (const { organizationId } of organizations) {
      try {
        const result = await this.channelInsights.syncOrganization(organizationId, { automatic: true });
        synced += result.synced;
        failed += result.failed;
      } catch (error) {
        failed += 1;
        this.logger.error(
          `Metric snapshot failed for organization ${organizationId}: ${getErrorMessage(error)}`,
        );
      }
    }

    this.logger.log(`Daily metric snapshot: ${synced} captured, ${failed} failed`);
    return { synced, failed };
  }
  //  * Sync all active social accounts
  //  * This can also be called manually
  /**
   * Sync social accounts.
   *
   * With no organizationId this covers every tenant — that is the nightly cron's
   * job. Anything triggered by a signed-in user must pass their organizationId,
   * or one tenant's click would sync everyone else's accounts.
   */
  async syncAllAccounts(
    organizationId?: string,
    options: { automatic?: boolean } = {},
  ): Promise<{ success: number; failed: number; total: number }> {
    this.logger.log(
      organizationId
        ? `Fetching active social accounts for organization ${organizationId}...`
        : 'Fetching all active social accounts...',
    );
    const accounts = await this.socialAccountRepository.find({
      where: {
        isActive: true,
        ...(organizationId ? { organizationId } : {}),
        // An account whose login the platform refused is left for the person to
        // reconnect: retrying it on a timer only fails again, every time.
        ...(options.automatic || !organizationId ? { needsReconnect: false } : {}),
      },
    });
    this.logger.log(`Found ${accounts.length} active accounts to sync`);
    let successCount = 0;
    let failedCount = 0;
    let skippedCount = 0;
    for (const account of accounts) {
      try {
        // A channel the organization's plan no longer covers is skipped, not
        // failed: syncing it costs a platform API call to fetch data nobody is
        // entitled to read, and counting it as a failure would bury real ones.
        if (
          await this.socialAccountsService.isOverPlanLimit(
            account.id,
            account.organizationId,
          )
        ) {
          skippedCount++;
          continue;
        }

        this.logger.log(`Syncing account: ${account.platform} - ${account.accountName} (${account.id})`);
        // Use the existing syncAccount method from SocialAccountsService
        await this.socialAccountsService.syncAccount(account.id, account.organizationId);
        successCount++;
        this.logger.log(`✅ Successfully synced: ${account.platform} - ${account.accountName}`);
      } catch (error) {
        failedCount++;
        this.logger.error(
          `❌ Failed to sync account: ${account.platform} - ${account.accountName}`,
          getErrorMessage(error),
        );
        this.logger.error(error.stack);
      }
    }
    if (skippedCount > 0) {
      this.logger.log(
        `Skipped ${skippedCount} account(s) not covered by their organization's plan`,
      );
    }
    const summary = {
      success: successCount,
      failed: failedCount,
      total: accounts.length,
    };
    this.logger.log(`
      ========================================
      Social Account Sync Summary
      Total Accounts: ${summary.total}
      Successfully Synced: ${summary.success}
      Failed: ${summary.failed}
    `);
    return summary;
  }
  //  * Sync accounts for a specific organization
  //  * @param organizationId The organization ID to sync accounts for
  async syncOrganizationAccounts(organizationId: string, clientId: string): Promise<{ success: number; failed: number; total: number }> {
    this.logger.log(`Syncing accounts for organization: ${organizationId}`);
    
    // Find accounts with the correct where clause
    const accounts = await this.socialAccountRepository.find({
      where: {
        organizationId: organizationId,  // Use the parameter directly
        isActive: true,
      },
    });
    this.logger.log(`Found ${accounts.length} active accounts for organization ${organizationId}`);
    let successCount = 0;
    let failedCount = 0;
    for (const account of accounts) {
      try {
        this.logger.log(`Syncing account: ${account.platform} - ${account.accountName} (${account.id})`);
        // Use the existing syncAccount method from SocialAccountsService
        await this.socialAccountsService.syncAccount(account.id, account.organizationId);
        successCount++;
        this.logger.log(`✅ Successfully synced: ${account.platform} - ${account.accountName}`);
      } catch (error) {
        failedCount++;
        this.logger.error(
          `❌ Failed to sync account: ${account.platform} - ${account.accountName}`,
          getErrorMessage(error),
        );
        this.logger.error(error.stack);
      }
    }
    const summary = {
      success: successCount,
      failed: failedCount,
      total: accounts.length,
    };
    this.logger.log(`
      ========================================
      Social Account Sync Summary
      Total Accounts: ${summary.total}
      Successfully Synced: ${summary.success}
      Failed: ${summary.failed}
    `);
    return summary;
  }

  /**
   * Sync posts from every active account, on any connected channel.
   * Fetches the last 30 days of posts with all analytics data.
   */
  /** As syncAllAccounts: pass organizationId for anything a user triggered. */
  async syncAllAccountPosts(
    organizationId?: string,
    options: { automatic?: boolean } = {},
  ): Promise<{ success: number; failed: number; total: number; skipped: number }> {
    this.logger.log(
      organizationId
        ? `Fetching active social accounts for post sync in organization ${organizationId}...`
        : 'Fetching all active social accounts for post sync...',
    );

    // Every platform can be synced: the ones without a bespoke fetcher go through their
    // adapter's fetchPosts(). An account whose channel somehow has neither is counted as
    // skipped below rather than filtered out here.
    const accountsToSync = await this.socialAccountRepository.find({
      where: {
        isActive: true,
        ...(organizationId ? { organizationId } : {}),
        // An account whose login the platform refused is left for the person to
        // reconnect: retrying it on a timer only fails again, every time.
        ...(options.automatic || !organizationId ? { needsReconnect: false } : {}),
      },
    });

    this.logger.log(`Found ${accountsToSync.length} active accounts to sync posts for`);

    let successCount = 0;
    let failedCount = 0;
    let skippedCount = 0;

    for (const account of accountsToSync) {
      try {
        // The account loop above skips channels beyond the plan; this one did
        // not, so post importing kept running for channels that cannot be read.
        if (
          await this.socialAccountsService.isOverPlanLimit(
            account.id,
            account.organizationId,
          )
        ) {
          skippedCount++;
          continue;
        }

        this.logger.log(`Syncing posts for: ${account.platform} - ${account.accountName} (${account.id})`);

        // Sync last 30 days of posts with analytics
        // We need a userId for the syncPlatformPosts method - using null or system user
        // You may want to create a system user for automated tasks
        const result = await this.socialAccountsService.syncPlatformPosts(
          account.id,
          account.organizationId,
          30, // Last 30 days
          'system' // System user ID for automated syncs
        );

        successCount++;
        this.logger.log(
          `✅ Successfully synced ${result.postsImported} posts for: ${account.platform} - ${account.accountName}`
        );
      } catch (error) {
        // Check if it's a "not supported" error
        if (getErrorMessage(error).includes('not supported')) {
          skippedCount++;
          this.logger.log(`⏭️  Skipped unsupported platform: ${account.platform} - ${account.accountName}`);
        } else {
          failedCount++;
          this.logger.error(
            `❌ Failed to sync posts for: ${account.platform} - ${account.accountName}`,
            getErrorMessage(error),
          );
          this.logger.error(error.stack);
        }
      }
    }

    const summary = {
      success: successCount,
      failed: failedCount,
      skipped: skippedCount,
      total: accountsToSync.length,
    };

    this.logger.log(`
      ========================================
      Daily Post Sync Summary
      Total Accounts Processed: ${summary.total}
      Successfully Synced: ${summary.success}
      Failed: ${summary.failed}
      Skipped: ${summary.skipped}
      ========================================
    `);

    return summary;
  }
}
