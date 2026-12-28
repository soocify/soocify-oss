import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AiConversation } from './entities/ai-conversation.entity';
import { AiMessage } from './entities/ai-message.entity';
import { AiPendingAction } from './entities/ai-pending-action.entity';
import { CHAT_TOOLS, isMutating, summarise } from './chat-tools';
import { AiProviderService } from '../ai-provider.service';
import { ContentGenerationService } from '../content-generation.service';
import { SubscriptionLimitsService } from '../../subscriptions/subscription-limits.service';
import { PostTemplateService } from '../post-template.service';
import { AiGenerationWorker } from '../ai-generation.worker';
import { SocialAccount } from '../../social-accounts/entities/social-account.entity';
import { ContentCategory } from '../../content-categories/entities/content-category.entity';
import { ContentCategoriesService } from '../../content-categories/content-categories.service';
import { PostsService } from '../../posts/posts.service';
import { Post } from '../../posts/entities/post.entity';
import { getErrorMessage } from '../../../common/utils';
import { AiGeneration } from '../entities/ai-generation.entity';
import { estimateCostUsd } from '../ai-model-rates';

/** Stops a confused model looping tools at the provider's expense. */
const MAX_TOOL_ROUNDS = 4;

/**
 * Why a decision cannot be made twice, in words that fit the status.
 *
 * `That action was already ${status}` produced "was already failed", which reads
 * as though the failing is what was already done to it. Each state needs its own
 * sentence, and a failed one needs to say the error is available rather than
 * leave the reader wondering what to do next.
 */
function describeSettled(status: string): string {
  switch (status) {
    case 'confirmed':
      return 'That action has already run.';
    case 'rejected':
      return 'That action was already dismissed.';
    case 'failed':
      return 'That action already failed, so it cannot be run again. Ask for it afresh.';
    default:
      return `That action is no longer pending (${status}).`;
  }
}

@Injectable()
export class AiChatService {
  private readonly logger = new Logger(AiChatService.name);

  constructor(
    @InjectRepository(AiConversation)
    private readonly conversations: Repository<AiConversation>,
    @InjectRepository(AiMessage)
    private readonly messages: Repository<AiMessage>,
    @InjectRepository(AiPendingAction)
    private readonly pendingActions: Repository<AiPendingAction>,
    @InjectRepository(SocialAccount)
    private readonly socialAccounts: Repository<SocialAccount>,
    @InjectRepository(ContentCategory)
    private readonly categories: Repository<ContentCategory>,
    @InjectRepository(Post)
    private readonly postRepository: Repository<Post>,
    @InjectRepository(AiGeneration)
    private readonly generations: Repository<AiGeneration>,
    private readonly provider: AiProviderService,
    private readonly generation: ContentGenerationService,
    private readonly worker: AiGenerationWorker,
    private readonly categoriesService: ContentCategoriesService,
    private readonly postsService: PostsService,
    private readonly limits: SubscriptionLimitsService,
    private readonly templates: PostTemplateService,
  ) {}

  // ---- conversations -----------------------------------------------------

  listConversations(organizationId: string) {
    return this.conversations.find({
      where: { organizationId },
      order: { updatedAt: 'DESC' },
      take: 50,
    });
  }

  async transcript(organizationId: string, conversationId: string) {
    const conversation = await this.conversations.findOne({
      where: { id: conversationId, organizationId },
    });
    if (!conversation) throw new NotFoundException('Conversation not found');

    const [messages, actions] = await Promise.all([
      this.messages.find({ where: { conversationId }, order: { createdAt: 'ASC' } }),
      this.pendingActions.find({ where: { conversationId }, order: { createdAt: 'ASC' } }),
    ]);

    return { conversation, messages, actions };
  }

  // ---- talking -----------------------------------------------------------

  async send(
    organizationId: string,
    userId: string | null,
    input: { conversationId?: string; message: string },
  ) {
    if (typeof input?.message !== 'string' || !input.message.trim()) {
      throw new BadRequestException('message is required');
    }
    const conversation = input.conversationId
      ? await this.conversations.findOne({ where: { id: input.conversationId, organizationId } })
      : await this.conversations.save(
          this.conversations.create({
            organizationId,
            userId,
            title: input.message.slice(0, 200),
          }),
        );

    if (!conversation) throw new NotFoundException('Conversation not found');

    await this.messages.save(
      this.messages.create({ conversationId: conversation.id, role: 'user', content: input.message }),
    );

    await this.runTurns(conversation, organizationId, userId);
    await this.conversations.save(conversation);
    return this.transcript(organizationId, conversation.id);
  }

