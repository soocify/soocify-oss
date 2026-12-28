import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { AdConnection } from './entities/ad-connection.entity';
import { GoogleAdsProvider } from './platforms/google-ads.provider';
import { TikTokAdsProvider } from './platforms/tiktok-ads.provider';
import { LinkedInAdsProvider } from './platforms/linkedin-ads.provider';
import { PinterestAdsProvider } from './platforms/pinterest-ads.provider';
import { SnapchatAdsProvider } from './platforms/snapchat-ads.provider';
import { AD_PLATFORMS, AdContext, AdPlatform, AdPlatformProvider, isAdPlatform } from './platforms/types';

const STATE_TTL_MS = 15 * 60 * 1000;

/**
 * The workspace's sign-ins to ad platforms other than Meta: connecting, storing
 * the tokens encrypted, refreshing them, and handing a provider a live token.
 * Spend rules and logging stay in AdsService; this only reaches the platforms.
 */
@Injectable()
export class AdNetworksService {
  private readonly logger = new Logger(AdNetworksService.name);
  private readonly providers: Record<AdPlatform, AdPlatformProvider>;

  constructor(
    @InjectRepository(AdConnection)
    private readonly connections: Repository<AdConnection>,
    google: GoogleAdsProvider,
    tiktok: TikTokAdsProvider,
    linkedin: LinkedInAdsProvider,
    pinterest: PinterestAdsProvider,
    snapchat: SnapchatAdsProvider,
  ) {
    this.providers = { google, tiktok, linkedin, pinterest, snapchat };
  }

  provider(platform: string): AdPlatformProvider {
    if (!isAdPlatform(platform)) {
      throw new BadRequestException(`Unknown ad platform "${platform}". Use one of: meta, ${AD_PLATFORMS.join(', ')}.`);
    }
    return this.providers[platform];
  }

  // ---- encryption and signed state -------------------------------------------------

  private key(): Buffer {
    const explicit = process.env.ENCRYPTION_KEY;
    if (explicit && /^[0-9a-f]{64}$/i.test(explicit)) return Buffer.from(explicit, 'hex');
    const base = process.env.JWT_SECRET;
    if (!base) throw new Error('JWT_SECRET is not set; ad tokens cannot be stored.');
    return createHash('sha256').update(`soocify-ad-tokens:${base}`).digest();
  }

