import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  PLATFORM_HASHTAG_LIMITS,
  hashtagLimitFor,
  limitInlineHashtags,
} from '../../common/constants/hashtag-limits';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, LessThan, Repository } from 'typeorm';
import { AiContentProfile } from './entities/ai-content-profile.entity';
import { AiGeneration, AiModality } from './entities/ai-generation.entity';
import { AiProviderService, TokenUsage } from './ai-provider.service';
import { AiMediaProviderService, EnhancementKind } from './ai-media-provider.service';
import { AI_CREDIT_COST, creditsFor } from './ai-pricing';
import { estimateCostUsd } from './ai-model-rates';
import { GenerateContentDto } from './dto/generate-content.dto';
import { UpdateAiProfileDto } from './dto/update-ai-profile.dto';
import { SubscriptionLimitsService } from '../subscriptions/subscription-limits.service';
import { AiCreditsService, billingRecord } from './ai-credits.service';
import { Organization } from '../organizations/entities/organization.entity';
import { OrganizationBranding } from '../branding/branding.entity';
import { ContentCategory } from '../content-categories/entities/content-category.entity';
import { CompetitorPost } from '../competitors/entities/competitor-post.entity';
import { Post } from '../posts/entities/post.entity';
import { MediaService } from '../media/media.service';
import { PostTemplateService } from './post-template.service';
import { AiPostTemplate } from './entities/ai-post-template.entity';
import { PostStatus } from '../../common/enums';
import { getErrorMessage } from '../../common/utils';

/** Rough per-platform guidance, so output fits where it is going. */
const PLATFORM_GUIDANCE: Record<string, string> = {
  instagram: 'Instagram: up to about 2,200 characters, but the first line is what people see. At most 5 hashtags, at the end.',
  facebook: 'Facebook: conversational, 1-3 short paragraphs. Links work here.',
  tiktok: 'TikTok: very short, spoken-sounding, hook in the first three words. At most 5 hashtags.',
  twitter: 'X/Twitter: 280 characters, one idea, no hashtag stuffing.',
  linkedin: 'LinkedIn: professional but not stiff. A concrete result or lesson beats an announcement.',
  youtube: 'YouTube: a title under 70 characters and a description that front-loads the point.',
};

/** What each template style means to an image model, in its own language. */
const STYLE_DIRECTION: Record<string, string> = {
  photographic:
    "Realistic photograph for a brand's social media. Natural light, shallow depth of field, editorial quality.",
  illustration:
    "Hand-drawn illustration for a brand's social media. Confident line work, flat shading, generous negative space.",
  'flat-graphic':
    "Flat vector graphic for a brand's social media. Bold geometric shapes, no gradients, no photographic texture.",
  '3d-render':
    "Clean 3D render for a brand's social media. Soft studio lighting, matte surfaces, gentle shadows.",
  minimal:
    "Minimal composition for a brand's social media. One clear subject, vast negative space, restrained palette.",
  collage:
    "Layered collage for a brand's social media. Cut-paper edges, mixed textures, deliberate overlap.",
};

@Injectable()
export class ContentGenerationService {
  private readonly logger = new Logger(ContentGenerationService.name);

  constructor(
    @InjectRepository(AiContentProfile)
    private readonly profileRepository: Repository<AiContentProfile>,
    @InjectRepository(AiGeneration)
    private readonly generationRepository: Repository<AiGeneration>,
    @InjectRepository(Organization)
    private readonly organizationRepository: Repository<Organization>,
    @InjectRepository(OrganizationBranding)
    private readonly brandingRepository: Repository<OrganizationBranding>,
    @InjectRepository(ContentCategory)
    private readonly categoryRepository: Repository<ContentCategory>,
    @InjectRepository(CompetitorPost)
    private readonly competitorPostRepository: Repository<CompetitorPost>,
    @InjectRepository(Post)
    private readonly postRepository: Repository<Post>,
    private readonly provider: AiProviderService,
    private readonly mediaProvider: AiMediaProviderService,
    private readonly limits: SubscriptionLimitsService,
    private readonly aiCredits: AiCreditsService,
    private readonly media: MediaService,
    private readonly templates: PostTemplateService,
  ) {}

  // ---- the brand profile -------------------------------------------------

