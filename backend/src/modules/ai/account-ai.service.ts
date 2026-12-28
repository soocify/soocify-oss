import axios from 'axios';
import { publicFetchOptions } from '../../common/utils/public-fetch';
import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  countInlineHashtags,
  hashtagLimitFor,
  limitInlineHashtags,
} from '../../common/constants/hashtag-limits';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Repository } from 'typeorm';
import { SocialAccount } from '../social-accounts/entities/social-account.entity';
import { Post } from '../posts/entities/post.entity';
import { PostPlatform } from '../posts/entities/post-platform.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { Client } from '../clients/entities/client.entity';
import { AiContentProfile } from './entities/ai-content-profile.entity';
import { AiGeneration } from './entities/ai-generation.entity';
import { AiProviderService } from './ai-provider.service';
import { AI_ACTION_COSTS, AiCreditBalanceSummary, AiCreditsService, billingRecord } from './ai-credits.service';
import { TrainAccountAiDto, UpdateAccountAiProfileDto } from './dto/train-account-ai.dto';
import { ComposePostAiDto } from './dto/compose-post-ai.dto';
import { PostStatus } from '../../common/enums';
import { estimateCostUsd } from './ai-model-rates';

export interface SocialAccountAiProfile {
  trainedAt: string | null;
  postsAnalyzed: number;
  summary: string | null;
  brandVoice: string | null;
  tone: string | null;
  audience: string | null;
  industry: string | null;
  captionStyle: string | null;
  emojiPolicy: 'none' | 'sparing' | 'liberal';
  defaultCta: string | null;
  preferredHashtags: string[];
  bannedWords: string[];
  sampleCaptions: string[];
  customInstructions: string | null;
}

export interface ComposePostAiResult {
  title: string | null;
  caption: string;
  hashtags: string[];
  firstComment: string | null;
  mentions: string[];
  perAccountCaptions: Record<string, string>;
  usedVision: boolean;
  historyPostsUsed: number;
  trainedAccountsUsed: string[];
  creditsUsed: number;
  aiCredits: AiCreditBalanceSummary;
}

const PLATFORM_RULES: Record<string, string> = {
  instagram: 'Instagram: engaging opening hook, scannable lines, hashtags fit nicely at the end (max 2,200 chars). Instagram allows at most 5 hashtags per post.',
  facebook: 'Facebook: conversational and clear, 1-3 short paragraphs.',
  tiktok: 'TikTok: punchy, spoken-style short caption with an instant hook. TikTok allows at most 5 hashtags per post.',
  twitter: 'X/Twitter: MUST stay under 280 characters total including hashtags and links. Concise and sharp.',
  linkedin: 'LinkedIn: insightful, authentic professional tone, structured with short readable lines.',
  youtube: 'YouTube: catchy title under 90 characters and an informative description that front-loads key points and hashtags.',
  threads: 'Threads: casual, concise, conversation-starting (max 500 chars).',
  pinterest: 'Pinterest: search-friendly title + descriptive keyword-rich Pin description (max 500 chars).',
  bluesky: 'Bluesky: concise and authentic (MUST stay under 300 chars).',
  mastodon: 'Mastodon: authentic community tone with CamelCase hashtags (max 500 chars).',
  google_business: 'Google Business Profile: local, helpful, clear call-to-action.',
};

const MAX_VISION_IMAGES = 4;
/** Hashtags requested when no target platform caps them. */
const MIN_HASHTAGS = 5;
const MAX_DATA_URL_BYTES = 2.5 * 1024 * 1024;

function defaultAccountProfile(): SocialAccountAiProfile {
  return {
    trainedAt: null,
    postsAnalyzed: 0,
    summary: null,
    brandVoice: null,
    tone: null,
    audience: null,
    industry: null,
    captionStyle: null,
    emojiPolicy: 'sparing',
    defaultCta: null,
    preferredHashtags: [],
    bannedWords: [],
    sampleCaptions: [],
    customInstructions: null,
  };
}

function cleanText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed && trimmed.toLowerCase() !== 'null' ? trimmed : null;
}

