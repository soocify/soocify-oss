import { AdNetworksService } from './ad-networks.service';
import { GoogleAdsProvider } from './platforms/google-ads.provider';
import { tiktokAgeGroups } from './platforms/tiktok-ads.provider';

describe('AdNetworksService', () => {
  const saved: any[] = [];
  const repo: any = {
    findOne: jest.fn(async () => null),
    create: jest.fn((v: any) => ({ ...v })),
    save: jest.fn(async (v: any) => saved.push(v)),
  };
  const google: any = {
    platform: 'google',
    displayName: 'Google Ads',
    requiredEnv: [],
    isConfigured: () => true,
    authorizeUrl: (state: string) => `https://auth.example/?state=${encodeURIComponent(state)}`,
    exchangeCode: jest.fn(async () => ({ accessToken: 'secret-access', refreshToken: 'secret-refresh', label: 'me@example.com' })),
  };
  let service: AdNetworksService;

  beforeAll(() => {
    process.env.JWT_SECRET = 'test-secret';
    process.env.FRONTEND_URL = 'https://app.example';
  });

  beforeEach(() => {
    saved.length = 0;
    service = new AdNetworksService(repo, google, {} as any, {} as any, {} as any, {} as any);
  });

  it('stores tokens encrypted after a signed sign-in comes back', async () => {
    const url = service.connectUrl('org-1', 'user-1', 'google');
    const state = decodeURIComponent(url.split('state=')[1]);
    const back = await service.handleCallback('google', { code: 'abc', state });
    expect(back).toBe('https://app.example/ads?connected=google');
    expect(saved[0].organizationId).toBe('org-1');
    expect(saved[0].accessToken).not.toContain('secret-access');
    expect((service as any).decrypt(saved[0].accessToken)).toBe('secret-access');
    expect((service as any).decrypt(saved[0].refreshToken)).toBe('secret-refresh');
  });

  it('refuses a tampered sign-in link', async () => {
    const url = service.connectUrl('org-1', 'user-1', 'google');
    const state = decodeURIComponent(url.split('state=')[1]);
    const [body, mac] = state.split('.');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString()), organizationId: 'org-2' })).toString('base64url');
    const back = await service.handleCallback('google', { code: 'abc', state: `${forged}.${mac}` });
    expect(back).toContain('adsError=');
    expect(saved).toHaveLength(0);
  });

  it('rejects unknown platforms', () => {
    expect(() => service.provider('myspace')).toThrow(/Unknown ad platform/);
  });
});

describe('platform helpers', () => {
  it('reads Google manager-linked account ids', () => {
    expect(GoogleAdsProvider.parseAccount('123-456-7890@111')).toEqual({ customerId: '1234567890', loginCustomerId: '111' });
    expect(GoogleAdsProvider.parseAccount('1234567890')).toEqual({ customerId: '1234567890', loginCustomerId: '1234567890' });
  });

  it('maps ages to TikTok buckets', () => {
    expect(tiktokAgeGroups(25, 40)).toEqual(['AGE_25_34', 'AGE_35_44']);
    expect(tiktokAgeGroups()).toBeUndefined();
  });
});
