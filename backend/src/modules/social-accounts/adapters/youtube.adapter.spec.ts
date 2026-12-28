import axios from 'axios';
import { Readable } from 'stream';
import { YouTubeAdapter } from './youtube.adapter';
import { SocialAccount } from '../entities/social-account.entity';
import { ContentType, PlatformType } from '../../../common/enums';
import { InboxChannel } from '../../inbox/entities/inbox-thread.entity';

jest.mock('axios');
jest.mock('./youtube-thumbnail', () => ({
  setYoutubeThumbnail: jest.fn().mockResolvedValue(false),
}));

const mockedAxios = axios as jest.Mocked<typeof axios>;

describe('YouTubeAdapter.post', () => {
  let adapter: YouTubeAdapter;
  const account = {
    id: 'acc-1',
    platform: PlatformType.YOUTUBE,
    accountId: 'UC123',
    accountName: 'TheNimto',
    accessToken: 'yt-token',
  } as SocialAccount;

  beforeEach(() => {
    jest.clearAllMocks();
    adapter = new YouTubeAdapter();
    adapter.setOAuthTokenService({
      isTokenExpired: jest.fn().mockReturnValue(false),
    } as any);
  });

  it('uses resumable upload with metadata up front and streams the video bytes', async () => {
    const stream = Readable.from([Buffer.from('video-bytes')]);

    mockedAxios.post.mockResolvedValueOnce({
      headers: { location: 'https://upload.youtube.example/session-1' },
      data: {},
    } as any);
    mockedAxios.get.mockResolvedValueOnce({
      data: stream,
      headers: { 'content-type': 'video/mp4', 'content-length': '11' },
    } as any);
    mockedAxios.put.mockResolvedValueOnce({
      data: { id: 'vid-abc123' },
    } as any);

    const result = await adapter.post(account, {
      title: 'Behind the Scenes <Setup>',
      content: 'Setting up the stage! #TheNimto #Nepal',
      mediaUrls: ['https://cdn.example.com/short.mp4'],
      hashtags: ['#TheNimto', '#Nepal'],
      isShort: true,
    });

    expect(result.success).toBe(true);
    expect(result.platformPostId).toBe('vid-abc123');
    expect(result.url).toBe('https://www.youtube.com/watch?v=vid-abc123');

    // Step 1: initiates resumable session with metadata (never uploadType=media)
    expect(mockedAxios.post).toHaveBeenCalledTimes(1);
    const [initUrl, initBody, initConfig] = mockedAxios.post.mock.calls[0];
    expect(initUrl).toBe('https://www.googleapis.com/upload/youtube/v3/videos');
    expect(initConfig?.params).toEqual({ part: 'snippet,status', uploadType: 'resumable' });
    expect(initBody).toEqual({
      snippet: {
        title: 'Behind the Scenes Setup #Shorts',
        description: 'Setting up the stage! #TheNimto #Nepal',
        tags: ['Shorts', 'TheNimto', 'Nepal'],
        categoryId: '22',
      },
      status: {
        privacyStatus: 'public',
        selfDeclaredMadeForKids: false,
      },
    });

    // Step 2: uploads video bytes to the session location with unlimited body size
    expect(mockedAxios.put).toHaveBeenCalledTimes(1);
    const [uploadUrl, uploadData, uploadConfig] = mockedAxios.put.mock.calls[0];
    expect(uploadUrl).toBe('https://upload.youtube.example/session-1');
    expect(uploadData).toBe(stream);
    expect(uploadConfig).toMatchObject({
      headers: {
        'Content-Type': 'video/mp4',
        'Content-Length': '11',
      },
      maxContentLength: Infinity,
      maxBodyLength: Infinity,
    });
  });

  it('caps title length at 100 characters even when appending #Shorts', async () => {
    const longTitle = 'A'.repeat(115);

    mockedAxios.post.mockResolvedValueOnce({
      headers: { location: 'https://upload.youtube.example/session-2' },
      data: {},
    } as any);
    mockedAxios.get.mockResolvedValueOnce({
      data: Readable.from([Buffer.from('x')]),
      headers: {},
    } as any);
    mockedAxios.put.mockResolvedValueOnce({
      data: { id: 'vid-long' },
    } as any);

    const result = await adapter.post(account, {
      title: longTitle,
      content: 'Description text',
      mediaUrls: ['https://cdn.example.com/video.mp4'],
      isShort: true,
    });

    expect(result.success).toBe(true);
    const [, initBody] = mockedAxios.post.mock.calls[0];
    expect((initBody as any).snippet.title.length).toBeLessThanOrEqual(100);
    expect((initBody as any).snippet.title.endsWith(' #Shorts')).toBe(true);
  });

  it('falls back to the first line of content when title is empty or "Untitled Post"', async () => {
    mockedAxios.post.mockResolvedValueOnce({
      headers: { location: 'https://upload.youtube.example/session-3' },
      data: {},
    } as any);
    mockedAxios.get.mockResolvedValueOnce({
      data: Readable.from([Buffer.from('x')]),
      headers: {},
    } as any);
    mockedAxios.put.mockResolvedValueOnce({
      data: { id: 'vid-fallback' },
    } as any);

    await adapter.post(account, {
      title: 'Untitled Post',
      content: '\n  First real line\nSecond line',
      mediaUrls: ['https://cdn.example.com/video.mp4'],
    });

    const [, initBody] = mockedAxios.post.mock.calls[0];
    expect((initBody as any).snippet.title).toBe('First real line');
  });

  it('marks fetched YouTube uploads as video with thumbnailUrl and embedUrl', async () => {
    const recentIso = new Date().toISOString();

    mockedAxios.get
      .mockResolvedValueOnce({
        data: {
          items: [{ contentDetails: { relatedPlaylists: { uploads: 'UU123' } } }],
        },
      } as any)
      .mockResolvedValueOnce({
        data: {
          items: [
            {
              contentDetails: {
                videoId: 'ytVid987',
                videoPublishedAt: recentIso,
              },
            },
          ],
        },
      } as any)
      .mockResolvedValueOnce({
        data: {
          items: [
            {
              id: 'ytVid987',
              snippet: {
                title: 'Wedding Short #Shorts',
                description: 'Full caption',
                publishedAt: recentIso,
                thumbnails: {
                  maxres: { url: 'https://i.ytimg.com/vi/ytVid987/maxresdefault.jpg' },
                },
              },
              statistics: {
                viewCount: '1040',
                likeCount: '5',
                commentCount: '1',
              },
            },
          ],
        },
      } as any);

    const posts = await adapter.fetchPosts(account, 30);

    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({
      id: 'ytVid987',
      platform: PlatformType.YOUTUBE,
      title: 'Wedding Short #Shorts',
      content: 'Full caption',
      contentType: ContentType.VIDEO,
      mediaUrls: ['https://i.ytimg.com/vi/ytVid987/maxresdefault.jpg'],
      thumbnailUrl: 'https://i.ytimg.com/vi/ytVid987/maxresdefault.jpg',
      embedUrl: 'https://www.youtube.com/embed/ytVid987',
      url: 'https://www.youtube.com/watch?v=ytVid987',
    });
  });

  it('extracts subscriber, video, and view counts in getAudienceMetrics', async () => {
    mockedAxios.get.mockResolvedValueOnce({
      data: {
        items: [
          {
            id: 'UC123',
            statistics: {
              subscriberCount: '40',
              videoCount: '3',
              viewCount: '1320',
              hiddenSubscriberCount: false,
            },
          },
        ],
      },
    } as any);

    const metrics = await adapter.getAudienceMetrics(account);

    expect(metrics.followers).toBe(40);
    expect(metrics.postsCount).toBe(3);
    expect(metrics.views).toBe(1320);
  });

  it('leaves followers undefined when YouTube hides subscriber count', async () => {
    mockedAxios.get.mockResolvedValueOnce({
      data: {
        items: [
          {
            id: 'UC123',
            statistics: {
              subscriberCount: '0',
              videoCount: '3',
              viewCount: '500',
              hiddenSubscriberCount: true,
            },
          },
        ],
      },
    } as any);

    const metrics = await adapter.getAudienceMetrics(account);

    expect(metrics.followers).toBeUndefined();
    expect(metrics.postsCount).toBe(3);
    expect(metrics.views).toBe(500);
  });

  it('enriches YouTube comment threads with the video title, thumbnail, and permalink', async () => {
    const recentIso = new Date().toISOString();

    mockedAxios.get
      .mockResolvedValueOnce({
        data: {
          items: [
            {
              id: 'thread-1',
              snippet: {
                videoId: 'ytVid987',
                topLevelComment: {
                  id: 'comment-1',
                  snippet: {
                    videoId: 'ytVid987',
                    textOriginal: 'Great wedding reel!',
                    authorDisplayName: '@viewer',
                    authorProfileImageUrl: 'https://yt3.ggpht.com/avatar.jpg',
                    authorChannelId: { value: 'UC-viewer' },
                    publishedAt: recentIso,
                  },
                },
              },
            },
          ],
        },
      } as any)
      .mockResolvedValueOnce({
        data: {
          items: [
            {
              id: 'ytVid987',
              snippet: {
                title: "Every wedding videographer's worst nightmare #Shorts",
                thumbnails: {
                  medium: { url: 'https://i.ytimg.com/vi/ytVid987/mqdefault.jpg' },
                },
              },
            },
          ],
        },
      } as any);

    const threads = await adapter.fetchThreads(
      account,
      InboxChannel.COMMENT,
      new Date(Date.now() - 86400000),
    );

    expect(threads).toHaveLength(1);
    expect(threads[0]).toMatchObject({
      externalId: 'thread-1',
      participantName: '@viewer',
      participantAvatarUrl: 'https://yt3.ggpht.com/avatar.jpg',
      subject: "Every wedding videographer's worst nightmare #Shorts",
      permalinkUrl: 'https://www.youtube.com/watch?v=ytVid987&lc=thread-1',
      metadata: {
        videoId: 'ytVid987',
        postTitle: "Every wedding videographer's worst nightmare #Shorts",
        mediaUrl: 'https://i.ytimg.com/vi/ytVid987/mqdefault.jpg',
      },
    });
  });
});
