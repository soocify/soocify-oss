import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import axios from 'axios';
import { createHmac, timingSafeEqual } from 'crypto';
import { InboxService } from './inbox.service';
import { PlatformAdapterFactory } from '../social-accounts/adapters/platform-adapter.factory';
import { PlatformType } from '../../common/enums';
import { backgroundJobsEnabled } from '../../common/utils/background-jobs';

const X_API = 'https://api.x.com/2';

/**
 * X's Account Activity webhook: mentions, replies and DMs pushed as they happen.
 *
 * Needs a paid X API plan, so it is off unless X_WEBHOOKS_ENABLED is set along
 * with X_BEARER_TOKEN (app-only), X_CONSUMER_SECRET (the "API Key Secret",
 * which signs the challenge and every delivery) and X_WEBHOOK_URL (the public
 * address of POST /api/v1/webhooks/x). While off, X is checked on a timer.
 *
 * Registration is idempotent: the webhook is created only if X does not already
 * have it, and each connected X account is subscribed at startup and daily, so
 * an account connected today is live by tomorrow at the latest (and sooner on
 * the next restart).
 */
@Injectable()
export class XWebhooksService implements OnApplicationBootstrap {
  private readonly logger = new Logger(XWebhooksService.name);
  private webhookId: string | null = null;

  constructor(
    private readonly config: ConfigService,
    private readonly inboxService: InboxService,
    private readonly adapters: PlatformAdapterFactory,
  ) {}

  get enabled(): boolean {
    const flag = this.config.get<string>('X_WEBHOOKS_ENABLED');
    return Boolean(
      flag &&
        flag !== 'false' &&
        this.config.get('X_BEARER_TOKEN') &&
        this.config.get('X_CONSUMER_SECRET') &&
        this.config.get('X_WEBHOOK_URL'),
    );
  }

  /** The answer to X's challenge-response check: HMAC-SHA256 of the token, base64. */
  crcResponse(crcToken: string): string | null {
    const secret = this.config.get<string>('X_CONSUMER_SECRET');
    if (!secret || !crcToken) return null;
    return 'sha256=' + createHmac('sha256', secret).update(crcToken).digest('base64');
  }

  /** X signs each delivery the same way, over the raw body. */
  isSignatureValid(rawBody: Buffer | undefined, signature?: string): boolean {
    const secret = this.config.get<string>('X_CONSUMER_SECRET');
    if (!secret || !rawBody || !signature?.startsWith('sha256=')) return false;
    const expected = Buffer.from('sha256=' + createHmac('sha256', secret).update(rawBody).digest('base64'));
    const received = Buffer.from(signature);
    return expected.length === received.length && timingSafeEqual(expected, received);
  }

  onApplicationBootstrap(): void {
    if (!this.enabled || !backgroundJobsEnabled()) return;
    // Off the startup path: X being slow must not hold the server up.
    setTimeout(() => this.subscribeAll().catch(() => undefined), 5000);
  }

  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async subscribeAll(): Promise<void> {
    if (!this.enabled) return;
    try {
      const id = await this.ensureWebhook();
      if (!id) return;
      const accounts = (await this.inboxService.findSyncableAccounts(undefined, PlatformType.TWITTER)).filter(
        (a) => !a.needsReconnect,
      );
      const adapter: any = this.adapters.getAdapter(PlatformType.TWITTER);
      let ok = 0;
      for (const account of accounts) {
        try {
          const token = await adapter.ensureValidToken(account);
          await axios.post(`${X_API}/account_activity/webhooks/${id}/subscriptions/all`, {}, {
            headers: { Authorization: `Bearer ${token}` },
            timeout: 20000,
          });
          ok++;
        } catch (error: any) {
          // 409/duplicate means already subscribed, which is the goal.
          const status = error?.response?.status;
          if (status === 409) ok++;
          else this.logger.warn(`X subscription failed for account ${account.id}: ${status ?? ''} ${JSON.stringify(error?.response?.data ?? error?.message).slice(0, 300)}`);
        }
      }
      this.logger.log(`X webhooks: ${ok}/${accounts.length} account(s) subscribed`);
    } catch (error: any) {
      this.logger.warn(`X webhook setup failed: ${error?.message}`);
    }
  }

  private async ensureWebhook(): Promise<string | null> {
    if (this.webhookId) return this.webhookId;
    const url = this.config.get<string>('X_WEBHOOK_URL')!;
    const headers = { Authorization: `Bearer ${this.config.get<string>('X_BEARER_TOKEN')}` };
    const list = await axios.get(`${X_API}/webhooks`, { headers, timeout: 20000 });
    const found = (list.data?.data || []).find((w: any) => w.url === url);
    if (found) {
      this.webhookId = found.id;
      if (found.valid === false) {
        // X marks a webhook invalid after a failed check; ask it to check again.
        await axios.put(`${X_API}/webhooks/${found.id}`, {}, { headers, timeout: 20000 }).catch(() => undefined);
      }
      return this.webhookId;
    }
    const created = await axios.post(`${X_API}/webhooks`, { url }, { headers, timeout: 30000 });
    this.webhookId = created.data?.data?.id ?? null;
    this.logger.log(`X webhook registered: ${this.webhookId}`);
    return this.webhookId;
  }
}
