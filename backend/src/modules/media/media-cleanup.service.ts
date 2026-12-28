import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Post } from '@/modules/posts/entities/post.entity';
import { getErrorMessage } from '@/common/utils';
import { MediaService } from './media.service';

/**
 * Deletes uploaded media that no post refers to.
 *
 * Uploads have to happen before the post is saved — the composer needs a URL to preview
 * and the platforms need one to fetch — so abandoning the composer, or removing a file
 * and never saving, leaves the object behind. Rather than making the client responsible
 * for cleaning up after a closed tab, anything unreferenced and older than the grace
 * period is swept here.
 */
@Injectable()
export class MediaCleanupService {
  private readonly logger = new Logger(MediaCleanupService.name);

  /**
   * How long an unreferenced object is kept. It must comfortably exceed the time between
   * uploading a file and saving the post it belongs to, or a slow draft loses its media.
   */
  private readonly GRACE_PERIOD_HOURS = 24;

  constructor(
    private readonly mediaService: MediaService,
    @InjectRepository(Post)
    private readonly postRepository: Repository<Post>,
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  async handleCron() {
    try {
      await this.deleteOrphanedMedia();
    } catch (error) {
      this.logger.error(`Orphan sweep failed: ${getErrorMessage(error)}`);
    }
  }

  async deleteOrphanedMedia(): Promise<{ scanned: number; deleted: number; kept: number }> {
    const [objects, referencedKeys, trackedKeys] = await Promise.all([
      this.mediaService.listStoredMedia(),
      this.collectReferencedKeys(),
      // Files on an organization's books are kept for it whether or not a post
      // uses them: they count against its storage, and it deletes them itself.
      this.mediaService.trackedKeys(),
    ]);

    const cutoff = new Date(Date.now() - this.GRACE_PERIOD_HOURS * 60 * 60 * 1000);
    let deleted = 0;

    for (const object of objects) {
      if (referencedKeys.has(object.key) || trackedKeys.has(object.key)) {
        continue;
      }

      // Without a timestamp there is no way to tell a stale orphan from a file uploaded
      // a second ago, so it is kept.
      if (!object.lastModified || object.lastModified > cutoff) {
        continue;
      }

      try {
        await this.mediaService.deleteByKey(object.key);
        deleted++;
      } catch (error) {
        this.logger.warn(`Could not delete ${object.key}: ${getErrorMessage(error)}`);
      }
    }

    this.logger.log(
      `Media sweep: ${objects.length} stored, ${referencedKeys.size} referenced, ${deleted} deleted`,
    );

    return { scanned: objects.length, deleted, kept: objects.length - deleted };
  }

  /**
   * Every storage key any post points at, in any status.
   *
   * Drafts count: a draft is exactly the case the user expects to keep its media.
   */
  private async collectReferencedKeys(): Promise<Set<string>> {
    const posts = await this.postRepository.find({ select: ['id', 'mediaUrls'] });
    const keys = new Set<string>();

    for (const post of posts) {
      for (const url of post.mediaUrls || []) {
        const key = this.keyFromUrl(url);
        if (key) {
          keys.add(key);
        }
      }
    }

    return keys;
  }

  /**
   * Both URL shapes end in "<subdir>/<filename>", which is also the storage key, so the
   * last two segments identify the object whichever storage produced the URL. This also
   * means media uploaded before a switch from local disk to R2 is not mistaken for an
   * orphan.
   */
  private keyFromUrl(url: string): string | null {
    const segments = url.split('?')[0].split('/').filter(Boolean);
    if (segments.length < 2) {
      return null;
    }
    return decodeURIComponent(segments.slice(-2).join('/'));
  }
}
