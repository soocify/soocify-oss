import { PublishedPostEditorService } from '../posts/services/published-post-editor.service';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Organization } from '../organizations/entities/organization.entity';
import { BadRequestException, Injectable, Logger, ForbiddenException } from '@nestjs/common';
import { PostsService } from '../posts/posts.service';
import { ContentCategoriesService } from '../content-categories/content-categories.service';
import { LinksService } from '../links/links.service';
import { SocialAccountsService } from '../social-accounts/social-accounts.service';
import { AdsService } from '../ads/ads.service';
import { AnalyticsService } from '../analytics/analytics.service';
import { CompetitorsService } from '../competitors/competitors.service';
import { ContentPlanService } from '../posts/content-plan.service';
import { PostStatus } from '../../common/enums';
import { ContentGenerationService } from '../ai/content-generation.service';
import { AiGenerationWorker } from '../ai/ai-generation.worker';
import { GenerateContentDto } from '../ai/dto/generate-content.dto';
import { MediaService } from '../media/media.service';
import { extensionFor, fromBase64, fromUrl, MCP_MAX_UPLOAD_BYTES } from './mcp-media';
import { MCP_TOOLS } from './mcp-tools';
import { DiscordService } from '../discord/discord.service';

/** What an authenticated MCP call knows about who is asking. */
export interface McpCaller {
  organizationId: string;
  /** Scopes the API key was granted. */
  scopes: string[];
  /** Stands in as the author of anything the key creates. */
  createdById: string;
  /** The key itself, so ad actions are logged against the assistant that took them. */
  apiKeyId?: string;
  apiKeyName?: string;
}

/**
 * Runs the tools an MCP client asks for.
 *
 * Every tool is a call into a service the product already uses, so an agent can
 * only do things the application itself can do, to the organization the key
 * belongs to. Scopes are checked per tool rather than per route: one endpoint
 * serves every tool, so the route-level decorator the public API uses cannot
 * tell them apart.
 */
@Injectable()
export class McpService {
  private readonly logger = new Logger(McpService.name);

  constructor(
    private readonly postsService: PostsService,
    private readonly publishedEditor: PublishedPostEditorService,
    private readonly categoriesService: ContentCategoriesService,
    private readonly linksService: LinksService,
    private readonly socialAccountsService: SocialAccountsService,
    private readonly adsService: AdsService,
    private readonly analyticsService: AnalyticsService,
    private readonly competitorsService: CompetitorsService,
    private readonly contentPlanService: ContentPlanService,
    private readonly generationService: ContentGenerationService,
    private readonly generationWorker: AiGenerationWorker,
    private readonly mediaService: MediaService,
    @InjectRepository(Organization)
    private readonly organizationRepository: Repository<Organization>,
    private readonly discordService: DiscordService,
  ) {}

  /**
   * How long a generate tool holds its answer hoping the job finishes.
   *
   * Captions and most images are done well inside it, which saves the client a
   * round of polling; a video never is, and comes back queued with its id.
   * Kept short of the timeouts MCP clients put on a single call.
   */
  private static readonly GENERATION_WAIT_MS = 25_000;

  listTools() {
    return MCP_TOOLS.map(({ name, description, inputSchema }) => ({
      name,
      description,
      inputSchema,
    }));
  }

