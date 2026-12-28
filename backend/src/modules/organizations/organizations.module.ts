import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { OrganizationsController } from './organizations.controller';
import { OrganizationsService } from './organizations.service';
import { Organization } from './entities/organization.entity';
import { OrganizationMember } from './entities/organization-member.entity';
import { OrganizationMembersService } from './organization-members.service';
import { InvitationsService } from './invitations.service';
import { InvitedAccountsService } from './invited-accounts.service';
import { InvitationsController } from './invitations.controller';
import { User } from '../users/entities/user.entity';
import { SocialAccount } from '../social-accounts/entities/social-account.entity';
import { Post } from '../posts/entities/post.entity';
import { Role } from '../permissions/entities/role.entity';
import { Client } from '../clients/entities/client.entity';
import { AccountTypesModule } from '../account-types/account-types.module';
import { MailModule } from '../mail/mail.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Organization,
      OrganizationMember,
      User,
      SocialAccount,
      Post,
      Client,
      Role,
    ]),
    AccountTypesModule,
    MailModule,
    // Approval workflows are a plan capability; the check lives there.
    forwardRef(() => SubscriptionsModule),
  ],
  controllers: [OrganizationsController, InvitationsController],
  providers: [
    OrganizationsService,
    OrganizationMembersService,
    InvitationsService,
    InvitedAccountsService,
  ],
  exports: [OrganizationsService, OrganizationMembersService, InvitationsService],
})
export class OrganizationsModule {}