  /** The profile, creating an empty one the first time it is asked for. */
  async getProfile(organizationId: string, clientId?: string | null): Promise<AiContentProfile> {
    const normalizedClientId = clientId || null;
    const existing = await this.profileRepository.findOne({
      where: {
        organizationId,
        clientId: normalizedClientId ? normalizedClientId : IsNull(),
      },
    });
    if (existing) return existing;

    return this.profileRepository.save(
      this.profileRepository.create({
        organizationId,
        clientId: normalizedClientId,
        languages: [],
        bannedWords: [],
      }),
    );
  }

  async updateProfile(
    organizationId: string,
    dto: UpdateAiProfileDto,
    clientId?: string | null,
  ): Promise<AiContentProfile> {
    const profile = await this.getProfile(organizationId, clientId);
    Object.assign(profile, dto);
    return this.profileRepository.save(profile);
  }

  // ---- generation --------------------------------------------------------

  /**
   * Accept the work and answer immediately.
   *
   * Generation used to run inside the request: an image held a connection for
   * forty-five seconds, and video — which takes minutes — could never have
   * worked at all. The row is the receipt; the worker does the rest.
   *
   * The capability and the balance are still checked here, synchronously,
   * because refusing at submission is honest and refusing afterwards is a
   * support ticket.
   */
  async submit(
    organizationId: string,
    userId: string | null,
    dto: GenerateContentDto,
  ): Promise<AiGeneration> {
    await this.limits.assertCapability(organizationId, 'hasAiGeneration', 'AI content generation');

    const modality = dto.modality as AiModality;

    // An enhancement has nothing to work on without a source. Caught here rather
    // than in the worker so the caller is told now, before a credit is reserved
    // and a job is queued that can only fail.
    if (modality === 'enhance' && !dto.sourceImageUrl) {
      throw new BadRequestException('An enhancement needs sourceImageUrl.');
    }

    if ((modality === 'video' || modality === 'enhance') && !(await this.mediaProvider.isConfigured())) {
      throw new BadRequestException(
        'AI media generation is not configured on this deployment.',
      );
    }

    // Enhancement and video produce one asset per run: the provider takes one
    // input and returns one output, so charging for four variants would bill for
    // work nobody receives.
    const variants =
      modality === 'enhance' || modality === 'video'
        ? 1
        : Math.min(4, Math.max(1, dto.variants ?? 1));
    const cost = creditsFor(modality, variants);

    // AI credits: the plan's monthly allowance first, then purchased AI credits,
    // the same wallet compose and account training spend from.
    await this.aiCredits.assertAffordable(organizationId, cost);

    return this.generationRepository.save(
      this.generationRepository.create({
        organizationId,
        userId,
        modality,
        status: 'queued',
        prompt: dto.prompt,
        params: {
          variants,
          platform: dto.platform ?? null,
          size: dto.size ?? null,
          language: dto.language ?? null,
          categoryId: dto.categoryId ?? null,
          clientId: dto.clientId ?? null,
          templateId: dto.templateId ?? null,
          // Read back by the worker, which reconstructs the request from here.
          sourceImageUrl: dto.sourceImageUrl ?? null,
          enhancement: dto.enhancement ?? null,
          scale: dto.scale ?? null,
          aspect: dto.aspect ?? null,
          durationSeconds: dto.durationSeconds ?? null,
          cost,
        },
        creditsSpent: 0,
        outputs: [],
        categoryId: dto.categoryId ?? null,
        templateId: dto.templateId ?? null,
        platform: dto.platform ?? null,
        attempts: 0,
      }),
    );
  }


