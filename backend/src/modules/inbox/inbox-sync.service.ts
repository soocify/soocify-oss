import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InboxService } from './inbox.service';
import { SyncTrigger } from '../sync-logs/entities/channel-sync-log.entity';
import { PlatformType } from '../../common/enums';
import { ConfigService } from '@nestjs/config';
import { FAST_POLL_MINUTES, inboxDelivery } from './inbox-delivery';
import { backgroundJobsEnabled } from '../../common/utils/background-jobs';

/**
 * Keeps the inbox current for the platforms that do not push.
 *
 * Meta delivers comments and messages by webhook, but YouTube, LinkedIn and
 * Google Business have no equivalent for this, and a webhook that was missed
 * while the app was down would otherwise be lost. A short periodic pull is the
 * backstop that makes the inbox trustworthy either way — ingestion is idempotent,
 * so anything a webhook already stored is skipped here.
 */
@Injectable()
export class InboxSyncService implements OnApplicationBootstrap {
  private readonly logger = new Logger(InboxSyncService.name);

  /** How far back each sweep looks. Wider than the interval, to cover a missed run. */
  private static readonly LOOKBACK_MINUTES = 30;

  private fastRunning = false;

  constructor(
    private readonly inboxService: InboxService,
    private readonly config: ConfigService,
  ) {}

  /**
   * Every two minutes, for organizations with AI replies on: their customers are
   * waiting on an answer, and ten minutes is too long. Only platforms that do not
   * push; webhook platforms are already near-instant.
   */
  @Cron(`*/${FAST_POLL_MINUTES} * * * *`)
  async syncAutoReplyAccounts(): Promise<void> {
    if (this.fastRunning) return; // a slow run is still going; skip rather than pile up
    this.fastRunning = true;
    try {
      const accounts = (await this.inboxService.findAutoReplyAccounts()).filter(
        (account) => inboxDelivery(account.platform, this.config) === 'polling',
      );
      const since = this.lookbackFrom(FAST_POLL_MINUTES * 4);
      let ingested = 0;
      for (const account of accounts) {
        ingested += await this.inboxService.syncAccount(account, since, { quietWhenEmpty: true });
      }
      if (ingested) this.logger.log(`Fast inbox sync stored ${ingested} new message(s)`);
    } catch (error: any) {
      this.logger.warn(`Fast inbox sync failed: ${error?.message}`);
    } finally {
      this.fastRunning = false;
    }
  }

  /** Every ten minutes, only for platforms that do not push. */
  @Cron(CronExpression.EVERY_10_MINUTES)
  async syncAll(): Promise<void> {
    await this.sweep('polling', this.lookbackFrom(), 'Inbox sync');
  }

  /**
   * Hourly safety net for webhook platforms: catches a delivery that was lost
   * (a dropped subscription, a failed retry). Looks back further than the
   * interval so a missed run is covered too.
   */
  @Cron(CronExpression.EVERY_HOUR)
  async syncWebhookBackstop(): Promise<void> {
    await this.sweep('webhook', this.lookbackFrom(90), 'Webhook backstop');
  }

  /**
   * On start, catch up webhook platforms for the time the server was down:
   * pushes sent then may have been given up on. Delayed so boot is not slowed.
   */
  onApplicationBootstrap(): void {
    if (!backgroundJobsEnabled()) return;
    const timer = setTimeout(() => {
      void this.sweep('webhook', this.lookbackFrom(6 * 60), 'Startup catch-up');
    }, 30_000);
    timer.unref?.();
  }

  private readonly running = new Set<string>();

  private async sweep(mode: 'polling' | 'webhook', since: Date, label: string): Promise<void> {
    if (this.running.has(mode)) return; // a slow run is still going; skip rather than pile up
    this.running.add(mode);
    try {
      const accounts = (await this.inboxService.findSyncableAccounts()).filter(
        (account) => inboxDelivery(account.platform, this.config) === mode,
      );
      if (!accounts.length) return;

      let ingested = 0;
      for (const account of accounts) {
        ingested += await this.inboxService.syncAccount(account, since, { quietWhenEmpty: mode === 'webhook' });
      }

      if (ingested) {
        this.logger.log(`${label} stored ${ingested} new message(s) across ${accounts.length} account(s)`);
      }
    } catch (error: any) {
      this.logger.warn(`${label} failed: ${error?.message}`);
    } finally {
      this.running.delete(mode);
    }
  }

  /** An on-demand sweep for one organization, behind the Sync button. */
  async syncOrganization(
    organizationId: string,
    /** Pull everything from this date on, instead of the last day. */
    fromDate?: string,
    /** Only this platform's accounts. Omitted means every connected account. */
    platform?: PlatformType,
    /** Whoever pressed the button, recorded against every run it starts. */
    userId?: string,
  ): Promise<{ accounts: number; newMessages: number }> {
    const accounts = await this.inboxService.findSyncableAccounts(organizationId, platform);

    // A date the author picked wins over the routine window: catching up on an
    // account connected months after the conversations happened is exactly what
    // the one-day default cannot do.
    const chosen = fromDate ? new Date(fromDate) : null;
    const since =
      chosen && !Number.isNaN(chosen.getTime()) ? chosen : this.lookbackFrom(60 * 24);

    this.logger.log(
      `Manual sync: ${platform || 'every platform'}, ${accounts.length} account(s), since ${since.toISOString()}`,
    );

    let ingested = 0;
    for (const account of accounts) {
      ingested += await this.inboxService.syncAccount(account, since, {
        trigger: SyncTrigger.USER,
        userId,
      });
    }

    return { accounts: accounts.length, newMessages: ingested };
  }

  private lookbackFrom(minutes = InboxSyncService.LOOKBACK_MINUTES): Date {
    return new Date(Date.now() - minutes * 60 * 1000);
  }
}
