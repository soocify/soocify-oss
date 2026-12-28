import { RoleGuard } from '../auth/guards/role.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { UserRole } from '../../common/enums';
import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Param,
  Body,
  Query,
  UseGuards,
  ParseUUIDPipe,
} from '@nestjs/common';
import { IsOptional, IsEnum, IsNumber, IsString, IsBoolean, IsArray, ValidateNested, IsDateString, IsEmail, IsIn } from 'class-validator';
import { Type } from 'class-transformer';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ClientBillingService } from './client-billing.service';
import { ClientBilling, BillingCycle, BillingStatus } from './entities/client-billing.entity';
import { ClientInvoice, InvoiceStatus } from './entities/client-invoice.entity';
import { CurrentUser } from '../auth/decorators/current-user.decorator';

// DTOs
class CreateBillingSettingsDto {
  @IsOptional()
  @IsIn(['weekly', 'biweekly', 'monthly', 'quarterly', 'yearly', 'custom'])
  billingCycle?: BillingCycle;

  @IsOptional()
  @IsNumber()
  rate?: number;

  @IsOptional()
  @IsString()
  currency?: string;

  @IsOptional()
  @IsIn(['active', 'paused', 'cancelled'])
  status?: BillingStatus;

  @IsOptional()
  @IsNumber()
  billingDay?: number;

  @IsOptional()
  @IsDateString()
  nextBillingDate?: Date;

  @IsOptional()
  @IsBoolean()
  autoGenerateInvoice?: boolean;

  @IsOptional()
  @IsBoolean()
  sendInvoiceEmail?: boolean;

  @IsOptional()
  @IsString()
  notes?: string;
}

class InvoiceItemDto {
  @IsString()
  description: string;

  @IsNumber()
  quantity: number;

  @IsNumber()
  unitPrice: number;
}

class CreateInvoiceDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => InvoiceItemDto)
  items: InvoiceItemDto[];

  @IsOptional()
  @IsDateString()
  dueDate?: Date;

  @IsOptional()
  @IsString()
  notes?: string;

  @IsOptional()
  @IsString()
  terms?: string;

  @IsOptional()
  @IsNumber()
  taxRate?: number;

  @IsOptional()
  @IsNumber()
  discountAmount?: number;

  @IsOptional()
  @IsString()
  currency?: string;
}

// Amounts, status and ownership are deliberately absent: amounts are derived from
// the items, status has its own route, and ownership never changes.
class UpdateInvoiceDto {
  @IsOptional()
  @IsDateString()
  dueDate?: Date;

  @IsOptional()
  @IsString()
  notes?: string;

  @IsOptional()
  @IsString()
  terms?: string;

  @IsOptional()
  @IsString()
  paymentInstructions?: string;
}

class UpdateInvoiceStatusDto {
  @IsIn(['draft', 'pending', 'sent', 'paid', 'partially_paid', 'overdue', 'cancelled', 'refunded'])
  status: InvoiceStatus;

  @IsOptional()
  @IsDateString()
  paidDate?: Date;

  @IsOptional()
  @IsString()
  paymentMethod?: string;

  @IsOptional()
  @IsString()
  transactionId?: string;

  @IsOptional()
  @IsNumber()
  amountPaid?: number;
}

class SendInvoiceDto {
  @IsEmail()
  email: string;
}

@Controller('clients/:clientId/billing')
@UseGuards(JwtAuthGuard)
export class ClientBillingController {
  constructor(private readonly billingService: ClientBillingService) {}

  // ============ BILLING SETTINGS ============

  @Get('settings')
  async getBillingSettings(
    @Param('clientId', ParseUUIDPipe) clientId: string,
    @CurrentUser() user: any,
  ): Promise<ClientBilling | null> {
    return this.billingService.getBillingSettings(clientId, user.organizationId);
  }