  async callTool(name: string, args: Record<string, any>, caller: McpCaller): Promise<unknown> {
    const tool = MCP_TOOLS.find((entry) => entry.name === name);

    if (!tool) {
      throw new Error(`Unknown tool: ${name}`);
    }

    this.assertScope(tool.scope, caller);

    switch (name) {
      case 'list_social_accounts': {
        const accounts = await this.socialAccountsService.getAccountsByOrganization(
          caller.organizationId,
        );
        // Only what an agent needs to choose one. Tokens never leave the server.
        return accounts.map((account: any) => ({
          id: account.id,
          platform: account.platform,
          accountName: account.accountName,
          isActive: account.isActive,
          followerCount: account.followerCount,
        }));
      }

      case 'get_workspace': {
        const organization = await this.organizationRepository.findOne({
          where: { id: caller.organizationId },
          select: ['id', 'name', 'timezone'],
        });
        const timezone = organization?.timezone || 'UTC';
        return {
          name: organization?.name,
          timezone,
          localTime: new Date().toLocaleString('en-GB', { timeZone: timezone, dateStyle: 'full', timeStyle: 'short' }),
          note: 'Times sent without an offset are scheduled in this timezone. The workspace owner can change it in Settings.',
        };
      }

      case 'get_published_post':
        return this.publishedEditor.options(args.postId, caller.organizationId);

      case 'edit_published_post':
        return this.publishedEditor.edit(args.postId, args.postPlatformId, caller.organizationId, {
          text: args.text,
          title: args.title,
          link: args.link,
        });

      case 'list_posts':
        return this.postsService.getPostsByStatus(
          caller.organizationId,
          (args.status as PostStatus) || PostStatus.SCHEDULED,
        );

      case 'create_post':
        // Draft only. Nothing an agent writes reaches a real account without a
        // person choosing to send it.
        return this.postsService.createPost(caller.organizationId, caller.createdById, {
          content: args.content,
          title: args.title,
          mediaUrls: args.mediaUrls,
          linkUrl: args.linkUrl,
          firstComment: args.firstComment,
          categoryId: args.categoryId,
          socialAccountIds: args.socialAccountIds,
        } as any);

      case 'list_categories':
        return this.categoriesService.findAll(caller.organizationId);

      case 'queue_post':
        return this.categoriesService.addPost(
          caller.organizationId,
          args.categoryId,
          args.postId,
          args.expiresAt,
        );

      case 'schedule_post':
        // The one tool that arms something. It still respects the
        // organization's approval setting: where approval is required and the
        // key's author cannot publish, this lands as pending rather than armed.
        return this.postsService.schedulePost(caller.organizationId, caller.createdById, {
          title: args.title || '',
          content: args.content,
          scheduledFor: args.scheduledFor,
          platforms: args.platforms,
          mediaUrls: args.mediaUrls,
          timezone: args.timezone,
        } as any);

      case 'get_analytics':
        return this.analyticsService.getAnalytics(caller.organizationId, {
          startDate: args.startDate ? new Date(args.startDate) : undefined,
          endDate: args.endDate ? new Date(args.endDate) : undefined,
          socialAccountId: args.socialAccountId,
        });

      case 'get_post_analytics':
        return this.analyticsService.getPostAnalytics(args.postId, caller.organizationId);

      case 'list_competitors':
        return this.competitorsService.list(caller.organizationId);

      case 'get_competitor_posts':
        return this.competitorsService.getPosts(
          args.competitorId,
          caller.organizationId,
          args.days ?? 30,
        );

      case 'list_content_plans':
        return this.contentPlanService.getContentPlans(
          caller.organizationId,
          args.startDate ? new Date(args.startDate) : undefined,
          args.endDate ? new Date(args.endDate) : undefined,
          undefined,
          args.isFulfilled,
        );

      case 'create_content_plan':
        return this.contentPlanService.createContentPlan(
          caller.organizationId,
          caller.createdById,
          {
            plannedDate: args.plannedDate,
            title: args.title,
            description: args.description,
            platforms: args.platforms,
            timezone: args.timezone,
          },
        );

      // Ads: an assistant may build, launch and change budgets, but every step
      // that can start or raise spending goes through the workspace's spend
      // limits in AdsService, and is logged against this key.
      case 'list_ad_platforms': {
        const others = await this.adsService.listAdPlatforms(caller.organizationId);
        return [
          { platform: 'meta', name: 'Meta (Facebook + Instagram)', connected: 'uses the Facebook page connection' },
          ...others.map((p) => ({
            platform: p.platform,
            name: p.name,
            connected: p.connected,
            ...(p.connected ? {} : { howToConnect: p.available ? 'A person connects it on the Ads page in Soocify.' : 'Not set up on this Soocify server yet.' }),
          })),
        ];
      }

      case 'list_ad_accounts':
        return !args.platform || args.platform === 'meta'
          ? this.adsService.listAdAccounts(caller.organizationId)
          : this.adsService.networkAccounts(caller.organizationId, args.platform);

      case 'list_ad_campaigns':
        return !args.platform || args.platform === 'meta'
          ? this.adsService.listCampaigns(caller.organizationId, args.adAccountId, args.datePreset)
          : this.adsService.networkCampaigns(caller.organizationId, args.platform, args.adAccountId, args.datePreset);

      case 'search_ad_locations':
        return this.adsService.networkLocations(caller.organizationId, args.platform, args.adAccountId, args.query);

      case 'create_platform_ad_campaign': {
        const { platform, ...input } = args;
        return this.adsService.createNetworkCampaign(caller.organizationId, this.adActor(caller), platform, input as any);
      }

      case 'get_ad_spend_limits': {
        const settings = await this.adsService.getSettings(caller.organizationId);
        return {
          currency: settings.currency,
          dailyLimit: settings.dailyLimit,
          monthlyLimit: settings.monthlyLimit,
          maxCampaignDailyBudget: settings.maxCampaignDailyBudget,
          aiMayLaunch: settings.aiMayLaunch,
          note:
            settings.dailyLimit === null
              ? 'No daily limit is set, so AI assistants can build campaigns but not launch them. A person sets limits in Soocify under Ads.'
              : 'Launches and budget increases that would go over these limits are refused.',
        };
      }

      case 'search_ad_targeting':
        return this.adsService.searchTargeting(caller.organizationId, args.type, args.query);

      case 'create_ad_campaign':
        return this.adsService.createCampaign(caller.organizationId, this.adActor(caller), args as any);

      case 'launch_ad_campaign':
        if (args.platform && args.platform !== 'meta') {
          return this.adsService.launchNetworkCampaign(caller.organizationId, this.adActor(caller), args.platform, this.requireAccount(args), args.campaignId);
        }
        return this.adsService.launchCampaign(caller.organizationId, this.adActor(caller), args.campaignId);

      case 'pause_ad_campaign':
        if (args.platform && args.platform !== 'meta') {
          return this.adsService.pauseNetworkCampaign(caller.organizationId, this.adActor(caller), args.platform, this.requireAccount(args), args.campaignId);
        }
        return this.adsService.pauseCampaign(caller.organizationId, this.adActor(caller), args.campaignId);

      case 'update_ad_budget':
        if (args.platform && args.platform !== 'meta') {
          return this.adsService.updateNetworkBudget(
            caller.organizationId, this.adActor(caller), args.platform, this.requireAccount(args), args.campaignId, Number(args.dailyBudget),
          );
        }
        return this.adsService.updateBudget(caller.organizationId, this.adActor(caller), args.campaignId, {
          dailyBudget: args.dailyBudget,
          lifetimeBudget: args.lifetimeBudget,
        });

      case 'get_ad_insights':
        return this.adsService.insights(caller.organizationId, args.objectId, args.datePreset, args.level);

      case 'boost_post':
        return this.adsService.boostPost(
          caller.organizationId,
          {
            postId: args.postId,
            adAccountId: args.adAccountId,
            dailyBudget: Number(args.dailyBudget),
            days: Number(args.days),
            targeting: { countries: args.countries, ageMin: args.ageMin, ageMax: args.ageMax },
          },
          this.adActor(caller),
        );

      case 'discord_list_servers':
        return this.discordService.servers(caller.organizationId);

      case 'discord_list_channels':
        return this.discordService.channels(caller.organizationId, args.accountId);

      case 'discord_set_default_channel':
        return this.discordService.setDefaultChannel(caller.organizationId, args.accountId, args.channelId);

      case 'discord_send_message':
        return this.discordService.sendMessage(caller.organizationId, args.accountId, {
          channelId: args.channelId,
          content: args.content,
          mediaUrls: args.mediaUrls,
          replyTo: args.replyTo,
        });

      case 'discord_recent_messages':
        return this.discordService.recentMessages(caller.organizationId, args.accountId, args.channelId, args.limit);

      case 'discord_manage_message': {
        const { accountId, channelId, messageId } = args;
        if (args.action === 'edit') {
          if (!args.content) throw new Error('Give the new content.');
          return this.discordService.editMessage(caller.organizationId, accountId, channelId, messageId, args.content);
        }
        if (args.action === 'delete') return this.discordService.deleteMessage(caller.organizationId, accountId, channelId, messageId);
        if (args.action === 'pin' || args.action === 'unpin') {
          return this.discordService.pin(caller.organizationId, accountId, channelId, messageId, args.action === 'pin');
        }
        throw new Error('action must be edit, delete, pin or unpin.');
      }

      case 'discord_events':
        if (args.action === 'list') return this.discordService.events(caller.organizationId, args.accountId);
        if (args.action === 'cancel') {
          if (!args.eventId) throw new Error('Give the eventId to cancel.');
          return this.discordService.deleteEvent(caller.organizationId, args.accountId, args.eventId);
        }
        if (args.action === 'create') {
          if (!args.name || !args.start) throw new Error('name and start are needed to create an event.');
          return this.discordService.createEvent(caller.organizationId, args.accountId, args as any);
        }
        throw new Error('action must be list, create or cancel.');

      case 'discord_server_stats':
        return this.discordService.stats(caller.organizationId, args.accountId);

      case 'discord_find_members': {
        const result: Record<string, unknown> = {};
        if (args.query) result.members = await this.discordService.findMembers(caller.organizationId, args.accountId, args.query);
        if (args.roles) result.roles = await this.discordService.roles(caller.organizationId, args.accountId);
        if (!args.query && !args.roles) throw new Error('Give a query, or roles: true.');
        return result;
      }

      case 'discord_moderate':
        return this.discordService.moderate(caller.organizationId, args.accountId, args as any);

      case 'discord_server_structure':
        return this.discordService.structure(caller.organizationId, args.accountId);

      case 'discord_manage_channel':
        if (args.action === 'create') return this.discordService.createChannel(caller.organizationId, args.accountId, args);
        if (!args.channelId) throw new Error('Give the channelId.');
        if (args.action === 'update') return this.discordService.updateChannel(caller.organizationId, args.accountId, args.channelId, args);
        if (args.action === 'delete') return this.discordService.deleteChannel(caller.organizationId, args.accountId, args.channelId);
        throw new Error('action must be create, update or delete.');

      case 'discord_channel_access':
        return this.discordService.setChannelAccess(caller.organizationId, args.accountId, args.channelId, args);

      case 'discord_manage_role':
        if (args.action === 'create') return this.discordService.createRole(caller.organizationId, args.accountId, args);
        if (!args.roleId) throw new Error('Give the roleId.');
        if (args.action === 'update') return this.discordService.updateRole(caller.organizationId, args.accountId, args.roleId, args);
        if (args.action === 'delete') return this.discordService.deleteRole(caller.organizationId, args.accountId, args.roleId);
        throw new Error('action must be create, update or delete.');

      case 'discord_post_rules':
        return this.discordService.postRules(caller.organizationId, args.accountId, args as any);

      case 'discord_automod':
        if (args.action === 'list') return this.discordService.autoModRules(caller.organizationId, args.accountId);
        if (args.action === 'create') return this.discordService.createAutoModRule(caller.organizationId, args.accountId, args as any);
        if (args.action === 'delete') {
          if (!args.ruleId) throw new Error('Give the ruleId.');
          return this.discordService.deleteAutoModRule(caller.organizationId, args.accountId, args.ruleId);
        }
        throw new Error('action must be list, create or delete.');

      case 'discord_update_server':
        return this.discordService.updateServer(caller.organizationId, args.accountId, args);

      case 'discord_create_invite':
        return this.discordService.createInvite(caller.organizationId, args.accountId, args);

      case 'shorten_link':
        return this.linksService.create(caller.organizationId, {
          url: args.url,
          label: args.label,
        } as any);

      case 'generate_caption':
        return this.generate(caller, {
          modality: 'text',
          prompt: args.prompt,
          platform: args.platform,
          variants: args.variants,
          language: args.language,
          categoryId: args.categoryId,
          templateId: args.templateId,
        });

      case 'generate_image':
        return this.generate(caller, {
          modality: 'image',
          prompt: args.prompt,
          size: args.size,
          variants: args.variants,
          categoryId: args.categoryId,
          templateId: args.templateId,
        });

      case 'generate_video':
        return this.generate(caller, {
          modality: 'video',
          prompt: args.prompt,
          sourceImageUrl: args.sourceImageUrl,
          durationSeconds: args.durationSeconds,
          aspect: args.aspect,
        });

      case 'enhance_image':
        return this.generate(caller, {
          modality: 'enhance',
          prompt: args.prompt || `${args.enhancement} this image`,
          sourceImageUrl: args.sourceImageUrl,
          enhancement: args.enhancement,
          scale: args.scale,
          aspect: args.aspect,
        });

      case 'upload_media':
        return this.uploadMedia(caller, args);

      case 'get_generation':
        return this.describeGeneration(
          await this.generationService.findOne(caller.organizationId, args.generationId),
        );

      default:
        throw new Error(`Tool ${name} is listed but not implemented`);
    }
  }

