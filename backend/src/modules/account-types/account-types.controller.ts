import { Controller, Get, Post, Patch, Delete, Body, Param, UseGuards, ParseUUIDPipe } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RoleGuard } from '../auth/guards/role.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { UserRole } from '../../common/enums';
import { AccountTypesService } from './account-types.service';
import { CreateAccountTypeDto, UpdateAccountTypeDto } from './dto/account-type.dto';

@ApiTags('account-types')
@Controller('account-types')
export class AccountTypesController {
  constructor(private readonly accountTypesService: AccountTypesService) {}

  @Get()
  @ApiOperation({ summary: 'Account types offered on the signup form (public)' })
  @ApiResponse({ status: 200, description: 'Signup account types' })
  async listSignupOptions() {
    const types = await this.accountTypesService.findSignupOptions();
    return types.map((type) => ({
      key: type.key,
      label: type.label,
      description: type.description,
      requiresApproval: type.requiresApproval,
      allowsClients: type.allowsClients,
      sortOrder: type.sortOrder,
    }));
  }

  @Get('all')
  @UseGuards(JwtAuthGuard, RoleGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List every account type (Platform Admin only)' })
  async listAll() {
    return this.accountTypesService.findAll();
  }

  @Post()
  @UseGuards(JwtAuthGuard, RoleGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create an account type (Platform Admin only)' })
  async create(@Body() dto: CreateAccountTypeDto) {
    return this.accountTypesService.create(dto);
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard, RoleGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update an account type (Platform Admin only)' })
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateAccountTypeDto) {
    return this.accountTypesService.update(id, dto);
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard, RoleGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Delete an unused, non-system account type (Platform Admin only)' })
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.accountTypesService.remove(id);
  }
}
