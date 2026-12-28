import { BadRequestException } from '@nestjs/common';
import { StockMediaService, UNASSIGNED_CLIENT_FILTER } from './stock-media.service';
import { AccountType, ContentType } from '@/common/enums';

function makeQueryBuilder(results: any[]) {
  const qb: any = {
    leftJoinAndSelect: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    take: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockResolvedValue(results),
  };
  return qb;
}

describe('StockMediaService.listUploadedVideos', () => {
  const mediaService = {
    isOwnUrl: jest.fn((url: string) => url.startsWith('https://global.soocify.com/')),
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('lists deduplicated uploaded videos for a company organization and skips external or image URLs', async () => {
    const posts = [
      {
        id: 'post-1',
        title: 'Launch teaser',
        content: 'New launch video',
        contentType: ContentType.VIDEO,
        clientId: null,
        metadata: { thumbnailUrl: 'https://global.soocify.com/images/thumb.jpg' },
        mediaUrls: [
          'https://global.soocify.com/videos/clip-a.mp4',
          'https://global.soocify.com/images/poster.jpg',
        ],
        createdAt: new Date('2026-12-20T10:00:00Z'),
        platforms: [],
      },
      {
        id: 'post-2',
        title: null,
        content: 'Duplicate draft of clip-a',
        contentType: ContentType.VIDEO,
        clientId: null,
        metadata: {},
        mediaUrls: ['https://global.soocify.com/videos/clip-a.mp4'],
        createdAt: new Date('2026-12-19T10:00:00Z'),
        platforms: [],
      },
      {
        id: 'post-3',
        title: 'Synced Instagram clip',
        content: 'External CDN video',
        contentType: ContentType.REEL,
        clientId: null,
        metadata: {},
        mediaUrls: ['https://scontent.cdninstagram.com/v/reel.mp4'],
        createdAt: new Date('2026-12-18T10:00:00Z'),
        platforms: [],
      },
    ];
    const qb = makeQueryBuilder(posts);
    const service = new StockMediaService(
      mediaService as any,
      { createQueryBuilder: jest.fn().mockReturnValue(qb) } as any,
      {
        findOne: jest.fn().mockResolvedValue({
          id: 'org-company',
          accountType: AccountType.COMPANY,
          planType: AccountType.COMPANY,
        }),
      } as any,
      { find: jest.fn(), findOne: jest.fn() } as any,
    );

    const res = await service.listUploadedVideos({ organizationId: 'org-company' });

    expect(res.isAgency).toBe(false);
    expect(res.selectedClientId).toBeNull();
    expect(res.clients).toEqual([]);
    expect(res.items).toHaveLength(1);
    expect(res.items[0]).toMatchObject({
      url: 'https://global.soocify.com/videos/clip-a.mp4',
      thumbnailUrl: 'https://global.soocify.com/images/thumb.jpg',
      title: 'Launch teaser',
      postId: 'post-1',
    });
  });

  it('scopes uploaded videos by client for an agency and defaults to the first active client', async () => {
    const posts = [
      {
        id: 'post-c1',
        title: null,
        content: 'Client Alpha reel\nSecond line',
        contentType: ContentType.REEL,
        clientId: 'client-1',
        client: { id: 'client-1', name: 'Alpha' },
        metadata: {},
        mediaUrls: ['https://global.soocify.com/videos/alpha.mp4'],
        createdAt: new Date('2026-12-20T12:00:00Z'),
        platforms: [],
      },
    ];
    const qb = makeQueryBuilder(posts);
    const clientRepo = {
      find: jest.fn().mockResolvedValue([
        { id: 'client-1', name: 'Alpha' },
        { id: 'client-2', name: 'Beta' },
      ]),
      findOne: jest.fn(),
    };
    const service = new StockMediaService(
      mediaService as any,
      { createQueryBuilder: jest.fn().mockReturnValue(qb) } as any,
      {
        findOne: jest.fn().mockResolvedValue({
          id: 'org-agency',
          accountType: AccountType.AGENCY,
          planType: AccountType.AGENCY,
        }),
      } as any,
      clientRepo as any,
    );

    const res = await service.listUploadedVideos({ organizationId: 'org-agency' });

    expect(res.isAgency).toBe(true);
    expect(res.selectedClientId).toBe('client-1');
    expect(res.clients).toEqual([
      { id: 'client-1', name: 'Alpha' },
      { id: 'client-2', name: 'Beta' },
    ]);
    expect(qb.andWhere).toHaveBeenCalledWith(
      '(post.clientId = :clientId OR sa.clientId = :clientId)',
      { clientId: 'client-1' },
    );
    expect(res.items).toHaveLength(1);
    expect(res.items[0]).toMatchObject({
      title: 'Client Alpha reel',
      clientId: 'client-1',
      clientName: 'Alpha',
    });
  });

  it('filters agency unassigned videos and rejects clients outside the organization', async () => {
    const posts = [
      {
        id: 'post-agency-own',
        title: 'Agency showreel',
        content: '',
        contentType: ContentType.VIDEO,
        clientId: null,
        metadata: {},
        mediaUrls: ['https://global.soocify.com/videos/agency.mp4'],
        createdAt: new Date('2026-12-20T12:00:00Z'),
        platforms: [],
      },
      {
        id: 'post-linked-to-client-account',
        title: 'Client via social account',
        content: '',
        contentType: ContentType.VIDEO,
        clientId: null,
        metadata: {},
        mediaUrls: ['https://global.soocify.com/videos/client-via-account.mp4'],
        createdAt: new Date('2026-12-20T11:00:00Z'),
        platforms: [{ socialAccount: { clientId: 'client-1', client: { id: 'client-1', name: 'Alpha' } } }],
      },
    ];
    const qb = makeQueryBuilder(posts);
    const clientRepo = {
      find: jest.fn().mockResolvedValue([{ id: 'client-1', name: 'Alpha' }]),
      findOne: jest.fn().mockResolvedValue(null),
    };
    const service = new StockMediaService(
      mediaService as any,
      { createQueryBuilder: jest.fn().mockReturnValue(qb) } as any,
      {
        findOne: jest.fn().mockResolvedValue({
          id: 'org-agency',
          accountType: AccountType.AGENCY,
          planType: AccountType.AGENCY,
        }),
      } as any,
      clientRepo as any,
    );

    const unassigned = await service.listUploadedVideos({
      organizationId: 'org-agency',
      clientId: UNASSIGNED_CLIENT_FILTER,
    });
    expect(unassigned.items).toHaveLength(1);
    expect(unassigned.items[0].url).toBe('https://global.soocify.com/videos/agency.mp4');

    await expect(
      service.listUploadedVideos({
        organizationId: 'org-agency',
        clientId: 'foreign-client-id',
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