  /**
   * Talk to the model until it either answers or asks for something that needs
   * a person. Reading feeds straight back in; a proposal stops the loop.
   */
  private async runTurns(
    conversation: AiConversation,
    organizationId: string,
    userId: string | null,
  ): Promise<void> {
    // Tokens across every model call in this turn, recorded once at the end.
    const startedAt = Date.now();
    const spent = { promptTokens: 0, completionTokens: 0, totalTokens: 0, calls: 0, model: null as string | null };
    try {
      await this.runRounds(conversation, organizationId, userId, spent);
    } finally {
      if (spent.calls > 0) await this.recordUsage(conversation, organizationId, userId, spent, startedAt);
    }
  }

  /**
   * The assistant's token use, in the generation history with the rest of AI.
   * Not charged (no credits), but counted, so its cost shows in AI usage.
   */
  private async recordUsage(
    conversation: AiConversation,
    organizationId: string,
    userId: string | null,
    spent: { promptTokens: number; completionTokens: number; totalTokens: number; calls: number; model: string | null },
    startedAt: number,
  ): Promise<void> {
    await this.generations
      .save(
        this.generations.create({
          organizationId,
          userId,
          modality: 'text',
          status: 'succeeded',
          prompt: `AI assistant (${spent.calls} model call${spent.calls === 1 ? '' : 's'})`,
          model: spent.model,
          provider: await this.provider.providerName().catch(() => null),
          outputs: [],
          creditsSpent: 0,
          promptTokens: spent.promptTokens || null,
          completionTokens: spent.completionTokens || null,
          totalTokens: spent.totalTokens || null,
          costUsd: estimateCostUsd({
            modality: 'text',
            model: spent.model,
            promptTokens: spent.promptTokens,
            completionTokens: spent.completionTokens,
            outputCount: 1,
          }),
          params: {
            kind: 'assistant_chat',
            conversationId: conversation.id,
            calls: spent.calls,
            billing: { creditsIncluded: 0, creditsPurchased: 0, revenueUsd: 0 },
          },
          durationMs: Date.now() - startedAt,
          finishedAt: new Date(),
        }),
      )
      .catch((error) => this.logger.warn(`Could not record assistant usage: ${getErrorMessage(error)}`));
  }

