import { BadRequestException } from '@nestjs/common';
import { PostMediaUrlSubscriber } from './post-media-url.subscriber';

describe('PostMediaUrlSubscriber', () => {
  const config = { get: (k: string) => ({ API_URL: 'https://api.example.com', R2_PUBLIC_URL: 'https://cdn.example.com' } as any)[k] };
  const sub = new PostMediaUrlSubscriber({ subscribers: [] } as any, config as any);

  it('allows our own storage without a lookup', async () => {
    await expect(
      sub.check([
        'https://cdn.example.com/org/a.jpg',
        'https://api.example.com/api/v1/media/files/org/a.jpg',
        '/media/files/org/a.jpg',
      ]),
    ).resolves.toBeUndefined();
  });

  it('allows a public address', async () => {
    await expect(sub.check(['https://1.1.1.1/a.jpg'])).resolves.toBeUndefined();
  });

  it.each([
    'http://169.254.169.254/latest/meta-data/',
    'http://127.0.0.1:3001/api/v1/admin',
    'http://10.0.0.5/a.jpg',
    'http://[::1]/a.jpg',
    'http://[::ffff:127.0.0.1]/a.jpg',
    'http://localhost/a.jpg',
    'file:///etc/passwd',
    'gopher://1.1.1.1/x',
    'not a url',
    'https://api.example.com.evil.test/api/v1/media/files/x',
  ])('refuses %s', async (url) => {
    await expect(sub.check([url])).rejects.toBeInstanceOf(BadRequestException);
  });

  it('does not re-judge old media when other columns change', async () => {
    const event: any = { entity: { mediaUrls: ['http://10.0.0.5/a.jpg'] }, updatedColumns: [{ propertyName: 'content' }] };
    await expect(sub.beforeUpdate(event)).resolves.toBeUndefined();
  });
});
