import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  ChannelSyncLog,
  SyncOperation,
  SyncStatus,
  SyncTrigger,
} from './entities/channel-sync-log.entity';
import { SocialAccount } from '../social-accounts/entities/social-account.entity';

export interface SyncLogInput {
  organizationId: string;
  socialAccountId?: string | null;
  platform: string;
  operation: SyncOperation;
  channel?: string | null;
  status: SyncStatus;
  items?: number;
  error?: unknown;
  trigger?: SyncTrigger;
  triggeredByUserId?: string | null;
  durationMs?: number;
}

/**
 * Writing down what each sync run did.
 *
 * Kept separate from the services that sync so that recording an outcome cannot change
 * one: every method here swallows its own failures. A logging table that can break a
 * sync is worse than no logging table.
 */
@Injectable()
export class SyncLogsService {
  private readonly logger = new Logger(SyncLogsService.name);

  constructor(
    @InjectRepository(ChannelSyncLog)
    private readonly repository: Repository<ChannelSyncLog>,
    @InjectRepository(SocialAccount)
    private readonly accounts: Repository<SocialAccount>,
  ) {}

  async record(input: SyncLogInput): Promise<void> {
    try {
      const { message, code, subcode } = describeError(input.error);

      await this.repository.insert({
        organizationId: input.organizationId,
        socialAccountId: input.socialAccountId ?? null,
        platform: input.platform,
        operation: input.operation,
        channel: input.channel ?? null,
        status: input.status,
        items: input.items ?? 0,
        errorMessage: message,
        errorCode: code,
        errorSubcode: subcode,
        trigger: input.trigger ?? SyncTrigger.SYSTEM,
        triggeredByUserId: input.triggeredByUserId ?? null,
        durationMs: input.durationMs ?? null,
      });

      await this.trackConnection(input, message);
    } catch (error: any) {
      this.logger.warn(`Could not write sync log: ${error.message}`);
    }
  }

  /**
   * Every sync result goes through here, so this is where a broken connection is
   * noticed: a refused login marks the account as needing reconnection (and the
   * automatic jobs then skip it), and any success clears the mark again.
   */
  private async trackConnection(input: SyncLogInput, message: string | null): Promise<void> {
    if (!input.socialAccountId) return;

    if (input.status === SyncStatus.FAILED && isConnectionBroken(input.error)) {
      const result = await this.accounts.update(
        { id: input.socialAccountId, needsReconnect: false },
        {
          needsReconnect: true,
          reconnectReason: (message || 'The platform refused this account').slice(0, 500),
          reconnectSince: new Date(),
        },
      );
      if (result.affected) {
        this.logger.warn(`Account ${input.socialAccountId} (${input.platform}) needs reconnecting: ${message}`);
      }
    } else if (input.status === SyncStatus.SUCCESS) {
      await this.accounts.update(
        { id: input.socialAccountId, needsReconnect: true },
        { needsReconnect: false, reconnectReason: null, reconnectSince: null },
      );
    }
  }

  /** Recent runs for one organization, newest first. */
  async recent(
    organizationId: string,
    options: { socialAccountId?: string; failuresOnly?: boolean; limit?: number } = {},
  ): Promise<ChannelSyncLog[]> {
    const query = this.repository
      .createQueryBuilder('log')
      .where('log.organizationId = :organizationId', { organizationId })
      .orderBy('log.createdAt', 'DESC')
      .limit(Math.min(options.limit || 100, 500));

    if (options.socialAccountId) {
      query.andWhere('log.socialAccountId = :socialAccountId', {
        socialAccountId: options.socialAccountId,
      });
    }
    if (options.failuresOnly) {
      query.andWhere('log.status = :status', { status: SyncStatus.FAILED });
    }

    return query.getMany();
  }
}

/**
 * Whether an error means the account's login no longer works, as opposed to a
 * passing failure (a timeout, a dropped connection, a platform outage) that the
 * next run will get past on its own.
 *
 * Meta: 190 is an expired, revoked or under-permissioned token; 102 a lost session;
 * 10 and 200-299 a permission the account does not (any longer) hold. Elsewhere: a
 * 401, or the wording platforms use for a dead token.
 */
export function isConnectionBroken(error: unknown): boolean {
  if (!error) return false;
  const anyError = error as any;

  const graph = anyError.response?.data?.error;
  const graphCode = Number(graph?.code);
  if (graphCode === 190 || graphCode === 102 || graphCode === 10 || (graphCode >= 200 && graphCode < 300)) {
    return true;
  }

  if (anyError.response?.status === 401 || anyError.status === 401) return true;

  const text = String(graph?.message || anyError.response?.data?.error_description || anyError.message || '');
  return /invalid[_ ]grant|invalid[_ ]((?:access|refresh)[_ ])?token|refresh[_ ]token[_ ]replayed|token (has )?expired|expired[_ ]token|(?:session|authorization) expired|revoked|permission\(s\) must be granted|unauthori[sz]ed/i.test(text);
}

/**
 * The useful parts of a provider error.
 *
 * Meta nests its own code and subcode under `response.data.error`, and those are what a
 * documentation search actually matches on — the human message is prose that changes.
 * Anything else falls back to whatever message it has.
 */
function describeError(error: unknown): {
  message: string | null;
  code: string | null;
  subcode: string | null;
} {
  if (!error) return { message: null, code: null, subcode: null };

  const anyError = error as any;
  const graph = anyError.response?.data?.error;

  if (graph) {
    return {
      // Trimmed: Graph wraps some messages over several lines with heavy indentation,
      // which turns a log table into something unreadable.
      message: String(graph.message || anyError.message || '').replace(/\s+/g, ' ').trim(),
      code: graph.code != null ? String(graph.code) : null,
      subcode: graph.error_subcode != null ? String(graph.error_subcode) : null,
    };
  }

  return {
    message: String(anyError.message || anyError).replace(/\s+/g, ' ').trim() || null,
    code: anyError.code != null ? String(anyError.code) : null,
    subcode: null,
  };
}