  /**
   * Run one queued generation to a conclusion.
   *
   * Called by the worker, never by a request. Everything that can go wrong
   * lands on the row rather than on a caller who has already been answered.
   */
  async process(generationId: string): Promise<void> {
    const record = await this.generationRepository.findOne({ where: { id: generationId } });
    if (!record || record.status === 'succeeded' || record.status === 'failed') return;

    const organizationId = record.organizationId;
    const modality = record.modality;
    const variants = Math.min(4, Math.max(1, Number(record.params?.variants ?? 1)));
    const cost = Number(record.params?.cost ?? creditsFor(modality, variants));
    const dto: GenerateContentDto = {
      modality,
      prompt: record.prompt,
      variants,
      platform: record.params?.platform ?? undefined,
      size: record.params?.size ?? undefined,
      language: record.params?.language ?? undefined,
      categoryId: record.params?.categoryId ?? undefined,
      clientId: record.params?.clientId ?? undefined,
      templateId: record.params?.templateId ?? record.templateId ?? undefined,
      // The media fields, without which a queued video or enhancement would run
      // with no source and no settings.
      sourceImageUrl: record.params?.sourceImageUrl ?? undefined,
      enhancement: record.params?.enhancement ?? undefined,
      scale: record.params?.scale ?? undefined,
      aspect: record.params?.aspect ?? undefined,
      durationSeconds: record.params?.durationSeconds ?? undefined,
    };

    record.status = 'running';
    record.startedAt = new Date();
    record.attempts = (record.attempts ?? 0) + 1;
    await this.generationRepository.save(record);

    const startedAt = Date.now();

    try {
      const { system, user } = await this.buildPrompts(organizationId, dto);
      let outputs: string[] = [];
      let model: string | null = null;
      let usage: TokenUsage = { promptTokens: null, completionTokens: null, totalTokens: null };

      // What was actually sent, whichever modality this is. An image recorded
      // with the text prompt makes the audit trail describe a request that was
      // never made — which is precisely how a bad image prompt stayed invisible.
      let sentPrompt = `${system}\n\n---\n\n${user}`;

      if (modality === 'text') {
        const result = await this.provider.generateText(system, user, variants);
        // The prompt asks for the cap; this holds it when the model overshoots.
        const platform = String(record.params?.platform ?? '').toLowerCase();
        const cap = PLATFORM_HASHTAG_LIMITS[platform];
        outputs = cap ? result.outputs.map((text) => limitInlineHashtags(text, cap)) : result.outputs;
        model = result.model;
        usage = result.usage;
      } else if (modality === 'image') {
        sentPrompt = await this.buildImagePrompt(organizationId, dto);
        const result = await this.provider.generateImage(sentPrompt, variants, dto.size);
        // Kept in our own storage before anything else. A provider's image URL
        // expires within the hour, so recording one is recording a dead link,
        // and a link that dies cannot be attached to a post either.
        outputs = await Promise.all(result.outputs.map((image) => this.persistImage(image, record.organizationId, record.userId)));
        model = result.model;
        usage = result.usage;
      } else if (modality === 'video') {
        // A polled job rather than a request, so it goes through the media
        // provider. This runs in the worker, which is what makes a two-minute
        // render survivable — a request handler holding that connection is not.
        const result = await this.mediaProvider.generateVideo({
          prompt: `${system}\n\n${user}`,
          imageUrl: dto.sourceImageUrl,
          durationSeconds: dto.durationSeconds,
          aspect: dto.aspect,
        });
        // Persisted for the same reason images are: a provider URL expires within
        // the hour, so recording one records a dead link.
        outputs = await Promise.all(result.outputs.map((video) => this.persistImage(video, record.organizationId, record.userId)));
        model = result.model;
      } else if (modality === 'enhance') {
        // Improving the user's own asset rather than inventing one. The prompt is
        // direction for the areas the model fills in, not a description of a scene.
        const result = await this.mediaProvider.enhanceImage({
          imageUrl: dto.sourceImageUrl!,
          kind: (dto.enhancement ?? 'upscale') as EnhancementKind,
          scale: dto.scale,
          targetAspect: dto.aspect,
          prompt: dto.prompt,
        });
        sentPrompt = `${dto.enhancement ?? 'upscale'} of ${dto.sourceImageUrl}`;
        outputs = await Promise.all(result.outputs.map((image) => this.persistImage(image, record.organizationId, record.userId)));
        model = result.model;
      } else {
        throw new BadRequestException(`Unsupported modality: ${modality}`);
      }

      record.status = 'succeeded';
      record.resolvedPrompt = sentPrompt;
      record.provider = modality === 'text' || modality === 'image' ? await this.provider.providerName() : 'openai-compatible';
      record.model = model;
      record.outputs = outputs;
      record.promptTokens = usage.promptTokens;
      record.completionTokens = usage.completionTokens;
      record.totalTokens = usage.totalTokens;
      record.costUsd = estimateCostUsd({
        modality,
        model,
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
        outputCount: outputs.length,
      });
      record.durationMs = Date.now() - startedAt;
      record.finishedAt = new Date();
      record.creditsSpent = cost;
      await this.generationRepository.save(record);

      try {
        const { charge } = await this.aiCredits.spend(organizationId, cost);
        // Which credits paid for it, so usage can be split into included and paid.
        record.params = { ...(record.params || {}), billing: billingRecord(charge) };
        await this.generationRepository.save(record);
      } catch (billingError) {
        // The balance was checked at submission, so a failure here is ours.
        // Keep the result they are owed and record that it went unbilled.
        this.logger.error(
          `Generation ${record.id} succeeded but could not be billed: ${getErrorMessage(billingError)}`,
        );
        record.creditsSpent = 0;
        record.errorMessage = `Generated, but billing failed: ${getErrorMessage(billingError)}`;
        await this.generationRepository.save(record);
      }
    } catch (error) {
      record.status = 'failed';
      record.creditsSpent = 0;
      record.errorMessage = getErrorMessage(error);
      record.durationMs = Date.now() - startedAt;
      record.finishedAt = new Date();
      await this.generationRepository.save(record);
    }
  }

