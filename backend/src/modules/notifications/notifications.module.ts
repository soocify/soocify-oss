import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { User } from '../users/entities/user.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { NotificationPreferencesService } from './notification-preferences.service';
import { NotificationEmailService } from './notification-email.service';
import { PerformanceReportService } from './performance-report.service';
import { MarketingEmailService } from './marketing-email.service';
import { NotificationsController } from './notifications.controller';
import { PushService } from './push.service';
import { PushCleanupTask } from './push-cleanup.task';
import { DeviceToken } from './entities/device-token.entity';
import { PostPlatform } from '../posts/entities/post-platform.entity';
import { AnalyticsModule } from '../analytics/analytics.module';
import { InAppNotification } from './entities/in-app-notification.entity';
import { InAppNotificationsService } from './in-app-notifications.service';
import { OrganizationMember } from '../organizations/entities/organization-member.entity';
import { RealtimeModule } from '../realtime/realtime.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([User, Organization, DeviceToken, PostPlatform, InAppNotification, OrganizationMember]),
    forwardRef(() => AnalyticsModule),
    RealtimeModule,
  ],
  providers: [
    NotificationPreferencesService,
    NotificationEmailService,
    PerformanceReportService,
    MarketingEmailService,
    PushService,
    PushCleanupTask,
    InAppNotificationsService,
  ],
  controllers: [NotificationsController],
  exports: [
    NotificationPreferencesService,
    NotificationEmailService,
    PerformanceReportService,
    MarketingEmailService,
    PushService,
    InAppNotificationsService,
  ],
})
export class NotificationsModule {}
