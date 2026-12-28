import { BadRequestException } from '@nestjs/common';
import { SocialAccountsService } from './social-accounts.service';

const resolve = (url: string) =>
  (SocialAccountsService.prototype as any).resolveLocalMediaPath.call(
    { configService: { get: () => '/srv/uploads' } },
    url,
  );

describe('resolveLocalMediaPath', () => {
  it('maps uploaded files into the upload folder', () => {
    expect(resolve('/media/files/org/a.jpg')).toBe('/srv/uploads/org/a.jpg');
    expect(resolve('http://localhost:3001/api/v1/media/files/org/a.jpg?x=1')).toBe('/srv/uploads/org/a.jpg');
  });

  it('leaves public URLs for the platform to fetch', () => {
    expect(resolve('https://cdn.example.com/a.jpg')).toBeNull();
  });

  it.each([
    'file:///etc/passwd',
    '/etc/passwd',
    '/media/files/../../.env',
    '/media/files/..%2F..%2F.env',
    'http://localhost/media/files/../../../etc/passwd',
    'http://127.0.0.1/secret.txt',
  ])('refuses %s', (url) => {
    expect(() => resolve(url)).toThrow(BadRequestException);
  });
});
