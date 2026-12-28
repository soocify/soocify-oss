import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { HashtagCollection } from './entities/hashtag-collection.entity';
import { RssFeed } from './entities/rss-feed.entity';
import { RssFeedItem } from './entities/rss-feed-item.entity';
import { PostPlatform } from '../posts/entities/post-platform.entity';
import { SubscriptionLimitsService } from '../subscriptions/subscription-limits.service';
import { RssImportService } from './rss-import.service';

const PLATFORM_SUGGESTIONS: Record<string, string[]> = {
  tiktok: ['fyp', 'foryou', 'tiktok', 'viral', 'trending', 'tiktoktips', 'tiktokmarketing', 'ugc'],
  instagram: ['reels', 'instagood', 'explorepage', 'igdaily', 'instagramtips', 'carousel', 'reelsinstagram'],
  linkedin: ['linkedin', 'b2b', 'leadership', 'networking', 'career', 'thoughtleadership', 'futureofwork'],
  youtube: ['shorts', 'youtube', 'youtubeshorts', 'youtuber', 'subscribe', 'videomarketing', 'howto'],
  twitter: ['x', 'tech', 'news', 'thread', 'buildinpublic', 'trendingnow', 'opinions'],
  facebook: ['facebook', 'community', 'smallbusiness', 'localbusiness', 'facebooklive', 'deals'],
  threads: ['threads', 'threadsapp', 'conversation', 'dailythoughts', 'community'],
  pinterest: ['pinterest', 'pinterestinspired', 'diy', 'inspiration', 'moodboard', 'aesthetic'],
  bluesky: ['bluesky', 'bsky', 'indie', 'opensource', 'community'],
};

const MIN_SET_HASHTAGS = 3;

@Injectable()
export class ContentSourcesService {
  constructor(
    @InjectRepository(HashtagCollection)
    private readonly hashtagRepository: Repository<HashtagCollection>,
    @InjectRepository(RssFeed)
    private readonly feedRepository: Repository<RssFeed>,
    @InjectRepository(RssFeedItem)
    private readonly itemRepository: Repository<RssFeedItem>,
    @InjectRepository(PostPlatform)
    private readonly postPlatformRepository: Repository<PostPlatform>,
    private readonly importService: RssImportService,
    private readonly limits: SubscriptionLimitsService,
  ) {}

  // ---------------------------------------------------------------------------
  // Hashtag collections
  // ---------------------------------------------------------------------------

  async listHashtags(organizationId: string, clientId?: string) {
    const where: any = { organizationId };
    if (clientId) {
      where.clientId = clientId;
    }

    const sets = await this.hashtagRepository.find({
      where,
      relations: ['client'],
      order: { useCount: 'DESC', name: 'ASC' },
    });

    const overLimit = await this.overLimitHashtagIds(organizationId);

    return sets.map((set) => ({
      ...set,
      client: set.client
        ? { id: set.client.id, name: set.client.name, logoUrl: set.client.logoUrl }
        : null,
      // Sets kept from a higher plan stay listed but are not usable, so a
      // downgrade does not silently delete somebody's saved work.
      isOverPlanLimit: overLimit.has(set.id),
    }));
  }

