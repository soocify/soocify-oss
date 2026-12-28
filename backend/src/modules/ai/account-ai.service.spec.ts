import { AccountAiService } from './account-ai.service';
import { PlatformType } from '../../common/enums';

describe('AccountAiService', () => {
  const orgId = 'org-1';
  const userId = 'user-1';

  const makeHarness = () => {
    const accounts: Record<string, any> = {
      'acc-ig': {
        id: 'acc-ig',
        organizationId: orgId,
        platform: PlatformType.INSTAGRAM,
        accountName: 'TheNimto IG',
        clientId: null,
        metadata: {
          aiProfile: {
            trainedAt: '2026-12-20T00:00:00.000Z',
            brandVoice: 'Playful Nepali wedding storytelling',
            preferredHashtags: ['NepaliWedding', 'TheNimto'],
          },
        },
      },
      'acc-yt': {
        id: 'acc-yt',
        organizationId: orgId,
        platform: PlatformType.YOUTUBE,
        accountName: 'TheNimto YT',
        clientId: null,
        metadata: {},
      },
    };

    const socialAccountRepo = {
      findOne: jest.fn(async ({ where }: any) => accounts[where.id] || null),
      find: jest.fn(async () => Object.values(accounts)),
      update: jest.fn(async (id: string, patch: any) => {
        accounts[id] = { ...accounts[id], ...patch };
      }),
    };

    const postPlatformRepo = {
      count: jest.fn(async () => 2),
      find: jest.fn(async () => [
        {
          post: {
            title: 'Wedding venue tour',
            content: 'Planning a wedding in Kathmandu? Here is our favorite garden venue!',
            mediaUrls: [],
            metadata: {},
          },
          analytics: { engagement: 45, likes: 40, comments: 5 },
        },
      ]),
    };

    const postRepo = {
      find: jest.fn(async () => [
        {
          title: 'Mandap decor ideas',
          content: 'Floral mandap setups that guests remember forever.',
          hashtags: ['WeddingNepal', 'TheNimto'],
          platforms: [{ analytics: { engagement: 60 } }],
        },
      ]),
    };

    const orgRepo = {
      findOne: jest.fn(async () => ({
        id: orgId,
        name: 'TheNimto',
        companyName: 'TheNimto',
        industry: 'Weddings & Events',
        description: 'Wedding planning & vendor platform in Nepal',
        website: 'https://thenimto.com',
      })),
    };

    const clientRepo = { findOne: jest.fn(async () => null) };
    const aiProfileRepo = { findOne: jest.fn(async () => null) };
    const generationRepo = {
      create: jest.fn((v: any) => v),
      save: jest.fn(async (v: any) => v),
    };

    const provider = {
      generateMultimodalJson: jest.fn(async () => ({
        value: {
          title: 'Dreamy Kathmandu Garden Wedding',
          caption: 'When the floral mandap hits golden hour just right.',
          hashtags: ['NepaliWedding', 'WeddingNepal', 'TheNimto'],
          firstComment: 'Which detail is your favorite?',
          mentions: [],
          perAccountCaptions: {
            'acc-ig': 'Golden hour mandap magic in Kathmandu ✨',
            'acc-yt': 'Watch this stunning Kathmandu garden wedding setup!',
          },
          summary: 'Warm, relatable Nepali wedding storytelling voice.',
          brandVoice: 'Warm and celebratory',
          tone: 'warm, joyful, relatable',
          audience: 'Couples planning weddings in Nepal',
          industry: 'Weddings',
          captionStyle: 'Short hook + story + question',
          emojiPolicy: 'sparing',
          defaultCta: 'Find vendors at thenimto.com',
          preferredHashtags: ['NepaliWedding', 'TheNimto'],
          bannedWords: [],
        },
        model: 'gemini-3.8-flash',
        usage: { promptTokens: 400, completionTokens: 150, totalTokens: 550 },
        usedVision: true,
      })),
    };

    const aiCredits = {
      assertAffordable: jest.fn(async () => ({})),
      spend: jest.fn(async (_orgId: string, cost: number) => ({
        totalAvailable: 100 - cost,
        monthlyRemaining: 100 - cost,
        purchasedBalance: 0,
        unlimited: false,
      })),
    };

    const service = new AccountAiService(
      socialAccountRepo as any,
      postPlatformRepo as any,
      postRepo as any,
      orgRepo as any,
      clientRepo as any,
      aiProfileRepo as any,
      generationRepo as any,
      provider as any,
      aiCredits as any,
    );

    return { service, socialAccountRepo, provider, aiCredits, accounts };
  };

  it('trains an individual social account from its post history and spends 3 AI credits', async () => {
    const { service, socialAccountRepo, aiCredits } = makeHarness();

    const res = await service.trainAccount(orgId, userId, 'acc-yt', {
      notes: 'Focus on catchy YouTube Shorts hooks',
    });

    expect(aiCredits.assertAffordable).toHaveBeenCalledWith(orgId, 3);
    expect(aiCredits.spend).toHaveBeenCalledWith(orgId, 3);
    expect(socialAccountRepo.update).toHaveBeenCalledWith(
      'acc-yt',
      expect.objectContaining({
        metadata: expect.objectContaining({
          aiProfile: expect.objectContaining({
            brandVoice: 'Warm and celebratory',
            customInstructions: 'Focus on catchy YouTube Shorts hooks',
            preferredHashtags: ['NepaliWedding', 'TheNimto'],
          }),
        }),
      }),
    );
    expect(res.creditsUsed).toBe(3);
  });

  it('composes caption, hashtags, and per-account captions using attached image/video frames and history', async () => {
    const { service, provider, aiCredits } = makeHarness();
    const tinyPngBase64 =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0s0AAAAASUVORK5CYII=';

    const res = await service.composePost(orgId, userId, {
      contentType: 'video',
      socialAccountIds: ['acc-ig', 'acc-yt'],
      tailorPerAccount: true,
      mediaImages: [tinyPngBase64],
      mediaMeta: { kind: 'video', durationSeconds: 24, fileName: 'wedding-short.mp4' },
    });

    expect(aiCredits.assertAffordable).toHaveBeenCalledWith(orgId, 1);
    expect(aiCredits.spend).toHaveBeenCalledWith(orgId, 1);
    expect(provider.generateMultimodalJson).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining('Playful Nepali wedding storytelling'),
      [{ mimeType: 'image/png', dataBase64: expect.any(String) }],
    );
    expect(res.caption).toBe('When the floral mandap hits golden hour just right.');
    expect(res.hashtags).toEqual(['NepaliWedding', 'WeddingNepal', 'TheNimto']);
    expect(res.perAccountCaptions['acc-ig']).toContain('Golden hour');
    expect(res.perAccountCaptions['acc-yt']).toContain('Kathmandu');
    expect(res.usedVision).toBe(true);
    expect(res.trainedAccountsUsed).toEqual(['TheNimto IG']);
    expect(res.creditsUsed).toBe(1);
  });
});
