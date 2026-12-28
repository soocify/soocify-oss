import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { UserEmailsController, EmailVerificationController } from './user-emails.controller';
import { UserEmailsService } from './user-emails.service';
import { User } from './entities/user.entity';
import { UserEmail } from './entities/user-email.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { OrganizationsModule } from '../organizations/organizations.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([User, UserEmail, Organization]),
    OrganizationsModule,
    // Seat limits are a plan limit, so the check comes from there.
    SubscriptionsModule,
    // Removing a hired creator needs to see, and close out, what is still open
    // between the two organizations.
  ],
  controllers: [UsersController, UserEmailsController, EmailVerificationController],
  providers: [UsersService, UserEmailsService],
  exports: [UsersService, UserEmailsService],
})
export class UsersModule {}