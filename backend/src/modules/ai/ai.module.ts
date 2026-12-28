import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AiContentProfile } from './entities/ai-content-profile.entity';
import { AiGeneration } from './entities/ai-generation.entity';
import { AiPostTemplate } from './entities/ai-post-template.entity';
import { PostTemplateService } from './post-template.service';
import { BrandLearningService } from './brand-learning.service';
import { AiCreditsService } from './ai-credits.service';
import { AccountAiService } from './account-ai.service';
import { AiProviderService } from './ai-provider.service';
import { AiUsageAdminService } from './ai-usage-admin.service';
import { GeminiService } from './gemini.service';
import { AiMediaProviderService } from './ai-media-provider.service';
import { ContentGenerationService } from './content-generation.service';
import { AiGenerationWorker } from './ai-generation.worker';
import { AiChatService } from './chat/ai-chat.service';
import { AiChatController } from './chat/ai-chat.controller';
import { AiConversation } from './chat/entities/ai-conversation.entity';
import { AiMessage } from './chat/entities/ai-message.entity';
import { AiPendingAction } from './chat/entities/ai-pending-action.entity';
import { SocialAccount } from '../social-accounts/entities/social-account.entity';
import { ContentCategoriesModule } from '../content-categories/content-categories.module';
import { PostsModule } from '../posts/posts.module';
import { MediaModule } from '../media/media.module';
import { AiController } from './ai.controller';
import { Organization } from '../organizations/entities/organization.entity';
import { OrganizationBranding } from '../branding/branding.entity';
import { ContentCategory } from '../content-categories/entities/content-category.entity';
import { CompetitorPost } from '../competitors/entities/competitor-post.entity';
import { Post } from '../posts/entities/post.entity';
import { PostPlatform } from '../posts/entities/post-platform.entity';
import { Client } from '../clients/entities/client.entity';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { CreditsModule } from '../credits/credits.module';
import { PlatformModule } from '../platform/platform.module';
import { PermissionsModule } from '../permissions/permissions.module';

/**
 * Repositories are injected directly rather than pulling in the branding,
 * categories, competitors and posts modules. Generation only ever reads a few
 * columns from each, and importing four feature modules to do it would tie this
 * one to their dependency graphs — and invite a cycle the first time any of
 * them wants to generate something.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      AiContentProfile,
      AiGeneration,
      AiPostTemplate,
      Organization,
      OrganizationBranding,
      ContentCategory,
      CompetitorPost,
      Post,
      PostPlatform,
      Client,
      AiConversation,
      AiMessage,
      AiPendingAction,
      SocialAccount,
    ]),
    SubscriptionsModule,
    CreditsModule,
    PlatformModule,
    PermissionsModule,
    // The chat proposes categories and scheduled posts, and must go through the
    // services that own those rules rather than writing rows behind them.
    ContentCategoriesModule,
    // Generated images are stored through the same path as uploads, so they
    // land wherever media is configured to live rather than in a second place.
    MediaModule,
    // forwardRef matches how DeveloperModule reaches posts: a DI cycle fails at
    // runtime, where a typecheck would never see it.
    forwardRef(() => PostsModule),
  ],
  providers: [
    AiProviderService,
    GeminiService,
    AiUsageAdminService,
    AiMediaProviderService,
    ContentGenerationService,
    AiGenerationWorker,
    AiChatService,
    PostTemplateService,
    BrandLearningService,
    AiCreditsService,
    AccountAiService,
  ],
  controllers: [AiController, AiChatController],
  exports: [
    ContentGenerationService,
    AiProviderService,
    GeminiService,
    AiMediaProviderService,
    AiGenerationWorker,
    PostTemplateService,
    AiCreditsService,
    AccountAiService,
  ],
})
export class AiModule {}
