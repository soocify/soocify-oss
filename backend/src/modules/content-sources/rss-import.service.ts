import { publicFetchOptions } from '../../common/utils/public-fetch';
import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import axios from 'axios';
import { XMLParser } from 'fast-xml-parser';
import { RssFeed } from './entities/rss-feed.entity';
import { RssFeedItem } from './entities/rss-feed-item.entity';
import { ContentCategory } from '../content-categories/entities/content-category.entity';
import { Post } from '../posts/entities/post.entity';
import { PostPlatform } from '../posts/entities/post-platform.entity';
import { ContentType, PostStatus, PublishStatus } from '../../common/enums';

/** One entry from a feed, in the shape the importer works with. */
interface FeedItem {
  guid: string;
  title: string;
  link: string;
  description: string;
  author: string;
  publishedAt: Date | null;
  /** Every image the feed carries for this item, in order. */
  imageUrls: string[];
}

/**
 * Turns feeds into posts.
 *
 * RSS and Atom disagree about almost every field name, so parsing is deliberately
 * forgiving: whatever is recognisable becomes an item, and anything missing is
 * simply empty rather than a reason to fail the whole feed.
 */
@Injectable()
export class RssImportService {
  private readonly logger = new Logger(RssImportService.name);

  private readonly parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@',
    trimValues: true,
  });

  constructor(
    @InjectRepository(RssFeed)
    private readonly feedRepository: Repository<RssFeed>,
    @InjectRepository(RssFeedItem)
    private readonly itemRepository: Repository<RssFeedItem>,
    @InjectRepository(Post)
    private readonly postRepository: Repository<Post>,
    @InjectRepository(PostPlatform)
    private readonly postPlatformRepository: Repository<PostPlatform>,
    @InjectRepository(ContentCategory)
    private readonly categoryRepository: Repository<ContentCategory>,
  ) {}

  /** Every active feed, on the half hour. */
  @Cron(CronExpression.EVERY_30_MINUTES)
  async importAll(): Promise<void> {
    const feeds = await this.feedRepository.find({ where: { isActive: true } });
    if (!feeds.length) return;

    let imported = 0;
    for (const feed of feeds) {
      imported += await this.importFeed(feed);
    }

    if (imported) {
      this.logger.log(`Imported ${imported} item(s) from ${feeds.length} feed(s)`);
    }
  }

  /**
   * One feed. Errors are recorded on the feed rather than thrown: a blog that is
   * down for an afternoon should show as "last error" in the UI, not stop every
   * other feed in the sweep.
   */
  async importFeed(feed: RssFeed): Promise<number> {
    try {
      const items = await this.fetchItems(feed.url);
      const cutoff = new Date(Date.now() - feed.maxAgeDays * 24 * 3600 * 1000);

      let imported = 0;

      for (const item of items) {
        // Old enough to predate the connection: skip, or a new feed would import
        // its whole archive at once.
        if (item.publishedAt && item.publishedAt < cutoff) continue;

        const seen = await this.itemRepository.findOne({
          where: { feedId: feed.id, guid: item.guid },
        });
        if (seen) continue;

        const post = await this.createPost(feed, item);

        await this.itemRepository.save(
          this.itemRepository.create({
            feedId: feed.id,
            guid: item.guid,
            title: item.title?.slice(0, 500) || null,
            link: item.link || null,
            publishedAt: item.publishedAt,
            postId: post.id,
          }),
        );

        imported++;
      }

      feed.lastFetchedAt = new Date();
      feed.lastError = null;
      feed.importedCount += imported;
      await this.feedRepository.save(feed);

      return imported;
    } catch (error: any) {
      this.logger.warn(`Feed "${feed.name}" failed: ${error.message}`);
      feed.lastFetchedAt = new Date();
      feed.lastError = error.message?.slice(0, 500) || 'Could not read the feed';
      await this.feedRepository.save(feed);
      return 0;
    }
  }

  /** Read a feed and normalise it, whichever dialect it speaks. */
  async fetchItems(url: string): Promise<FeedItem[]> {
    const response = await axios.get(url, { ...publicFetchOptions(url), 
      timeout: 15000,
      responseType: 'text',
      headers: { 'User-Agent': 'Soocify/1.0 (+https://soocify.com)' },
      maxContentLength: 5 * 1024 * 1024,
    });

    const parsed = this.parser.parse(response.data);

    // RSS puts entries under rss.channel.item; Atom under feed.entry.
    const rssItems = parsed?.rss?.channel?.item;
    const atomItems = parsed?.feed?.entry;
    const raw = rssItems || atomItems;

    if (!raw) return [];

    const entries = Array.isArray(raw) ? raw : [raw];

    return entries.map((entry: any) => {
      const link = this.readLink(entry);
      const published = entry.pubDate || entry.published || entry.updated || entry['dc:date'];
      const date = published ? new Date(published) : null;

      return {
        // A feed without a guid is identified by its link, which is stable enough.
        guid: String(entry.guid?.['#text'] || entry.guid || entry.id || link || entry.title || '')
          .slice(0, 500),
        title: this.readText(entry.title),
        link,
        description: this.stripHtml(
          this.readText(entry.description || entry.summary || entry['content:encoded'] || entry.content),
        ),
        author: this.readText(entry.author?.name || entry.author || entry['dc:creator']),
        publishedAt: date && !Number.isNaN(date.getTime()) ? date : null,
        imageUrls: this.readImages(entry),
      };
    });
  }

  /**
   * Every image on an item, however this feed spells them.
   *
   * There is no single way: RSS allows one <enclosure>, Media RSS adds <media:content>
   * and <media:thumbnail>, and Atom uses <link rel="enclosure">. All are read, and all
   * are kept rather than just the first — a post with one photograph can be published as
   * an image, but a video needs several to pan across, and the feed is the only place
   * they are available.
   */
  private readImages(entry: any): string[] {
    const candidates: unknown[] = [];

    const push = (value: any) => {
      if (!value) return;
      for (const one of Array.isArray(value) ? value : [value]) {
        candidates.push(one?.['@url'] || one?.['@href'] || one?.url || one);
      }
    };

    push(entry.enclosure);
    push(entry['media:content']);
    push(entry['media:thumbnail']);
    push(entry['itunes:image']);

    const seen = new Set<string>();
    const urls: string[] = [];

    for (const candidate of candidates) {
      if (typeof candidate !== 'string' || !candidate) continue;

      try {
        const url = new URL(candidate);

        // http(s) only: a post's media is fetched and re-published, so anything else is
        // either useless or something we should not be following.
        if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;

        // The cover is usually repeated as both enclosure and media:content.
        const normalized = url.toString();
        if (seen.has(normalized)) continue;

        seen.add(normalized);
        urls.push(normalized);
      } catch {
        // Not a URL. Try the next.
      }
    }

    return urls;
  }

  /** Create the post an item becomes: queued in a category, or a plain draft. */
  private async createPost(feed: RssFeed, item: FeedItem): Promise<Post> {
    const content = this.render(feed.template, item);

    // The tags the category says posts of this kind carry. Without this an imported
    // item published with none at all, which on Instagram and TikTok gives away most
    // of its reach — the feed, the category and the hashtag set were three features
    // that never met.
    const hashtags = await this.hashtagsForCategory(feed.organizationId, feed.categoryId);

    const post = await this.postRepository.save(
      this.postRepository.create({
        organizationId: feed.organizationId,
        clientId: feed.clientId || undefined,
        title: item.title?.slice(0, 500) || null,
        content,
        // A post with a picture is a different kind of post, and the platforms treat it
        // as one — an Instagram post cannot be text at all.
        contentType: item.imageUrls.length ? ContentType.IMAGE : ContentType.TEXT,
        mediaUrls: item.imageUrls,
        linkUrl: item.link || null,
        hashtags,
        // Queued posts wait their turn in the category; the rest are drafts for
        // someone to look at. Neither publishes without a human or a slot.
        categoryId: feed.categoryId,
        queuedAt: feed.categoryId ? new Date() : null,
        status: PostStatus.DRAFT,
        metadata: { source: 'rss', feedId: feed.id, feedName: feed.name },
      } as Partial<Post>),
    );

    for (const socialAccountId of feed.socialAccountIds || []) {
      await this.postPlatformRepository.save(
        this.postPlatformRepository.create({
          postId: post.id,
          socialAccountId,
          isEnabled: true,
          publishStatus: PublishStatus.PENDING,
        }),
      );
    }

    return post;
  }

  /**
   * The hashtags a category applies by default.
   *
   * Read at import time rather than copied when the feed was connected, so editing the
   * set updates what future posts carry. Posts already made keep the tags they were
   * given — they may have been edited since, and rewriting them would discard that.
   */
  private async hashtagsForCategory(
    organizationId: string,
    categoryId: string | null,
  ): Promise<string[]> {
    if (!categoryId) return [];

    const category = await this.categoryRepository.findOne({
      where: { id: categoryId, organizationId },
      relations: ['hashtagCollection'],
    });

    // A set from another organization is never applied, even if one was attached.
    if (category?.hashtagCollection && category.hashtagCollection.organizationId !== organizationId) {
      return [];
    }
    return category?.hashtagCollection?.hashtags ?? [];
  }

  /** Fill the template. Unknown placeholders are left visible rather than blanked. */
  private render(template: string, item: FeedItem): string {
    return (template || '{title} {link}')
      .replace(/\{title\}/g, item.title || '')
      .replace(/\{link\}/g, item.link || '')
      .replace(/\{description\}/g, item.description || '')
      .replace(/\{author\}/g, item.author || '')
      .replace(/[ \t]+/g, ' ')
      .trim();
  }

  /** Atom links are attributes on possibly several <link> elements. */
  private readLink(entry: any): string {
    if (typeof entry.link === 'string') return entry.link;

    if (Array.isArray(entry.link)) {
      const alternate = entry.link.find((l: any) => !l['@rel'] || l['@rel'] === 'alternate');
      return alternate?.['@href'] || entry.link[0]?.['@href'] || '';
    }

    return entry.link?.['@href'] || entry.link?.['#text'] || entry.url || '';
  }

  private readText(value: any): string {
    if (value == null) return '';
    if (typeof value === 'string') return value.trim();
    return String(value['#text'] ?? '').trim();
  }

  /** Feed descriptions are HTML; posts are not. */
  private stripHtml(value: string): string {
    return value
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/\s+/g, ' ')
      .trim();
  }
}
