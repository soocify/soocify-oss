import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { getErrorMessage } from '../../common/utils';
import { Organization } from '../organizations/entities/organization.entity';
import { CompetitorAccount } from './entities/competitor-account.entity';
import { SyncTrigger } from './entities/competitor-sync-run.entity';
import { CompetitorsService } from './competitors.service';

/**
 * Runs each competitor's own schedule.
 *
 * Replaces a single nightly pass over every organization. That was fine while refreshes
 * were free, but a run now spends credits, so who refreshes and when has to be something
 * the customer chose rather than something the deployment does to them. Accounts opt in
 * individually and pick their own time.
 *
 * The tick is every half hour and each account is checked against its own local time,
 * which keeps the scheduler independent of how many organizations exist and of what
 * timezones they are in. Half-hour granularity means a schedule set to 05:15 runs at
 * 05:30 — close enough for a daily refresh, and a third of the wake-ups of a finer tick.
 */
@Injectable()
export class CompetitorsScheduler {
  private readonly logger = new Logger(CompetitorsScheduler.name);

  constructor(
    @InjectRepository(CompetitorAccount)
    private readonly competitorRepository: Repository<CompetitorAccount>,
    @InjectRepository(Organization)
    private readonly organizationRepository: Repository<Organization>,
    private readonly competitorsService: CompetitorsService,
  ) {}

  @Cron(CronExpression.EVERY_30_MINUTES)
  async runDueSchedules() {
    const due = await this.competitorRepository.find({
      where: { autoSyncEnabled: true, isActive: true },
    });

    if (!due.length) return { synced: 0, failed: 0 };

    // Timezones are per organization, and most deployments have few, so they are read
    // once per tick rather than once per competitor.
    const timezones = await this.organizationTimezones(
      [...new Set(due.map(competitor => competitor.organizationId))],
    );

    let synced = 0;
    let failed = 0;

    for (const competitor of due) {
      const timezone = timezones.get(competitor.organizationId) || 'UTC';

      if (!this.isDue(competitor, timezone)) continue;

      // Claimed before the run, not after. A refresh takes up to a minute or two, and
      // without the claim a second tick inside that window would start it again.
      competitor.lastAutoSyncOn = this.localDate(timezone);
      await this.competitorRepository.save(competitor);

      try {
        await this.competitorsService.sync(
          competitor.id,
          competitor.organizationId,
          competitor.autoSyncDays,
          SyncTrigger.SCHEDULED,
        );
        synced += 1;
      } catch (error) {
        // Already recorded against the row and in the run log by sync(); this is only
        // so the scheduler's own summary is honest.
        failed += 1;
        this.logger.warn(
          `Scheduled refresh of ${competitor.handle} failed: ${getErrorMessage(error)}`,
        );
      }
    }

    if (synced || failed) {
      this.logger.log(`Scheduled competitor refresh: ${synced} refreshed, ${failed} failed`);
    }

    return { synced, failed };
  }

  /**
   * Whether this account is due: enough days have passed, and its time has come round.
   *
   * True from its configured minute until the end of that local day, so a run missed
   * because the process was down still happens once the process is back — rather than
   * being skipped until the next interval. lastAutoSyncOn is what keeps it to one run.
   *
   * The interval counts from the previous run rather than from a calendar anchor, so a
   * weekly schedule stays on its weekday instead of drifting each time a run is late.
   */
  private isDue(competitor: CompetitorAccount, timezone: string): boolean {
    if (!competitor.autoSyncAt) return false;

    const today = this.localDate(timezone);
    const interval = Math.max(1, competitor.autoSyncIntervalDays || 1);

    if (competitor.lastAutoSyncOn) {
      const elapsed = this.daysBetween(competitor.lastAutoSyncOn, today);

      // Negative means the stored date is in the future — a timezone was changed, or the
      // clock moved. Treat it as due rather than blocking the schedule indefinitely.
      if (elapsed >= 0 && elapsed < interval) return false;
    }

    const [hour, minute] = competitor.autoSyncAt.split(':').map(Number);
    if (Number.isNaN(hour) || Number.isNaN(minute)) return false;

    const now = this.localTime(timezone);
    return now.hour > hour || (now.hour === hour && now.minute >= minute);
  }

  /** Whole days from one YYYY-MM-DD to another, both read as calendar dates. */
  private daysBetween(from: string, to: string): number {
    const start = Date.parse(`${from}T00:00:00Z`);
    const end = Date.parse(`${to}T00:00:00Z`);

    if (Number.isNaN(start) || Number.isNaN(end)) return Number.MAX_SAFE_INTEGER;

    return Math.round((end - start) / 86_400_000);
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

  private localTime(timezone: string): { hour: number; minute: number } {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date());

    const [hour, minute] = parts.split(':').map(Number);
    return { hour, minute };
  }

  private async organizationTimezones(ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();

    const organizations = await this.organizationRepository.find({ where: { id: In(ids) } });
    return new Map(organizations.map(org => [org.id, org.timezone || 'UTC']));
  }
}