  /** Stop retrying a job that will not succeed, and say so on the row. */
  async abandon(id: string, reason: string): Promise<void> {
    await this.generationRepository.update(
      { id },
      { status: 'failed', errorMessage: reason, creditsSpent: 0, finishedAt: new Date() },
    );
  }

  /**
   * Real, attachable URLs for a generation — waiting for it if it is still running.
   *
   * This is what lets a post reference an image by generation rather than by
   * URL. The assistant never sees or invents a link: it passes the id it was
   * given, and the image is resolved here, at the moment it is needed.
   *
   * Anything still held inline as base64 is moved into storage on the way past,
   * so older generations become usable rather than staying unpublishable.
   */
  async attachableUrls(
    organizationId: string,
    generationId: string,
    waitMs = 90000,
  ): Promise<string[]> {
    const deadline = Date.now() + waitMs;
    let record = await this.findOne(organizationId, generationId);

    while (record.status !== 'succeeded' && record.status !== 'failed' && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      record = await this.findOne(organizationId, generationId);
    }

    if (record.status !== 'succeeded') return [];

    const outputs = record.outputs ?? [];
    const urls: string[] = [];
    let changed = false;

    for (const output of outputs) {
      if (typeof output !== 'string') continue;
      if (output.startsWith('data:')) {
        const stored = await this.persistImage(output, organizationId);
        urls.push(stored);
        changed = changed || stored !== output;
      } else {
        urls.push(output);
      }
    }

    // Written back, so the same image is never uploaded twice.
    if (changed) {
      record.outputs = urls;
      await this.generationRepository.save(record);
    }

    return urls;
  }

  /**
   * Every image this organization has generated, as usable URLs.
   *
   * Resolving through attachableUrls means anything still held inline as
   * base64 is moved into storage the first time the gallery is opened — so the
   * view that shows the images is also what makes them publishable. The first
   * load after an upgrade is therefore slower than the ones after it.
   */
  async listImages(organizationId: string, limit = 24) {
    const records = await this.generationRepository.find({
      where: { organizationId, modality: 'image', status: 'succeeded' },
      order: { createdAt: 'DESC' },
      take: Math.min(60, Math.max(1, limit)),
      select: ['id', 'prompt', 'createdAt', 'creditsSpent', 'model', 'costUsd'],
    });

    return Promise.all(
      records.map(async (record) => ({
        id: record.id,
        prompt: record.prompt,
        createdAt: record.createdAt,
        creditsSpent: record.creditsSpent,
        model: record.model,
        costUsd: record.costUsd,
        urls: await this.attachableUrls(organizationId, record.id, 0),
      })),
    );
  }

  /** One generation, for a client polling its own submission. */
  async findOne(organizationId: string, id: string): Promise<AiGeneration> {
    const record = await this.generationRepository.findOne({ where: { id, organizationId } });
    if (!record) throw new NotFoundException('Generation not found');
    return record;
  }

