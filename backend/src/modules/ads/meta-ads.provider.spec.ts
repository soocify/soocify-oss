import axios from 'axios';
import { MetaAdsProvider } from './meta-ads.provider';

jest.mock('axios');
const mocked = axios as jest.Mocked<typeof axios>;

const form = (call: any[]) => Object.fromEntries(new URLSearchParams(call[1]));

describe('MetaAdsProvider.createCampaign', () => {
  const provider = new MetaAdsProvider();
  const input = {
    adAccountId: 'act_1',
    pageId: 'page_1',
    name: 'Venue offer',
    objective: 'traffic' as const,
    dailyBudget: 12.5,
    targeting: { countries: ['np'], ageMin: 21, interests: [{ id: '600', name: 'Weddings' }] },
    creative: { message: 'Book now', link: 'https://example.com', imageUrl: 'https://cdn/x.png' },
  };

  beforeEach(() => {
    mocked.post.mockReset();
    mocked.get.mockReset();
    mocked.get.mockResolvedValue({ data: { instagram_business_account: { id: 'ig_9' } } });
  });

  it('builds campaign, ad set and ad, all paused, with the budget in minor units', async () => {
    mocked.post
      .mockResolvedValueOnce({ data: { id: 'c1' } })
      .mockResolvedValueOnce({ data: { id: 's1' } })
      .mockResolvedValueOnce({ data: { id: 'a1' } });

    const ids = await provider.createCampaign(input, 'tok', 'USD');
    expect(ids).toEqual({ campaignId: 'c1', adSetId: 's1', adId: 'a1' });

    const [campaign, adSet, ad] = mocked.post.mock.calls.map(form);
    expect(campaign).toMatchObject({ objective: 'OUTCOME_TRAFFIC', status: 'PAUSED' });
    expect(adSet).toMatchObject({ status: 'PAUSED', daily_budget: '1250', optimization_goal: 'LINK_CLICKS', campaign_id: 'c1' });
    expect(JSON.parse(adSet.targeting)).toMatchObject({
      geo_locations: { countries: ['NP'] },
      age_min: 21,
      flexible_spec: [{ interests: [{ id: '600', name: 'Weddings' }] }],
    });
    expect(ad).toMatchObject({ status: 'PAUSED', adset_id: 's1' });
    expect(JSON.parse(ad.creative).object_story_spec).toMatchObject({
      page_id: 'page_1',
      instagram_user_id: 'ig_9',
      link_data: { link: 'https://example.com', picture: 'https://cdn/x.png' },
    });
  });

  it('uses whole units for zero-decimal currencies', async () => {
    mocked.post.mockResolvedValue({ data: { id: 'x' } });
    await provider.createCampaign({ ...input, dailyBudget: 1000 }, 'tok', 'JPY');
    expect(form(mocked.post.mock.calls[1]).daily_budget).toBe('1000');
  });

  it('deletes what it built when a later step fails', async () => {
    mocked.post
      .mockResolvedValueOnce({ data: { id: 'c1' } })
      .mockResolvedValueOnce({ data: { id: 's1' } })
      .mockRejectedValueOnce({ response: { data: { error: { message: 'Bad creative' } } } })
      .mockResolvedValue({ data: { success: true } });

    await expect(provider.createCampaign(input, 'tok', 'USD')).rejects.toThrow('Bad creative');
    const cleanup = mocked.post.mock.calls.slice(3);
    expect(cleanup.map((call) => [call[0].split('/').pop(), form(call).status])).toEqual([
      ['s1', 'DELETED'],
      ['c1', 'DELETED'],
    ]);
  });

  it('refuses incomplete requests before calling Meta', async () => {
    await expect(provider.createCampaign({ ...input, creative: { message: 'x' } }, 'tok', 'USD')).rejects.toThrow(/link/);
    await expect(provider.createCampaign({ ...input, objective: 'sales' }, 'tok', 'USD')).rejects.toThrow(/pixel/);
    await expect(provider.createCampaign({ ...input, lifetimeBudget: 100 }, 'tok', 'USD')).rejects.toThrow(/exactly one/);
    expect(mocked.post).not.toHaveBeenCalled();
  });
});
