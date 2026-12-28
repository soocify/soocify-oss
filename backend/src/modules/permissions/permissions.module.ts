import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Permission } from './entities/permission.entity';
import { RolePermission } from './entities/role-permission.entity';
import { UserSidebarAccess } from './entities/user-sidebar-access.entity';
import { SidebarItem } from './entities/sidebar-item.entity';
import { Role } from './entities/role.entity';
import { UserPermission } from './entities/user-permission.entity';
import { UserPermissionsService } from './user-permissions.service';
import { Organization } from '../organizations/entities/organization.entity';
import { RolesService } from './roles.service';
import { RolesController } from './roles.controller';
import { User } from '../users/entities/user.entity';
import { OrganizationMember } from '../organizations/entities/organization-member.entity';
import { PermissionsService } from './permissions.service';
import { PermissionsController } from './permissions.controller';
import { RealtimeModule } from '../realtime/realtime.module';
import { OrganizationsModule } from '../organizations/organizations.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Permission,
      RolePermission,
      UserSidebarAccess,
      SidebarItem,
      Role,
      User,
      OrganizationMember,
      Organization,
      UserPermission,
    ]),
    RealtimeModule,
    OrganizationsModule,
  ],
  providers: [PermissionsService, RolesService, UserPermissionsService],
  controllers: [PermissionsController, RolesController],
  exports: [PermissionsService, RolesService, UserPermissionsService],
})
export class PermissionsModule {}