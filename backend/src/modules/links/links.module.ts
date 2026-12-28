import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LinksController, ShortLinkRedirectController } from './links.controller';
import { LinksService } from './links.service';
import { ShortLink } from './entities/short-link.entity';
import { LinkSettings } from './entities/link-settings.entity';
import { PermissionsModule } from '../permissions/permissions.module';

@Module({
  imports: [TypeOrmModule.forFeature([ShortLink, LinkSettings]), PermissionsModule],
  controllers: [LinksController, ShortLinkRedirectController],
  providers: [LinksService],
  exports: [LinksService],
})
export class LinksModule {}
