import { Module, forwardRef } from '@nestjs/common';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { PermissionsModule } from '../permissions/permissions.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SocialAccountsController } from './social-accounts.controller';
import { SocialAccountsService } from './social-accounts.service';
import { SocialAccountsScheduler } from './social-accounts.scheduler';
import { SocialAccount } from './entities/social-account.entity';
import { AccountMetricSnapshot } from './entities/account-metric-snapshot.entity';
import { ChannelInsightsService } from './channel-insights.service';
import { PostsModule } from '../posts/posts.module';
import { PublishGateModule } from '../organizations/publish-gate.module';
import { CreditsModule } from '../credits/credits.module';
import { MediaModule } from '../media/media.module';
import { OAuthTokenService } from '../../common/services/oauth-token.service';
import { PlatformAdapterFactory } from './adapters/platform-adapter.factory';
import { FacebookAdapter } from './adapters/facebook.adapter';
import { InstagramAdapter } from './adapters/instagram.adapter';
import { TwitterAdapter } from './adapters/twitter.adapter';
import { LinkedInAdapter } from './adapters/linkedin.adapter';
import { YouTubeAdapter } from './adapters/youtube.adapter';
import { TikTokAdapter } from './adapters/tiktok.adapter';
import { ThreadsAdapter } from './adapters/threads.adapter';
import { BlueskyAdapter } from './adapters/bluesky.adapter';
import { BlueskyOAuthService } from './adapters/bluesky-oauth.service';
import { MastodonAdapter } from './adapters/mastodon.adapter';
import { PinterestAdapter } from './adapters/pinterest.adapter';
import { GoogleBusinessAdapter } from './adapters/google-business.adapter';

@Module({
  imports: [
    // PermissionsGuard resolves its service from here.
    PermissionsModule,
    TypeOrmModule.forFeature([SocialAccount, AccountMetricSnapshot]),
    forwardRef(() => PostsModule),
    PublishGateModule,
    SubscriptionsModule,
    CreditsModule,
    // TikTok photo posts need PNGs converted to JPEG and stored.
    MediaModule,
  ],
  controllers: [SocialAccountsController],
  providers: [
    SocialAccountsService,
    ChannelInsightsService,
    SocialAccountsScheduler,
    OAuthTokenService,
    PlatformAdapterFactory,
    FacebookAdapter,
    InstagramAdapter,
    TwitterAdapter,
    LinkedInAdapter,
    YouTubeAdapter,
    TikTokAdapter,
    ThreadsAdapter,
    BlueskyOAuthService,
    BlueskyAdapter,
    MastodonAdapter,
    PinterestAdapter,
    GoogleBusinessAdapter,
  ],
  exports: [
    ChannelInsightsService,
    TypeOrmModule,
    SocialAccountsService,
    OAuthTokenService,
    BlueskyOAuthService,
    PlatformAdapterFactory,
  ],
})
export class SocialAccountsModule {}