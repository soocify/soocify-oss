import { categorizeX, normalizeXPath } from './x-api-meter.service';
import { tokenOwners } from './request-context';

describe('X API metering', () => {
  it.each([
    ['POST', 'api.x.com', '/2/tweets', 'post_create'],
    ['DELETE', 'api.x.com', '/2/tweets/1790000000000000000', 'post_delete'],
    ['POST', 'api.x.com', '/2/media/upload/initialize', 'media_upload'],
    ['POST', 'api.x.com', '/2/media/upload/abc/append', 'media_upload'],
    ['GET', 'api.x.com', '/2/users/12345/tweets', 'post_read'],
    ['GET', 'api.x.com', '/2/users/12345/mentions', 'post_read'],
    ['GET', 'api.x.com', '/2/dm_events', 'dm'],
    ['GET', 'api.x.com', '/2/users/me', 'user_read'],
    ['POST', 'api.x.com', '/2/oauth2/token', 'auth'],
  ])('%s %s%s is %s', (method, host, path, category) => {
    expect(categorizeX(method, host, path)).toBe(category);
  });

  it.each([
    ['New post https://soocify.com/x', 'post_create_link'],
    ['Read more at soocify.com', 'post_create_link'],
    ['See www.example.org now', 'post_create_link'],
    ['Plain words. No link here.', 'post_create'],
  ])('post "%s" is %s', (text, category) => {
    expect(categorizeX('POST', 'api.x.com', '/2/tweets', { text })).toBe(category);
    expect(categorizeX('POST', 'api.x.com', '/2/tweets', JSON.stringify({ text }))).toBe(category);
  });

  it('tells DM sends from DM reads', () => {
    expect(categorizeX('POST', 'api.x.com', '/2/dm_conversations/with/12345/messages')).toBe('dm_send');
    expect(categorizeX('GET', 'api.x.com', '/2/dm_events')).toBe('dm');
  });

  it('folds ids out of paths', () => {
    expect(normalizeXPath('/2/users/12345/tweets?max_results=10')).toBe('/2/users/:id/tweets');
  });

  it('traces a token to its organization without storing the token', () => {
    tokenOwners.remember('secret-token-1', 'org-1');
    expect(tokenOwners.find('secret-token-1')).toBe('org-1');
    expect(tokenOwners.find('other')).toBeNull();
  });
});
