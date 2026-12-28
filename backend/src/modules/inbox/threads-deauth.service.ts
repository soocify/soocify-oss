import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { PlatformSetting } from '../platform/entities/platform-setting.entity';

interface SignedRequest {
  user_id: string;
  algorithm?: string;
  issued_at?: number;
}

/** The record kept for a data deletion request, so its status page can answer. */
export interface DataDeletionRecord {
  code: string;
  platform: 'threads';
  status: 'completed';
  accounts: number;
  requestedAt: string;
  completedAt: string;
}

const DELETION_KEY_PREFIX = 'data_deletion:';

/**
 * Meta's two account callbacks for the Threads app:
 *
 * - Uninstall: someone removed Soocify from their Threads account. The connection
 *   stops working, so it is marked as needing a reconnect and its tokens are wiped.
 * - Delete: someone asked for the data Soocify got from Threads to be deleted. On
 *   top of the above, their Threads profile details and every inbox conversation
 *   from that account are removed. Posts the workspace itself wrote and published
 *   stay: they are the workspace's own content, not data taken from Threads.
 *
 * Both arrive as a `signed_request`, signed with the Threads app secret; anything
 * else is refused before it touches the database.
 */
@Injectable()
export class ThreadsDeauthService {
  private readonly logger = new Logger(ThreadsDeauthService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly dataSource: DataSource,
  ) {}

  /** Checks Meta's signature and returns the payload. */
  parseSignedRequest(signedRequest: string | undefined): SignedRequest {
    const secret = this.config.get<string>('THREADS_APP_SECRET');
    if (!secret) throw new BadRequestException('Threads is not configured');
    const [encodedSig, encodedPayload] = String(signedRequest || '').split('.', 2);
    if (!encodedSig || !encodedPayload) throw new BadRequestException('Invalid signed_request');

    const expected = createHmac('sha256', secret).update(encodedPayload).digest();
    const received = Buffer.from(encodedSig, 'base64url');
    if (expected.length !== received.length || !timingSafeEqual(expected, received)) {
      throw new BadRequestException('Invalid signature');
    }

    let payload: any;
    try {
      payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
    } catch {
      throw new BadRequestException('Invalid signed_request');
    }
    if (payload?.algorithm && String(payload.algorithm).toUpperCase() !== 'HMAC-SHA256') {
      throw new BadRequestException('Unexpected algorithm');
    }
    if (!payload?.user_id) throw new BadRequestException('Missing user_id');
    return { ...payload, user_id: String(payload.user_id) };
  }

  /** Someone removed Soocify from their Threads account. */
  async uninstall(signedRequest: string | undefined): Promise<{ accounts: number }> {
    const { user_id } = this.parseSignedRequest(signedRequest);
    const accounts = await this.disconnect(user_id, 'Soocify was removed from this Threads account in Threads settings. Reconnect it to keep posting.');
    this.logger.log(`Threads uninstall for user ${user_id}: ${accounts} account(s) disconnected`);
    return { accounts };
  }

  /** Someone asked for their Threads data to be deleted. Answers in the shape Meta requires. */
  async deleteData(
    signedRequest: string | undefined,
  ): Promise<{ url: string; confirmation_code: string }> {
    const { user_id } = this.parseSignedRequest(signedRequest);
    const requestedAt = new Date().toISOString();

    const accounts = await this.dataSource.transaction(async (manager) => {
      const rows: Array<{ id: string }> = await manager.query(
        `SELECT id FROM social_accounts WHERE platform = 'threads' AND account_id = $1`,
        [user_id],
      );
      const ids = rows.map((r) => r.id);
      if (ids.length) {
        // Conversations (and, by cascade, their messages) came from Threads.
        await manager.query(`DELETE FROM inbox_threads WHERE social_account_id = ANY($1::uuid[])`, [ids]);
        await manager.query(
          `UPDATE social_accounts
              SET access_token = '', refresh_token = NULL,
                  account_name = 'Deleted Threads account',
                  profile_image_url = NULL, metadata = '{}'::jsonb,
                  is_active = false, needs_reconnect = true,
                  reconnect_reason = 'This Threads account asked for its data to be deleted.',
                  reconnect_since = COALESCE(reconnect_since, now())
            WHERE id = ANY($1::uuid[])`,
          [ids],
        );
      }
      return ids.length;
    });

    const code = randomBytes(9).toString('base64url');
    const record: DataDeletionRecord = {
      code,
      platform: 'threads',
      status: 'completed',
      accounts,
      requestedAt,
      completedAt: new Date().toISOString(),
    };
    const repo = this.dataSource.getRepository(PlatformSetting);
    await repo.save(
      repo.create({
        key: `${DELETION_KEY_PREFIX}${code}`,
        value: JSON.stringify(record),
        description: 'Threads data deletion request (status shown at /data-deletion)',
      }),
    );

    this.logger.log(`Threads data deletion for user ${user_id}: ${accounts} account(s), code ${code}`);
    const frontend = (this.config.get<string>('FRONTEND_URL') || 'https://soocify.com').replace(/\/+$/, '');
    return { url: `${frontend}/data-deletion?code=${encodeURIComponent(code)}`, confirmation_code: code };
  }

  /** The status page's lookup. Only what the code itself already implies is returned. */
  async deletionStatus(code: string): Promise<Omit<DataDeletionRecord, 'accounts'>> {
    if (!/^[A-Za-z0-9_-]{6,40}$/.test(code || '')) throw new NotFoundException('Unknown confirmation code');
    const row = await this.dataSource
      .getRepository(PlatformSetting)
      .findOne({ where: { key: `${DELETION_KEY_PREFIX}${code}` } });
    if (!row?.value) throw new NotFoundException('Unknown confirmation code');
    const { accounts, ...publicPart } = JSON.parse(row.value) as DataDeletionRecord;
    return publicPart;
  }

  private async disconnect(userId: string, reason: string): Promise<number> {
    const result = await this.dataSource.query(
      `UPDATE social_accounts
          SET access_token = '', refresh_token = NULL,
              needs_reconnect = true, reconnect_reason = $2,
              reconnect_since = COALESCE(reconnect_since, now())
        WHERE platform = 'threads' AND account_id = $1`,
      [userId, reason],
    );
    return Array.isArray(result) ? Number(result[1] ?? 0) : 0;
  }
}
