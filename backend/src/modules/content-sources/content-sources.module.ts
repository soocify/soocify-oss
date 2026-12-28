import { Module } from '@nestjs/common';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ContentSourcesController } from './content-sources.controller';
import { ContentSourcesService } from './content-sources.service';
import { RssImportService } from './rss-import.service';
import { ContentCategory } from '../content-categories/entities/content-category.entity';
import { HashtagCollection } from './entities/hashtag-collection.entity';
import { RssFeed } from './entities/rss-feed.entity';
import { RssFeedItem } from './entities/rss-feed-item.entity';
import { Post } from '../posts/entities/post.entity';
import { PostPlatform } from '../posts/entities/post-platform.entity';
import { PermissionsModule } from '../permissions/permissions.module';

@Module({
  imports: [
    SubscriptionsModule,
    TypeOrmModule.forFeature([
      HashtagCollection,
      RssFeed,
      RssFeedItem,
      Post,
      PostPlatform,
      ContentCategory,
    ]),
    PermissionsModule,
  ],
  controllers: [ContentSourcesController],
  providers: [ContentSourcesService, RssImportService],
  exports: [ContentSourcesService, RssImportService],
})
export class ContentSourcesModule {}
