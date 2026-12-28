import { recordChange } from './change-stamps';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { RealtimeGateway } from './realtime.gateway';

/** The slice of a node-postgres pooled client used here. */
interface PgClient {
  query(sql: string): Promise<unknown>;
  on(event: 'notification', fn: (msg: { channel?: string; payload?: string }) => void): void;
  on(event: 'error', fn: (err: Error) => void): void;
  on(event: 'end', fn: () => void): void;
  removeAllListeners(): void;
  release(destroy?: boolean): void;
}

/** How long to gather changes for one organization before pushing them together. */
const DEBOUNCE_MS = 750;
/**
 * The least time between two pushes to the same organization. A long sync writes
 * rows for a minute or more; without this, every open tab refetched every 750 ms.
 */
const MIN_GAP_MS = 5000;
const RECONNECT_MS = 5000;
/** Platform-wide changes (sign-ups, posts) can be frequent; admins need them within seconds, not instantly. */
const PLATFORM_DEBOUNCE_MS = 2000;
const PLATFORM_KEY = '\u0000platform';

/**
 * Turns Postgres `org_changed` notifications (see the AddOrgChangeNotifyTriggers
 * migration) into `org:changed` socket events, so the frontend can keep social
 * accounts, storage and credits cached and refetch only when they actually change.
 *
 * Holds one connection out of TypeORM's pool for good: LISTEN only hears on the
 * connection that ran it.
 */
@Injectable()
export class OrgChangesListener implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OrgChangesListener.name);
  private client: PgClient | null = null;
  private stopped = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private readonly pending = new Map<string, { resources: Set<string>; timer: NodeJS.Timeout }>();
  private readonly lastSent = new Map<string, number>();

  constructor(
    private readonly dataSource: DataSource,
    private readonly gateway: RealtimeGateway,
  ) {}

  onModuleInit(): void {
    void this.connect();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    for (const { timer } of this.pending.values()) clearTimeout(timer);
    this.pending.clear();
    this.client?.removeAllListeners();
    this.client?.release(true);
    this.client = null;
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    let client: PgClient;
    try {
      // The pg Pool behind TypeORM's Postgres driver.
      client = await (this.dataSource.driver as any).master.connect();
    } catch (err: any) {
      // The pool has been shut down (the app is stopping): retrying would keep a
      // dying process alive forever, so stop instead.
      if (this.poolClosed(err)) {
        this.stopped = true;
        return;
      }
      this.logger.warn(`Could not get a connection to LISTEN on: ${err?.message ?? err}`);
      this.retryLater();
      return;
    }

    // Shutdown began while we were waiting for the connection: hand it straight back.
    if (this.stopped) {
      client.release(true);
      return;
    }

    client.on('notification', (msg) =>
      msg.channel === 'platform_changed'
        ? this.queue(PLATFORM_KEY, [msg.payload ?? ''], PLATFORM_DEBOUNCE_MS)
        : this.onNotification(msg.payload),
    );
    client.on('error', (err) => {
      this.logger.warn(`org_changed listener error: ${err.message}`);
      this.drop(client);
    });
    client.on('end', () => this.drop(client));

    try {
      await client.query('LISTEN org_changed');
      await client.query('LISTEN platform_changed');
      this.client = client;
    } catch (err: any) {
      this.logger.warn(`Could not LISTEN for org changes: ${err?.message ?? err}`);
      this.drop(client);
    }
  }

  /** Give a broken connection back (destroyed, not reused) and try again shortly. */
  private drop(client: PgClient): void {
    if (this.client && this.client !== client) return;
    this.client = null;
    client.removeAllListeners();
    try {
      client.release(true);
    } catch {
      // Already released.
    }
    this.retryLater();
  }

  private retryLater(): void {
    if (this.stopped || this.reconnectTimer || !this.dataSource.isInitialized) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, RECONNECT_MS);
    // A pending reconnect must never be what keeps the process from exiting.
    this.reconnectTimer.unref();
  }

  private poolClosed(err: any): boolean {
    return /pool after calling end|pool is ending/i.test(String(err?.message ?? ''));
  }

  private onNotification(payload?: string): void {
    if (!payload) return;
    let parsed: { org?: string; resources?: string };
    try {
      parsed = JSON.parse(payload);
    } catch {
      return;
    }
    const org = parsed.org;
    if (!org || !parsed.resources) return;

    const resources = parsed.resources.split(',');
    recordChange(org, resources);
    this.queue(org, resources, DEBOUNCE_MS);
  }

  /** Many rows can change at once (a sync touching every account): one push per burst. */
  private queue(key: string, resources: string[], delay: number): void {
    let entry = this.pending.get(key);
    if (!entry) {
      // Wait the usual moment to gather a burst, and longer if this organization
      // was pushed to recently: the burst then goes out as one push.
      const sinceLast = Date.now() - (this.lastSent.get(key) ?? 0);
      const wait = Math.max(delay, MIN_GAP_MS - sinceLast);
      entry = {
        resources: new Set(),
        timer: setTimeout(() => {
          const done = this.pending.get(key);
          this.pending.delete(key);
          if (!done) return;
          this.lastSent.set(key, Date.now());
          if (this.lastSent.size > 10_000) this.lastSent.clear(); // bound memory
          const list = [...done.resources].filter(Boolean);
          if (key === PLATFORM_KEY) this.gateway.emitPlatformChanged(list);
          else this.gateway.emitOrgChanged(key, list);
        }, wait),
      };
      this.pending.set(key, entry);
    }
    for (const r of resources) entry.resources.add(r.trim());
  }
}
