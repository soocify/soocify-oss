import { Module } from '@nestjs/common';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ContentCategoriesController } from './content-categories.controller';
import { ContentCategoriesService } from './content-categories.service';
import { ContentQueueService } from './content-queue.service';
import { BestTimesService } from './best-times.service';
import { ContentCategory } from './entities/content-category.entity';
import { CategoryTimeSlot } from './entities/category-time-slot.entity';
import { PostVariation } from './entities/post-variation.entity';
import { Post } from '../posts/entities/post.entity';
import { PostSchedule } from '../posts/entities/post-schedule.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { PostPlatform } from '../posts/entities/post-platform.entity';
import { SocialAccount } from '../social-accounts/entities/social-account.entity';
import { PermissionsModule } from '../permissions/permissions.module';

@Module({
  imports: [
    SubscriptionsModule,
    TypeOrmModule.forFeature([
      ContentCategory,
      CategoryTimeSlot,
      PostVariation,
      Post,
      PostSchedule,
      PostPlatform,
      SocialAccount,
      Organization,
    ]),
    PermissionsModule,
  ],
  controllers: [ContentCategoriesController],
  providers: [ContentCategoriesService, ContentQueueService, BestTimesService],
  exports: [ContentCategoriesService, ContentQueueService, BestTimesService],
})
export class ContentCategoriesModule {}
