import { Module, MiddlewareConsumer, NestModule } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ThrottlerModule } from '@nestjs/throttler';
import { DevAwareThrottlerGuard } from './common/guards/dev-aware-throttler.guard';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { BullModule } from '@nestjs/bull';
import { CacheModule } from '@nestjs/cache-manager';
import { ScheduleModule } from '@nestjs/schedule';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { LoggerMiddleware } from './common/middleware/logger.middleware';

// Configuration
import authConfig from './config/auth.config';
import appConfig from './config/app.config';
import competitorsConfig from './config/competitors.config';

// Modules
import { AuthModule } from './modules/auth/auth.module';
import { UsersModule } from './modules/users/users.module';
import { OrganizationsModule } from './modules/organizations/organizations.module';
import { AccountTypesModule } from './modules/account-types/account-types.module';
import { McpModule } from './modules/mcp/mcp.module';
import { ClientsModule } from './modules/clients/clients.module';
import { PostsModule } from './modules/posts/posts.module';
import { SocialAccountsModule } from './modules/social-accounts/social-accounts.module';
import { SchedulesModule } from './modules/schedules/schedules.module';
import { SubscriptionsModule } from './modules/subscriptions/subscriptions.module';
import { AdsModule } from './modules/ads/ads.module';
import { MediaModule } from './modules/media/media.module';
import { CompetitorsModule } from './modules/competitors/competitors.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { AnalyticsModule } from './modules/analytics/analytics.module';
import { ApprovalModule } from './modules/approval/approval.module';
import { WebsocketsModule } from './modules/websockets/websockets.module';
import { PermissionsModule } from './modules/permissions/permissions.module';
import { DatabaseModule } from './database/database.module';
import { CreditsModule } from './modules/credits/credits.module';
import { AiModule } from './modules/ai/ai.module';
import { SystemModule } from './modules/system/system.module';
import { PlatformModule } from './modules/platform/platform.module';
import { MailModule } from './modules/mail/mail.module';
import { InboxModule } from './modules/inbox/inbox.module';
import { SyncLogsModule } from './modules/sync-logs/sync-logs.module';
import { NotificationLogModule } from './modules/notifications-log/notification-log.module';
import { UserActivityInterceptor } from './modules/user-activity/user-activity.interceptor';
import { UserActivityModule } from './modules/user-activity/user-activity.module';
import { ContentCategoriesModule } from './modules/content-categories/content-categories.module';
import { LinksModule } from './modules/links/links.module';
import { SocialSetsModule } from './modules/social-sets/social-sets.module';
import { DiscordModule } from './modules/discord/discord.module';
import { ContentSourcesModule } from './modules/content-sources/content-sources.module';
import { DeveloperModule } from './modules/developer/developer.module';
import { BrandingModule } from './modules/branding/branding.module';
import { BootstrapModule } from './modules/bootstrap/bootstrap.module';
import { UsageModule } from './modules/usage/usage.module';
import { loadEeModules } from './ee-modules';

@Module({
  imports: [
    // Configuration
    ConfigModule.forRoot({
      isGlobal: true,
      load: [appConfig, authConfig, competitorsConfig],
      envFilePath: ['.env.local', '.env'],
    }),

    // Database
    DatabaseModule,

    // Rate limiting.
    //
    // This default applies to every route, so it has to be a ceiling on abuse
    // rather than a working limit. It was 10 a minute, which is what a *login*
    // endpoint wants — but one dashboard page fetches the organization, the
    // user, the channels, analytics, follower history and posts, so a normal
    // visit tripped it within seconds and the app showed
    // "ThrottlerException: Too Many Requests".
    //
    // The routes that need a tight limit set their own with `@Throttle`: 5/min
    // on registration and password reset, 10/min on login. Those still apply —
    // a per-route decorator overrides this, it does not add to it.
    ThrottlerModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => ([{
        ttl: configService.get('THROTTLE_TTL', 60000),
        limit: configService.get('THROTTLE_LIMIT', 300),
      }]),
      inject: [ConfigService],
    }),

    // Queue management
    BullModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => ({
        redis: {
          host: configService.get('REDIS_HOST', 'localhost'),
          port: configService.get('REDIS_PORT', 6379),
          password: configService.get('REDIS_PASSWORD'),
        },
      }),
      inject: [ConfigService],
    }),

    // Caching
    CacheModule.register({
      isGlobal: true,
      ttl: 300, // 5 minutes default
      max: 100, // maximum number of items in cache
    }),

    // Scheduling
    ScheduleModule.forRoot(),

    // Event handling
    EventEmitterModule.forRoot({
      wildcard: false,
      delimiter: '.',
      newListener: false,
      removeListener: false,
      maxListeners: 10,
      verboseMemoryLeak: false,
      ignoreErrors: false,
    }),

    // Feature modules
    AuthModule,
    UserActivityModule,
    AiModule,
    UsersModule,
    OrganizationsModule,
    AccountTypesModule,
    McpModule,
    ClientsModule,
    PostsModule,
    SocialAccountsModule,
    SchedulesModule,
    SubscriptionsModule,
    AdsModule,
    MediaModule,
    CompetitorsModule,
    NotificationsModule,
    AnalyticsModule,
    ApprovalModule,
    WebsocketsModule,
    PermissionsModule,
    CreditsModule,
    SystemModule,
    // AdminModule,
    PlatformModule,
    MailModule,
    InboxModule,
    SyncLogsModule,
    NotificationLogModule,
    ContentCategoriesModule,
    LinksModule,
    SocialSetsModule,
    DiscordModule,
    ContentSourcesModule,
    DeveloperModule,
    BrandingModule,
    BootstrapModule,
    UsageModule,
    ...loadEeModules(),
  ],
  providers: [
    /**
     * Bind the throttler.
     *
     * ThrottlerModule was configured but its guard was never registered, and the package
     * does nothing without it — so every `@Throttle` on the auth routes was decoration.
     * Login in particular had no limit at all, which makes an online password guess
     * against any known address as fast as the network allows.
     *
     * The dev-aware subclass lifts the limits outside production, where the only person
     * tripping them is whoever is building the thing.
     */
    { provide: APP_GUARD, useClass: DevAwareThrottlerGuard },

    /**
     * Record what platform administrators change.
     *
     * Global, because the endpoint most worth auditing is the one somebody adds
     * next and forgets to instrument. It only writes for super administrators
     * performing mutations, so ordinary product traffic costs nothing.
     */

    /**
     * Record what every account does, for that account to read back.
     *
     * Separate from the audit trail above, which exists to reconstruct what
     * platform staff did to a customer. This one is the customer's own history,
     * readable whatever their role, and so is account-scoped rather than
     * organization-scoped.
     */
    { provide: APP_INTERCEPTOR, useClass: UserActivityInterceptor },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(LoggerMiddleware)
      .forRoutes('*'); // Apply to all routes
  }
}