  async searchHashtags(organizationId: string, rawQuery: string, rawPlatform?: string) {
    const query = rawQuery.trim().replace(/^#/, '').toLowerCase();
    const platformFilter = rawPlatform?.trim().toLowerCase();
    const activePlatform =
      platformFilter && platformFilter !== 'all' ? platformFilter : undefined;

    const [sets, postRows] = await Promise.all([
      this.hashtagRepository.find({
        where: { organizationId },
        select: ['id', 'name', 'hashtags', 'useCount'],
      }),
      this.postPlatformRepository
        .createQueryBuilder('pp')
        .innerJoin('pp.post', 'post')
        .leftJoin('pp.socialAccount', 'account')
        .select(['pp.id', 'post.content', 'post.hashtags', 'account.platform'])
        .where('post.organizationId = :organizationId', { organizationId })
        .orderBy('pp.createdAt', 'DESC')
        .take(500)
        .getRawMany(),
    ]);

    const savedCounts = new Map<string, number>();
    const coOccurring = new Map<string, number>();

    for (const set of sets) {
      const tags = (set.hashtags || []).map((t) => t.toLowerCase());
      const hasMatch = query ? tags.some((t) => t.includes(query)) : true;
      for (const tag of tags) {
        if (!query || tag.includes(query)) {
          savedCounts.set(tag, (savedCounts.get(tag) || 0) + Math.max(1, set.useCount || 1));
        } else if (hasMatch) {
          coOccurring.set(tag, (coOccurring.get(tag) || 0) + 1);
        }
      }
    }

    // Extract real hashtags used in synced/published posts per platform.
    const postTagCounts = new Map<string, { count: number; platform?: string }>();
    const byPlatformCounts = new Map<string, Map<string, number>>();
    for (const row of postRows) {
      const plat = (row.account_platform || '').toLowerCase();
      if (!plat) continue;
      if (activePlatform && plat !== activePlatform) continue;

      const tags = new Set<string>();
      const rawHashtags = row.post_hashtags;
      if (Array.isArray(rawHashtags)) {
        for (const t of rawHashtags) {
          const clean = String(t).replace(/^#/, '').toLowerCase();
          if (clean) tags.add(clean);
        }
      }
      const content = String(row.post_content || '');
      for (const match of content.matchAll(/#([\p{L}\p{N}_]+)/gu)) {
        const clean = match[1].toLowerCase();
        if (clean) tags.add(clean);
      }

      for (const tag of tags) {
        if (query && !tag.includes(query)) continue;
        const key = `${plat}:${tag}`;
        const prev = postTagCounts.get(key);
        postTagCounts.set(key, { count: (prev?.count || 0) + 1, platform: plat });

        if (!byPlatformCounts.has(plat)) byPlatformCounts.set(plat, new Map());
        const platMap = byPlatformCounts.get(plat)!;
        platMap.set(tag, (platMap.get(tag) || 0) + 1);
      }
    }

    const topicSuggestions: Record<string, string[]> = {
      marketing: ['digitalmarketing', 'contentmarketing', 'socialmediamarketing', 'marketingtips', 'growthhacking', 'branding', 'marketingstrategy', 'b2bmarketing'],
      social: ['socialmedia', 'socialmediatips', 'socialmediamanager', 'contentcreator', 'communitybuilding', 'engagement', 'reels', 'ugc'],
      saas: ['saas', 'b2bsaas', 'startuplife', 'productled', 'buildinpublic', 'techstartup', 'software', 'productivity'],
      fitness: ['fitnessmotivation', 'workout', 'healthylifestyle', 'fitfam', 'training', 'wellness', 'gymlife', 'strength'],
      food: ['foodie', 'foodporn', 'instafood', 'homemade', 'recipes', 'cheflife', 'delicious', 'foodstagram'],
      fashion: ['fashionstyle', 'ootd', 'streetwear', 'styleinspo', 'fashionblogger', 'lookbook', 'trendy', 'outfit'],
      travel: ['travelgram', 'wanderlust', 'explore', 'travelphotography', 'adventure', 'vacation', 'instatravel', 'bucketlist'],
      business: ['entrepreneur', 'smallbusiness', 'businessowner', 'leadership', 'startup', 'hustle', 'success', 'businessgrowth'],
      design: ['graphicdesign', 'uidesign', 'uxdesign', 'webdesign', 'branding', 'creative', 'designinspiration', 'typography'],
      ai: ['artificialintelligence', 'aitools', 'machinelearning', 'automation', 'futureofwork', 'generativeai', 'techtrends', 'innovation'],
      agency: ['digitalagency', 'creativeagency', 'marketingagency', 'clientwork', 'agencylife', 'brandstrategy', 'campaign'],
      realestate: ['realestate', 'realtor', 'dreamhome', 'property', 'househunting', 'luxuryhomes', 'investment', 'architecture'],
      ecommerce: ['ecommerce', 'onlineshopping', 'shopify', 'shopsmall', 'retail', 'dtc', 'productlaunch', 'deals'],
    };

    const suggested = new Set<string>();
    const cleanWord = query.replace(/[^a-z0-9]/g, '');
    if (query) {
      suggested.add(query);
      if (cleanWord) {
        for (const suffix of ['tips', 'strategy', 'marketing', 'community', 'daily', 'trends', 'life', 'tools']) {
          if (!cleanWord.endsWith(suffix)) {
            suggested.add(`${cleanWord}${suffix}`);
          }
        }
      }
      for (const [topic, tags] of Object.entries(topicSuggestions)) {
        if (topic.includes(query) || query.includes(topic) || tags.some((t) => t.includes(query))) {
          for (const t of tags) suggested.add(t);
        }
      }
      if (activePlatform && PLATFORM_SUGGESTIONS[activePlatform]) {
        for (const t of PLATFORM_SUGGESTIONS[activePlatform]) suggested.add(t);
      }
    } else if (activePlatform && PLATFORM_SUGGESTIONS[activePlatform]) {
      for (const t of PLATFORM_SUGGESTIONS[activePlatform]) suggested.add(t);
    } else {
      for (const t of [...topicSuggestions.marketing.slice(0, 4), ...topicSuggestions.social.slice(0, 4)]) {
        suggested.add(t);
      }
    }

    const results: Array<{
      tag: string;
      source: 'saved' | 'post' | 'related' | 'suggested';
      count?: number;
      platform?: string;
    }> = [];
    const seen = new Set<string>();

    for (const [tag, count] of [...savedCounts.entries()].sort((a, b) => b[1] - a[1])) {
      if (!seen.has(tag)) {
        seen.add(tag);
        results.push({ tag, source: 'saved', count });
      }
    }

    for (const [key, entry] of [...postTagCounts.entries()].sort((a, b) => b[1].count - a[1].count)) {
      const tag = key.slice(key.indexOf(':') + 1);
      if (!seen.has(tag)) {
        seen.add(tag);
        results.push({ tag, source: 'post', count: entry.count, platform: entry.platform });
      }
    }

    for (const [tag, count] of [...coOccurring.entries()].sort((a, b) => b[1] - a[1])) {
      if (!seen.has(tag)) {
        seen.add(tag);
        results.push({ tag, source: 'related', count });
      }
    }

    for (const tag of suggested) {
      if (!seen.has(tag)) {
        seen.add(tag);
        results.push({
          tag,
          source: 'suggested',
          ...(activePlatform ? { platform: activePlatform } : {}),
        });
      }
    }

    // Per-platform breakdown combining real post tags + platform-specific suggestions.
    const byPlatform: Record<
      string,
      Array<{ tag: string; source: 'post' | 'suggested'; count?: number }>
    > = {};
    const platformsToBuild = activePlatform ? [activePlatform] : Object.keys(PLATFORM_SUGGESTIONS);
    for (const plat of platformsToBuild) {
      const items: Array<{ tag: string; source: 'post' | 'suggested'; count?: number }> = [];
      const platSeen = new Set<string>();
      const counts = byPlatformCounts.get(plat);
      if (counts) {
        for (const [tag, count] of [...counts.entries()].sort((a, b) => b[1] - a[1])) {
          if (!platSeen.has(tag)) {
            platSeen.add(tag);
            items.push({ tag, source: 'post', count });
          }
        }
      }
      if (cleanWord) {
        const platTag = `${cleanWord}${plat}`;
        if (!platSeen.has(platTag)) {
          platSeen.add(platTag);
          items.push({ tag: platTag, source: 'suggested' });
        }
      }
      for (const tag of PLATFORM_SUGGESTIONS[plat] || []) {
        if (query && !tag.includes(query) && !plat.includes(query)) continue;
        if (!platSeen.has(tag)) {
          platSeen.add(tag);
          items.push({ tag, source: 'suggested' });
        }
      }
      if (items.length > 0) {
        byPlatform[plat] = items.slice(0, 10);
      }
    }

    return {
      query,
      platform: activePlatform || 'all',
      results: results.slice(0, 24),
      byPlatform,
    };
  }

  /**
   * Hashtag sets beyond what the plan covers.
   *
   * Oldest-first fills the allowance, matching the channels and category queues,
   * so the set is stable rather than reshuffling as sets are used. A plan
   * allowing none puts every set over the line.
   */
  private async overLimitHashtagIds(organizationId: string): Promise<Set<string>> {
    return new Set(); // no plan limits in the self-hosted edition
  }

  async createHashtags(organizationId: string, input: { name: string; hashtags: string[]; clientId?: string }) {
    // Checked before anything is written, so a refusal leaves nothing behind.
    await this.limits.checkLibraryLimit(organizationId, 'hashtagSets');

    if (!input.name?.trim()) {
      throw new BadRequestException('Give the set a name');
    }

    const hashtags = this.normalise(input.hashtags);
    if (hashtags.length < MIN_SET_HASHTAGS) {
      throw new BadRequestException(`A set needs at least ${MIN_SET_HASHTAGS} hashtags`);
    }

    return this.hashtagRepository.save(
      this.hashtagRepository.create({
        organizationId,
        clientId: input.clientId || null,
        name: input.name.trim(),
        hashtags,
      }),
    );
  }

  async updateHashtags(
    organizationId: string,
    id: string,
    input: { name?: string; hashtags?: string[]; clientId?: string | null },
  ) {
    const collection = await this.requireHashtags(organizationId, id);

    if (input.name) collection.name = input.name.trim();
    if (input.hashtags) {
      const hashtags = this.normalise(input.hashtags);
      if (hashtags.length < MIN_SET_HASHTAGS) {
        throw new BadRequestException(`A set needs at least ${MIN_SET_HASHTAGS} hashtags`);
      }
      collection.hashtags = hashtags;
    }
    if (input.clientId !== undefined) collection.clientId = input.clientId || null;

    return this.hashtagRepository.save(collection);
  }

  async removeHashtags(organizationId: string, id: string) {
    const collection = await this.requireHashtags(organizationId, id);
    await this.hashtagRepository.remove(collection);
    return { message: 'Hashtag set deleted' };
  }

  /** Counted when a set is inserted into a post, so the list orders by usefulness. */
  async recordHashtagUse(organizationId: string, id: string) {
    const collection = await this.requireHashtags(organizationId, id);
    await this.hashtagRepository.increment({ id: collection.id }, 'useCount', 1);
    return { hashtags: collection.hashtags };
  }

  private async requireHashtags(organizationId: string, id: string): Promise<HashtagCollection> {
    const collection = await this.hashtagRepository.findOne({ where: { id, organizationId } });
    if (!collection) {
      throw new NotFoundException('Hashtag set not found');
    }
    return collection;
  }

  /**
   * Stored bare, lowercase and unique: '#Marketing' and 'marketing' are the same
   * tag, and storing both is how a set quietly becomes inconsistent.
   */
  private normalise(hashtags: string[] = []): string[] {
    const cleaned = hashtags
      .flatMap((tag) => String(tag).split(/[\s,]+/))
      .map((tag) => tag.replace(/^#+/, '').trim().toLowerCase())
      .filter(Boolean);

    return [...new Set(cleaned)];
  }

  // ---------------------------------------------------------------------------
  // Feeds
  // ---------------------------------------------------------------------------

  async listFeeds(organizationId: string) {
    const feeds = await this.feedRepository.find({
      where: { organizationId },
      order: { createdAt: 'DESC' },
    });

    return Promise.all(
      feeds.map(async (feed) => ({
        ...feed,
        recentItems: await this.itemRepository.count({ where: { feedId: feed.id } }),
      })),
    );
  }

  async createFeed(
    organizationId: string,
    input: {
      name: string;
      url: string;
      template?: string;
      categoryId?: string;
      socialAccountIds?: string[];
      maxAgeDays?: number;
      clientId?: string;
    },
  ) {
    await this.limits.assertCapability(organizationId, 'hasRssImport', 'RSS import');
    await this.limits.checkLibraryLimit(organizationId, 'feeds');
    if (input.socialAccountIds?.length) {
      await this.limits.assertChannelsWithinPlan(organizationId, input.socialAccountIds);
    }

    if (!/^https?:\/\//i.test(input.url || '')) {
      throw new BadRequestException('A feed URL starts with http:// or https://');
    }

    // Read it once before saving: a typo caught here beats a feed that silently
    // never imports anything.
    let itemCount = 0;
    try {
      itemCount = (await this.importService.fetchItems(input.url)).length;
    } catch (error: any) {
      throw new BadRequestException(`That feed could not be read: ${error.message}`);
    }

    if (!itemCount) {
      throw new BadRequestException('That URL parsed, but contained no feed items.');
    }

    const feed = await this.feedRepository.save(
      this.feedRepository.create({
        organizationId,
        clientId: input.clientId || null,
        name: input.name?.trim() || input.url,
        url: input.url.trim(),
        template: input.template?.trim() || '{title} {link}',
        categoryId: input.categoryId || null,
        socialAccountIds: input.socialAccountIds || [],
        maxAgeDays: input.maxAgeDays ?? 7,
      }),
    );

    // Import straight away rather than waiting up to half an hour for the next
    // sweep — a feed that reads "0 imported" for its first thirty minutes looks
    // broken. Not awaited: a busy feed is dozens of posts, and any failure is
    // recorded on the feed itself.
    void this.importService.importFeed(feed).catch(() => undefined);

    return { ...feed, itemsFound: itemCount };
  }

  async updateFeed(organizationId: string, id: string, input: Partial<RssFeed>) {
    const feed = await this.requireFeed(organizationId, id);

    if (input.socialAccountIds?.length) {
      await this.limits.assertChannelsWithinPlan(organizationId, input.socialAccountIds);
    }

    Object.assign(feed, {
      name: input.name ?? feed.name,
      template: input.template ?? feed.template,
      categoryId: input.categoryId !== undefined ? input.categoryId : feed.categoryId,
      socialAccountIds: input.socialAccountIds ?? feed.socialAccountIds,
      maxAgeDays: input.maxAgeDays ?? feed.maxAgeDays,
      isActive: input.isActive ?? feed.isActive,
    });

    return this.feedRepository.save(feed);
  }

  async removeFeed(organizationId: string, id: string) {
    const feed = await this.requireFeed(organizationId, id);
    await this.feedRepository.remove(feed);
    return { message: 'Feed disconnected. Posts it already created are untouched.' };
  }

  /** Import from one feed now rather than waiting for the sweep. */
  async importNow(organizationId: string, id: string) {
    const feed = await this.requireFeed(organizationId, id);
    const imported = await this.importService.importFeed(feed);

    return {
      imported,
      message: imported
        ? `${imported} new item${imported === 1 ? '' : 's'} imported`
        : 'Nothing new since the last check',
    };
  }

  async feedItems(organizationId: string, id: string) {
    await this.requireFeed(organizationId, id);

    return this.itemRepository.find({
      where: { feedId: id },
      order: { publishedAt: 'DESC' },
      take: 50,
    });
  }

  private async requireFeed(organizationId: string, id: string): Promise<RssFeed> {
    const feed = await this.feedRepository.findOne({ where: { id, organizationId } });
    if (!feed) {
      throw new NotFoundException('Feed not found');
    }
    return feed;
  }
}