  /**
   * Submit through the same queue, credit check and billing the app uses, then
   * wait briefly so fast work comes back finished.
   */
  private async generate(caller: McpCaller, dto: GenerateContentDto) {
    // The tool schemas are not run through class-validator, so clamp what the
    // DTO would otherwise have refused.
    if (dto.variants !== undefined) dto.variants = Math.min(4, Math.max(1, Math.round(dto.variants)));
    if (dto.durationSeconds !== undefined) {
      dto.durationSeconds = Math.min(15, Math.max(1, Math.round(dto.durationSeconds)));
    }
    if (dto.scale !== undefined) dto.scale = dto.scale === 4 ? 4 : 2;

    const submitted = await this.generationService.submit(
      caller.organizationId,
      caller.createdById,
      dto,
    );
    this.generationWorker.dispatch(submitted.id);

    const deadline = Date.now() + McpService.GENERATION_WAIT_MS;
    let record = submitted;
    while (Date.now() < deadline && record.status !== 'succeeded' && record.status !== 'failed') {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      record = await this.generationService.findOne(caller.organizationId, submitted.id);
    }
    return this.describeGeneration(record);
  }

  /** Store a file the assistant made or found, within the plan's storage allowance. */
  private async uploadMedia(caller: McpCaller, args: Record<string, any>) {
    const sources = [args.url, args.urls, args.base64Data].filter((value) => value !== undefined);
    if (sources.length !== 1) {
      throw new Error('Send exactly one of url, urls or base64Data.');
    }

    if (args.urls !== undefined) {
      const urls: unknown[] = Array.isArray(args.urls) ? args.urls : [];
      if (urls.length === 0 || urls.length > 30) throw new Error('urls must list 1 to 30 links.');
      // One at a time, in order: each upload counts against storage before the next
      // is checked, and a carousel's order is the post's order.
      const results: unknown[] = [];
      for (const [index, url] of urls.entries()) {
        try {
          results.push({ index, sourceUrl: url, ...(await this.uploadMedia(caller, { url: String(url) })) });
        } catch (error: any) {
          results.push({ index, sourceUrl: url, error: error?.message || 'Upload failed.' });
        }
      }
      const saved = results.filter((result: any) => !result.error);
      return {
        saved: saved.length,
        failed: results.length - saved.length,
        mediaUrls: saved.map((result: any) => result.url),
        results,
        next: 'Pass mediaUrls (already in order) to create_post or schedule_post.',
      };
    }

    const file = args.base64Data
      ? fromBase64(String(args.base64Data), args.mimeType, args.fileName)
      : await fromUrl(String(args.url), args.fileName);

    if (args.url && args.mimeType && !file.mimeType) file.mimeType = String(args.mimeType).toLowerCase();
    const extension = extensionFor(file.mimeType);

    if (file.buffer.length > MCP_MAX_UPLOAD_BYTES) {
      throw new Error('That file is over the 100 MB upload limit.');
    }

    // The same allowance the media page reports. A limit of 0 or less is unlimited.
    const usedBytes = await this.mediaService.getOrganizationStorageUsedBytes(caller.organizationId);
    const limitGb = Number(process.env.STORAGE_LIMIT_GB) || 0;
    const limitBytes = limitGb > 0 ? limitGb * 1024 ** 3 : -1;
    if (limitBytes > 0 && usedBytes + file.buffer.length > limitBytes) {
      throw new Error(
        `Not enough storage: ${(usedBytes / 1024 ** 2).toFixed(1)} MB of ${limitGb} GB is used, and this file is ${(file.buffer.length / 1024 ** 2).toFixed(1)} MB. Free some space, or raise STORAGE_LIMIT_GB.`,
      );
    }

    const baseName = file.fileName.replace(/\.[^.]*$/, '') || 'upload';
    const stored = await this.mediaService.uploadFile({
      buffer: file.buffer,
      mimetype: file.mimeType,
      size: file.buffer.length,
      originalname: `${baseName}${extension}`,
    } as Express.Multer.File, {
      organizationId: caller.organizationId,
      userId: caller.createdById,
      source: 'mcp',
    });

    const remainingBytes = limitBytes > 0 ? Math.max(0, limitBytes - usedBytes - stored.size) : null;
    return {
      url: stored.url,
      type: stored.type,
      mimeType: stored.mimeType,
      sizeBytes: stored.size,
      storage: {
        limitGb: limitGb > 0 ? limitGb : 'unlimited',
        remainingMb: remainingBytes === null ? 'unlimited' : Math.round(remainingBytes / 1024 ** 2),
      },
      next: 'Pass url in mediaUrls to create_post or schedule_post.',
    };
  }

