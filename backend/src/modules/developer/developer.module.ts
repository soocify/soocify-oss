import { Module, forwardRef } from '@nestjs/common';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DeveloperController } from './developer.controller';
import { PublicApiController } from './public-api.controller';
import { DeveloperService } from './developer.service';
import { ApiKeyGuard } from './api-key.guard';
import { ApiKey } from './entities/api-key.entity';
import { WebhookEndpoint } from './entities/webhook-endpoint.entity';
import { PermissionsModule } from '../permissions/permissions.module';
import { PostsModule } from '../posts/posts.module';
import { ContentCategoriesModule } from '../content-categories/content-categories.module';
import { LinksModule } from '../links/links.module';
import { AiModule } from '../ai/ai.module';

@Module({
  imports: [
    // Plan capability checks live in the subscriptions module.
    SubscriptionsModule,
    TypeOrmModule.forFeature([ApiKey, WebhookEndpoint]),
    PermissionsModule,
    forwardRef(() => PostsModule),
    ContentCategoriesModule,
    LinksModule,
    AiModule,
  ],
  controllers: [DeveloperController, PublicApiController],
  providers: [DeveloperService, ApiKeyGuard],
  exports: [DeveloperService],
})
export class DeveloperModule {}
