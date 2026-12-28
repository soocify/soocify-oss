import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThan, Repository } from 'typeorm';
import { UserSession } from '@/modules/users/entities/user-session.entity';
import { getErrorMessage } from '@/common/utils';

/**
 * Removes sessions that have already expired.
 *
 * Nothing deleted them before, so the row count grew with every login — one
 * account had thirty rows standing for a handful of real devices. An expired
 * row grants no access, but it still appears in "your devices" as somewhere the
 * person is signed in, which is exactly the list someone reads to spot a
 * session that should not be there.
 */
@Injectable()
export class SessionCleanupService {
  private readonly logger = new Logger(SessionCleanupService.name);

  constructor(
    @InjectRepository(UserSession)
    private readonly sessionRepository: Repository<UserSession>,
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  async handleCron(): Promise<void> {
    try {
      const removed = await this.pruneExpired();
      if (removed > 0) {
        this.logger.log(`Pruned ${removed} expired session(s).`);
      }
    } catch (error) {
      this.logger.error(`Session prune failed: ${getErrorMessage(error)}`);
    }
  }

  async pruneExpired(): Promise<number> {
    const result = await this.sessionRepository.delete({ expiresAt: LessThan(new Date()) });
    return result.affected ?? 0;
  }
}
