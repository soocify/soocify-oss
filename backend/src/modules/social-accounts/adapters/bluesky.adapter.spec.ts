import axios from 'axios';
import { BlueskyAdapter } from './bluesky.adapter';
import { BlueskyOAuthService } from './bluesky-oauth.service';
import { SocialAccount } from '../entities/social-account.entity';
import { ContentType, PlatformType } from '../../../common/enums';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

describe('BlueskyAdapter (OAuth & App Password)', () => {
  let oauthService: BlueskyOAuthService;
  let adapter: BlueskyAdapter;

  beforeEach(() => {
    jest.clearAllMocks();
    oauthService = new BlueskyOAuthService();
    adapter = new BlueskyAdapter(oauthService);
    adapter.setOAuthTokenService({
      isTokenExpired: jest.fn().mockReturnValue(false),
      refreshToken: jest.fn().mockResolvedValue({
        accessToken: 'refreshed-dpop-token',
        refreshToken: 'refreshed-rt',
        expiresAt: new Date(Date.now() + 3600 * 1000),
      }),
    } as any);
  });

  it('connects an OAuth Bluesky account via DPoP and clears any legacy appPassword', async () => {
    const { privateJwk, publicJwk } = oauthService.generateEcKeyPair();
    mockedAxios.request.mockResolvedValueOnce({
      data: {
        did: 'did:plc:alice123',
        handle: 'alice.bsky.social',
        displayName: 'Alice',
        avatar: 'https://cdn.bsky.app/avatar.jpg',
        followersCount: 42,
      },
      headers: {},
    } as any);

    const connected = await adapter.connect(
      {
        accessToken: 'dpop-access',
        refreshToken: 'dpop-refresh',
        expiresAt: new Date(Date.now() + 3600 * 1000),
        metadata: {
          did: 'did:plc:alice123',
          handle: 'alice.bsky.social',
          serviceUrl: 'https://morel.us-east.host.bsky.network',
          authType: 'oauth',
          oauth: {
            issuer: 'https://bsky.social',
            tokenEndpoint: 'https://bsky.social/oauth/token',
            clientId: 'https://api.soocify.com/api/v1/social-accounts/bluesky/client-metadata.json',
            dpopPrivateJwk: privateJwk,
            dpopPublicJwk: publicJwk,
            scope: 'atproto transition:generic',
          },
        },
      },
      'org-1',
    );

    expect(connected.accountId).toBe('did:plc:alice123');
    expect(connected.accountName).toBe('alice.bsky.social');
    expect(connected.followerCount).toBe(42);
    expect(connected.metadata?.authType).toBe('oauth');
    expect(connected.metadata?.appPassword).toBeUndefined();
    expect((mockedAxios.request.mock.calls[0][0].headers as any).Authorization).toBe(
      'DPoP dpop-access',
    );
    expect((mockedAxios.request.mock.calls[0][0].headers as any).DPoP).toBeTruthy();
  });

  it('posts using DPoP headers for OAuth accounts and refreshes once on 401', async () => {
    const { privateJwk, publicJwk } = oauthService.generateEcKeyPair();
    const account = {
      id: 'acc-1',
      platform: PlatformType.BLUESKY,
      accountId: 'did:plc:alice123',
      accountName: 'alice.bsky.social',
      accessToken: 'stale-dpop-token',
      refreshToken: 'valid-rt',
      metadata: {
        handle: 'alice.bsky.social',
        serviceUrl: 'https://morel.us-east.host.bsky.network',
        authType: 'oauth',
        oauth: {
          issuer: 'https://bsky.social',
          tokenEndpoint: 'https://bsky.social/oauth/token',
          clientId: 'https://api.soocify.com/api/v1/social-accounts/bluesky/client-metadata.json',
          dpopPrivateJwk: privateJwk,
          dpopPublicJwk: publicJwk,
          scope: 'atproto transition:generic',
        },
      },
    } as unknown as SocialAccount;

    mockedAxios.request
      .mockRejectedValueOnce({
        isAxiosError: true,
        response: { status: 401, data: { error: 'ExpiredToken' }, headers: {} },
      })
      .mockResolvedValueOnce({
        data: {
          uri: 'at://did:plc:alice123/app.bsky.feed.post/3kabc',
          cid: 'bafyreic',
        },
        headers: {},
      } as any);

    const res = await adapter.post(account, {
      content: 'Hello from Bluesky OAuth! #soocify',
    });

    expect(res.success).toBe(true);
    expect(res.url).toBe('https://bsky.app/profile/alice.bsky.social/post/3kabc');
    expect(mockedAxios.request).toHaveBeenCalledTimes(2);
    expect((mockedAxios.request.mock.calls[1][0].headers as any).Authorization).toBe(
      'DPoP refreshed-dpop-token',
    );
  });

  it('keeps Bearer auth working for legacy App Password accounts', async () => {
    const account = {
      id: 'acc-legacy',
      platform: PlatformType.BLUESKY,
      accountId: 'did:plc:legacy',
      accountName: 'legacy.bsky.social',
      accessToken: 'bearer-jwt',
      metadata: {
        handle: 'legacy.bsky.social',
        serviceUrl: 'https://bsky.social',
        appPassword: 'xxxx-xxxx-xxxx-xxxx',
      },
    } as unknown as SocialAccount;

    mockedAxios.request.mockResolvedValueOnce({
      data: {
        uri: 'at://did:plc:legacy/app.bsky.feed.post/3klegacy',
        cid: 'bafy123',
      },
    } as any);

    const res = await adapter.post(account, { content: 'Legacy post' });
    expect(res.success).toBe(true);
    expect((mockedAxios.request.mock.calls[0][0].headers as any).Authorization).toBe(
      'Bearer bearer-jwt',
    );
    expect((mockedAxios.request.mock.calls[0][0].headers as any).DPoP).toBeUndefined();
  });

  it('uploads video via video.bsky.app, polls getJobStatus, and embeds app.bsky.embed.video for OAuth accounts', async () => {
    (adapter as any).videoPollIntervalMs = 0;
    const { privateJwk, publicJwk } = oauthService.generateEcKeyPair();
    const account = {
      id: 'acc-vid',
      platform: PlatformType.BLUESKY,
      accountId: 'did:plc:alice123',
      accountName: 'alice.bsky.social',
      accessToken: 'dpop-access',
      refreshToken: 'dpop-refresh',
      metadata: {
        handle: 'alice.bsky.social',
        serviceUrl: 'https://morel.us-east.host.bsky.network',
        authType: 'oauth',
        oauth: {
          issuer: 'https://bsky.social',
          tokenEndpoint: 'https://bsky.social/oauth/token',
          clientId: 'https://api.soocify.com/api/v1/social-accounts/bluesky/client-metadata.json',
          dpopPrivateJwk: privateJwk,
          dpopPublicJwk: publicJwk,
          scope: 'atproto transition:generic',
        },
      },
    } as unknown as SocialAccount;

    const videoBlob = {
      $type: 'blob',
      ref: { $link: 'bafyvideo123' },
      mimeType: 'video/mp4',
      size: 16,
    };

    // 1. Download video + 2. Poll getJobStatus (processing -> completed)
    mockedAxios.get
      .mockResolvedValueOnce({
        data: Buffer.from('fake-mp4-content'),
        headers: { 'content-type': 'video/mp4' },
      } as any)
      .mockResolvedValueOnce({
        data: { jobStatus: { jobId: 'job-1', state: 'JOB_STATE_CREATED' } },
      } as any)
      .mockResolvedValueOnce({
        data: { jobStatus: { jobId: 'job-1', state: 'JOB_STATE_COMPLETED', blob: videoBlob } },
      } as any);

    // 3. PDS calls via DPoP: getServiceAuth then createRecord
    mockedAxios.request
      .mockResolvedValueOnce({
        data: { token: 'svc-jwt-123' },
        headers: {},
      } as any)
      .mockResolvedValueOnce({
        data: {
          uri: 'at://did:plc:alice123/app.bsky.feed.post/3kvid',
          cid: 'bafypostvid',
        },
        headers: {},
      } as any);

    // 4. Upload to video.bsky.app
    mockedAxios.post.mockResolvedValueOnce({
      data: { jobId: 'job-1', state: 'JOB_STATE_CREATED' },
    } as any);

    const res = await adapter.post(account, {
      title: 'Behind the scenes',
      content: 'Watch this clip!',
      mediaUrls: ['https://cdn.example.com/reel.mp4'],
    });

    expect(res.success).toBe(true);
    expect(res.url).toBe('https://bsky.app/profile/alice.bsky.social/post/3kvid');

    // Service auth requested for user's real PDS host
    const svcAuthReq = mockedAxios.request.mock.calls[0][0];
    expect(svcAuthReq.url).toBe(
      'https://morel.us-east.host.bsky.network/xrpc/com.atproto.server.getServiceAuth',
    );
    expect(svcAuthReq.params).toMatchObject({
      aud: 'did:web:morel.us-east.host.bsky.network',
      lxm: 'com.atproto.repo.uploadBlob',
    });
    expect((svcAuthReq.headers as any).Authorization).toBe('DPoP dpop-access');

    // Video uploaded with Bearer service token
    const [uploadUrl, uploadData, uploadCfg] = mockedAxios.post.mock.calls[0];
    expect(uploadUrl).toBe('https://video.bsky.app/xrpc/app.bsky.video.uploadVideo');
    expect(Buffer.isBuffer(uploadData)).toBe(true);
    expect(uploadCfg?.params).toEqual({ did: 'did:plc:alice123', name: 'reel.mp4' });
    expect((uploadCfg?.headers as any).Authorization).toBe('Bearer svc-jwt-123');
    expect((uploadCfg?.headers as any)['Content-Type']).toBe('video/mp4');

    // Post created with app.bsky.embed.video
    const createRecordReq = mockedAxios.request.mock.calls[1][0];
    expect((createRecordReq.data as any).record.embed).toEqual({
      $type: 'app.bsky.embed.video',
      video: videoBlob,
      alt: 'Behind the scenes',
    });
  });

  it('reuses existing video job on HTTP 409 conflict and resolves real PDS host for legacy bsky.social accounts', async () => {
    (adapter as any).videoPollIntervalMs = 0;
    const account = {
      id: 'acc-legacy-vid',
      platform: PlatformType.BLUESKY,
      accountId: 'did:plc:legacy123',
      accountName: 'legacy.bsky.social',
      accessToken: 'bearer-jwt',
      metadata: {
        handle: 'legacy.bsky.social',
        serviceUrl: 'https://bsky.social',
        appPassword: 'xxxx-xxxx-xxxx-xxxx',
      },
    } as unknown as SocialAccount;

    const existingBlob = {
      $type: 'blob',
      ref: { $link: 'bafyexisting' },
      mimeType: 'video/mp4',
      size: 12,
    };

    // 1. Extensionless URL returns video/mp4 -> 2. PLC DID lookup resolves real PDS host -> 3. Poll existing job
    mockedAxios.get
      .mockResolvedValueOnce({
        data: Buffer.from('existing-mp4'),
        headers: { 'content-type': 'video/mp4' },
      } as any)
      .mockResolvedValueOnce({
        data: {
          service: [
            {
              id: '#atproto_pds',
              type: 'AtprotoPersonalDataServer',
              serviceEndpoint: 'https://shiitake.us-east.host.bsky.network',
            },
          ],
        },
      } as any)
      .mockResolvedValueOnce({
        data: { jobStatus: { jobId: 'job-existing', state: 'JOB_STATE_COMPLETED', blob: existingBlob } },
      } as any);

    mockedAxios.request
      .mockResolvedValueOnce({ data: { token: 'svc-jwt-legacy' } } as any)
      .mockResolvedValueOnce({
        data: { uri: 'at://did:plc:legacy123/app.bsky.feed.post/3kdup', cid: 'bafydup' },
      } as any);

    mockedAxios.post.mockRejectedValueOnce({
      isAxiosError: true,
      response: {
        status: 409,
        data: { jobId: 'job-existing', error: 'already_exists', state: 'JOB_STATE_COMPLETED' },
      },
    });

    const res = await adapter.post(account, {
      content: 'Re-shared video',
      mediaUrls: ['https://cdn.example.com/media/12345'],
    });

    expect(res.success).toBe(true);
    expect((mockedAxios.request.mock.calls[0][0] as any).params.aud).toBe(
      'did:web:shiitake.us-east.host.bsky.network',
    );
    expect((mockedAxios.request.mock.calls[1][0].data as any).record.embed).toEqual({
      $type: 'app.bsky.embed.video',
      video: existingBlob,
    });
  });

  it('returns an error result when Bluesky video transcoding fails', async () => {
    (adapter as any).videoPollIntervalMs = 0;
    const account = {
      id: 'acc-fail-vid',
      platform: PlatformType.BLUESKY,
      accountId: 'did:plc:fail123',
      accountName: 'fail.bsky.social',
      accessToken: 'bearer-jwt',
      metadata: {
        handle: 'fail.bsky.social',
        serviceUrl: 'https://morel.us-east.host.bsky.network',
      },
    } as unknown as SocialAccount;

    mockedAxios.get
      .mockResolvedValueOnce({
        data: Buffer.from('bad-video'),
        headers: { 'content-type': 'video/mp4' },
      } as any)
      .mockResolvedValueOnce({
        data: {
          jobStatus: {
            jobId: 'job-bad',
            state: 'JOB_STATE_FAILED',
            message: 'Unsupported video codec',
          },
        },
      } as any);

    mockedAxios.request.mockResolvedValueOnce({ data: { token: 'svc-jwt' } } as any);
    mockedAxios.post.mockResolvedValueOnce({
      data: { jobId: 'job-bad', state: 'JOB_STATE_CREATED' },
    } as any);

    const res = await adapter.post(account, {
      content: 'Bad clip',
      mediaUrls: ['https://cdn.example.com/bad.mp4'],
    });

    expect(res.success).toBe(false);
    expect(res.error).toContain('Unsupported video codec');
  });

  it('throws from fetchPosts when Bluesky auth refresh fails instead of silently returning []', async () => {
    const { privateJwk, publicJwk } = oauthService.generateEcKeyPair();
    adapter.setOAuthTokenService({
      isTokenExpired: jest.fn().mockReturnValue(true),
      refreshToken: jest
        .fn()
        .mockRejectedValue(
          new Error(
            'Bluesky authorization expired (Invalid refresh token). Please reconnect your Bluesky account in Social Accounts.',
          ),
        ),
    } as any);

    const account = {
      id: 'acc-bsky-expired',
      platform: PlatformType.BLUESKY,
      accountId: 'did:plc:alice123',
      accountName: 'alice.bsky.social',
      accessToken: 'expired-token',
      refreshToken: 'revoked-refresh',
      metadata: {
        handle: 'alice.bsky.social',
        serviceUrl: 'https://morel.us-east.host.bsky.network',
        authType: 'oauth',
        oauth: {
          issuer: 'https://bsky.social',
          tokenEndpoint: 'https://bsky.social/oauth/token',
          clientId: 'https://api.soocify.com/api/v1/social-accounts/bluesky/client-metadata.json',
          dpopPrivateJwk: privateJwk,
          dpopPublicJwk: publicJwk,
          scope: 'atproto transition:generic',
        },
      },
    } as unknown as SocialAccount;

    await expect(adapter.fetchPosts(account, 30)).rejects.toThrow(/Invalid refresh token/i);
  });

  it('preserves ContentType.VIDEO and thumbnailUrl when syncing Bluesky video posts', async () => {
    const account = {
      id: 'acc-bsky-vid-sync',
      platform: PlatformType.BLUESKY,
      accountId: 'did:plc:alice123',
      accountName: 'alice.bsky.social',
      accessToken: 'bearer-jwt',
      metadata: {
        handle: 'alice.bsky.social',
        serviceUrl: 'https://bsky.social',
      },
    } as unknown as SocialAccount;

    mockedAxios.request.mockResolvedValueOnce({
      data: {
        feed: [
          {
            post: {
              uri: 'at://did:plc:alice123/app.bsky.feed.post/3n4xceslwwx2g',
              record: {
                $type: 'app.bsky.feed.post',
                text: 'From mood boards to magical moments.',
                createdAt: new Date().toISOString(),
                embed: { $type: 'app.bsky.embed.video' },
              },
              embed: {
                $type: 'app.bsky.embed.video#view',
                playlist: 'https://video.bsky.app/watch/did/cid/playlist.m3u8',
                thumbnail: 'https://video.bsky.app/watch/did/cid/thumbnail.jpg',
              },
              likeCount: 2,
              replyCount: 0,
              repostCount: 0,
              quoteCount: 0,
            },
          },
        ],
      },
    } as any);

    const posts = await adapter.fetchPosts(account, 30);

    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({
      id: 'at://did:plc:alice123/app.bsky.feed.post/3n4xceslwwx2g',
      contentType: ContentType.VIDEO,
      thumbnailUrl: 'https://video.bsky.app/watch/did/cid/thumbnail.jpg',
      analytics: { likes: 2, comments: 0, shares: 0, engagement: 2 },
    });
  });

  it('falls back to public AppView in fetchPosts only when a PDS does not support getAuthorFeed', async () => {
    const account = {
      id: 'acc-bsky-custom-pds',
      platform: PlatformType.BLUESKY,
      accountId: 'did:plc:alice123',
      accountName: 'alice.bsky.social',
      accessToken: 'bearer-jwt',
      metadata: {
        handle: 'alice.bsky.social',
        serviceUrl: 'https://pds.example.com',
      },
    } as unknown as SocialAccount;

    mockedAxios.request.mockRejectedValueOnce({
      isAxiosError: true,
      response: { status: 404, data: { error: 'XRPCNotSupported' } },
    });
    mockedAxios.get.mockResolvedValueOnce({
      data: {
        feed: [
          {
            post: {
              uri: 'at://did:plc:alice123/app.bsky.feed.post/3kpub',
              record: { text: 'Public fallback post', createdAt: new Date().toISOString() },
              likeCount: 5,
            },
          },
        ],
      },
    } as any);

    const posts = await adapter.fetchPosts(account, 30);

    expect(posts).toHaveLength(1);
    expect(posts[0].analytics?.likes).toBe(5);
    expect(mockedAxios.get).toHaveBeenCalledWith(
      'https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed',
      expect.objectContaining({ params: expect.objectContaining({ actor: 'did:plc:alice123' }) }),
    );
  });
});
