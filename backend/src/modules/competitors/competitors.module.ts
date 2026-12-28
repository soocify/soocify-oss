import { Module } from '@nestjs/common';
import { PermissionsModule } from '../permissions/permissions.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CompetitorsController } from './competitors.controller';
import { CompetitorsService } from './competitors.service';
import { CompetitorsScheduler } from './competitors.scheduler';
import { ScraperRegistry } from './scrapers/scraper.registry';
import { CompetitorAccount } from './entities/competitor-account.entity';
import { CompetitorSnapshot } from './entities/competitor-snapshot.entity';
import { CompetitorPost } from './entities/competitor-post.entity';
import { CompetitorSyncRun } from './entities/competitor-sync-run.entity';
import { SocialAccount } from '../social-accounts/entities/social-account.entity';
import { PostPlatform } from '../posts/entities/post-platform.entity';
import { SocialAccountsModule } from '../social-accounts/social-accounts.module';
import { CreditsModule } from '../credits/credits.module';
import { Organization } from '../organizations/entities/organization.entity';

@Module({
  imports: [
    // PermissionsGuard resolves its service from here.
    PermissionsModule,
    TypeOrmModule.forFeature([
      CompetitorAccount,
      CompetitorSnapshot,
      CompetitorPost,
      CompetitorSyncRun,
      Organization,
      SocialAccount,
      PostPlatform,
    ]),
    // For PlatformAdapterFactory, which owns the public-lookup implementations.
    SocialAccountsModule,
    // Competitor refreshes are the one feature here that spends metered bandwidth, so
    // they are the one feature that charges for it.
    CreditsModule,
  ],
  controllers: [CompetitorsController],
  providers: [CompetitorsService, CompetitorsScheduler, ScraperRegistry],
  exports: [CompetitorsService],
})
export class CompetitorsModule {}
