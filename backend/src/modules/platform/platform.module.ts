import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LegalDocument } from './entities/legal-document.entity';
import { PlatformSetting } from './entities/platform-setting.entity';
import { PlatformService } from './platform.service';
import { PlatformSettingsService } from './platform-settings.service';
import { PlatformController } from './platform.controller';

@Module({
  imports: [TypeOrmModule.forFeature([LegalDocument, PlatformSetting])],
  providers: [PlatformService, PlatformSettingsService],
  controllers: [PlatformController],
  exports: [PlatformService, PlatformSettingsService],
})
export class PlatformModule {}
