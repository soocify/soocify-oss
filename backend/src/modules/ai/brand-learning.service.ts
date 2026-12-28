import axios from 'axios';
import { publicFetchOptions } from '../../common/utils/public-fetch';
import { Injectable, Logger, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { lookup as dnsLookup } from 'dns/promises';
import { isIP } from 'net';
import { AiContentProfile } from './entities/ai-content-profile.entity';
import { OrganizationBranding } from '../branding/branding.entity';
import { Post } from '../posts/entities/post.entity';
import { PostStatus } from '../../common/enums';
import { AiProviderService } from './ai-provider.service';
import { MediaService } from '../media/media.service';
import { SubscriptionLimitsService } from '../subscriptions/subscription-limits.service';
import { AiCreditsService, billingRecord } from './ai-credits.service';
import { AiGeneration } from './entities/ai-generation.entity';
import { getErrorMessage } from '../../common/utils';

/** What the model is asked to infer, and what the caller gets back. */
export interface LearnedBrand {
  summary: string;
  profile: {
    brandVoice: string | null;
    audience: string | null;
    industry: string | null;
  };
  branding: {
    logoUrl: string | null;
    primaryColor: string | null;
    accentColor: string | null;
  };
  template: {
    name: string;
    description: string | null;
    visualStyle: string;
    composition: string | null;
    mood: string | null;
    paletteMode: string;
    palette: string[];
    subjectGuidance: string | null;
    negativePrompt: string | null;
    captionTemplate: string | null;
    hashtags: string[];
  };
  readFrom: {
    website: string | null;
    postsRead: number;
    imagesRead: number;
  };
}

const FETCH_TIMEOUT_MS = 15000;
const MAX_HTML_BYTES = 2 * 1024 * 1024;
const MAX_LOGO_BYTES = 5 * 1024 * 1024;

/** Images are inlined, so the cap is on bytes sent as much as on count. */
const MAX_INLINE_IMAGES = 5;
const MAX_INLINE_BYTES = 4 * 1024 * 1024;

/** One vision call over a handful of images — priced as a single generation. */
/** AI credits for one brand discovery: it reads a website and up to seven images. */
const LEARN_CREDIT_COST = 5;

@Injectable()
export class BrandLearningService {
  private readonly logger = new Logger(BrandLearningService.name);

  constructor(
    @InjectRepository(AiContentProfile)
    private readonly profiles: Repository<AiContentProfile>,
    @InjectRepository(OrganizationBranding)
    private readonly branding: Repository<OrganizationBranding>,
    @InjectRepository(Post)
    private readonly posts: Repository<Post>,
    @InjectRepository(AiGeneration)
    private readonly generations: Repository<AiGeneration>,
    private readonly provider: AiProviderService,
    private readonly media: MediaService,
    private readonly limits: SubscriptionLimitsService,
    private readonly aiCredits: AiCreditsService,
  ) {}

  /**
   * Work out what this brand looks and sounds like, from its own material.
   *
   * Two sources, because they answer different questions. The website carries
   * facts — the logo, the colours it is drawn in, what the company says it
   * does. The published posts carry style — how captions open, what is in the
   * pictures, which hashtags recur. Neither alone is enough: a site gives a
   * palette but no voice, and posts give a voice but rarely state a hex code.
   *
   * The facts are saved immediately, since a logo is not an opinion. The
   * judgements come back as a draft for someone to read before they are
   * applied — an inferred brand voice is a suggestion, and saving it silently
   * over what a person wrote would be presumptuous.
   */
  async learn(
    organizationId: string,
    userId?: string,
    clientId?: string,
    websiteUrlOverride?: string,
  ): Promise<LearnedBrand> {
    await this.limits.assertCapability(
      organizationId,
      'hasAiGeneration',
      'Learning a brand from its own material',
    );
    // Refused now, before the website is read, rather than after the work is done.
    await this.aiCredits.assertAffordable(organizationId, LEARN_CREDIT_COST);

    const profile = await this.profiles.findOne({
      where: { organizationId, clientId: clientId ? clientId : IsNull() },
    });
    const websiteUrl = websiteUrlOverride?.trim() || profile?.websiteUrl?.trim() || null;

    const site = websiteUrl ? await this.readWebsite(websiteUrl) : null;
    const samples = await this.readPosts(organizationId, clientId);

    if (!site && samples.captions.length === 0) {
      throw new BadRequestException(
        'There is nothing to learn from yet. Add a website address to the brand parameters, or publish a few posts first.',
      );
    }

    // Saved before the model is called: if inference fails, the logo and the
    // colours the site actually declares are still worth having.
    // Client-level brand learning should not overwrite the agency's own branding.
    const storedLogo = site?.logoUrl ? await this.storeLogo(site.logoUrl, organizationId) : null;
    const brandingRow = clientId
      ? { logoUrl: storedLogo, primaryColor: site?.themeColor ?? null, accentColor: null }
      : await this.saveFacts(organizationId, storedLogo, site?.themeColor ?? null);

    const learned = await this.infer(site, samples, storedLogo);

    // Billed like any other generation. This sends up to seven images to the
    // model, so it costs real money; leaving it free would put that spend
    // outside the per-generation accounting the rest of this module keeps.
    const startedAt = Date.now();
    try {
      const { charge } = await this.aiCredits.spend(organizationId, LEARN_CREDIT_COST);
      // In the generation history like every other AI action, so usage and
      // revenue include it.
      await this.generations.save(
        this.generations.create({
          organizationId,
          userId: userId ?? null,
          modality: 'text',
          status: 'succeeded',
          prompt: `Brand discovery${websiteUrl ? ` from ${websiteUrl}` : ''}`,
          model: await this.provider.textModel().catch(() => null),
          provider: await this.provider.providerName().catch(() => null),
          outputs: [learned.summary],
          creditsSpent: LEARN_CREDIT_COST,
          params: {
            kind: 'brand_learning',
            imagesRead: samples.imageUrls.length,
            postsRead: samples.captions.length,
            billing: billingRecord(charge),
          },
          finishedAt: new Date(),
          durationMs: Date.now() - startedAt,
        }),
      );
    } catch (error) {
      // They already have the result, so refusing it now would be taking the
      // work back after doing it. Recorded instead.
      this.logger.error(
        `Brand discovery for ${organizationId} could not be billed: ${getErrorMessage(error)}`,
      );
    }

    return {
      ...learned,
      branding: {
        logoUrl: brandingRow.logoUrl,
        primaryColor: learned.branding.primaryColor ?? brandingRow.primaryColor,
        accentColor: learned.branding.accentColor ?? brandingRow.accentColor,
      },
      readFrom: {
        website: websiteUrl,
        postsRead: samples.captions.length,
        imagesRead: samples.imageUrls.length,
      },
    };
  }

  // ---- the website ---------------------------------------------------------

  /**
   * Fetch a page and pull the brand's own declarations out of it.
   *
   * Parsed with expressions rather than a DOM library: what is wanted is four
   * tags near the top of the document, and adding a parser to the dependency
   * tree to find them would cost more than it returns.
   */
  private async readWebsite(rawUrl: string): Promise<{
    url: string;
    title: string | null;
    description: string | null;
    themeColor: string | null;
    logoUrl: string | null;
  } | null> {
    try {
      const normalized = rawUrl.startsWith('http') ? rawUrl : `https://${rawUrl}`;
      const url = new URL(normalized);
      const response = await axios.get<string>(url.toString(), {
        ...publicFetchOptions(url.toString()),
        responseType: 'text',
        timeout: FETCH_TIMEOUT_MS,
        maxContentLength: MAX_HTML_BYTES * 2,
        headers: { 'User-Agent': 'Soocify/1.0 (+brand-discovery)' },
      });
      if (response.status < 200 || response.status >= 300) return null;

      const html = String(response.data || '').slice(0, MAX_HTML_BYTES);

      const meta = (property: string): string | null => {
        const pattern = new RegExp(
          `<meta[^>]+(?:property|name)=["']${property}["'][^>]*content=["']([^"']+)["']`,
          'i',
        );
        const alternate = new RegExp(
          `<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name)=["']${property}["']`,
          'i',
        );
        return html.match(pattern)?.[1] ?? html.match(alternate)?.[1] ?? null;
      };

      const link = (rel: string): string | null => {
        const pattern = new RegExp(
          `<link[^>]+rel=["'][^"']*${rel}[^"']*["'][^>]*href=["']([^"']+)["']`,
          'i',
        );
        const alternate = new RegExp(
          `<link[^>]+href=["']([^"']+)["'][^>]*rel=["'][^"']*${rel}[^"']*["']`,
          'i',
        );
        return html.match(pattern)?.[1] ?? html.match(alternate)?.[1] ?? null;
      };

      // Ordered by how likely each is to be the logo rather than a hero shot
      // or a favicon: an explicit logo image first, then the social preview,
      // then the touch icon, and the favicon only as a last resort.
      const logoImg = html.match(
        /<img[^>]+(?:src|data-src)=["']([^"']*logo[^"']*)["']/i,
      )?.[1];
      const candidate =
        logoImg ??
        meta('og:logo') ??
        link('apple-touch-icon') ??
        meta('og:image') ??
        link('icon');

      return {
        url: url.toString(),
        title: meta('og:site_name') ?? html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1] ?? null,
        description: meta('og:description') ?? meta('description'),
        themeColor: meta('theme-color'),
        logoUrl: candidate ? new URL(candidate, url).toString() : null,
      };
    } catch (error) {
      this.logger.warn(`Could not read ${rawUrl}: ${getErrorMessage(error)}`);
      return null;
    }
  }

  /**
   * Refuse to fetch anything that is not a public web address.
   *
   * The URL comes from a customer, and this runs inside our network: without
   * this check it would be a way to ask our own server to fetch its metadata
   * service, its database admin page, or anything else on the private network
   * that a customer cannot reach directly.
   */
  private async assertSafeUrl(rawUrl: string): Promise<URL> {
    const url = new URL(rawUrl.startsWith('http') ? rawUrl : `https://${rawUrl}`);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new BadRequestException('Only http and https addresses can be read.');
    }

    const address = isIP(url.hostname)
      ? url.hostname
      : (await dnsLookup(url.hostname)).address;

    if (this.isPrivateAddress(address)) {
      throw new BadRequestException('That address is not publicly reachable.');
    }
    return url;
  }

  private isPrivateAddress(address: string): boolean {
    if (address === '::1' || address.startsWith('fc') || address.startsWith('fd')) return true;
    const parts = address.split('.').map(Number);
    if (parts.length !== 4 || parts.some((part) => Number.isNaN(part))) return false;
    const [a, b] = parts;
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }

  /** Keep the logo ourselves: a hotlinked logo breaks when the site changes. */
  private async storeLogo(logoUrl: string, organizationId: string): Promise<string | null> {
    try {
      const response = await axios.get<ArrayBuffer>(logoUrl, {
        ...publicFetchOptions(logoUrl),
        responseType: 'arraybuffer',
        timeout: FETCH_TIMEOUT_MS,
        maxContentLength: MAX_LOGO_BYTES,
      });
      if (response.status < 200 || response.status >= 300) return null;

      const mimeType = String(response.headers['content-type'] || 'image/png').split(';')[0].trim().toLowerCase();
      if (!['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif'].includes(mimeType)) return null;

      const buffer = Buffer.from(response.data);
      if (buffer.length > MAX_LOGO_BYTES) return null;

      const extension = mimeType.includes('svg')
        ? '.svg'
        : mimeType.includes('jpeg')
          ? '.jpg'
          : mimeType.includes('webp')
            ? '.webp'
            : '.png';

      const stored = await this.media.uploadFile({
        buffer,
        mimetype: mimeType,
        originalname: `brand-logo-${Date.now()}${extension}`,
        size: buffer.length,
      } as any, { organizationId, source: 'brand' });

      return stored.url;
    } catch (error) {
      this.logger.warn(`Could not store the logo: ${getErrorMessage(error)}`);
      return null;
    }
  }

  /**
   * Write down what was found rather than inferred.
   *
   * Existing values win. Someone who has set their own logo or colours has
   * made a decision, and a discovery run is not grounds to overrule it.
   */
  private async saveFacts(
    organizationId: string,
    logoUrl: string | null,
    themeColor: string | null,
  ): Promise<OrganizationBranding> {
    let row = await this.branding.findOne({ where: { organizationId } });
    if (!row) {
      row = this.branding.create({ organizationId } as Partial<OrganizationBranding>);
    }

    if (logoUrl && !row.logoUrl) row.logoUrl = logoUrl;
    if (themeColor && !row.primaryColor) row.primaryColor = themeColor;

    return this.branding.save(row);
  }

  // ---- the posts -----------------------------------------------------------

  private async readPosts(
    organizationId: string,
    clientId?: string,
  ): Promise<{ captions: string[]; imageUrls: string[] }> {
    const posts = await this.posts.find({
      where: {
        organizationId,
        status: PostStatus.PUBLISHED,
        ...(clientId ? { clientId } : {}),
      },
      order: { createdAt: 'DESC' },
      take: 40,
      select: ['id', 'content', 'mediaUrls'],
    });

    const captions = posts
      .map((post) => (post.content || '').trim())
      .filter((content) => content.length > 0)
      .slice(0, 20)
      .map((content) => content.slice(0, 400));

    // Capped hard: each image is a large part of the request, and six is
    // enough to see a house style. More would cost meaningfully more tokens
    // to tell us the same thing.
    const imageUrls = posts
      .flatMap((post) => post.mediaUrls || [])
      .filter((url) => typeof url === 'string' && url.startsWith('http'))
      .slice(0, 6);

    return { captions, imageUrls };
  }

  // ---- inference -----------------------------------------------------------

  private async infer(
    site: { url: string; title: string | null; description: string | null } | null,
    samples: { captions: string[]; imageUrls: string[] },
    logoUrl: string | null,
  ): Promise<LearnedBrand> {
    const content: any[] = [
      {
        type: 'text',
        text: [
          'Work out this brand\'s identity from its own material, below.',
          site ? `Website: ${site.url}` : '',
          site?.title ? `Site name: ${site.title}` : '',
          site?.description ? `Site description: ${site.description}` : '',
          logoUrl ? 'The first image is the brand logo. Read its colours precisely.' : '',
          samples.captions.length
            ? `Recent published captions:\n${samples.captions.map((caption, index) => `${index + 1}. ${caption}`).join('\n')}`
            : '',
          samples.imageUrls.length
            ? 'The remaining images are recent posts. Describe the house style you see across them, not any single picture.'
            : '',
          '',
          'Reply with JSON only, no prose and no code fence, in exactly this shape:',
          '{"summary":"two sentences on what this brand is and how it presents itself",',
          '"brandVoice":"how the captions sound","audience":"who they are written for","industry":"short label",',
          '"primaryColor":"#RRGGBB","accentColor":"#RRGGBB","palette":["#RRGGBB"],',
          '"templateName":"a name for their usual kind of post","templateDescription":"when to use it",',
          '"visualStyle":"one of photographic, illustration, flat-graphic, 3d-render, minimal, collage",',
          '"composition":"how the frame is usually arranged","mood":"lighting and feeling",',
          '"paletteMode":"one of brand, accent, free","subjectGuidance":"what is usually in frame",',
          '"negativePrompt":"what never appears","captionTemplate":"the shape their captions follow",',
          '"hashtags":["#tag"]}',
          'Use null for anything the material does not show. Never guess a colour you cannot see.',
        ]
          .filter(Boolean)
          .join('\n'),
      },
    ];

    let attached = 0;
    for (const url of [logoUrl, ...samples.imageUrls].filter(Boolean) as string[]) {
      if (attached >= MAX_INLINE_IMAGES) break;
      const inlined = await this.toDataUrl(url);
      if (!inlined) continue;
      content.push({ type: 'image_url', image_url: { url: inlined } });
      attached += 1;
    }

    const system = {
      role: 'system',
      content:
        'You identify brand identity from source material and reply with strict JSON. You never invent a detail the material does not support.',
    };

    let response;
    try {
      response = await this.provider.chat([system, { role: 'user', content }]);
    } catch (error) {
      // One bad image should not cost the whole run. The captions and the site
      // alone still say a great deal about a brand.
      if (attached === 0) throw error;
      this.logger.warn(
        `Brand discovery retrying without images: ${getErrorMessage(error)}`,
      );
      response = await this.provider.chat([system, { role: 'user', content: [content[0]] }]);
    }

    const parsed = this.parseJson(response.message?.content);

    const hex = (value: unknown): string | null =>
      typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value.trim()) ? value.trim() : null;
    const text = (value: unknown): string | null =>
      typeof value === 'string' && value.trim() && value.trim() !== 'null' ? value.trim() : null;

    return {
      summary: text(parsed.summary) ?? 'No summary could be read from the material.',
      profile: {
        brandVoice: text(parsed.brandVoice),
        audience: text(parsed.audience),
        industry: text(parsed.industry),
      },
      branding: {
        logoUrl,
        primaryColor: hex(parsed.primaryColor),
        accentColor: hex(parsed.accentColor),
      },
      template: {
        name: text(parsed.templateName) ?? 'House style',
        description: text(parsed.templateDescription),
        visualStyle: text(parsed.visualStyle) ?? 'photographic',
        composition: text(parsed.composition),
        mood: text(parsed.mood),
        paletteMode: text(parsed.paletteMode) ?? 'accent',
        palette: Array.isArray(parsed.palette)
          ? parsed.palette.map(hex).filter((value: string | null): value is string => !!value)
          : [],
        subjectGuidance: text(parsed.subjectGuidance),
        negativePrompt: text(parsed.negativePrompt),
        captionTemplate: text(parsed.captionTemplate),
        hashtags: Array.isArray(parsed.hashtags)
          ? parsed.hashtags.filter((tag: unknown): tag is string => typeof tag === 'string')
          : [],
      },
      readFrom: { website: null, postsRead: 0, imagesRead: 0 },
    };
  }

  /**
   * Fetch an image ourselves and send the bytes, not the address.
   *
   * Handing the provider a URL looks simpler and does not work. Meta's CDN
   * serves these images to us and answers the provider with a 403, so every
   * run died on "Error while downloading file. Upstream status code: 403."
   * We can read them; the provider cannot. So we read them.
   */
  private async toDataUrl(url: string): Promise<string | null> {
    try {
      const safe = await this.assertSafeUrl(url);
      const response = await fetch(safe.toString(), {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: { 'User-Agent': 'Soocify/1.0 (+brand-discovery)' },
      });
      if (!response.ok) return null;

      const mimeType = (response.headers.get('content-type') || '').split(';')[0].trim();
      // SVG is not something a vision model can read, and a logo is often one.
      if (!mimeType.startsWith('image/') || mimeType === 'image/svg+xml') return null;

      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length === 0 || buffer.length > MAX_INLINE_BYTES) return null;

      return `data:${mimeType};base64,${buffer.toString('base64')}`;
    } catch {
      return null;
    }
  }

  /** Models fence their JSON however they like; take the object out of it. */
  private parseJson(raw: unknown): Record<string, any> {
    if (typeof raw !== 'string') return {};
    const body = raw.replace(/^```(?:json)?/i, '').replace(/```$/, '');
    const start = body.indexOf('{');
    const end = body.lastIndexOf('}');
    if (start === -1 || end <= start) return {};
    try {
      return JSON.parse(body.slice(start, end + 1));
    } catch {
      return {};
    }
  }
}