function cleanStringList(value: unknown, stripHash = false): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const cleaned = (stripHash ? item.replace(/^#+/, '') : item).trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out;
}

function parseDataUrlImage(dataUrl: string): { mimeType: string; dataBase64: string } | null {
  if (typeof dataUrl !== 'string') return null;
  const match = /^data:(image\/(?:jpeg|jpg|png|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i.exec(
    dataUrl.trim(),
  );
  if (!match) return null;
  const mimeType = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
  const dataBase64 = match[2].replace(/\s+/g, '');
  const approxBytes = Math.floor((dataBase64.length * 3) / 4);
  if (approxBytes === 0 || approxBytes > MAX_DATA_URL_BYTES) return null;
  return { mimeType, dataBase64 };
}

/**
 * Per-social-account AI training and multimodal post composition.
 *
 * Each connected social account maintains its own trained voice profile inside
 * `social_accounts.metadata.aiProfile`, while also drawing on organization and
 * client post history plus the image/video frames attached in the composer.
 */
@Injectable()
export class AccountAiService {
  private readonly logger = new Logger(AccountAiService.name);

  constructor(
    @InjectRepository(SocialAccount)
    private readonly socialAccountRepository: Repository<SocialAccount>,
    @InjectRepository(PostPlatform)
    private readonly postPlatformRepository: Repository<PostPlatform>,
    @InjectRepository(Post)
    private readonly postRepository: Repository<Post>,
    @InjectRepository(Organization)
    private readonly organizationRepository: Repository<Organization>,
    @InjectRepository(Client)
    private readonly clientRepository: Repository<Client>,
    @InjectRepository(AiContentProfile)
    private readonly aiProfileRepository: Repository<AiContentProfile>,
    @InjectRepository(AiGeneration)
    private readonly generationRepository: Repository<AiGeneration>,
    private readonly provider: AiProviderService,
    private readonly aiCredits: AiCreditsService,
  ) {}

  private readAccountProfile(account: SocialAccount): SocialAccountAiProfile {
    const raw = (account.metadata as any)?.aiProfile;
    if (!raw || typeof raw !== 'object') return defaultAccountProfile();
    return {
      ...defaultAccountProfile(),
      ...raw,
      preferredHashtags: cleanStringList(raw.preferredHashtags, true),
      bannedWords: cleanStringList(raw.bannedWords),
      sampleCaptions: cleanStringList(raw.sampleCaptions),
    };
  }

  async getAccountProfile(organizationId: string, accountId: string) {
    const account = await this.socialAccountRepository.findOne({
      where: { id: accountId, organizationId },
    });
    if (!account) {
      throw new NotFoundException('Social account not found');
    }

    const availablePostsCount = await this.postPlatformRepository.count({
      where: { socialAccountId: account.id },
    });

    return {
      accountId: account.id,
      accountName: account.accountName,
      platform: account.platform,
      clientId: account.clientId || null,
      aiProfile: this.readAccountProfile(account),
      availablePostsCount,
      trainCost: AI_ACTION_COSTS.trainAccount,
    };
  }

  async updateAccountProfile(
    organizationId: string,
    accountId: string,
    dto: UpdateAccountAiProfileDto,
  ) {
    const account = await this.socialAccountRepository.findOne({
      where: { id: accountId, organizationId },
    });
    if (!account) {
      throw new NotFoundException('Social account not found');
    }

    const current = this.readAccountProfile(account);
    const updated: SocialAccountAiProfile = {
      ...current,
      ...(dto.summary !== undefined ? { summary: cleanText(dto.summary) } : {}),
      ...(dto.brandVoice !== undefined ? { brandVoice: cleanText(dto.brandVoice) } : {}),
      ...(dto.tone !== undefined ? { tone: cleanText(dto.tone) } : {}),
      ...(dto.audience !== undefined ? { audience: cleanText(dto.audience) } : {}),
      ...(dto.industry !== undefined ? { industry: cleanText(dto.industry) } : {}),
      ...(dto.captionStyle !== undefined ? { captionStyle: cleanText(dto.captionStyle) } : {}),
      ...(dto.emojiPolicy !== undefined ? { emojiPolicy: dto.emojiPolicy } : {}),
      ...(dto.defaultCta !== undefined ? { defaultCta: cleanText(dto.defaultCta) } : {}),
      ...(dto.preferredHashtags !== undefined
        ? { preferredHashtags: cleanStringList(dto.preferredHashtags, true) }
        : {}),
      ...(dto.bannedWords !== undefined ? { bannedWords: cleanStringList(dto.bannedWords) } : {}),
      ...(dto.customInstructions !== undefined
        ? { customInstructions: cleanText(dto.customInstructions) }
        : {}),
      trainedAt: current.trainedAt || new Date().toISOString(),
    };

    const nextMetadata: Record<string, any> = { ...(account.metadata || {}), aiProfile: updated };
    await this.socialAccountRepository.update(account.id, { metadata: nextMetadata as any });

    return {
      accountId: account.id,
      accountName: account.accountName,
      platform: account.platform,
      aiProfile: updated,
    };
  }

  /**
   * Train one specific social account from its own published posts, falling back to
   * client / organization history when the channel is new. Costs `AI_ACTION_COSTS.trainAccount` AI credits.
   */
  async trainAccount(
    organizationId: string,
    userId: string,
    accountId: string,
    dto: TrainAccountAiDto = {},
  ) {
    const cost = AI_ACTION_COSTS.trainAccount;
    await this.aiCredits.assertAffordable(organizationId, cost);

    const account = await this.socialAccountRepository.findOne({
      where: { id: accountId, organizationId },
    });
    if (!account) {
      throw new NotFoundException('Social account not found');
    }

    const [org, client, orgProfile, accountHistory] = await Promise.all([
      this.organizationRepository.findOne({ where: { id: organizationId } }),
      account.clientId
        ? this.clientRepository.findOne({ where: { id: account.clientId, organizationId } })
        : Promise.resolve(null),
      this.aiProfileRepository.findOne({
        where: { organizationId, clientId: account.clientId ? account.clientId : IsNull() },
      }),
      this.collectAccountPosts(account.id, 25),
    ]);

    // Supplement with org/client history when this channel has fewer than 5 published posts.
    const fallbackHistory =
      accountHistory.posts.length < 5
        ? await this.collectOrgOrClientPosts(organizationId, account.clientId || undefined, 15)
        : [];

    const extraSamples = cleanStringList(dto.sampleCaptions);
    const captionSamples = [
      ...extraSamples,
      ...accountHistory.posts.map((p) => p.text),
      ...fallbackHistory.map((p) => p.text),
    ]
      .filter(Boolean)
      .slice(0, 20);

    const hasAnyContext =
      captionSamples.length > 0 ||
      Boolean(dto.notes?.trim()) ||
      Boolean(account.metadata?.biography || account.metadata?.bioDescription) ||
      Boolean(org?.description || client?.notes || orgProfile?.brandVoice);

    if (!hasAnyContext) {
      throw new BadRequestException(
        'Not enough history to train this account yet. Sync or publish a few posts first, or add training notes describing how this account should sound.',
      );
    }

    // Best-effort inline up to 3 recent images from this account's posts so vision learns visual tone too.
    const inlineImages: Array<{ mimeType: string; dataBase64: string }> = [];
    for (const url of accountHistory.imageUrls.slice(0, 3)) {
      const fetched = await this.fetchPublicImageAsBase64(url);
      if (fetched) inlineImages.push(fetched);
    }

    const systemPrompt =
      'You are a social media strategist training an account-specific writing profile. Analyze the channel, organization/client context, and historical posts, and reply with strict JSON only.';

    const userPrompt = [
      `Train an individual AI voice profile for this social media account:`,
      `Platform: ${account.platform}`,
      `Account name: ${account.accountName}`,
      account.metadata?.username ? `Handle: @${account.metadata.username}` : '',
      account.metadata?.biography || account.metadata?.bioDescription
        ? `Account bio: ${account.metadata.biography || account.metadata.bioDescription}`
        : '',
      org ? `Organization: ${org.companyName || org.name}${org.industry ? ` (${org.industry})` : ''}` : '',
      org?.description ? `Organization description: ${org.description}` : '',
      org?.website ? `Organization website: ${org.website}` : '',
      client ? `Client: ${client.companyName || client.name}${client.industry ? ` (${client.industry})` : ''}` : '',
      client?.notes ? `Client notes: ${client.notes}` : '',
      orgProfile?.brandVoice ? `Workspace brand voice: ${orgProfile.brandVoice}` : '',
      orgProfile?.audience ? `Workspace audience: ${orgProfile.audience}` : '',
      dto.notes?.trim() ? `User training instructions for this specific account: ${dto.notes.trim()}` : '',
      captionSamples.length
        ? `\nHistorical posts (top-performing & recent):\n${captionSamples.map((c, i) => `${i + 1}. ${c}`).join('\n')}`
        : '',
      '',
      'Return ONLY a JSON object with this exact shape:',
      '{',
      '  "summary": "1-2 sentences describing what makes this specific account distinct",',
      '  "brandVoice": "concrete writing voice guidelines for this account",',
      '  "tone": "3-5 adjectives describing tone (e.g. warm, witty, concise)",',
      '  "audience": "who follows and engages with this specific account",',
      '  "industry": "short industry/niche label",',
      '  "captionStyle": "how captions are structured on this account (hook, length, line breaks, storytelling)",',
      '  "emojiPolicy": "one of: none, sparing, liberal",',
      '  "defaultCta": "typical call to action used on this account, or null",',
      '  "preferredHashtags": ["tagWithoutHash1", "tagWithoutHash2"],',
      '  "bannedWords": ["words or cliches to avoid"]',
      '}',
    ]
      .filter(Boolean)
      .join('\n');

    const startedAt = Date.now();
    const result = await this.provider.generateMultimodalJson<Record<string, any>>(
      systemPrompt,
      userPrompt,
      inlineImages,
    );
    const parsed = result.value || {};
    const existing = this.readAccountProfile(account);

    const emojiRaw = cleanText(parsed.emojiPolicy)?.toLowerCase();
    const emojiPolicy: 'none' | 'sparing' | 'liberal' =
      emojiRaw === 'none' || emojiRaw === 'liberal' || emojiRaw === 'sparing'
        ? emojiRaw
        : existing.emojiPolicy;

    const aiProfile: SocialAccountAiProfile = {
      trainedAt: new Date().toISOString(),
      postsAnalyzed: accountHistory.posts.length + fallbackHistory.length + extraSamples.length,
      summary: cleanText(parsed.summary) ?? existing.summary,
      brandVoice: cleanText(parsed.brandVoice) ?? existing.brandVoice,
      tone: cleanText(parsed.tone) ?? existing.tone,
      audience: cleanText(parsed.audience) ?? existing.audience,
      industry: cleanText(parsed.industry) ?? existing.industry,
      captionStyle: cleanText(parsed.captionStyle) ?? existing.captionStyle,
      emojiPolicy,
      defaultCta: cleanText(parsed.defaultCta) ?? existing.defaultCta,
      preferredHashtags: cleanStringList(parsed.preferredHashtags, true).slice(0, 15),
      bannedWords: cleanStringList(parsed.bannedWords).slice(0, 15),
      sampleCaptions: captionSamples.slice(0, 5).map((s) => s.slice(0, 260)),
      customInstructions: dto.notes?.trim() ? dto.notes.trim() : existing.customInstructions,
    };

    const nextMetadata: Record<string, any> = { ...(account.metadata || {}), aiProfile };
    await this.socialAccountRepository.update(account.id, { metadata: nextMetadata as any });

    const aiCredits = await this.aiCredits.spend(organizationId, cost);

    // Record in AI generation history for transparency.
    await this.generationRepository
      .save(
        this.generationRepository.create({
          organizationId,
          userId,
          modality: 'text',
          status: 'succeeded',
          prompt: `Train AI profile for ${account.platform} account ${account.accountName}`,
          platform: account.platform,
          model: result.model,
          outputs: [aiProfile.summary || aiProfile.brandVoice || 'Account trained'],
          creditsSpent: cost,
          promptTokens: result.usage?.promptTokens ?? null,
          completionTokens: result.usage?.completionTokens ?? null,
          totalTokens: result.usage?.totalTokens ?? null,
          costUsd: estimateCostUsd({
            modality: 'text',
            model: result.model,
            promptTokens: result.usage?.promptTokens ?? null,
            completionTokens: result.usage?.completionTokens ?? null,
            outputCount: 1,
          }),
          durationMs: Date.now() - startedAt,
          finishedAt: new Date(),
          params: { kind: 'train_account', socialAccountId: account.id, billing: billingRecord(aiCredits.charge) },
        }),
      )
      .catch(() => undefined);

    return {
      accountId: account.id,
      accountName: account.accountName,
      platform: account.platform,
      aiProfile,
      postsAnalyzed: aiProfile.postsAnalyzed,
      creditsUsed: cost,
      aiCredits,
    };
  }

  /**
   * Generate caption, title, hashtags, first comment, and per-account tailored captions
   * based on organization/client history, each selected account's individual training,
   * and the attached image or video frames.
   */
  async composePost(
    organizationId: string,
    userId: string,
    dto: ComposePostAiDto,
  ): Promise<ComposePostAiResult> {
    const cost = AI_ACTION_COSTS.compose;
    await this.aiCredits.assertAffordable(organizationId, cost);

    const accountIds = Array.from(new Set(dto.socialAccountIds || []));
    const accounts = accountIds.length
      ? await this.socialAccountRepository.find({
          where: { id: In(accountIds), organizationId },
        })
      : [];

    // Infer clientId from selected accounts when all selected accounts share one client.
    const inferredClientIds = Array.from(
      new Set(accounts.map((a) => a.clientId).filter(Boolean)),
    );
    const effectiveClientId =
      dto.clientId || (inferredClientIds.length === 1 ? inferredClientIds[0] : undefined);

    const [org, client, orgProfile, orgHistory] = await Promise.all([
      this.organizationRepository.findOne({ where: { id: organizationId } }),
      effectiveClientId
        ? this.clientRepository.findOne({ where: { id: effectiveClientId, organizationId } })
        : Promise.resolve(null),
      this.aiProfileRepository.findOne({
        where: { organizationId, clientId: effectiveClientId ? effectiveClientId : IsNull() },
      }),
      this.collectOrgOrClientPosts(organizationId, effectiveClientId, 12),
    ]);

    // Also pull recent post history per selected social account so every channel's voice is grounded.
    const perAccountHistories = await Promise.all(
      accounts.slice(0, 6).map(async (account) => ({
        account,
        aiProfile: this.readAccountProfile(account),
        history: await this.collectAccountPosts(account.id, 6),
      })),
    );

    // Collect multimodal visual inputs: uploaded images or video frames from browser + optional hosted URLs.
    const visionImages: Array<{ mimeType: string; dataBase64: string }> = [];
    for (const rawDataUrl of (dto.mediaImages || []).slice(0, MAX_VISION_IMAGES)) {
      const parsed = parseDataUrlImage(rawDataUrl);
      if (parsed) visionImages.push(parsed);
    }
    if (visionImages.length < MAX_VISION_IMAGES && dto.mediaUrls?.length) {
      for (const url of dto.mediaUrls.slice(0, MAX_VISION_IMAGES - visionImages.length)) {
        const fetched = await this.fetchPublicImageAsBase64(url);
        if (fetched) visionImages.push(fetched);
      }
    }

    const mode = dto.mode || 'generate';
    const modeDirective: Record<string, string> = {
      generate: 'Write a fresh, authentic, high-performing post from scratch.',
      rephrase:
        'Rephrase the current caption using completely fresh wording and a new angle while keeping the same meaning and key facts.',
      improve:
        'Polish and strengthen the existing caption for clarity, flow, and impact while preserving its core message.',
      shorten:
        'Significantly shorten and tighten the current caption into a crisp, punchy version without losing the main hook.',
      elaborate:
        'Elaborate and expand on the current caption with richer storytelling, helpful context, vivid details, and a natural call to action.',
      engaging:
        'Rewrite with a stronger scroll-stopping opening hook, conversational rhythm, and a question/CTA that invites comments and shares.',
      professional:
        'Rewrite in a polished, credible, professional business tone while still sounding human and natural.',
      casual:
        'Rewrite in a relaxed, friendly, everyday conversational tone like talking directly to a friend.',
      hashtags:
        'Keep the current caption text essentially intact (return it in "caption"), and generate a strong, fresh set of targeted, high-reach on-brand hashtags and a helpful first comment.',
    };

    const captionType = dto.captionType || 'auto';
    const captionTypeDirective: Record<string, string> = {
      auto: 'Match the natural caption style learned from this brand and account history.',
      storytelling: 'Caption style: Storytelling — open with a vivid moment or relatable mini-story that builds emotion and lands on a takeaway.',
      promotional: 'Caption style: Promotional / Sales — clearly highlight the offer, product, or benefit with an irresistible, non-spammy call to action.',
      educational: 'Caption style: Educational / Tips — share practical value, bite-sized tips, or a clear how-to readers want to save.',
      funny: 'Caption style: Funny / Relatable — light, witty, playful humor that feels authentic and shareable.',
      engagement: 'Caption style: Engagement / Question — spark discussion with a relatable observation and an easy-to-answer question for comments.',
      announcement: 'Caption style: Announcement / Launch — crisp, exciting news hook explaining what is new and why it matters.',
      minimal: 'Caption style: Short & Punchy — ultra-concise 1–2 memorable lines that let the visual do the talking.',
    };

    const trainedAccountsUsed = perAccountHistories
      .filter(({ aiProfile }) => Boolean(aiProfile.trainedAt || aiProfile.brandVoice || aiProfile.customInstructions))
      .map(({ account }) => account.accountName);

    const accountBlocks = perAccountHistories.map(({ account, aiProfile, history }) => {
      const bits = [
        `- Account ID "${account.id}" (${account.platform} · ${account.accountName}):`,
        PLATFORM_RULES[account.platform] ? `  Platform rule: ${PLATFORM_RULES[account.platform]}` : '',
        aiProfile.brandVoice ? `  Trained voice: ${aiProfile.brandVoice}` : '',
        aiProfile.tone ? `  Tone: ${aiProfile.tone}` : '',
        aiProfile.audience ? `  Audience: ${aiProfile.audience}` : '',
        aiProfile.captionStyle ? `  Caption style: ${aiProfile.captionStyle}` : '',
        aiProfile.emojiPolicy ? `  Emoji policy: ${aiProfile.emojiPolicy}` : '',
        aiProfile.defaultCta ? `  Usual CTA: ${aiProfile.defaultCta}` : '',
        aiProfile.preferredHashtags.length
          ? `  Account preferred hashtags: ${aiProfile.preferredHashtags.map((t) => `#${t}`).join(' ')}`
          : '',
        aiProfile.bannedWords.length ? `  Avoid: ${aiProfile.bannedWords.join(', ')}` : '',
        aiProfile.customInstructions ? `  Custom instructions: ${aiProfile.customInstructions}` : '',
        history.posts.length
          ? `  Recent posts on this account:\n${history.posts
              .slice(0, 4)
              .map((p, idx) => `    ${idx + 1}. ${p.text}`)
              .join('\n')}`
          : '',
      ].filter(Boolean);
      return bits.join('\n');
    });

    const wantPerAccount = dto.tailorPerAccount !== false && accounts.length > 1;
    // The hashtags array goes on every target, so it fits the tightest platform.
    const maxHashtags = hashtagLimitFor(accounts.map((a) => a.platform));
    const hashtagAsk =
      maxHashtags > MIN_HASHTAGS ? `${MIN_HASHTAGS} to ${maxHashtags}` : `3 to ${maxHashtags}`;
    const isVideoMedia =
      dto.mediaMeta?.kind === 'video' ||
      dto.contentType === 'video' ||
      dto.contentType === 'reel';

    const systemPrompt = [
      'You are an expert social media copywriter working inside Soocify.',
      'Write natural, human, on-brand social posts tailored to the brand history, each account\'s individual AI training, and the actual visual content of any attached image(s) or video frames.',
      'Never use generic AI filler ("In today\'s fast-paced world", "Elevate your...", "Dive into..."). Sound like the brand actually sounds in its past posts.',
      'Reply with STRICT JSON only — no markdown fences, no commentary.',
    ].join(' ');

    const userPrompt = [
      `Task: ${modeDirective[mode] || modeDirective.generate}`,
      captionTypeDirective[captionType] || captionTypeDirective.auto,
      dto.contentType ? `Post format: ${dto.contentType}` : '',
      dto.prompt?.trim() ? `User's topic / notes: ${dto.prompt.trim()}` : '',
      dto.existingCaption?.trim() ? `Current caption draft:\n${dto.existingCaption.trim()}` : '',
      visionImages.length > 0
        ? isVideoMedia
          ? `Attached visual context: ${visionImages.length} frame(s) captured from the user's video${dto.mediaMeta?.durationSeconds ? ` (${Math.round(dto.mediaMeta.durationSeconds)}s long)` : ''}${dto.mediaMeta?.fileName ? `, file "${dto.mediaMeta.fileName}"` : ''}. Observe the actual people, setting, mood, and action in these frames and ground the caption and hashtags in what is really shown.`
          : `Attached visual context: ${visionImages.length} image(s) for this post${dto.mediaMeta?.fileName ? ` ("${dto.mediaMeta.fileName}")` : ''}. Ground the caption, title, and hashtags in what is actually visible in the image(s).`
        : dto.mediaMeta?.fileName
          ? `Media attached: ${dto.mediaMeta.kind || dto.contentType || 'media'} ("${dto.mediaMeta.fileName}")`
          : '',
      '',
      '=== Organization & Client Context ===',
      org ? `Organization: ${org.companyName || org.name}${org.industry ? ` (${org.industry})` : ''}` : '',
      org?.description ? `About: ${org.description}` : '',
      org?.website ? `Website: ${org.website}` : '',
      client ? `Client: ${client.companyName || client.name}${client.industry ? ` (${client.industry})` : ''}` : '',
      client?.website ? `Client website: ${client.website}` : '',
      client?.notes ? `Client notes: ${client.notes}` : '',
      orgProfile?.brandVoice ? `Brand voice: ${orgProfile.brandVoice}` : '',
      orgProfile?.audience ? `Audience: ${orgProfile.audience}` : '',
      orgProfile?.languages?.length ? `Languages: ${orgProfile.languages.join(', ')}` : '',
      orgProfile?.defaultCta ? `Default CTA: ${orgProfile.defaultCta}` : '',
      orgProfile?.bannedWords?.length ? `Banned words: ${orgProfile.bannedWords.join(', ')}` : '',
      orgProfile?.extraContext ? `Extra brand context: ${orgProfile.extraContext}` : '',
      orgHistory.length
        ? `\nTop & recent published posts from this organization/client (match this authentic voice and style without copying verbatim):\n${orgHistory
            .slice(0, 6)
            .map((p, idx) => `${idx + 1}. ${p.text}`)
            .join('\n')}`
        : '',
      accountBlocks.length
        ? `\n=== Target Social Accounts (each trained individually) ===\n${accountBlocks.join('\n\n')}`
        : '',
      '',
      'Return ONLY a JSON object with this exact shape:',
      '{',
      '  "title": "concise engaging title under 85 chars (especially useful for YouTube/Pinterest/LinkedIn)",',
      '  "caption": "the main ready-to-post caption (do NOT dump raw hashtags here since hashtags go in the hashtags array, unless naturally inline)",',
      `  "hashtags": ["${hashtagAsk} relevant on-brand hashtags without leading # (HARD LIMIT: never more than ${maxHashtags}, they are added to every platform)"],`,
      '  "firstComment": "optional short engaging first comment or CTA question, or null",',
      '  "mentions": ["optional @handles only if relevant from history/prompt, otherwise empty array"],',
      wantPerAccount
        ? `  "perAccountCaptions": { ${accounts.map((a) => `"${a.id}": "caption tailored specifically for ${a.platform} (${a.accountName}) matching its trained voice & character limit, with NO hashtags (they come from the hashtags array)"`).join(', ')} }`
        : '  "perAccountCaptions": {}',
      '}',
    ]
      .filter(Boolean)
      .join('\n');

    const startedAt = Date.now();
    const result = await this.provider.generateMultimodalJson<Record<string, any>>(
      systemPrompt,
      userPrompt,
      visionImages,
    );
    const parsed = result.value || {};

    // Inline hashtags count towards a platform's cap alongside the hashtags array.
    const rawCaption = cleanText(parsed.caption) || dto.existingCaption?.trim() || '';
    const caption = limitInlineHashtags(rawCaption, maxHashtags);
    if (!caption) {
      throw new BadRequestException('AI did not return a caption. Please try again with a brief note.');
    }

    const title = cleanText(parsed.title);
    const hashtags = cleanStringList(parsed.hashtags, true).slice(
      0,
      Math.max(0, maxHashtags - countInlineHashtags(caption)),
    );
    const firstComment = cleanText(parsed.firstComment);
    const mentions = cleanStringList(parsed.mentions).map((m) =>
      m.startsWith('@') ? m : `@${m.replace(/^@+/, '')}`,
    );

    const perAccountCaptions: Record<string, string> = {};
    if (wantPerAccount && parsed.perAccountCaptions && typeof parsed.perAccountCaptions === 'object') {
      for (const account of accounts) {
        // This account's own cap, less what the shared hashtags array already uses.
        const allowance = Math.max(
          0,
          hashtagLimitFor([account.platform]) - hashtags.length,
        );
        const text = limitInlineHashtags(
          cleanText(parsed.perAccountCaptions[account.id]) ?? '',
          allowance,
        );
        if (text && text !== caption) {
          perAccountCaptions[account.id] = text;
        }
      }
    }

    const aiCredits = await this.aiCredits.spend(organizationId, cost);

    const historyPostsUsed =
      orgHistory.length +
      perAccountHistories.reduce((sum, item) => sum + item.history.posts.length, 0);

    await this.generationRepository
      .save(
        this.generationRepository.create({
          organizationId,
          userId,
          modality: 'text',
          status: 'succeeded',
          prompt: dto.prompt?.trim() || `AI compose (${dto.contentType || 'post'})`,
          platform: accounts.length === 1 ? accounts[0].platform : accounts.length > 1 ? 'all' : null,
          model: result.model,
          outputs: [caption],
          creditsSpent: cost,
          promptTokens: result.usage?.promptTokens ?? null,
          completionTokens: result.usage?.completionTokens ?? null,
          totalTokens: result.usage?.totalTokens ?? null,
          costUsd: estimateCostUsd({
            modality: 'text',
            model: result.model,
            promptTokens: result.usage?.promptTokens ?? null,
            completionTokens: result.usage?.completionTokens ?? null,
            outputCount: 1,
          }),
          durationMs: Date.now() - startedAt,
          finishedAt: new Date(),
          params: {
            kind: 'compose_post',
            mode: dto.mode || 'generate',
            // The whole result, so it can be found and reused later from the history.
            result: { title, caption, hashtags, firstComment, mentions, perAccountCaptions },
            contentType: dto.contentType || null,
            socialAccountIds: accountIds,
            usedVision: result.usedVision,
            framesAnalyzed: visionImages.length,
            billing: billingRecord(aiCredits.charge),
          },
        }),
      )
      .catch(() => undefined);

    return {
      title,
      caption,
      hashtags,
      firstComment,
      mentions,
      perAccountCaptions,
      usedVision: result.usedVision,
      historyPostsUsed,
      trainedAccountsUsed,
      creditsUsed: cost,
      aiCredits,
    };
  }

  /**
   * Past AI compose results (caption, title, hashtags, first comment), newest
   * first, for the composer's history panel. `q` matches the prompt or caption.
   */
  async composeHistory(organizationId: string, limit = 30, q?: string, offset = 0) {
    const query = this.generationRepository
      .createQueryBuilder('g')
      .where('g.organizationId = :organizationId', { organizationId })
      .andWhere(`g.params->>'kind' = 'compose_post'`)
      .andWhere(`g.status = 'succeeded'`)
      .andWhere(`COALESCE(g.params->>'hidden', 'false') <> 'true'`)
      .orderBy('g.createdAt', 'DESC')
      .take(Math.min(Math.max(limit, 1), 100))
      .skip(Math.max(offset, 0));
    if (q?.trim()) {
      query.andWhere(
        `(g.prompt ILIKE :q OR g.params->'result'->>'caption' ILIKE :q OR g.params->'result'->>'title' ILIKE :q OR g.outputs::text ILIKE :q)`,
        { q: `%${q.trim().replace(/[%_\\]/g, (c) => '\\' + c)}%` },
      );
    }
    const rows = await query.getMany();
    return rows.map((row) => {
      const result = (row.params?.result ?? {}) as Record<string, any>;
      return {
        id: row.id,
        createdAt: row.createdAt,
        prompt: row.prompt,
        mode: row.params?.mode ?? 'generate',
        contentType: row.params?.contentType ?? null,
        platform: row.platform,
        // Older entries kept only the caption.
        caption: result.caption ?? (Array.isArray(row.outputs) ? row.outputs[0] : '') ?? '',
        title: result.title ?? null,
        hashtags: Array.isArray(result.hashtags) ? result.hashtags : [],
        firstComment: result.firstComment ?? null,
        mentions: Array.isArray(result.mentions) ? result.mentions : [],
        perAccountCaptions: result.perAccountCaptions ?? {},
      };
    });
  }

  /** Removes an entry from the history; the usage record behind it stays for billing. */
  async hideComposeHistory(organizationId: string, id: string) {
    const result = await this.generationRepository.query(
      `UPDATE ai_generations SET params = COALESCE(params, '{}'::jsonb) || '{"hidden": true}'::jsonb
        WHERE id = $1 AND organization_id = $2 AND params->>'kind' = 'compose_post'`,
      [id, organizationId],
    );
    const affected = Array.isArray(result) ? result[1] : 0;
    if (!affected) throw new NotFoundException('History entry not found');
    return { hidden: true, id };
  }

  private async collectAccountPosts(
    socialAccountId: string,
    limit: number,
  ): Promise<{ posts: Array<{ text: string; engagement: number }>; imageUrls: string[] }> {
    try {
      const rows = await this.postPlatformRepository.find({
        where: { socialAccountId },
        relations: ['post'],
        order: { publishedAt: 'DESC', createdAt: 'DESC' },
        take: Math.max(limit * 2, 30),
      });

      const items = rows
        .filter((row) => row.post)
        .map((row) => {
          const text = (row.platformSpecificContent || row.post.content || row.post.title || '').trim();
          const engagement =
            Number(row.analytics?.engagement || 0) +
            Number(row.analytics?.likes || 0) +
            Number(row.analytics?.comments || 0) * 2;
          const thumb =
            row.post.metadata?.thumbnailUrl ||
            (row.post.mediaUrls || []).find(
              (u) => typeof u === 'string' && u.startsWith('http') && !/\.(mp4|mov|m4v|webm|avi|mkv)(\?|$)/i.test(u),
            );
          return { text: text.slice(0, 320), engagement, thumb };
        })
        .filter((item) => item.text.length > 0);

      // Mix top-performing + most recent so the model learns both what works and current voice.
      const topByEngagement = [...items].sort((a, b) => b.engagement - a.engagement);
      const seen = new Set<string>();
      const picked: Array<{ text: string; engagement: number }> = [];
      for (const candidate of [...topByEngagement.slice(0, Math.ceil(limit / 2)), ...items]) {
        if (picked.length >= limit) break;
        if (seen.has(candidate.text)) continue;
        seen.add(candidate.text);
        picked.push({ text: candidate.text, engagement: candidate.engagement });
      }

      const imageUrls = Array.from(
        new Set(items.map((i) => i.thumb).filter((u): u is string => Boolean(u))),
      ).slice(0, 4);

      return { posts: picked, imageUrls };
    } catch (error) {
      this.logger.warn(`Failed reading post history for account ${socialAccountId}: ${String(error)}`);
      return { posts: [], imageUrls: [] };
    }
  }

  private async collectOrgOrClientPosts(
    organizationId: string,
    clientId?: string,
    limit = 12,
  ): Promise<Array<{ text: string; engagement: number }>> {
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

      const items = posts
        .map((post) => {
          const base = (post.content || post.title || '').trim();
          const tags = Array.isArray(post.hashtags) && post.hashtags.length
            ? ` [${post.hashtags.slice(0, 6).map((h) => `#${String(h).replace(/^#+/, '')}`).join(' ')}]`
            : '';
          const engagement = (post.platforms || []).reduce(
            (sum, p: any) => sum + Number(p?.analytics?.engagement || 0),
            0,
          );
          return { text: `${base.slice(0, 280)}${tags}`.trim(), engagement };
        })
        .filter((row) => row.text.length > 0);

      return items
        .sort((a, b) => b.engagement - a.engagement)
        .slice(0, limit);
    } catch {
      return [];
    }
  }

  private async fetchPublicImageAsBase64(
    url: string,
  ): Promise<{ mimeType: string; dataBase64: string } | null> {
    try {
      const res = await axios.get<ArrayBuffer>(url, {
        ...publicFetchOptions(url),
        responseType: 'arraybuffer',
        timeout: 8000,
        maxContentLength: MAX_DATA_URL_BYTES,
        headers: { 'User-Agent': 'Soocify/1.0 (+ai-compose)' },
      });
      if (res.status < 200 || res.status >= 300) return null;
      const mimeType = String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (!mimeType.startsWith('image/') || mimeType === 'image/svg+xml') return null;
      const buf = Buffer.from(res.data);
      if (buf.length === 0 || buf.length > MAX_DATA_URL_BYTES) return null;
      return { mimeType, dataBase64: buf.toString('base64') };
    } catch {
      return null;
    }
  }
}
