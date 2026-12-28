import { PostMediaUrlSubscriber } from './post-media-url.subscriber';
import { Module, forwardRef } from '@nestjs/common';
import { DeveloperModule } from '../developer/developer.module';
import { LinksModule } from '../links/links.module';
import { MediaModule } from '../media/media.module';
import { PostVideoService } from './post-video.service';
import { ContentCategoriesModule } from '../content-categories/content-categories.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Post } from './entities/post.entity';
import { PostVersion } from './entities/post-version.entity';
import { PostPlatform } from './entities/post-platform.entity';
import { PostSchedule } from './entities/post-schedule.entity';
import { ContentPlan } from './entities/content-plan.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { PermissionsModule } from '../permissions/permissions.module';
import { User } from '../users/entities/user.entity';
import { PostsSchedulerService } from './posts-scheduler.service';
import { PostsService } from './posts.service';
import { PostsController } from './posts.controller';
import { ContentPlanService } from './content-plan.service';
import { ContentPlanController } from './content-plan.controller';
import { ContentPlanNotificationService } from './content-plan-notification.service';
import { PostPublisherService } from './services/post-publisher.service';
import { PublishedPostEditorService } from './services/published-post-editor.service';
import { AIContentSuggesterService } from './services/ai-content-suggester.service';
import { BulkSchedulerService } from './services/bulk-scheduler.service';
import { SocialAccountsModule } from '../social-accounts/social-accounts.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { AnalyticsModule } from '../analytics/analytics.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PublishGateModule } from '../organizations/publish-gate.module';
import { RealtimeModule } from '../realtime/realtime.module';

@Module({
  imports: [
    forwardRef(() => DeveloperModule),
    LinksModule,
    ContentCategoriesModule,
    TypeOrmModule.forFeature([
      Post,
      PostVersion,
      PostPlatform,
      PostSchedule,
      ContentPlan,
      User,
      Organization,
    ]),
    forwardRef(() => SocialAccountsModule),
    forwardRef(() => AnalyticsModule),
    SubscriptionsModule,
    NotificationsModule,
    PermissionsModule,
    PublishGateModule,
    MediaModule,
    RealtimeModule,
  ],
  providers: [
    PostsSchedulerService,
    PostsService,
    ContentPlanService,
    ContentPlanNotificationService,
    PostPublisherService,
    AIContentSuggesterService,
    BulkSchedulerService,
    PostVideoService,
    PublishedPostEditorService,
    PostMediaUrlSubscriber,
  ],
  controllers: [PostsController, ContentPlanController],
  exports: [
    TypeOrmModule,
    PostsService,
    ContentPlanService,
    PostPublisherService,
    AIContentSuggesterService,
    BulkSchedulerService,
    PublishedPostEditorService,
  ],
})
export class PostsModule {}