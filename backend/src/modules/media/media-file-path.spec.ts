import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BadRequestException } from '@nestjs/common';
import { MediaService } from './media.service';

describe('MediaService.getFilePath', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uploads-'));
  fs.mkdirSync(path.join(root, 'org'));
  fs.writeFileSync(path.join(root, 'org', 'a.txt'), 'hi');
  fs.writeFileSync(path.join(path.dirname(root), 'outside.txt'), 'secret');
  const get = (subdir: string, filename: string) =>
    (MediaService.prototype as any).getFilePath.call({ uploadDir: root }, subdir, filename);

  it('serves a file inside the upload folder', () => {
    expect(get('org', 'a.txt')).toBe(path.join(root, 'org', 'a.txt'));
  });

  it.each([
    ['..', 'outside.txt'],
    ['org', '../../outside.txt'],
    ['../..', 'etc'],
    ['org', '..'],
    ['.', 'a.txt'],
    ['org/..', 'a.txt'],
    ['org', 'a.txt\0'],
  ])('refuses %s / %s', (subdir, filename) => {
    expect(() => get(subdir, filename)).toThrow(BadRequestException);
  });
});
