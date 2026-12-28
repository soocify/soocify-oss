import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SubscriptionLimitsService } from './subscription-limits.service';
import { Organization } from '../organizations/entities/organization.entity';
import { Post } from '../posts/entities/post.entity';
import { Client } from '../clients/entities/client.entity';
import { SocialAccount } from '../social-accounts/entities/social-account.entity';
import { SocialAccountSyncRun } from '../social-accounts/entities/social-account-sync-run.entity';
import { User } from '../users/entities/user.entity';

/**
 * Plan limits for the self-hosted edition: none. See SubscriptionLimitsService.
 *
 * Its repositories are still exported because modules importing this one have
 * long relied on them (the sync-run history in particular).
 */
@Global()
@Module({
  imports: [TypeOrmModule.forFeature([Organization, Post, Client, SocialAccount, SocialAccountSyncRun, User])],
  providers: [SubscriptionLimitsService],
  exports: [TypeOrmModule, SubscriptionLimitsService],
})
export class SubscriptionsModule {}