  private async runRounds(
    conversation: AiConversation,
    organizationId: string,
    userId: string | null,
    spent: { promptTokens: number; completionTokens: number; totalTokens: number; calls: number; model: string | null },
  ): Promise<void> {
    for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
      const history = await this.messages.find({
        where: { conversationId: conversation.id },
        order: { createdAt: 'ASC' },
      });

      const { message, model, usage } = await this.provider.chat(
        [{ role: 'system', content: await this.systemPrompt(organizationId) }, ...history.map(toApiMessage)],
        CHAT_TOOLS,
      );
      spent.calls += 1;
      spent.model = model;
      spent.promptTokens += usage.promptTokens ?? 0;
      spent.completionTokens += usage.completionTokens ?? 0;
      spent.totalTokens += usage.totalTokens ?? 0;

      await this.messages.save(
        this.messages.create({
          conversationId: conversation.id,
          role: 'assistant',
          content: message.content ?? null,
          toolCalls: message.tool_calls ?? null,
        }),
      );

      const calls = message.tool_calls ?? [];
      if (!calls.length) break;

      let awaitingConfirmation = false;

      for (const call of calls) {
        const name = call.function?.name as string;
        const args = safeParse(call.function?.arguments);

        if (isMutating(name)) {
          const profile = await this.generation.getProfile(organizationId);
          const preApproved = (profile.autoApproveTools ?? []).includes(name);

          if (preApproved) {
            // Still recorded, still shown — the organization has simply said in
            // advance that this one needs no decision. An action nobody can see
            // afterwards is worse than one nobody was asked about.
            // Which channels the plan covers, so the summary describes what will
            // actually happen rather than what was asked for.
            const coveredIds = await this.coveredAccountIds(organizationId, name);
            const done = await this.pendingActions.save(
              this.pendingActions.create({
                conversationId: conversation.id,
                organizationId,
                userId,
                tool: name,
                toolCallId: call.id,
                args,
                summary: summarise(name, args, coveredIds),
                status: 'pending',
              }),
            );

            let toolResult: Record<string, any>;
            try {
              const result = await this.execute(organizationId, userId, done);
              done.status = 'confirmed';
              done.result = result;
              toolResult = { status: 'done_automatically', result };
            } catch (error) {
              done.status = 'failed';
              done.errorMessage = getErrorMessage(error);
              toolResult = { status: 'failed', error: done.errorMessage };
            }
            done.decidedAt = new Date();
            await this.pendingActions.save(done);

            await this.messages.save(
              this.messages.create({
                conversationId: conversation.id,
                role: 'tool',
                toolCallId: call.id,
                content: JSON.stringify(toolResult),
              }),
            );
            continue;
          }

          // Written down and shown. Nothing runs until somebody agrees to this row.
          const coveredIds = await this.coveredAccountIds(organizationId, name);
          const action = await this.pendingActions.save(
            this.pendingActions.create({
              conversationId: conversation.id,
              organizationId,
              userId,
              tool: name,
              toolCallId: call.id,
              args,
              summary: summarise(name, args, coveredIds),
              status: 'pending',
            }),
          );
          awaitingConfirmation = true;

          await this.messages.save(
            this.messages.create({
              conversationId: conversation.id,
              role: 'tool',
              toolCallId: call.id,
              content: JSON.stringify({
                status: 'awaiting_confirmation',
                note: 'Proposed to the user. Do not repeat this call; wait for their decision.',
              }),
            }),
          );
          continue;
        }

        const result = await this.runReadTool(organizationId, name);
        await this.messages.save(
          this.messages.create({
            conversationId: conversation.id,
            role: 'tool',
            toolCallId: call.id,
            content: JSON.stringify(result),
          }),
        );
      }

      if (awaitingConfirmation) break;
    }
  }

  // ---- confirmation ------------------------------------------------------

  /** Remember the standing permission implied by one pending action. */
  async rememberAlwaysAllow(organizationId: string, actionId: string): Promise<void> {
    const action = await this.pendingActions.findOne({
      where: { id: actionId, organizationId },
    });
    if (action) await this.alwaysAllow(organizationId, action.tool);
  }

  /** Stop asking about this tool from now on. */
  async alwaysAllow(organizationId: string, tool: string): Promise<string[]> {
    const profile = await this.generation.getProfile(organizationId);
    const current = new Set(profile.autoApproveTools ?? []);
    current.add(tool);
    const updated = await this.generation.updateProfile(organizationId, {
      autoApproveTools: [...current],
    } as any);
    return updated.autoApproveTools ?? [];
  }

  async confirm(organizationId: string, userId: string | null, actionId: string) {
    const action = await this.pendingActions.findOne({ where: { id: actionId, organizationId } });
    if (!action) throw new NotFoundException('Action not found');
    if (action.status !== 'pending') {
      throw new BadRequestException(describeSettled(action.status));
    }

    try {
      const result = await this.execute(organizationId, userId, action);
      action.status = 'confirmed';
      action.result = result;
      action.decidedAt = new Date();
      await this.pendingActions.save(action);

      // The line that said "waiting for your decision" is now a lie. Rewrite it
      // with what happened, then let the model say so in its own words —
      // otherwise approving something looks identical to ignoring it.
      await this.recordDecision(action, { approved: true, result });
      await this.continueAfterDecision(action, organizationId, userId);

      return action;
    } catch (error) {
      action.status = 'failed';
      action.errorMessage = getErrorMessage(error);
      action.decidedAt = new Date();
      await this.pendingActions.save(action);
      throw error;
    }
  }

  async reject(organizationId: string, actionId: string) {
    const action = await this.pendingActions.findOne({ where: { id: actionId, organizationId } });
    if (!action) throw new NotFoundException('Action not found');
    if (action.status !== 'pending') {
      throw new BadRequestException(describeSettled(action.status));
    }

    action.status = 'rejected';
    action.decidedAt = new Date();
    await this.pendingActions.save(action);

    await this.recordDecision(action, { approved: false });
    await this.continueAfterDecision(action, organizationId, null);

    return action;
  }

  /** Replace the frozen "awaiting confirmation" line with the outcome. */
  private async recordDecision(
    action: AiPendingAction,
    outcome: { approved: boolean; result?: Record<string, any> },
  ): Promise<void> {
    if (!action.toolCallId) return;

    const message = await this.messages.findOne({
      where: { conversationId: action.conversationId, toolCallId: action.toolCallId, role: 'tool' },
    });
    if (!message) return;

    message.content = JSON.stringify(
      outcome.approved
        ? { status: 'approved_and_done', result: outcome.result }
        : { status: 'declined_by_user', note: 'The user declined. Do not retry it unasked.' },
    );
    await this.messages.save(message);
  }

  /** One more turn, so the assistant can report what became of the action. */
  private async continueAfterDecision(
    action: AiPendingAction,
    organizationId: string,
    userId: string | null,
  ): Promise<void> {
    const conversation = await this.conversations.findOne({
      where: { id: action.conversationId, organizationId },
    });
    if (!conversation) return;

    try {
      await this.runTurns(conversation, organizationId, userId);
    } catch (error) {
      // A missing closing remark must not fail an action that already ran.
      this.logger.error(`Could not close the loop on ${action.id}: ${getErrorMessage(error)}`);
    }
  }

  /** The arguments stored on the row, never re-asked of the model. */
  private async execute(
    organizationId: string,
    userId: string | null,
    action: AiPendingAction,
  ): Promise<Record<string, any>> {
    const args = action.args ?? {};

    if (action.tool === 'create_category') {
      const category = await this.categoriesService.create(organizationId, {
        name: args.name,
        description: args.description ?? null,
        color: args.color,
      } as any);
      return { categoryId: category.id, name: category.name };
    }

    if (action.tool === 'generate_content') {
      const record = await this.generation.submit(organizationId, userId, {
        modality: args.modality,
        prompt: args.prompt,
        variants: args.variants ?? 1,
        platform: args.platform,
        templateId: args.templateId,
      } as any);
      this.worker.dispatch(record.id);
      return { generationId: record.id, status: record.status };
    }

    if (action.tool === 'schedule_post') {
      // Channels the plan no longer covers are dropped, not refused.
      //
      // The model picks "all the accounts" because that is what it can see. In
      // the composer a person chose each one deliberately, so refusing is right
      // there; here, failing the whole request over a channel the customer did
      // not really ask for would waste the conversation. Post to what the plan
      // covers and say which ones were left out.
      const requested: string[] = args.socialAccountIds || [];
      const overLimit = await this.limits.overPlanLimitChannelIds(organizationId);
      const platforms = requested.filter(id => !overLimit.has(id));
      const skipped = requested.length - platforms.length;

      if (requested.length > 0 && platforms.length === 0) {
        return {
          postId: null,
          status: null,
          note: 'None of those channels are covered by your current plan, so there was nothing to schedule to. Upgrade, or disconnect a channel, and ask again.',
        };
      }

      // The image is fetched here rather than trusted from the model. If the
      // generation is still running this waits for it, which is why a post can
      // be scheduled in the same breath as the image it carries.
      let mediaUrls: string[] = [];
      if (args.attachGenerationId) {
        mediaUrls = await this.generation.attachableUrls(organizationId, args.attachGenerationId);
      }

      const post: any = await this.postsService.schedulePost(organizationId, userId ?? '', {
        title: args.title || String(args.content || '').slice(0, 80),
        content: args.content,
        scheduledFor: args.scheduledFor,
        platforms,
        mediaUrls,
        contentType: mediaUrls.length ? 'image' : undefined,
      } as any);

      // An organization still under review has its posts held rather than
      // queued. Saying "scheduled" when that has happened is a lie the user
      // only discovers when nothing goes out.
      const status = post?.status ?? null;
      return {
        postId: post?.id ?? null,
        status,
        scheduledFor: args.scheduledFor,
        scheduledTo: platforms.length,
        skippedOverLimit: skipped,
        note:
          (skipped > 0
            ? `${skipped} channel${skipped === 1 ? '' : 's'} left out — not covered by your plan. `
            : '') +
          (status === 'pending_approval'
            ? 'Saved and held for review: this organization is awaiting platform approval, so it will not publish until approved.'
            : 'Scheduled.'),
      };
    }

    throw new BadRequestException(`Unknown action: ${action.tool}`);
  }

  /**
   * The channels this plan covers, for tools that post to them.
   *
   * Returns undefined for every other tool so the summary is unchanged there,
   * and on any failure — a summary is not worth failing a conversation over.
   */
  private async coveredAccountIds(
    organizationId: string,
    tool: string,
  ): Promise<Set<string> | undefined> {
    if (tool !== 'schedule_post') return undefined;
    try {
      const overLimit = await this.limits.overPlanLimitChannelIds(organizationId);
      const all = await this.socialAccounts.find({
        where: { organizationId },
        select: ['id'],
      });
      return new Set(all.map(a => a.id).filter(id => !overLimit.has(id)));
    } catch {
      return undefined;
    }
  }

  // ---- reading -----------------------------------------------------------

  private async runReadTool(organizationId: string, name: string): Promise<any> {
    try {
      if (name === 'list_social_accounts') {
        const accounts = await this.socialAccounts.find({
          where: { organizationId },
          select: ['id', 'platform', 'accountName', 'isActive'],
        });
        // Mapped explicitly rather than returned whole. `select` does not stop
        // computed fields riding along, and one of them describes token state:
        // nothing about a credential belongs in a model's context.
        // Which of them the plan actually covers. Without this the assistant
        // offers every connected account, and scheduling to one beyond the cap
        // is refused after the user has already approved it.
        const overLimit = await this.limits.overPlanLimitChannelIds(organizationId);

        return accounts.map((account) => ({
          id: account.id,
          platform: account.platform,
          name: account.accountName,
          active: account.isActive,
          withinPlan: !overLimit.has(account.id),
        }));
      }

      if (name === 'list_post_templates') {
        const templates = await this.templates.list(organizationId);
        return templates.map((template) => ({
          id: template.id,
          name: template.name,
          description: template.description,
          visualStyle: template.visualStyle,
          mood: template.mood,
          isDefault: template.isDefault,
        }));
      }

      if (name === 'list_recent_posts') {
        const posts = await this.postRepository.find({
          where: { organizationId },
          order: { createdAt: 'DESC' },
          take: 10,
          select: ['id', 'title', 'content', 'status', 'createdAt'],
        });
        return posts.map((post: Post) => ({
          id: post.id,
          title: post.title,
          content: (post.content || '').slice(0, 300),
          status: post.status,
          createdAt: post.createdAt,
        }));
      }

      if (name === 'list_categories') {
        const categories = await this.categories.find({
          where: { organizationId },
          select: ['id', 'name', 'description'],
        });
        return categories.map((category) => ({
          id: category.id,
          name: category.name,
          description: category.description,
        }));
      }

      if (name === 'read_brand_profile') {
        const profile = await this.generation.getProfile(organizationId);
        return {
          brandVoice: profile.brandVoice,
          audience: profile.audience,
          industry: profile.industry,
          languages: profile.languages,
          bannedWords: profile.bannedWords,
          defaultCta: profile.defaultCta,
        };
      }

      return { error: `Unknown tool: ${name}` };
    } catch (error) {
      // Handed back to the model rather than thrown: it can say what went wrong
      // far better than a 500 can.
      return { error: getErrorMessage(error) };
    }
  }

  private async systemPrompt(organizationId: string): Promise<string> {
    const profile = await this.generation.getProfile(organizationId);

    return [
      'You help run this organization\'s social media inside Soocify.',
      'When the user asks for something to be created, generated or scheduled, CALL THE TOOL. Calling it is how you propose it: the interface shows your call to the user and nothing runs until they approve it. Describing what you would do and asking permission in prose offers them nothing to approve, so the request simply dies.',
      'Ask a question back only when a required argument is genuinely missing and you cannot reasonably choose it. Prefer making a sensible choice and letting the user adjust or decline.',
      'Never say a thing is done. It is done once they approve it.',
      'Scheduling needs social account ids from list_social_accounts, never platform names.',
      'Only schedule to accounts where withinPlan is true. The others are beyond what this plan covers and will be refused. If that leaves fewer accounts than the user expected, say so plainly rather than quietly dropping them.',
      'Before generating an image, call list_post_templates and pass the right template id as templateId. The templates are what make this brand\'s posts look like each other; generating without one produces a picture that could belong to anybody.',
      'To put a generated image on a post, pass the generationId you were given by generate_content as attachGenerationId. You never hold an image URL and must never invent one: the image is looked up and attached when the post is scheduled.',
      'When the user refers to previous posts, or asks for something in the style of what they have posted before, call list_recent_posts and work from what is there rather than guessing.',
      'You do not know real venue availability, prices or dates. Never invent them: ask the user instead.',
      profile.brandVoice ? `The brand sounds like this: ${profile.brandVoice}` : '',
      profile.audience ? `It is written for: ${profile.audience}` : '',
      'Today is ' + new Date().toISOString().slice(0, 10) + '.',
    ]
      .filter(Boolean)
      .join('\n');
  }
}

function toApiMessage(message: AiMessage) {
  if (message.role === 'tool') {
    return { role: 'tool', tool_call_id: message.toolCallId, content: message.content ?? '' };
  }
  if (message.role === 'assistant') {
    return {
      role: 'assistant',
      content: message.content,
      ...(message.toolCalls ? { tool_calls: message.toolCalls } : {}),
    };
  }
  return { role: 'user', content: message.content ?? '' };
}

function safeParse(value: unknown): Record<string, any> {
  if (typeof value !== 'string') return {};
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
}