  /** Queued work, oldest first, plus anything a restart left mid-flight. */
  async claimable(limit: number, stuckBefore: Date): Promise<AiGeneration[]> {
    return this.generationRepository.find({
      where: [
        { status: 'queued' as const },
        { status: 'running' as const, startedAt: LessThan(stuckBefore) },
      ],
      order: { createdAt: 'ASC' },
      take: limit,
    });
  }

  // ---- prompt assembly ---------------------------------------------------

  private async buildPrompts(
    organizationId: string,
    dto: GenerateContentDto,
  ): Promise<{ system: string; user: string }> {
    const profile = await this.getProfile(organizationId, dto.clientId);
    const branding = await this.brandingRepository.findOne({ where: { organizationId } });

    const lines: string[] = [
      'You write social media content for one brand. Return only the post text, with no preamble, numbering or commentary.',
    ];

    if (branding?.productName) lines.push(`Brand: ${branding.productName}.`);
    if (profile.industry) lines.push(`Industry: ${profile.industry}.`);
    if (profile.audience) lines.push(`Audience: ${profile.audience}.`);
    if (profile.brandVoice) lines.push(`Voice: ${profile.brandVoice}`);

    const language = dto.language || profile.languages?.[0];
    if (language) lines.push(`Write in: ${language}.`);

    if (profile.emojiPolicy === 'none') lines.push('Use no emoji.');
    else if (profile.emojiPolicy === 'liberal') lines.push('Emoji are welcome.');
    else lines.push('Use emoji sparingly, at most one or two.');

    if (profile.bannedWords?.length) {
      lines.push(`Never use these words or claims: ${profile.bannedWords.join(', ')}.`);
    }
    // The template shapes the caption as well as the picture. A template that
    // set a caption shape and a hashtag set but only ever affected the image
    // would be three fields that silently did nothing.
    const template = await this.templates.resolve(organizationId, dto.templateId);

    const cta = template?.ctaOverride || profile.defaultCta;
    if (cta) lines.push(`Usual call to action: ${cta}`);
    if (profile.websiteUrl) lines.push(`Website: ${profile.websiteUrl}`);
    if (profile.extraContext) lines.push(profile.extraContext);

    if (template?.captionTemplate) {
      lines.push(`Follow this caption shape: ${template.captionTemplate}`);
    }
    // A single capped platform (Instagram, TikTok) takes only its first few.
    const singlePlatform = dto.platform && dto.platform !== 'all' ? dto.platform.toLowerCase() : null;
    const templateTags = singlePlatform
      ? (template?.hashtags ?? []).slice(0, hashtagLimitFor([singlePlatform]))
      : template?.hashtags ?? [];
    if (templateTags.length) {
      lines.push(`End with these hashtags, exactly as written: ${templateTags.join(' ')}`);
    }

    if (dto.platform === 'all') {
      // One call rather than one per platform: the cost stays predictable, and
      // a model writing all of them together keeps the message consistent
      // across channels instead of drifting between separate runs.
      lines.push(
        'Write a separate version for each platform below. Put the platform name on its own line before each version, and nothing else between them.',
      );
      lines.push(
        Object.entries(PLATFORM_GUIDANCE)
          .map(([name, guidance]) => `${name}: ${guidance}`)
          .join('\n'),
      );
    } else if (dto.platform && PLATFORM_GUIDANCE[dto.platform.toLowerCase()]) {
      lines.push(PLATFORM_GUIDANCE[dto.platform.toLowerCase()]);
    }

    // Signals are best-effort: a slow or empty query must never stop a generation.
    if (dto.categoryId) {
      try {
        const category = await this.categoryRepository.findOne({
          where: { id: dto.categoryId, organizationId },
        });
        if (category) {
          lines.push(
            `This post belongs to the "${category.name}" category${category.description ? `: ${category.description}` : ''}.`,
          );
        }
      } catch {
        /* direction is optional */
      }
    }

    if (profile.usePerformanceSignals) {
      const examples = await this.bestPerformingExamples(organizationId, dto.clientId);
      if (examples.length) {
        lines.push(
          `Posts that did well for this brand before, as a guide to tone rather than text to copy:\n- ${examples.join('\n- ')}`,
        );
      }
    }

    if (profile.useCompetitorSignals) {
      const examples = await this.competitorExamples(organizationId);
      if (examples.length) {
        lines.push(
          `What is working for others in this field. Do not imitate or reuse their wording:\n- ${examples.join('\n- ')}`,
        );
      }
    }

    return { system: lines.join('\n'), user: dto.prompt };
  }

