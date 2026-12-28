import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ChannelSyncLog } from './entities/channel-sync-log.entity';
import { SocialAccount } from '../social-accounts/entities/social-account.entity';
import { SyncLogsService } from './sync-logs.service';
import { SyncLogsController } from './sync-logs.controller';
import { PermissionsModule } from '../permissions/permissions.module';

/**
 * Global, because everything that talks to a platform has an outcome worth recording,
 * and threading this import through every module that syncs would be noise.
 */
@Global()
@Module({
  imports: [TypeOrmModule.forFeature([ChannelSyncLog, SocialAccount]), PermissionsModule],
  controllers: [SyncLogsController],
  providers: [SyncLogsService],
  exports: [SyncLogsService],
})
export class SyncLogsModule {}
