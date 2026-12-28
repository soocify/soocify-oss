import { Module } from '@nestjs/common';
import { PermissionsModule } from '../permissions/permissions.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { StockMediaService } from './stock-media.service';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MediaController } from './media.controller';
import { MediaService } from './media.service';
import { MediaCleanupService } from './media-cleanup.service';
import { Post } from '@/modules/posts/entities/post.entity';
import { Organization } from '@/modules/organizations/entities/organization.entity';
import { Client } from '@/modules/clients/entities/client.entity';
import { MusicTrack } from './entities/music-track.entity';
import { MusicLibraryService } from './music-library.service';
import { VideoComposerService } from './video-composer.service';
import { VideoEditorService } from './video-editor.service';
import { CaptionsService } from './captions.service';
import { VideoAssistantService } from './video-assistant.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { VideoTemplatesService } from './video-templates.service';
import { StockAudioService } from './stock-audio.service';
import { VideoTemplate } from './entities/video-template.entity';
import { MediaAsset } from './entities/media-asset.entity';

@Module({
  // The orphan sweep needs to know which media posts still reference.
  // PermissionsGuard resolves its service from here.
  imports: [
    TypeOrmModule.forFeature([Post, Organization, Client, MusicTrack, VideoTemplate, MediaAsset]),
    PermissionsModule,
    SubscriptionsModule,
    NotificationsModule,
  ],
  controllers: [MediaController],
  providers: [
    StockMediaService,
    MediaService,
    MediaCleanupService,
    MusicLibraryService,
    VideoComposerService,
    VideoEditorService,
    CaptionsService,
    VideoAssistantService,
    VideoTemplatesService,
    StockAudioService,
  ],
  exports: [
    StockMediaService,
    MediaService,
    MusicLibraryService,
    VideoComposerService,
    VideoEditorService,
    CaptionsService,
    VideoTemplatesService,
    StockAudioService,
  ],
})
export class MediaModule {}