  /**
   * A prompt describing a picture, not a post.
   *
   * The text system prompt must never reach an image model. It opens with
   * "return only the post text" and carries the call to action, so an image
   * model given it renders a caption as a picture — which is exactly what it
   * was asked for, by instructions meant for something else.
   *
   * Brand colours come from the branding record rather than being described in
   * words, and text is forbidden outright: image models mangle lettering, and
   * Devanagari especially. Words belong in the caption, or overlaid afterwards
   * by the video and caption tooling that already exists.
   */
  private async buildImagePrompt(
    organizationId: string,
    dto: GenerateContentDto,
  ): Promise<string> {
    const profile = await this.getProfile(organizationId, dto.clientId);
    const branding = await this.brandingRepository.findOne({ where: { organizationId } });
    const template = await this.templates.resolve(organizationId, dto.templateId);

    const lines: string[] = [];

    // The template's visual style leads, because it is the thing that makes
    // two posts look like they came from the same brand. Without one this
    // falls back to the editorial photograph it always produced.
    const style = template?.visualStyle ?? 'photographic';
    lines.push(`${STYLE_DIRECTION[style] ?? STYLE_DIRECTION.photographic} Subject: ${dto.prompt}`);

    if (template?.subjectGuidance) lines.push(`Usually in frame: ${template.subjectGuidance}.`);
    if (template?.composition) lines.push(`Composition: ${template.composition}.`);
    if (template?.mood) lines.push(`Mood and light: ${template.mood}.`);

    // A template's own palette overrides the organization's, so one kind of
    // post can sit off-palette on purpose without redefining the brand.
    const palette = (template?.palette?.length
      ? template.palette
      : [branding?.primaryColor, branding?.accentColor]
    ).filter(Boolean) as string[];

    const paletteMode = template?.paletteMode ?? 'accent';
    if (palette.length && paletteMode !== 'free') {
      lines.push(
        paletteMode === 'brand'
          ? `Hold the image to these brand colours: ${palette.join(', ')}. They should dominate the frame.`
          : `Work these brand colours in as accents and highlights: ${palette.join(', ')}. The scene itself stays natural.`,
      );
    }

    if (profile.industry) lines.push(`Industry context: ${profile.industry}.`);
    if (template?.negativePrompt) lines.push(`Never include: ${template.negativePrompt}.`);

    // Last, and unambiguous: this is the instruction most often ignored.
    //
    // Text is off unless a template turns it on. Image models still misspell,
    // and a misspelt headline on a brand's post is worse than a plain picture
    // — but a brand whose posts genuinely carry a headline can say so.
    lines.push(
      template?.allowText
        ? `Text is allowed in this image. ${template.textGuidance ?? 'A single short headline, spelled exactly as given, in clean legible type.'} No watermarks, and no text beyond that.`
        : 'Absolutely no text, letters, words, numbers, captions, logos or watermarks anywhere in the image.',
    );

    return lines.join('\n');
  }

  /**
   * Move a generated image into our own storage and return its lasting URL.
   *
   * Handles both shapes providers return: inline base64, and a temporary URL
   * that has to be fetched before it expires. If storing fails the original is
   * returned rather than lost — a short-lived link still beats nothing.
   */
  private async persistImage(
    image: string,
    organizationId: string,
    userId?: string | null,
  ): Promise<string> {
    try {
      let buffer: Buffer;
      let mimeType = 'image/png';

      if (image.startsWith('data:')) {
        const [header, encoded] = image.split(',');
        mimeType = header.slice(5).split(';')[0] || 'image/png';
        buffer = Buffer.from(encoded, 'base64');
      } else {
        const response = await fetch(image);
        if (!response.ok) return image;
        mimeType = response.headers.get('content-type') || 'image/png';
        buffer = Buffer.from(await response.arrayBuffer());
      }

      const extension = mimeType.includes('jpeg') ? '.jpg' : mimeType.includes('webp') ? '.webp' : '.png';
      const stored = await this.media.uploadFile({
        buffer,
        mimetype: mimeType,
        originalname: `ai-generated-${Date.now()}${extension}`,
        size: buffer.length,
      } as any, { organizationId, userId: userId ?? null, source: 'ai' });

      return stored.url;
    } catch (error) {
      this.logger.error(`Could not store a generated image: ${getErrorMessage(error)}`);
      return image;
    }
  }

