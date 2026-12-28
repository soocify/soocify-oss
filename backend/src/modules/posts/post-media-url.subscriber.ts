import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { promises as dns } from 'dns';
import { isIP } from 'net';
import { DataSource, EntitySubscriberInterface, InsertEvent, UpdateEvent } from 'typeorm';
import { Post } from './entities/post.entity';
import { isPrivateAddress } from '../mcp/mcp-media';

/**
 * Media URLs on a post are typed by users (and MCP clients), and publishing
 * downloads them on this server before uploading to Bluesky, X, LinkedIn,
 * Mastodon, Pinterest and Discord. Unchecked, a URL such as
 * http://169.254.169.254/... would have the server fetch an internal address and
 * post what it got back where the author can read it.
 *
 * Posts are written from many services, so the check sits on the entity: our own
 * storage is allowed as is; anything else must be http(s) and resolve only to
 * public addresses.
 */
@Injectable()
export class PostMediaUrlSubscriber implements EntitySubscriberInterface<Post> {
  constructor(
    dataSource: DataSource,
    private readonly config: ConfigService,
  ) {
    dataSource.subscribers.push(this);
  }

  listenTo() {
    return Post;
  }

  async beforeInsert(event: InsertEvent<Post>): Promise<void> {
    await this.check(event.entity?.mediaUrls);
  }

  async beforeUpdate(event: UpdateEvent<Post>): Promise<void> {
    const entity = event.entity as Partial<Post> | undefined;
    if (!entity || entity.mediaUrls === undefined) return;
    // A save() of an unchanged post lists what changed: old rows are not re-judged.
    if (event.updatedColumns?.length && !event.updatedColumns.some((c) => c.propertyName === 'mediaUrls')) return;
    await this.check(entity.mediaUrls);
  }

  async check(urls: string[] | null | undefined): Promise<void> {
    for (const url of urls ?? []) {
      if (!url || this.isOwn(url)) continue;
      await assertPublicMediaUrl(url);
    }
  }

  private isOwn(url: string): boolean {
    // Uploads saved as a bare path; the publisher maps these into the upload folder only.
    if (url.startsWith('/media/files/') || url.startsWith('/api/v1/media/files/')) return true;
    const api = (this.config.get<string>('API_URL') || '').trim().replace(/\/+$/, '');
    const r2 = (this.config.get<string>('R2_PUBLIC_URL') || '').trim().replace(/\/+$/, '');
    const prefixes = [r2 && `${r2}/`, api && `${api}/api/v1/media/files/`].filter(Boolean) as string[];
    return prefixes.some((prefix) => url.startsWith(prefix));
  }
}

export async function assertPublicMediaUrl(url: string): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new BadRequestException(`Media must be an uploaded file or a public web address: ${url.slice(0, 120)}`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new BadRequestException('Media must be an uploaded file or a public http(s) address.');
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host)
    ? [host]
    : (await dns.lookup(host, { all: true }).catch(() => [])).map((entry) => entry.address);
  if (addresses.length === 0) {
    throw new BadRequestException(`Could not find the media host ${host}.`);
  }
  if (addresses.some(isPrivateAddress)) {
    throw new BadRequestException(`Media at ${host} is on a private network. Upload the file instead.`);
  }
}