  @UseGuards(RoleGuard)

  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)

  @Post('settings')
  async createOrUpdateBillingSettings(
    @Param('clientId', ParseUUIDPipe) clientId: string,
    @CurrentUser() user: any,
    @Body() data: CreateBillingSettingsDto,
  ): Promise<ClientBilling> {
    return this.billingService.createOrUpdateBillingSettings(clientId, user.organizationId, data);
  }

  // ============ INVOICES ============

  @Get('invoices')
  async getInvoices(
    @Param('clientId', ParseUUIDPipe) clientId: string,
    @CurrentUser() user: any,
    @Query('status') status?: InvoiceStatus,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): Promise<{ invoices: ClientInvoice[]; total: number }> {
    return this.billingService.getInvoices(clientId, user.organizationId, {
      status,
      startDate: startDate ? new Date(startDate) : undefined,
      endDate: endDate ? new Date(endDate) : undefined,
      limit: limit ? parseInt(limit, 10) : undefined,
      offset: offset ? parseInt(offset, 10) : undefined,
    });
  }

  @Get('summary')
  async getBillingSummary(
    @Param('clientId', ParseUUIDPipe) clientId: string,
    @CurrentUser() user: any,
  ) {
    return this.billingService.getBillingSummary(clientId, user.organizationId);
  }

  @UseGuards(RoleGuard)

  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)

  @Post('invoices')
  async createInvoice(
    @Param('clientId', ParseUUIDPipe) clientId: string,
    @CurrentUser() user: any,
    @Body() data: CreateInvoiceDto,
  ): Promise<ClientInvoice> {
    return this.billingService.createInvoice(clientId, user.organizationId, data);
  }

  @Get('invoices/:invoiceId')
  async getInvoice(
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @CurrentUser() user: any,
  ): Promise<ClientInvoice> {
    return this.billingService.getInvoice(invoiceId, user.organizationId);
  }

  @UseGuards(RoleGuard)

  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)

  @Put('invoices/:invoiceId')
  async updateInvoice(
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @CurrentUser() user: any,
    @Body() data: UpdateInvoiceDto,
  ): Promise<ClientInvoice> {
    return this.billingService.updateInvoice(invoiceId, user.organizationId, data);
  }

  @UseGuards(RoleGuard)

  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)

  @Put('invoices/:invoiceId/status')
  async updateInvoiceStatus(
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @CurrentUser() user: any,
    @Body() data: UpdateInvoiceStatusDto,
  ): Promise<ClientInvoice> {
    return this.billingService.updateInvoiceStatus(invoiceId, user.organizationId, data.status, {
      paidDate: data.paidDate,
      paymentMethod: data.paymentMethod,
      transactionId: data.transactionId,
      amountPaid: data.amountPaid,
    });
  }

  @UseGuards(RoleGuard)

  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)

  @Post('invoices/:invoiceId/send')
  async sendInvoice(
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @CurrentUser() user: any,
    @Body() data: SendInvoiceDto,
  ): Promise<ClientInvoice> {
    return this.billingService.sendInvoice(invoiceId, user.organizationId, data.email);
  }

  @UseGuards(RoleGuard)

  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)

  @Delete('invoices/:invoiceId')
  async deleteInvoice(
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @CurrentUser() user: any,
  ): Promise<void> {
    return this.billingService.deleteInvoice(invoiceId, user.organizationId);
  }
}

// Controller for organization-level invoice management
@Controller('invoices')
@UseGuards(JwtAuthGuard)
export class InvoicesController {
  constructor(private readonly billingService: ClientBillingService) {}

  @Get()
  async getOrganizationInvoices(
    @CurrentUser() user: any,
    @Query('status') status?: InvoiceStatus,
    @Query('clientId') clientId?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): Promise<{ invoices: ClientInvoice[]; total: number }> {
    return this.billingService.getInvoicesByOrganization(user.organizationId, {
      status,
      clientId,
      limit: limit ? parseInt(limit, 10) : undefined,
      offset: offset ? parseInt(offset, 10) : undefined,
    });
  }

  @Get(':invoiceId')
  async getInvoice(
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @CurrentUser() user: any,
  ): Promise<ClientInvoice> {
    return this.billingService.getInvoice(invoiceId, user.organizationId);
  }
}