  /** The brand's own best posts, ranked by the engagement each actually drew. */
  private async bestPerformingExamples(
    organizationId: string,
    clientId?: string,
  ): Promise<string[]> {
    try {
      const posts = await this.postRepository.find({
        where: {
          organizationId,
          status: PostStatus.PUBLISHED,
          ...(clientId ? { clientId } : {}),
        },
        relations: ['platforms'],
        order: { createdAt: 'DESC' },
        take: 30,
      });

      return posts
        .map((post) => ({
          content: (post.content || '').trim(),
          engagement: (post.platforms || []).reduce(
            (total, platform: any) => total + Number(platform?.analytics?.engagement || 0),
            0,
          ),
        }))
        .filter((row) => row.content.length > 0)
        .sort((a, b) => b.engagement - a.engagement)
        .slice(0, 3)
        .map((row) => row.content.slice(0, 280));
    } catch {
      return [];
    }
  }

  private async competitorExamples(organizationId: string): Promise<string[]> {
    try {
      const posts = await this.competitorPostRepository.find({
        where: { organizationId },
        order: { likes: 'DESC' },
        take: 3,
      });

      return posts
        .map((post) => (post.content || '').trim())
        .filter((content) => content.length > 0)
        .map((content) => content.slice(0, 280));
    } catch {
      return [];
    }
  }

  // ---- history and usage -------------------------------------------------

  /**
   * History, without the payloads.
   *
   * `outputs` holds whole images inline until they have been moved to storage,
   * and `resolvedPrompt` is a page of text. Returning either here shipped
   * megabytes to the browser on every page load to render a list of one-line
   * summaries. The full record is one click away through findOne.
   */
  async listGenerations(organizationId: string, limit = 25): Promise<AiGeneration[]> {
    return this.generationRepository.find({
      where: { organizationId },
      order: { createdAt: 'DESC' },
      take: Math.min(100, Math.max(1, limit)),
      select: [
        'id',
        'modality',
        'status',
        'prompt',
        'model',
        'creditsSpent',
        'promptTokens',
        'completionTokens',
        'totalTokens',
        'costUsd',
        'durationMs',
        'errorMessage',
        'platform',
        'createdAt',
      ],
    });
  }

  /**
   * What has been spent, in credits and in tokens.
   *
   * Both, because they answer different questions: credits are what the
   * customer paid, tokens are what it cost us to serve them.
   */
  async usageSummary(organizationId: string, days = 30) {
    const since = new Date(Date.now() - Math.max(1, days) * 24 * 60 * 60 * 1000);

    const rows = await this.generationRepository
      .createQueryBuilder('generation')
      .select('generation.modality', 'modality')
      .addSelect('generation.status', 'status')
      .addSelect('COUNT(*)', 'count')
      .addSelect('COALESCE(SUM(generation.creditsSpent), 0)', 'credits')
      .addSelect('COALESCE(SUM(generation.totalTokens), 0)', 'tokens')
      .where('generation.organizationId = :organizationId', { organizationId })
      .andWhere('generation.createdAt >= :since', { since })
      .groupBy('generation.modality')
      .addGroupBy('generation.status')
      .getRawMany();

    const byModality = rows.map((row) => ({
      modality: row.modality as AiModality,
      status: row.status as string,
      count: Number(row.count) || 0,
      credits: Number(row.credits) || 0,
      tokens: Number(row.tokens) || 0,
    }));

    return {
      days,
      since,
      totals: {
        generations: byModality.reduce((sum, row) => sum + row.count, 0),
        credits: byModality.reduce((sum, row) => sum + row.credits, 0),
        tokens: byModality.reduce((sum, row) => sum + row.tokens, 0),
      },
      byModality,
      pricing: AI_CREDIT_COST,
    };
  }
}

