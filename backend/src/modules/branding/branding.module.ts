import { Global, Module } from '@nestjs/common';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BrandingController } from './branding.controller';
import { BrandingService } from './branding.service';
import { OrganizationBranding } from './branding.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { PermissionsModule } from '../permissions/permissions.module';

/**
 * Global because mail is: any module that sends email needs to know how this
 * organization signs itself, without importing branding explicitly.
 */
@Global()
@Module({
  imports: [
    // Plan capability checks live in the subscriptions module.
    SubscriptionsModule,TypeOrmModule.forFeature([OrganizationBranding, Organization]), PermissionsModule],
  controllers: [BrandingController],
  providers: [BrandingService],
  exports: [BrandingService],
})
export class BrandingModule {}