  private encrypt(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key(), iv);
    const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return `v1:${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${data.toString('base64')}`;
  }

  private decrypt(stored: string): string {
    const [version, iv, tag, data] = stored.split(':');
    if (version !== 'v1') throw new Error('Unknown token format');
    const decipher = createDecipheriv('aes-256-gcm', this.key(), Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
  }

  private signState(payload: Record<string, unknown>): string {
    const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + STATE_TTL_MS, n: randomBytes(6).toString('hex') })).toString(
      'base64url',
    );
    const mac = createHmac('sha256', this.key()).update(body).digest('base64url');
    return `${body}.${mac}`;
  }

  private readState(state: string): { organizationId: string; userId: string; platform: AdPlatform } {
    const [body, mac] = String(state || '').split('.');
    if (!body || !mac) throw new BadRequestException('The sign-in link is broken. Start again from Soocify.');
    const expected = createHmac('sha256', this.key()).update(body).digest('base64url');
    if (expected.length !== mac.length || !timingSafeEqual(Buffer.from(expected), Buffer.from(mac))) {
      throw new BadRequestException('The sign-in link was tampered with. Start again from Soocify.');
    }
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (Date.now() > payload.exp) throw new BadRequestException('The sign-in took too long. Start again from Soocify.');
    return payload;
  }

  static redirectUri(platform: string) {
    const api = (process.env.API_URL || 'http://localhost:3001').replace(/\/$/, '');
    return `${api}/api/v1/ads/connect/${platform}/callback`;
  }

  // ---- connecting ---------------------------------------------------------------------

  /** Every platform, whether Soocify is set up for it, and whether this workspace is connected. */
  async listPlatforms(organizationId: string) {
    const rows = await this.connections.find({ where: { organizationId, isActive: true } });
    return AD_PLATFORMS.map((platform) => {
      const provider = this.providers[platform];
      const connection = rows.find((row) => row.platform === platform);
      return {
        platform,
        name: provider.displayName,
        available: provider.isConfigured(),
        missingSetup: provider.isConfigured() ? [] : provider.requiredEnv,
        connected: Boolean(connection),
        label: connection?.label ?? null,
        connectedAt: connection?.createdAt ?? null,
        redirectUri: AdNetworksService.redirectUri(platform),
      };
    });
  }

  connectUrl(organizationId: string, userId: string, platform: string): string {
    const provider = this.provider(platform);
    if (!provider.isConfigured()) {
      throw new BadRequestException(
        `${provider.displayName} is not set up on this Soocify server yet. It needs: ${provider.requiredEnv.join(', ')}.`,
      );
    }
    const state = this.signState({ organizationId, userId, platform });
    return provider.authorizeUrl(state, AdNetworksService.redirectUri(platform));
  }

  /** The platform sent the person back. Returns where in Soocify to send them. */
  async handleCallback(platform: string, query: Record<string, string>): Promise<string> {
    const frontend = (process.env.FRONTEND_URL || 'http://localhost:3000').replace(/\/$/, '');
    const back = (params: Record<string, string>) => `${frontend}/ads?${new URLSearchParams(params)}`;
    try {
      const provider = this.provider(platform);
      if (query.error) return back({ adsError: query.error_description || query.error, platform });
      const state = this.readState(query.state);
      if (state.platform !== platform) throw new BadRequestException('The sign-in came back for a different platform.');
      const code = query.code || query.auth_code;
      if (!code) throw new BadRequestException('The platform did not send a sign-in code.');

      const tokens = await provider.exchangeCode(code, AdNetworksService.redirectUri(platform), query);
      let connection = await this.connections.findOne({ where: { organizationId: state.organizationId, platform } });
      connection ??= this.connections.create({ organizationId: state.organizationId, platform });
      connection.accessToken = this.encrypt(tokens.accessToken);
      connection.refreshToken = tokens.refreshToken ? this.encrypt(tokens.refreshToken) : null;
      connection.tokenExpiresAt = tokens.expiresAt ?? null;
      connection.label = tokens.label ?? connection.label ?? null;
      connection.metadata = { ...(connection.metadata || {}), ...(tokens.metadata || {}) };
      connection.connectedById = state.userId;
      connection.isActive = true;
      await this.connections.save(connection);
      return back({ connected: platform });
    } catch (error: any) {
      this.logger.warn(`Ad connection to ${platform} failed: ${error?.message}`);
      return back({ adsError: error?.message || 'Could not connect', platform });
    }
  }

  async disconnect(organizationId: string, platform: string) {
    this.provider(platform);
    await this.connections.delete({ organizationId, platform });
  }

  async connectedPlatforms(organizationId: string): Promise<AdPlatform[]> {
    const rows = await this.connections.find({ where: { organizationId, isActive: true }, select: ['id', 'platform'] });
    return rows.map((row) => row.platform).filter(isAdPlatform);
  }

  /** A live token for this workspace's connection, refreshed when it is about to lapse. */
  async context(organizationId: string, platform: string): Promise<{ provider: AdPlatformProvider; ctx: AdContext }> {
    const provider = this.provider(platform);
    const connection = await this.connections.findOne({ where: { organizationId, platform, isActive: true } });
    if (!connection) {
      throw new NotFoundException(`${provider.displayName} is not connected. Connect it on the Ads page in Soocify.`);
    }
    let accessToken = this.decrypt(connection.accessToken);
    const lapsing = connection.tokenExpiresAt && connection.tokenExpiresAt.getTime() - Date.now() < 5 * 60 * 1000;
    if (lapsing && connection.refreshToken) {
      const fresh = await provider.refresh(this.decrypt(connection.refreshToken));
      if (fresh) {
        accessToken = fresh.accessToken;
        connection.accessToken = this.encrypt(fresh.accessToken);
        if (fresh.refreshToken) connection.refreshToken = this.encrypt(fresh.refreshToken);
        connection.tokenExpiresAt = fresh.expiresAt ?? null;
        await this.connections.save(connection);
      }
    } else if (lapsing) {
      throw new BadRequestException(`The ${provider.displayName} sign-in has expired. Reconnect it on the Ads page.`);
    }
    return { provider, ctx: { accessToken, metadata: connection.metadata || {} } };
  }

  /** The ad account, if this workspace's connection can see it. */
  async ownAccount(organizationId: string, platform: string, accountId: string) {
    const { provider, ctx } = await this.context(organizationId, platform);
    const accounts = await provider.listAccounts(ctx);
    const match = accounts.find((account) => account.id === accountId || account.id.split('@')[0] === accountId);
    if (!match) throw new BadRequestException(`${provider.displayName} account ${accountId} is not one this workspace can use.`);
    if (!match.active) throw new BadRequestException(`${provider.displayName} account ${match.name} is not active.`);
    return { provider, ctx, account: match };
  }

  /**
   * What every connected non-Meta account spending in this currency is set to
   * spend per day, and has spent this month. A platform that cannot be read is
   * reported, not skipped: limits must not pass because a number was missing.
   */
  async spendIn(organizationId: string, currency: string) {
    let committedDaily = 0;
    let monthToDateSpend = 0;
    for (const platform of await this.connectedPlatforms(organizationId)) {
      try {
        const { provider, ctx } = await this.context(organizationId, platform);
        for (const account of await provider.listAccounts(ctx)) {
          if (account.currency !== currency) continue;
          committedDaily += await provider.committedDaily(ctx, account.id);
          monthToDateSpend += await provider.monthToDateSpend(ctx, account.id);
        }
      } catch (error: any) {
        throw new BadRequestException(
          `Could not read ${this.providers[platform].displayName} spend to check your limits (${error?.message}). Reconnect it or try again.`,
        );
      }
    }
    return { committedDaily, monthToDateSpend };
  }
}
