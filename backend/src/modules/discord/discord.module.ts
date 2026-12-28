import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SocialAccount } from '../social-accounts/entities/social-account.entity';
import { SocialAccountsModule } from '../social-accounts/social-accounts.module';
import { PermissionsModule } from '../permissions/permissions.module';
import { DiscordController } from './discord.controller';
import { DiscordService } from './discord.service';

@Module({
  imports: [TypeOrmModule.forFeature([SocialAccount]), SocialAccountsModule, PermissionsModule],
  controllers: [DiscordController],
  providers: [DiscordService],
  exports: [DiscordService],
})
export class DiscordModule {}
