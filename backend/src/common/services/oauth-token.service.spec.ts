import axios from 'axios';
import { OAuthTokenService } from './oauth-token.service';
import { PlatformType } from '../enums';
import { SocialAccount } from '../../modules/social-accounts/entities/social-account.entity';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

describe('OAuthTokenService (Twitter refresh & persistence)', () => {
  let service: OAuthTokenService;
  let repo: { update: jest.Mock };
  const originalEnv = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = {
      ...originalEnv,
      TWITTER_CLIENT_ID: 'tw-client-id',
      TWITTER_CLIENT_SECRET: 'tw-client-secret',
    };
    repo = { update: jest.fn().mockResolvedValue({}) };
    service = new OAuthTokenService(repo as any);
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('persists rotated Twitter tokens to the database and coalesces concurrent refreshes', async () => {
    mockedAxios.post.mockResolvedValueOnce({
      data: {
        access_token: 'new-access-token',
        refresh_token: 'new-refresh-token',
        expires_in: 7200,
      },
    } as any);

    const account = {
      id: 'acc-tw-1',
      platform: PlatformType.TWITTER,
      accessToken: 'old-access',
      refreshToken: 'old-refresh',
    } as SocialAccount;

    const [first, second] = await Promise.all([
      service.refreshToken(PlatformType.TWITTER, account),
      service.refreshToken(PlatformType.TWITTER, account),
    ]);

    expect(mockedAxios.post).toHaveBeenCalledTimes(1);
    expect(first.accessToken).toBe('new-access-token');
    expect(second.refreshToken).toBe('new-refresh-token');
    expect(account.accessToken).toBe('new-access-token');
    expect(account.refreshToken).toBe('new-refresh-token');
    expect(repo.update).toHaveBeenCalledTimes(1);
    expect(repo.update).toHaveBeenCalledWith(
      'acc-tw-1',
      expect.objectContaining({
        accessToken: 'new-access-token',
        refreshToken: 'new-refresh-token',
        tokenExpiresAt: expect.any(Date),
      }),
    );
  });

  it('surfaces an actionable reconnect error when X rejects a revoked refresh token', async () => {
    mockedAxios.post.mockRejectedValueOnce({
      isAxiosError: true,
      message: 'Request failed with status code 400',
      response: {
        status: 400,
        data: {
          error: 'invalid_request',
          error_description: 'Value passed for the token was invalid.',
        },
      },
    });

    const account = {
      id: 'acc-tw-2',
      platform: PlatformType.TWITTER,
      accessToken: 'old-access',
      refreshToken: 'revoked-refresh',
    } as SocialAccount;

    await expect(service.refreshToken(PlatformType.TWITTER, account)).rejects.toThrow(
      /Twitter\/X authorization expired \(Value passed for the token was invalid\.\)\. Please reconnect/,
    );
    expect(account.needsReconnect).toBe(true);
    expect(repo.update).toHaveBeenCalledWith(
      { id: 'acc-tw-2', needsReconnect: false },
      expect.objectContaining({
        needsReconnect: true,
        reconnectReason: expect.stringMatching(/Twitter\/X authorization expired/),
        reconnectSince: expect.any(Date),
      }),
    );
  });

  it('acquires a DB advisory lock and adopts a token already rotated by another process', async () => {
    const queryRunner = {
      connect: jest.fn().mockResolvedValue(undefined),
      query: jest.fn().mockResolvedValue([]),
      release: jest.fn().mockResolvedValue(undefined),
    };
    const freshExpiry = new Date(Date.now() + 55 * 60 * 1000);
    const lockedRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: 'acc-bsky-1',
        platform: PlatformType.BLUESKY,
        accessToken: 'worker-a-access',
        refreshToken: 'worker-a-refresh',
        tokenExpiresAt: freshExpiry,
        needsReconnect: false,
        reconnectReason: null,
        reconnectSince: null,
      }),
      update: jest.fn().mockResolvedValue({}),
      manager: {
        connection: {
          createQueryRunner: jest.fn().mockReturnValue(queryRunner),
        },
      },
    };
    const blueskyOAuth = { refreshOAuthToken: jest.fn() };
    const lockedService = new OAuthTokenService(lockedRepo as any, blueskyOAuth as any);

    const staleAccount = {
      id: 'acc-bsky-1',
      platform: PlatformType.BLUESKY,
      accessToken: 'stale-access',
      refreshToken: 'stale-refresh',
      tokenExpiresAt: new Date(Date.now() - 60_000),
      metadata: { authType: 'oauth' },
    } as unknown as SocialAccount;

    const result = await lockedService.refreshToken(PlatformType.BLUESKY, staleAccount);

    expect(blueskyOAuth.refreshOAuthToken).not.toHaveBeenCalled();
    expect(lockedRepo.update).not.toHaveBeenCalled();
    expect(result).toEqual({
      accessToken: 'worker-a-access',
      refreshToken: 'worker-a-refresh',
      expiresAt: freshExpiry,
    });
    expect(staleAccount.accessToken).toBe('worker-a-access');
    expect(staleAccount.refreshToken).toBe('worker-a-refresh');
    expect(queryRunner.query).toHaveBeenCalledWith(
      "SELECT pg_advisory_lock(hashtext('oauth_refresh'), hashtext($1))",
      ['acc-bsky-1'],
    );
    expect(queryRunner.query).toHaveBeenCalledWith(
      "SELECT pg_advisory_unlock(hashtext('oauth_refresh'), hashtext($1))",
      ['acc-bsky-1'],
    );
    expect(queryRunner.release).toHaveBeenCalledTimes(1);
  });

  it('flags Bluesky OAuth accounts as needsReconnect when refresh fails with Invalid refresh token', async () => {
    const blueskyOAuth = {
      refreshOAuthToken: jest
        .fn()
        .mockRejectedValue(new Error('Bluesky OAuth failed: Invalid refresh token')),
    };
    const bskyService = new OAuthTokenService(repo as any, blueskyOAuth as any);

    const account = {
      id: 'acc-bsky-dead',
      platform: PlatformType.BLUESKY,
      accessToken: 'expired-access',
      refreshToken: 'revoked-refresh',
      metadata: { authType: 'oauth' },
    } as unknown as SocialAccount;

    await expect(bskyService.refreshToken(PlatformType.BLUESKY, account)).rejects.toThrow(
      /Bluesky authorization expired .*Invalid refresh token.*Please reconnect/i,
    );
    expect(account.needsReconnect).toBe(true);
    expect(repo.update).toHaveBeenCalledWith(
      { id: 'acc-bsky-dead', needsReconnect: false },
      expect.objectContaining({
        needsReconnect: true,
        reconnectReason: expect.stringMatching(/Bluesky authorization expired/),
        reconnectSince: expect.any(Date),
      }),
    );
  });

  it('uses a 5-minute proactive refresh buffer for Bluesky instead of 30 minutes', () => {
    const account = {
      platform: PlatformType.BLUESKY,
      tokenExpiresAt: new Date(Date.now() + 20 * 60 * 1000),
    } as SocialAccount;

    expect(service.isTokenExpired(account)).toBe(false);

    account.tokenExpiresAt = new Date(Date.now() + 2 * 60 * 1000);
    expect(service.isTokenExpired(account)).toBe(true);
  });
});