  /** Only what a client needs: never the resolved system prompt or cost internals. */
  private describeGeneration(record: any) {
    const done = record.status === 'succeeded' || record.status === 'failed';
    return {
      generationId: record.id,
      modality: record.modality,
      status: record.status,
      outputs: record.outputs ?? [],
      creditsSpent: record.creditsSpent ?? 0,
      error: record.errorMessage ?? null,
      ...(done
        ? {}
        : { next: 'Not finished yet. Call get_generation with this generationId in a little while.' }),
    };
  }

  private requireAccount(args: Record<string, any>): string {
    if (!args.adAccountId) throw new BadRequestException(`adAccountId is required for ${args.platform} campaigns.`);
    return String(args.adAccountId);
  }

  private adActor(caller: McpCaller) {
    return { type: 'api_key' as const, id: caller.apiKeyId ?? null, label: caller.apiKeyName ?? 'API key' };
  }

  /** Same wildcard rules as the public API's guard, so one key behaves alike in both. */
  private assertScope(scope: string, caller: McpCaller): void {
    const [resource] = scope.split(':');
    const allowed =
      caller.scopes.includes(scope) ||
      caller.scopes.includes(`${resource}:*`) ||
      caller.scopes.includes('*');

    if (!allowed) {
      throw new ForbiddenException(
        `This key does not have the "${scope}" scope, which this tool needs.`,
      );
    }
  }
}
