import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { DeviceToken, DevicePlatform } from './entities/device-token.entity';
import {
  NotificationPreferencesService,
  PushEventKey,
} from './notification-preferences.service';

/** What a push carries. `data` is what the app reads to deep-link on tap. */
export interface PushMessage {
  title: string;
  body: string;
  /** All values must be strings — FCM rejects a data payload that is not flat. */
  data?: Record<string, string>;
  /** Collapses earlier unread pushes of the same kind, rather than stacking them. */
  collapseKey?: string;
}

export interface PushResult {
  sent: number;
  failed: number;
  /** Tokens the platform said are dead. Deleted, not retried. */
  pruned: number;
}

/**
 * Sending a push notification.
 *
 * `firebase-admin` is loaded lazily and by name, so the backend starts and every
 * other feature works whether or not push is configured. Requiring it at the top
 * would make an unconfigured deployment fail to boot over a feature it is not
 * using.
 *
 * FCM covers both platforms — Android directly, iOS through APNs — so there is
 * one provider here rather than two.
 */
@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);

  /** Resolved once, then reused. `null` means unconfigured or unavailable. */
  private messaging: unknown | null = null;
  private initAttempted = false;

  /** Consecutive soft failures before a device is dropped. */
  private static readonly MAX_FAILURES = 5;

  /** Tokens untouched for this long are pruned by the cleanup job. */
  private static readonly STALE_DAYS = 120;

  constructor(
    @InjectRepository(DeviceToken)
    private readonly devices: Repository<DeviceToken>,
    private readonly config: ConfigService,
    private readonly preferences: NotificationPreferencesService,
  ) {}

  // ---- Registration -------------------------------------------------------

  /**
   * Register or refresh a device.
   *
   * Keyed on the token, which is the only stable identifier the client has: FCM
   * rotates tokens, and the same physical device reinstalling produces a new one.
   * An upsert on the token means re-registering after a reinstall moves the row
   * to the current user rather than leaving a stale one behind that would push
   * somebody else's notifications to this phone.
   */
  async register(input: {
    userId: string;
    organizationId?: string | null;
    token: string;
    platform: DevicePlatform;
    appVersion?: string | null;
    deviceName?: string | null;
  }): Promise<DeviceToken> {
    const existing = await this.devices.findOne({ where: { token: input.token } });

    if (existing) {
      existing.userId = input.userId;
      existing.organizationId = input.organizationId ?? null;
      existing.platform = input.platform;
      existing.appVersion = input.appVersion ?? null;
      existing.deviceName = input.deviceName ?? null;
      existing.failureCount = 0;
      existing.lastSeenAt = new Date();
      return this.devices.save(existing);
    }

    return this.devices.save(
      this.devices.create({
        userId: input.userId,
        organizationId: input.organizationId ?? null,
        token: input.token,
        platform: input.platform,
        appVersion: input.appVersion ?? null,
        deviceName: input.deviceName ?? null,
        failureCount: 0,
        lastSeenAt: new Date(),
      }),
    );
  }

  /** Called on sign-out. Silences this device without touching the others. */
  async unregister(userId: string, token: string): Promise<{ removed: boolean }> {
    const result = await this.devices.delete({ userId, token });
    return { removed: (result.affected ?? 0) > 0 };
  }

  async listDevices(userId: string): Promise<DeviceToken[]> {
    return this.devices.find({ where: { userId }, order: { lastSeenAt: 'DESC' } });
  }

  // ---- Sending ------------------------------------------------------------

  /**
   * Send to one user, if their preferences allow this kind of notification.
   *
   * The preference check is here rather than at each call site so that one mute
   * works everywhere, including from any feature added later.
   */
  async sendToUser(
    userId: string,
    event: PushEventKey,
    message: PushMessage,
  ): Promise<PushResult> {
    const allowed = await this.preferences.allowsPush(userId, event);
    if (!allowed) {
      this.logger.debug(`Push suppressed for ${userId}: ${event} is off`);
      return { sent: 0, failed: 0, pruned: 0 };
    }

    const devices = await this.devices.find({ where: { userId } });
    return this.deliver(devices, message);
  }

  /** Send to several users at once, each still subject to their own preferences. */
  async sendToUsers(
    userIds: string[],
    event: PushEventKey,
    message: PushMessage,
  ): Promise<PushResult> {
    if (userIds.length === 0) return { sent: 0, failed: 0, pruned: 0 };

    const permitted: string[] = [];
    for (const userId of userIds) {
      if (await this.preferences.allowsPush(userId, event)) permitted.push(userId);
    }
    if (permitted.length === 0) return { sent: 0, failed: 0, pruned: 0 };

    const devices = await this.devices.find({ where: { userId: In(permitted) } });
    return this.deliver(devices, message);
  }

  /**
   * Hand a batch to FCM and reconcile what comes back.
   *
   * Individual failures are the normal case, not an exception: people uninstall,
   * and a token outlives the app it belonged to. A dead token is deleted so the
   * next send does not carry it again.
   */
  private async deliver(devices: DeviceToken[], message: PushMessage): Promise<PushResult> {
    if (devices.length === 0) return { sent: 0, failed: 0, pruned: 0 };

    const messaging = await this.resolveMessaging();
    if (!messaging) {
      this.logger.warn(
        `Push not configured; ${devices.length} notification(s) not sent. ` +
          'Set FIREBASE_SERVICE_ACCOUNT to enable.',
      );
      return { sent: 0, failed: devices.length, pruned: 0 };
    }

    const tokens = devices.map((d) => d.token);

    try {
      // sendEachForMulticast reports per-token outcomes, which is what makes
      // pruning possible. The older sendMulticast only gave a total.
      const response = await (
        messaging as {
          sendEachForMulticast: (m: unknown) => Promise<{
            successCount: number;
            failureCount: number;
            responses: Array<{ success: boolean; error?: { code?: string } }>;
          }>;
        }
      ).sendEachForMulticast({
        tokens,
        notification: { title: message.title, body: message.body },
        data: message.data ?? {},
        android: {
          priority: 'high' as const,
          collapseKey: message.collapseKey,
          notification: { channelId: 'default' },
        },
        apns: {
          headers: message.collapseKey
            ? { 'apns-collapse-id': message.collapseKey }
            : undefined,
          payload: { aps: { sound: 'default' } },
        },
      });

      const dead: string[] = [];
      const soft: string[] = [];

      response.responses.forEach((result, index) => {
        if (result.success) return;
        const code = result.error?.code ?? '';
        // These two mean the token will never work again. Anything else might be
        // transient — a network blip, a rate limit — so the device survives with
        // its failure count raised.
        if (
          code.includes('registration-token-not-registered') ||
          code.includes('invalid-argument')
        ) {
          dead.push(tokens[index]);
        } else {
          soft.push(tokens[index]);
        }
      });

      if (dead.length > 0) {
        await this.devices.delete({ token: In(dead) });
      }
      if (soft.length > 0) {
        await this.devices.increment({ token: In(soft) }, 'failureCount', 1);
        // Drop anything that has now failed too many times in a row.
        await this.devices
          .createQueryBuilder()
          .delete()
          .where('token IN (:...tokens)', { tokens: soft })
          .andWhere('failure_count >= :max', { max: PushService.MAX_FAILURES })
          .execute();
      }
      if (response.successCount > 0) {
        await this.devices.update(
          { token: In(tokens.filter((t) => !dead.includes(t) && !soft.includes(t))) },
          { failureCount: 0, lastSeenAt: new Date() },
        );
      }

      return {
        sent: response.successCount,
        failed: response.failureCount,
        pruned: dead.length,
      };
    } catch (error) {
      this.logger.error(
        `Push delivery failed: ${error instanceof Error ? error.message : error}`,
      );
      return { sent: 0, failed: devices.length, pruned: 0 };
    }
  }

  /**
   * Resolve the Firebase messaging client, once.
   *
   * Required by name so a build without the dependency installed still compiles
   * and runs — push simply reports itself unconfigured.
   */
  private async resolveMessaging(): Promise<unknown | null> {
    if (this.messaging) return this.messaging;
    if (this.initAttempted) return null;
    this.initAttempted = true;

    const raw = this.config.get<string>('FIREBASE_SERVICE_ACCOUNT');
    if (!raw) {
      this.logger.log('Push notifications are off: FIREBASE_SERVICE_ACCOUNT is not set');
      return null;
    }

    let credentials: Record<string, unknown>;
    try {
      // Accept either raw JSON or base64, because a service-account JSON pasted
      // into an env var is routinely mangled by newlines in the private key.
      const decoded = raw.trim().startsWith('{')
        ? raw
        : Buffer.from(raw, 'base64').toString('utf8');
      credentials = JSON.parse(decoded);
    } catch {
      this.logger.error(
        'FIREBASE_SERVICE_ACCOUNT is not valid JSON or base64-encoded JSON; push is off',
      );
      return null;
    }

    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const admin = require('firebase-admin');
      const app = admin.apps?.length
        ? admin.app()
        : admin.initializeApp({ credential: admin.credential.cert(credentials) });
      this.messaging = admin.messaging(app);
      this.logger.log('Push notifications are enabled');
      return this.messaging;
    } catch (error) {
      this.logger.error(
        'firebase-admin is not installed, so push is off. Run: npm i firebase-admin',
      );
      return null;
    }
  }

  /** Whether push can actually be delivered. Reported by the health endpoint. */
  async isConfigured(): Promise<boolean> {
    return (await this.resolveMessaging()) !== null;
  }

  /**
   * Drop devices nothing has used for months.
   *
   * An uninstalled app never tells us it is gone, so without this the table grows
   * without bound and every send carries addresses that cannot receive.
   */
  async pruneStale(): Promise<number> {
    const cutoff = new Date(Date.now() - PushService.STALE_DAYS * 24 * 3600 * 1000);
    const result = await this.devices
      .createQueryBuilder()
      .delete()
      .where('last_seen_at IS NOT NULL AND last_seen_at < :cutoff', { cutoff })
      .execute();
    return result.affected ?? 0;
  }
}
