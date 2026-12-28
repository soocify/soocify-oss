import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MailService } from './mail.service';
import { EmailLogService } from './email-log.service';
import { EmailLog } from './entities/email-log.entity';
import { EmailEventsController, EmailLogController } from './email-log.controller';
import { PlatformModule } from '../platform/platform.module';

/**
 * Global so any module can inject MailService without importing MailModule.
 * Email is a cross-cutting concern (reminders, invoices, notifications).
 */
@Global()
@Module({
  imports: [TypeOrmModule.forFeature([EmailLog]), PlatformModule],
  controllers: [EmailEventsController, EmailLogController],
  providers: [MailService, EmailLogService],
  exports: [MailService, EmailLogService],
})
export class MailModule {}
