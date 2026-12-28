import axios from 'axios';
import { PublishedPostEditorService, escapeLinkedIn } from './published-post-editor.service';
import { PlatformType, PublishStatus } from '../../../common/enums';

jest.mock('axios');
const mocked = axios as jest.Mocked<typeof axios>;

function setup(platform: PlatformType, overrides: Record<string, any> = {}) {
  const row: any = {
    id: 'pp-1',
    postId: 'post-1',
    isEnabled: true,
    publishStatus: PublishStatus.PUBLISHED,
    platformPostId: '111',
    publishedAt: new Date(),
    publishedUrl: 'https://x.com/me/status/111',
    platformSpecificContent: 'old text',
    analytics: {},
    socialAccount: { platform, isActive: true, accountName: 'acct', metadata: { instanceUrl: 'https://mastodon.social' } },
    ...overrides,
  };
  const postRepo: any = { findOne: jest.fn(async () => ({ id: 'post-1', content: 'old text', title: 'Old title' })) };
  const ppRepo: any = { find: jest.fn(async () => [row]), save: jest.fn(async (v: any) => v) };
  const adapters: any = { getAdapter: () => ({ ensureValidToken: async () => 'tok' }) };
  return { service: new PublishedPostEditorService(postRepo, ppRepo, adapters), row, ppRepo };
}

describe('PublishedPostEditorService', () => {
  beforeEach(() => jest.resetAllMocks());

  it('edits a Facebook post and updates Soocify only after the platform accepts', async () => {
    const { service, row, ppRepo } = setup(PlatformType.FACEBOOK);
    mocked.post.mockResolvedValueOnce({ data: { success: true } });
    await service.edit('post-1', 'pp-1', 'org', { text: 'new text #wedding' });
    expect(mocked.post).toHaveBeenCalledWith('https://graph.facebook.com/v18.0/111', { message: 'new text #wedding' }, expect.anything());
    expect(row.platformSpecificContent).toBe('new text #wedding');
    expect(ppRepo.save).toHaveBeenCalled();
  });

  it('keeps the old text when the platform refuses', async () => {
    const { service, row, ppRepo } = setup(PlatformType.FACEBOOK);
    mocked.post.mockRejectedValueOnce({ response: { data: { error: { message: 'Permissions error' } } } });
    await expect(service.edit('post-1', 'pp-1', 'org', { text: 'new' })).rejects.toThrow('Facebook: Permissions error');
    expect(row.platformSpecificContent).toBe('old text');
    expect(ppRepo.save).not.toHaveBeenCalled();
  });

  it('refuses Instagram with the reason', async () => {
    const { service } = setup(PlatformType.INSTAGRAM);
    await expect(service.edit('post-1', 'pp-1', 'org', { text: 'new' })).rejects.toThrow(/Instagram app/);
    expect(mocked.post).not.toHaveBeenCalled();
  });

  it('allows X edits only within 30 minutes, and follows the new id', async () => {
    const late = setup(PlatformType.TWITTER, { publishedAt: new Date(Date.now() - 31 * 60000) });
    await expect(late.service.edit('post-1', 'pp-1', 'org', { text: 'x' })).rejects.toThrow(/30 minutes/);

    const { service, row } = setup(PlatformType.TWITTER);
    mocked.post.mockResolvedValueOnce({ data: { data: { id: '222' } } });
    await service.edit('post-1', 'pp-1', 'org', { text: 'fixed' });
    expect(mocked.post.mock.calls[0][1]).toEqual({ text: 'fixed', edit_options: { previous_post_id: '111' } });
    expect(row.platformPostId).toBe('222');
    expect(row.publishedUrl).toBe('https://x.com/me/status/222');
  });

  it('sends YouTube the rest of the snippet unchanged', async () => {
    const { service } = setup(PlatformType.YOUTUBE);
    mocked.get.mockResolvedValueOnce({ data: { items: [{ snippet: { title: 'T', description: 'D', categoryId: '22', tags: ['a'] } }] } });
    mocked.put.mockResolvedValueOnce({ data: {} });
    await service.edit('post-1', 'pp-1', 'org', { title: 'New title' });
    expect(mocked.put.mock.calls[0][1]).toEqual({ id: '111', snippet: { title: 'New title', description: 'D', categoryId: '22', tags: ['a'] } });
  });

  it('refuses fields the platform cannot change', async () => {
    const { service } = setup(PlatformType.FACEBOOK);
    await expect(service.edit('post-1', 'pp-1', 'org', { title: 'x' })).rejects.toThrow(/can't change the title/);
  });

  it('lists options with reasons', async () => {
    const { service } = setup(PlatformType.TIKTOK);
    const [row] = await service.options('post-1', 'org');
    expect(row.editable).toBe(false);
    expect(row.reason).toMatch(/TikTok app/);
    expect(row.text).toBe('old text');
  });
});

describe('escapeLinkedIn', () => {
  it('escapes markup and keeps hashtags', () => {
    expect(escapeLinkedIn('Book (now) #Wedding @ 50%')).toBe('Book \\(now\\) {hashtag|\\#|Wedding} \\@ 50%');
  });
});
