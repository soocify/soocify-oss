import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MailModule } from '../mail/mail.module';
import { NotificationLog } from './entities/notification-log.entity';
import { NotificationLogService } from './notification-log.service';
import { NotificationLogController } from './notification-log.controller';

/** Global: anything that emails somebody should be recording that it did. */
@Global()
@Module({
  imports: [TypeOrmModule.forFeature([NotificationLog]), MailModule],
  controllers: [NotificationLogController],
  providers: [NotificationLogService],
  exports: [NotificationLogService],
})
export class NotificationLogModule {}
