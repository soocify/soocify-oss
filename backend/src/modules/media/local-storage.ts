import { Logger } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { MediaObject, MediaStorage } from './media-storage';

/**
 * The development fallback: files on disk, served back through the media controller.
 *
 * Publishing to most platforms will fail against this in local development, because
 * they fetch the URL from their own servers and cannot reach localhost. That is a
 * property of the platforms, not a bug here, so it is reported rather than hidden.
 */
export class LocalStorage implements MediaStorage {
  readonly name = 'local' as const;
  readonly isPubliclyReachable = false;

  private readonly logger = new Logger(LocalStorage.name);

  constructor(
    private readonly uploadDir: string,
    private readonly baseUrl: string,
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  private resolveSafePath(key: string): string {
    const root = path.resolve(this.uploadDir);
    const normalized = key.replace(/^\/+/, '');
    const resolved = path.resolve(root, normalized);
    if (resolved !== root && !resolved.startsWith(root + path.sep)) {
      throw new Error('Invalid storage key path');
    }
    return resolved;
  }

  async save(key: string, body: Buffer, _mimeType: string): Promise<string> {
    const absolutePath = this.resolveSafePath(key);
    fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
    fs.writeFileSync(absolutePath, body);

    return `${this.baseUrl}/api/v1/media/files/${key}`;
  }

  async delete(key: string): Promise<void> {
    const absolutePath = this.resolveSafePath(key);
    if (fs.existsSync(absolutePath)) {
      fs.unlinkSync(absolutePath);
      this.logger.log(`Deleted ${key}`);
    }
  }

  async list(): Promise<MediaObject[]> {
    const objects: MediaObject[] = [];

    const walk = (dir: string, prefix: string) => {
      if (!fs.existsSync(dir)) return;

      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const key = prefix ? `${prefix}/${entry.name}` : entry.name;
        const absolutePath = path.join(dir, entry.name);

        if (entry.isDirectory()) {
          walk(absolutePath, key);
        } else {
          const stat = fs.statSync(absolutePath);
          objects.push({ key, size: stat.size, lastModified: stat.mtime });
        }
      }
    };

    walk(this.uploadDir, '');
    return objects;
  }

  keyFromUrl(url: string): string | null {
    const marker = '/api/v1/media/files/';
    try {
      const parsed = new URL(url);
      const expected = new URL(this.baseUrl);
      if (parsed.origin !== expected.origin) {
        return null;
      }
      if (!parsed.pathname.startsWith(marker)) {
        return null;
      }
      const key = decodeURIComponent(parsed.pathname.slice(marker.length));
      if (!key || key.includes('..') || key.includes('\\') || key.includes('\0')) {
        return null;
      }
      return key;
    } catch {
      return null;
    }
  }
}
