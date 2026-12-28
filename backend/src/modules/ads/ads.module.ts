import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AdsService } from './ads.service';
import { AdsController, AdsConnectCallbackController } from './ads.controller';
import { SocialAccount } from '../social-accounts/entities/social-account.entity';
import { Post } from '../posts/entities/post.entity';
import { PostPlatform } from '../posts/entities/post-platform.entity';
import { PermissionsModule } from '../permissions/permissions.module';
import { AdsSettings } from './entities/ads-settings.entity';
import { AdAction } from './entities/ad-action.entity';
import { AdConnection } from './entities/ad-connection.entity';
import { MetaAdsProvider } from './meta-ads.provider';
import { AdNetworksService } from './ad-networks.service';
import { GoogleAdsProvider } from './platforms/google-ads.provider';
import { TikTokAdsProvider } from './platforms/tiktok-ads.provider';
import { LinkedInAdsProvider } from './platforms/linkedin-ads.provider';
import { PinterestAdsProvider } from './platforms/pinterest-ads.provider';
import { SnapchatAdsProvider } from './platforms/snapchat-ads.provider';

@Module({
  imports: [
    TypeOrmModule.forFeature([SocialAccount, Post, PostPlatform, AdsSettings, AdAction, AdConnection]),
    PermissionsModule,
  ],
  controllers: [AdsController, AdsConnectCallbackController],
  providers: [
    AdsService,
    MetaAdsProvider,
    AdNetworksService,
    GoogleAdsProvider,
    TikTokAdsProvider,
    LinkedInAdsProvider,
    PinterestAdsProvider,
    SnapchatAdsProvider,
  ],
  exports: [AdsService],
})
export class AdsModule {}
