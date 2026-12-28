import { Module } from '@nestjs/common';
import { AnalyticsExportService } from './analytics-export.service';
import { PermissionsModule } from '../permissions/permissions.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AnalyticsController } from './analytics.controller';
import { AnalyticsService } from './analytics.service';
import { ContentAnalysisAgent } from './agents/content-analysis.agent';
import { Post } from '../posts/entities/post.entity';
import { PostPlatform } from '../posts/entities/post-platform.entity';
import { PostSchedule } from '../posts/entities/post-schedule.entity';
import { SocialAccount } from '../social-accounts/entities/social-account.entity';

@Module({
  imports: [
    // PermissionsGuard resolves its service from here.
    PermissionsModule,
    TypeOrmModule.forFeature([Post, PostPlatform, PostSchedule, SocialAccount]),
    // Analytics retention is a plan limit, so the clamp comes from there.
    SubscriptionsModule,
  ],
  providers: [AnalyticsExportService, AnalyticsService, ContentAnalysisAgent],
  controllers: [AnalyticsController],
  exports: [AnalyticsService, ContentAnalysisAgent],
})
export class AnalyticsModule {}