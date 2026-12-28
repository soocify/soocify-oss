import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { randomBytes } from 'crypto';
import { ShortLink } from './entities/short-link.entity';
import { LinkSettings } from './entities/link-settings.entity';
import { Post } from '../posts/entities/post.entity';

/** What a link is being created for, used to fill the UTM templates. */
export interface LinkContext {
  platform?: string;
  category?: string;
  postId?: string;
  postTitle?: string;
}

/** Any http(s) URL in a piece of text. Trailing punctuation is left alone. */
const URL_PATTERN = /https?:\/\/[^\s<>"')\]]+/g;

@Injectable()
export class LinksService {
  private readonly logger = new Logger(LinksService.name);

  constructor(
    @InjectRepository(ShortLink)
    private readonly linkRepository: Repository<ShortLink>,
    @InjectRepository(LinkSettings)
    private readonly settingsRepository: Repository<LinkSettings>,
  ) {}

  // ---------------------------------------------------------------------------
  // Settings
  // ---------------------------------------------------------------------------

  /** An organization's link handling, defaulted rather than absent. */
  async getSettings(organizationId: string): Promise<LinkSettings> {
    const existing = await this.settingsRepository.findOne({ where: { organizationId } });
    if (existing) return existing;

    return this.settingsRepository.save(
      this.settingsRepository.create({
        organizationId,
        autoShorten: false,
        autoUtm: false,
        utmSource: 'soocify',
        utmMedium: 'social',
        utmCampaign: '{platform}',
      }),
    );
  }

  async updateSettings(organizationId: string, input: Partial<LinkSettings>): Promise<LinkSettings> {
    const settings = await this.getSettings(organizationId);

    Object.assign(settings, {
      autoShorten: input.autoShorten ?? settings.autoShorten,
      autoUtm: input.autoUtm ?? settings.autoUtm,
      utmSource: input.utmSource ?? settings.utmSource,
      utmMedium: input.utmMedium ?? settings.utmMedium,
      utmCampaign: input.utmCampaign ?? settings.utmCampaign,
      utmContent: input.utmContent ?? settings.utmContent,
      utmTerm: input.utmTerm ?? settings.utmTerm,
    });

    return this.settingsRepository.save(settings);
  }

  // ---------------------------------------------------------------------------
  // Short links
  // ---------------------------------------------------------------------------

  async list(organizationId: string) {
    const links = await this.linkRepository.find({
      where: { organizationId },
      order: { createdAt: 'DESC' },
      take: 200,
    });

    return links.map((link) => ({ ...link, shortUrl: this.shortUrl(link.code) }));
  }

  /**
   * Create a short link, applying the organization's UTM defaults unless the URL
   * already carries its own — a link someone has already tagged is deliberate, and
   * overwriting it would silently break their campaign reporting.
   */
  async create(
    organizationId: string,
    input: { url: string; label?: string; postId?: string; applyUtm?: boolean },
    userId?: string,
  ) {
    const url = input.url?.trim();
    if (!url || !/^https?:\/\//i.test(url)) {
      throw new BadRequestException('A link needs to start with http:// or https://');
    }
    try {
      const parsed = new URL(url);
      const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
      if (
        host === 'localhost' ||
        host.endsWith('.localhost') ||
        host.endsWith('.local') ||
        host.endsWith('.internal') ||
        /^127\.|^10\.|^169\.254\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\.|^0\.|^::1$|^fc|^fd|^fe80/i.test(host)
      ) {
        throw new BadRequestException('Short links cannot target private or internal network addresses');
      }
    } catch (err) {
      if (err instanceof BadRequestException) throw err;
      throw new BadRequestException('Invalid URL');
    }

    if (input.postId) {
      const owned = await this.linkRepository.manager
        .getRepository(Post)
        .exist({ where: { id: input.postId, organizationId } });
      if (!owned) throw new NotFoundException('Post not found');
    }

    const settings = await this.getSettings(organizationId);
    const shouldTag = input.applyUtm ?? settings.autoUtm;
    const targetUrl = shouldTag ? this.applyUtm(url, settings, {}) : url;

    const link = await this.linkRepository.save(
      this.linkRepository.create({
        organizationId,
        code: await this.uniqueCode(),
        targetUrl,
        originalUrl: url,
        label: input.label || null,
        postId: input.postId || null,
        createdById: userId || null,
      }),
    );

    return { ...link, shortUrl: this.shortUrl(link.code) };
  }

  async remove(organizationId: string, id: string) {
    const link = await this.linkRepository.findOne({ where: { id, organizationId } });
    if (!link) {
      throw new NotFoundException('Link not found');
    }

    await this.linkRepository.remove(link);
    return { message: 'Link deleted. Anyone following it now gets a not-found page.' };
  }

  /**
   * Resolve a code to its destination and count the visit.
   *
   * The click is recorded with an increment rather than a read-modify-write, so
   * two people clicking at once are two clicks.
   */
  async resolve(code: string): Promise<string | null> {
    const link = await this.linkRepository.findOne({ where: { code, isActive: true } });
    if (!link) return null;

    await this.linkRepository.increment({ id: link.id }, 'clickCount', 1);
    await this.linkRepository.update({ id: link.id }, { lastClickedAt: new Date() });

    return link.targetUrl;
  }

  // ---------------------------------------------------------------------------
  // Publishing
  // ---------------------------------------------------------------------------

  /**
   * Rewrite the links in a piece of text as the organization has asked: tagged
   * with UTM parameters, shortened, or both.
   *
   * Failure here must never stop a post going out, so anything unexpected leaves
   * the text exactly as it was.
   */
  async decorateContent(
    organizationId: string,
    content: string,
    context: LinkContext = {},
  ): Promise<string> {
    if (!content) return content;

    try {
      const settings = await this.getSettings(organizationId);
      if (!settings.autoUtm && !settings.autoShorten) return content;

      const urls = [...new Set(content.match(URL_PATTERN) || [])];
      if (!urls.length) return content;

      let result = content;

      for (const url of urls) {
        // Never rewrite our own short links: they already point somewhere tagged.
        if (url.includes('/s/')) continue;

        let replacement = settings.autoUtm ? this.applyUtm(url, settings, context) : url;

        if (settings.autoShorten) {
          const link = await this.linkRepository.save(
            this.linkRepository.create({
              organizationId,
              code: await this.uniqueCode(),
              targetUrl: replacement,
              originalUrl: url,
              postId: context.postId || null,
              label: context.postTitle || null,
            }),
          );
          replacement = this.shortUrl(link.code);
        }

        if (replacement !== url) {
          result = result.split(url).join(replacement);
        }
      }

      return result;
    } catch (error: any) {
      this.logger.warn(`Leaving links untouched for org ${organizationId}: ${error.message}`);
      return content;
    }
  }

  /**
   * Add the campaign parameters to a URL.
   *
   * Parameters already on the URL win: someone who wrote `?utm_campaign=launch`
   * meant it. Templates take `{platform}`, `{category}` and `{post}`.
   */
  applyUtm(url: string, settings: LinkSettings, context: LinkContext): string {
    try {
      const parsed = new URL(url);

      const values: Record<string, string | null> = {
        utm_source: settings.utmSource,
        utm_medium: settings.utmMedium,
        utm_campaign: settings.utmCampaign,
        utm_content: settings.utmContent,
        utm_term: settings.utmTerm,
      };

      for (const [key, template] of Object.entries(values)) {
        if (!template) continue;
        if (parsed.searchParams.has(key)) continue;

        const value = template
          .replace(/\{platform\}/g, context.platform || '')
          .replace(/\{category\}/g, context.category || '')
          .replace(/\{post\}/g, context.postId || '')
          .trim();

        if (value) parsed.searchParams.set(key, value);
      }

      return parsed.toString();
    } catch {
      // Not a URL we can parse; leave it as the author wrote it.
      return url;
    }
  }

  /** Where a short link lives. Its own host, so it is short in practice too. */
  private shortUrl(code: string): string {
    const base = process.env.SHORT_LINK_BASE_URL || process.env.API_URL || 'http://localhost:3001';
    return `${base.replace(/\/$/, '')}/s/${code}`;
  }

  /** Seven URL-safe characters, retried on the vanishing chance of a collision. */
  private async uniqueCode(): Promise<string> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = randomBytes(6).toString('base64url').slice(0, 7);
      const taken = await this.linkRepository.findOne({ where: { code } });
      if (!taken) return code;
    }

    return randomBytes(12).toString('base64url').slice(0, 12);
  }
}
