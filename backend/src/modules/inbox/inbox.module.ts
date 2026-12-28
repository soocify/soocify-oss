import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { InboxController } from './inbox.controller';
import { InboxWebhooksController } from './inbox-webhooks.controller';
import { InboxService } from './inbox.service';
import { InboxSyncService } from './inbox-sync.service';
import { InboxAutoReplyService } from './inbox-auto-reply.service';
import { XWebhooksService } from './x-webhooks.service';
import { ThreadsDeauthService } from './threads-deauth.service';
import { Organization } from '../organizations/entities/organization.entity';
import { AiContentProfile } from '../ai/entities/ai-content-profile.entity';
import { AiGeneration } from '../ai/entities/ai-generation.entity';
import { AiModule } from '../ai/ai.module';
import { InboxThread } from './entities/inbox-thread.entity';
import { InboxMessage } from './entities/inbox-message.entity';
import { InboxLead } from './entities/inbox-lead.entity';
import { InboxEmailAccount } from './entities/inbox-email-account.entity';
import { InboxEmailService } from './email/inbox-email.service';
import { InboxEmailController } from './email/inbox-email.controller';
import { EmailTransport } from './email/email-transport';
import { CreditsModule } from '../credits/credits.module';
import { InboxLeadsService } from './inbox-leads.service';
import { InboxLeadsController } from './inbox-leads.controller';
import { SocialAccount } from '../social-accounts/entities/social-account.entity';
import { PostPlatform } from '../posts/entities/post-platform.entity';
import { SocialAccountsModule } from '../social-accounts/social-accounts.module';
import { RealtimeModule } from '../realtime/realtime.module';
// The inbox endpoints are permission-guarded, which needs PermissionsService here.
import { PermissionsModule } from '../permissions/permissions.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      InboxThread,
      InboxMessage,
      InboxLead,
      InboxEmailAccount,
      SocialAccount,
      PostPlatform,
      Organization,
      AiContentProfile,
      AiGeneration,
    ]),
    // AI replies: text generation and AI credits.
    AiModule,
    CreditsModule,
    SocialAccountsModule,
    RealtimeModule,
    PermissionsModule,
    // The inbox is a paid capability, so the check comes from the plan.
    SubscriptionsModule,
  ],
  controllers: [InboxController, InboxLeadsController, InboxEmailController, InboxWebhooksController],
  providers: [InboxService, InboxSyncService, InboxAutoReplyService, InboxLeadsService, InboxEmailService, EmailTransport, XWebhooksService, ThreadsDeauthService],
  exports: [InboxService],
})
export class InboxModule {}
