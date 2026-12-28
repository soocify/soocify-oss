import { DiscordModule } from '../discord/discord.module';
import { Module } from '@nestjs/common';
import { McpController } from './mcp.controller';
import { McpService } from './mcp.service';
import { DeveloperModule } from '../developer/developer.module';
import { PostsModule } from '../posts/posts.module';
import { UsageModule } from '../usage/usage.module';
import { ContentCategoriesModule } from '../content-categories/content-categories.module';
import { LinksModule } from '../links/links.module';
import { SocialAccountsModule } from '../social-accounts/social-accounts.module';
import { AdsModule } from '../ads/ads.module';
import { AnalyticsModule } from '../analytics/analytics.module';
import { CompetitorsModule } from '../competitors/competitors.module';
import { AiModule } from '../ai/ai.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { PermissionsModule } from '../permissions/permissions.module';
import { Organization } from '../organizations/entities/organization.entity';
import { OAuthService } from './oauth.service';
import { MediaModule } from '../media/media.module';
import { FaviconController, OAuthController, OAuthDiscoveryController } from './oauth.controller';

@Module({
  imports: [
    DeveloperModule,
    PostsModule,
    UsageModule,
    ContentCategoriesModule,
    LinksModule,
    SocialAccountsModule,
    AdsModule,
    AnalyticsModule,
    CompetitorsModule,
    AiModule,
    SubscriptionsModule,
    PermissionsModule,
    MediaModule,
    DiscordModule,
    TypeOrmModule.forFeature([Organization]),
  ],
  controllers: [McpController, OAuthController, OAuthDiscoveryController, FaviconController],
  providers: [McpService, OAuthService],
})
export class McpModule {}
