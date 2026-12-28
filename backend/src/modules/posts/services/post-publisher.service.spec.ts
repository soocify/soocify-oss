import { PostPublisherService } from './post-publisher.service';
import { ContentType, PlatformType, PostStatus, PublishStatus } from '../../../common/enums';

describe('PostPublisherService retry & duplicate-publish protection', () => {
  let service: PostPublisherService;
  let postRepo: any;
  let postPlatformRepo: any;
  let socialAccountRepo: any;
  let adapterFactory: any;
  let youtubeAdapter: any;
  let facebookAdapter: any;
  let realtimeGateway: any;

  beforeEach(() => {
    realtimeGateway = {
      emitPublishProgress: jest.fn(),
    };
    postRepo = {
      update: jest.fn().mockResolvedValue({}),
      save: jest.fn().mockResolvedValue({}),
      findOne: jest.fn(),
    };
    postPlatformRepo = {
      save: jest.fn().mockImplementation((pp) => Promise.resolve(pp)),
      find: jest.fn(),
      findOne: jest.fn(),
    };
    socialAccountRepo = {};

    youtubeAdapter = {
      post: jest.fn().mockResolvedValue({
        success: true,
        platform: PlatformType.YOUTUBE,
        platformPostId: 'yt-123',
        url: 'https://www.youtube.com/watch?v=yt-123',
        publishedAt: new Date(),
      }),
    };
    facebookAdapter = {
      post: jest.fn().mockResolvedValue({
        success: true,
        platform: PlatformType.FACEBOOK,
        platformPostId: 'fb-123',
        url: 'https://facebook.com/fb-123',
        publishedAt: new Date(),
      }),
    };

    adapterFactory = {
      getAdapter: jest.fn().mockImplementation((platform: PlatformType) => {
        if (platform === PlatformType.YOUTUBE) return youtubeAdapter;
        return facebookAdapter;
      }),
    };

    service = new PostPublisherService(
      postRepo,
      postPlatformRepo,
      socialAccountRepo,
      adapterFactory,
      realtimeGateway,
    );
  });

  it('skips already-published platforms in publishToMultiplePlatforms and promotes status to PUBLISHED', async () => {
    const fbPlatform: any = {
      id: 'pp-fb',
      isEnabled: true,
      publishStatus: PublishStatus.PUBLISHED,
      socialAccount: { id: 'sa-fb', platform: PlatformType.FACEBOOK, accountName: 'FB' },
    };
    const ytPlatform: any = {
      id: 'pp-yt',
      isEnabled: true,
      publishStatus: PublishStatus.FAILED,
      errorMessage: 'Previous upload error',
      socialAccount: { id: 'sa-yt', platform: PlatformType.YOUTUBE, accountName: 'YT' },
    };
    const post: any = {
      id: 'post-1',
      title: 'My Video',
      content: 'Hello world',
      contentType: ContentType.VIDEO,
      mediaUrls: ['https://cdn.example.com/v.mp4'],
      status: PostStatus.PARTIALLY_PUBLISHED,
      platforms: [fbPlatform, ytPlatform],
    };

    postPlatformRepo.find.mockImplementation(async () => [fbPlatform, ytPlatform]);

    const outcome = await service.publishToMultiplePlatforms(post);

    expect(facebookAdapter.post).not.toHaveBeenCalled();
    expect(youtubeAdapter.post).toHaveBeenCalledTimes(1);
    expect(outcome.success).toBe(1);
    expect(outcome.failed).toBe(0);
    expect(ytPlatform.publishStatus).toBe(PublishStatus.PUBLISHED);
    expect(ytPlatform.errorMessage).toBeNull();
    expect(postRepo.update).toHaveBeenCalledWith('post-1', { status: PostStatus.PUBLISHED });
  });

  it('keeps post PARTIALLY_PUBLISHED when retrying one of two failed platforms', async () => {
    const fbPlatform: any = {
      id: 'pp-fb',
      isEnabled: true,
      publishStatus: PublishStatus.PUBLISHED,
      socialAccount: { id: 'sa-fb', platform: PlatformType.FACEBOOK, accountName: 'FB' },
    };
    const ytPlatform: any = {
      id: 'pp-yt',
      isEnabled: true,
      publishStatus: PublishStatus.FAILED,
      errorMessage: 'Old YT error',
      socialAccount: { id: 'sa-yt', platform: PlatformType.YOUTUBE, accountName: 'YT' },
    };
    const igPlatform: any = {
      id: 'pp-ig',
      isEnabled: true,
      publishStatus: PublishStatus.FAILED,
      errorMessage: 'Old IG error',
      socialAccount: { id: 'sa-ig', platform: PlatformType.INSTAGRAM, accountName: 'IG' },
    };
    const post: any = {
      id: 'post-2',
      title: 'Multi Video',
      content: 'Hello',
      contentType: ContentType.VIDEO,
      mediaUrls: ['https://cdn.example.com/v.mp4'],
      status: PostStatus.PARTIALLY_PUBLISHED,
      platforms: [fbPlatform, ytPlatform, igPlatform],
    };

    postPlatformRepo.find.mockImplementation(async () => [fbPlatform, ytPlatform, igPlatform]);

    const outcome = await service.retryPlatforms(post, [ytPlatform]);

    expect(youtubeAdapter.post).toHaveBeenCalledTimes(1);
    expect(facebookAdapter.post).not.toHaveBeenCalled();
    expect(outcome.success).toBe(1);
    expect(outcome.failed).toBe(0);
    expect(ytPlatform.publishStatus).toBe(PublishStatus.PUBLISHED);
    expect(ytPlatform.errorMessage).toBeNull();
    expect(postRepo.update).toHaveBeenCalledWith('post-2', {
      status: PostStatus.PARTIALLY_PUBLISHED,
    });
  });

  it('emits a realtime progress event for each channel and a final completion event', async () => {
    const fbPlatform: any = {
      id: 'pp-fb',
      isEnabled: true,
      publishStatus: PublishStatus.PUBLISHING,
      socialAccount: { id: 'sa-fb', organizationId: 'org-1', platform: PlatformType.FACEBOOK, accountName: 'TheNimto' },
    };
    const ytPlatform: any = {
      id: 'pp-yt',
      isEnabled: true,
      publishStatus: PublishStatus.PUBLISHING,
      socialAccount: { id: 'sa-yt', organizationId: 'org-1', platform: PlatformType.YOUTUBE, accountName: 'TheNimto' },
    };
    const post: any = {
      id: 'post-3',
      organizationId: 'org-1',
      title: 'Moodboard Reel',
      content: 'From mood boards to magical moments.',
      contentType: ContentType.VIDEO,
      mediaUrls: ['https://cdn.example.com/v.mp4'],
      status: PostStatus.DRAFT,
      platforms: [fbPlatform, ytPlatform],
    };

    postPlatformRepo.find.mockImplementation(async () => [fbPlatform, ytPlatform]);

    await service.publishToMultiplePlatforms(post);

    const emitted = realtimeGateway.emitPublishProgress.mock.calls.map((c: any[]) => ({
      orgId: c[0],
      payload: c[1],
    }));

    expect(emitted).toHaveLength(3);
    expect(emitted[0].orgId).toBe('org-1');
    const channelEvents = emitted.filter((e: any) => e.payload.event === 'channel');
    expect(channelEvents).toHaveLength(2);
    expect(channelEvents.map((e: any) => e.payload.platform).sort()).toEqual([
      PlatformType.FACEBOOK,
      PlatformType.YOUTUBE,
    ]);
    expect(channelEvents.every((e: any) => e.payload.success === true)).toBe(true);

    const completedEvent = emitted.find((e: any) => e.payload.event === 'completed');
    expect(completedEvent?.payload).toMatchObject({
      event: 'completed',
      postId: 'post-3',
      postStatus: PostStatus.PUBLISHED,
      succeeded: 2,
      failed: 0,
      total: 2,
    });
  });

  it('refuses cross-tenant publishing when socialAccount belongs to another organization', async () => {
    const foreignAccount: any = {
      id: 'sa-foreign',
      organizationId: 'org-victim',
      platform: PlatformType.FACEBOOK,
      accountName: 'VictimPage',
    };
    const postPlatform: any = {
      id: 'pp-foreign',
      isEnabled: true,
      publishStatus: PublishStatus.PUBLISHING,
      socialAccount: foreignAccount,
    };
    const post: any = {
      id: 'post-cross',
      organizationId: 'org-attacker',
      content: 'Unauthorized publish attempt',
      contentType: ContentType.TEXT,
      mediaUrls: [],
      status: PostStatus.DRAFT,
    };

    const result = await service.publishToSinglePlatform(post, postPlatform, foreignAccount);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/organization/i);
  });
});
