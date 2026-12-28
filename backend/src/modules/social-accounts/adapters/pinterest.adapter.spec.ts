import axios from 'axios';
import { PinterestAdapter, PINTEREST_API_URL } from './pinterest.adapter';
import { SocialAccount } from '../entities/social-account.entity';
import { PlatformType } from '../../../common/enums';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

describe('PinterestAdapter.post (Video Pins)', () => {
  let adapter: PinterestAdapter;
  const account = {
    id: 'acc-pin-1',
    platform: PlatformType.PINTEREST,
    accountId: 'thenimto0246',
    accountName: 'thenimto0246',
    accessToken: 'pin-token',
    metadata: { defaultBoardId: 'board-123' },
  } as unknown as SocialAccount;

  beforeEach(() => {
    jest.clearAllMocks();
    adapter = new PinterestAdapter();
    adapter.setOAuthTokenService({
      isTokenExpired: jest.fn().mockReturnValue(false),
    } as any);
  });

  it('registers, uploads to S3 without Bearer auth, polls until succeeded, and publishes a video Pin', async () => {
    // 1. POST /v5/media
    mockedAxios.post.mockResolvedValueOnce({
      data: {
        media_id: 'media-999',
        media_type: 'video',
        upload_url: 'https://pinterest-media-upload.s3-accelerate.amazonaws.com/',
        upload_parameters: {
          key: 'uploads/media-999',
          policy: 'encoded-policy',
          'x-amz-signature': 'sig-123',
        },
      },
    } as any);

    // 2. GET source video bytes
    mockedAxios.get.mockResolvedValueOnce({
      data: Buffer.from('fake-mp4-bytes'),
      headers: { 'content-type': 'video/mp4' },
    } as any);

    // 3. POST S3 upload
    mockedAxios.post.mockResolvedValueOnce({ status: 204, data: '' } as any);

    // 4. GET /v5/media/media-999 -> succeeded
    mockedAxios.get.mockResolvedValueOnce({
      data: { media_id: 'media-999', status: 'succeeded' },
    } as any);

    // 5. POST /v5/pins
    mockedAxios.post.mockResolvedValueOnce({
      data: { id: 'pin-555' },
    } as any);

    const result = await adapter.post(account, {
      title: 'Moodboard to Reality',
      content: 'From mood boards to magical moments.',
      mediaUrls: ['https://cdn.example.com/reel.mp4'],
      coverAtSec: 2,
    });

    expect(result.success).toBe(true);
    expect(result.platformPostId).toBe('pin-555');
    expect(result.url).toBe('https://www.pinterest.com/pin/pin-555/');

    // Register call
    expect(mockedAxios.post.mock.calls[0][0]).toBe(`${PINTEREST_API_URL}/media`);
    expect(mockedAxios.post.mock.calls[0][1]).toEqual({ media_type: 'video' });

    // S3 upload call has no Authorization header and unlimited body size
    const [s3Url, , s3Config] = mockedAxios.post.mock.calls[1];
    expect(s3Url).toBe('https://pinterest-media-upload.s3-accelerate.amazonaws.com/');
    expect((s3Config?.headers as any)?.Authorization).toBeUndefined();
    expect(s3Config).toMatchObject({
      maxContentLength: Infinity,
      maxBodyLength: Infinity,
    });

    // Pin create call uses source_type: 'video_id' with cover_image_key_frame_time
    expect(mockedAxios.post.mock.calls[2][0]).toBe(`${PINTEREST_API_URL}/pins`);
    expect(mockedAxios.post.mock.calls[2][1]).toEqual({
      board_id: 'board-123',
      title: 'Moodboard to Reality',
      description: 'From mood boards to magical moments.',
      media_source: {
        source_type: 'video_id',
        media_id: 'media-999',
        cover_image_key_frame_time: 2,
      },
    });
  });

  it('uses cover_image_url when a custom cover image is provided', async () => {
    mockedAxios.post
      .mockResolvedValueOnce({
        data: {
          media_id: 'media-888',
          upload_url: 'https://s3.example.com/upload',
          upload_parameters: { key: 'k' },
        },
      } as any)
      .mockResolvedValueOnce({ status: 204, data: '' } as any)
      .mockResolvedValueOnce({ data: { id: 'pin-888' } } as any);

    mockedAxios.get
      .mockResolvedValueOnce({ data: Buffer.from('mp4'), headers: { 'content-type': 'video/mp4' } } as any)
      .mockResolvedValueOnce({ data: { status: 'succeeded' } } as any);

    const result = await adapter.post(account, {
      content: 'First line title\nMore details',
      mediaUrls: ['https://cdn.example.com/video.mov'],
      coverUrl: 'https://cdn.example.com/cover.jpg',
    });

    expect(result.success).toBe(true);
    expect(mockedAxios.post.mock.calls[2][1]).toMatchObject({
      title: 'First line title',
      media_source: {
        source_type: 'video_id',
        media_id: 'media-888',
        cover_image_url: 'https://cdn.example.com/cover.jpg',
      },
    });
  });

  it('publishes to the explicitly chosen boardId instead of defaultBoardId', async () => {
    mockedAxios.post.mockResolvedValueOnce({ data: { id: 'pin-board-override' } } as any);

    const result = await adapter.post(account, {
      title: 'Custom Board Pin',
      content: 'Going to a chosen board',
      mediaUrls: ['https://cdn.example.com/photo.jpg'],
      boardId: 'board-custom-42',
    });

    expect(result.success).toBe(true);
    expect(mockedAxios.post.mock.calls[0][1]).toMatchObject({
      board_id: 'board-custom-42',
    });
  });

  it('auto-creates a default board in Sandbox mode when no boards exist yet', async () => {
    const prevUrl = process.env.PINTEREST_API_URL;
    process.env.PINTEREST_API_URL = 'https://api-sandbox.pinterest.com/v5';

    try {
      mockedAxios.get.mockResolvedValueOnce({ data: { items: [] } } as any);
      mockedAxios.post.mockResolvedValueOnce({
        data: { id: 'sandbox-board-1', name: 'Soocify Pins', privacy: 'PUBLIC' },
      } as any);

      const boards = await adapter.listBoards(account);

      expect(boards).toEqual([
        { id: 'sandbox-board-1', name: 'Soocify Pins', description: undefined, privacy: 'PUBLIC' },
      ]);
      expect(mockedAxios.post).toHaveBeenCalledWith(
        'https://api-sandbox.pinterest.com/v5/boards',
        expect.objectContaining({ name: 'Soocify Pins', privacy: 'PUBLIC' }),
        expect.anything(),
      );
    } finally {
      if (prevUrl === undefined) delete process.env.PINTEREST_API_URL;
      else process.env.PINTEREST_API_URL = prevUrl;
    }
  });
});
