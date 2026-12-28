import { BeforeApplicationShutdown, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { ContentGenerationService } from './content-generation.service';
import { getErrorMessage } from '../../common/utils';
import { backgroundJobsEnabled } from '../../common/utils/background-jobs';

/**
 * Runs queued generations.
 *
 * Two ways in, on purpose. A submission is dispatched immediately, so the usual
 * case starts within milliseconds rather than waiting for a tick. The sweep is
 * the safety net: a process that restarts mid-generation leaves a row marked
 * running that nothing would otherwise finish, and work that silently
 * disappears is worse than work that is slow.
 */
@Injectable()
export class AiGenerationWorker implements OnModuleInit, BeforeApplicationShutdown {
  private readonly logger = new Logger(AiGenerationWorker.name);

  /** How long a running row may sit untouched before it is presumed abandoned. */
  private static readonly STUCK_AFTER_MS = 10 * 60 * 1000;

  /** Guards against a poisonous job being retried for ever. */
  private static readonly MAX_ATTEMPTS = 3;

  /** How many run at once, so a burst cannot exhaust the provider or the pool. */
  private static readonly BATCH = 3;

  private running = false;

  /** Set once the app starts closing, so a tick does not reach for a closed pool. */
  private stopping = false;

  constructor(private readonly generation: ContentGenerationService) {}

  /** A restart should pick up whatever the last process left behind. */
  async onModuleInit(): Promise<void> {
    if (!backgroundJobsEnabled()) return;
    void this.sweep();
  }

  beforeApplicationShutdown(): void {
    this.stopping = true;
  }

  /** Start one submission now, without making the caller wait for a tick. */
  dispatch(generationId: string): void {
    void this.generation
      .process(generationId)
      .catch((error) =>
        this.logger.error(`Generation ${generationId} failed: ${getErrorMessage(error)}`),
      );
  }

  @Cron(CronExpression.EVERY_MINUTE)
  async sweep(): Promise<void> {
    // Not re-entrant: a slow batch must not have a second one started on top.
    if (this.running || this.stopping) return;
    this.running = true;

    try {
      const stuckBefore = new Date(Date.now() - AiGenerationWorker.STUCK_AFTER_MS);
      const pending = await this.generation.claimable(AiGenerationWorker.BATCH, stuckBefore);

      for (const record of pending) {
        if (this.stopping) break;
        if ((record.attempts ?? 0) >= AiGenerationWorker.MAX_ATTEMPTS) {
          await this.generation.abandon(
            record.id,
            `Gave up after ${record.attempts} attempts.`,
          );
          continue;
        }
        await this.generation.process(record.id);
      }
    } catch (error) {
      // A restart closes the pool under a running sweep; the next process picks it up.
      if (this.stopping) return;
      this.logger.error(`Generation sweep failed: ${getErrorMessage(error)}`);
    } finally {
      this.running = false;
    }
  }
}
