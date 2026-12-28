import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RoleGuard } from '../auth/guards/role.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../users/entities/user.entity';
import { UserRole, AccountType } from '../../common/enums';
import { RolesService } from './roles.service';

/**
 * An organization managing its own roles.
 *
 * Guarded at admin level throughout: these endpoints decide who can do what, so the
 * ability to call them is itself the most powerful permission in the product.
 */
@ApiTags('roles')
@Controller('roles')
@UseGuards(JwtAuthGuard, RoleGuard)
@ApiBearerAuth()
export class RolesController {
  constructor(private readonly rolesService: RolesService) {}

  @Get()
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'Roles this organization can assign' })
  async list(@CurrentUser() user: User) {
    return this.rolesService.list(user.organizationId);
  }

  /** Everything grantable, for building the role editor. */
  @Get('catalogue')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  @ApiOperation({ summary: 'Permissions a role can be given' })
  async catalogue(@CurrentUser() user: User) {
    // Scoped to what this organization actually has.
    return this.rolesService.catalogue(user.organization?.accountType as AccountType | undefined);
  }

  @Get(':id')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  @ApiOperation({ summary: 'One role, with its permissions' })
  async get(@Param('id') id: string, @CurrentUser() user: User) {
    return this.rolesService.get(id, user.organizationId);
  }

  @Post()
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  @ApiOperation({ summary: 'Create a role with its own permissions' })
  async create(
    @Body()
    body: {
      name: string;
      description?: string;
      baseRole?: UserRole;
      permissionIds?: string[];
    },
    @CurrentUser() user: User,
  ) {
    return this.rolesService.create(user.organizationId, user, body);
  }

  @Put(':id')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  @ApiOperation({ summary: 'Rename a role or change what it grants' })
  async update(
    @Param('id') id: string,
    @Body()
    body: {
      name?: string;
      description?: string;
      baseRole?: UserRole;
      permissionIds?: string[];
      isDefault?: boolean;
    },
    @CurrentUser() user: User,
  ) {
    return this.rolesService.update(id, user.organizationId, user, body);
  }

  @Delete(':id')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  @ApiOperation({ summary: 'Delete a custom role, moving its holders to another' })
  async remove(
    @Param('id') id: string,
    @Query('replacementRoleId') replacementRoleId: string,
    @CurrentUser() user: User,
  ) {
    return this.rolesService.remove(id, user.organizationId, replacementRoleId);
  }

  @Post(':id/assign/:userId')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  @ApiOperation({ summary: 'Give a member this role' })
  async assign(
    @Param('id') id: string,
    @Param('userId') userId: string,
    @CurrentUser() user: User,
  ) {
    return this.rolesService.assignToUser(userId, id, user.organizationId, user);
  }
}
