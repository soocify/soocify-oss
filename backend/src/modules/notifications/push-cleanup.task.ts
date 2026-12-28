import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PushService } from './push.service';

/**
 * Drop device tokens nothing has used for months.
 *
 * An uninstalled app never says so. Without this the table only grows, and every
 * send carries addresses that cannot receive — which costs latency on the send
 * and makes the delivery figures meaningless.
 *
 * Weekly, early on Sunday, because it is a delete over a table nothing is waiting on.
 */
@Injectable()
export class PushCleanupTask {
  private readonly logger = new Logger(PushCleanupTask.name);

  constructor(private readonly push: PushService) {}

  @Cron('23 4 * * 0')
  async prune(): Promise<void> {
    try {
      const removed = await this.push.pruneStale();
      if (removed > 0) this.logger.log(`Pruned ${removed} stale device token(s)`);
    } catch (error) {
      this.logger.error(
        `Device token pruning failed: ${error instanceof Error ? error.message : error}`,
      );
    }
  }
}
