import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PermissionsModule } from '../permissions/permissions.module';
import { SocialAccount } from '../social-accounts/entities/social-account.entity';
import { SocialSet } from './entities/social-set.entity';
import { SocialSetsController } from './social-sets.controller';
import { SocialSetsService } from './social-sets.service';

@Module({
  imports: [TypeOrmModule.forFeature([SocialSet, SocialAccount]), PermissionsModule],
  controllers: [SocialSetsController],
  providers: [SocialSetsService],
})
export class SocialSetsModule {}
