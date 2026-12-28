import { Controller, Get, Post, Put, Delete, Body, Param, Query, UseGuards, Req } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { PlatformService } from './platform.service';
import { PlatformSettingsService, SETTING_KEYS, SECRET_SETTING_KEYS } from './platform-settings.service';
import { MailService } from '../mail/mail.service';
import { DocumentType } from './entities/legal-document.entity';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RoleGuard } from '../auth/guards/role.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../users/entities/user.entity';
import { UserRole } from '../../common/enums';

@ApiTags('platform')
@Controller('platform')
export class PlatformController {
  constructor(
    private readonly platformService: PlatformService,
    private readonly platformSettingsService: PlatformSettingsService,
    private readonly mailService: MailService,
  ) {}

  /**
   * Which currency to quote prices in for whoever is asking.
   *
   * Public, because the pricing page is the main place it matters and nobody has signed
   * in yet. Signed-in pages should prefer the organization's stored country, which is
   * what they are actually billed on — this is a guess from the network, good enough to
   * choose a label and never good enough to decide what someone is charged.
   */
  // ---- Platform settings (super-admin) ------------------------------------

  @UseGuards(JwtAuthGuard, RoleGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @Get('settings')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get all platform settings (Platform Admin only)' })
  async getSettings() {
    const settings = await this.platformSettingsService.getAll();

    // Never leak secret values (e.g. SMTP password) — expose only a "is set" flag.
    const safe: Record<string, string | null | boolean> = {};
    for (const [k, v] of Object.entries(settings)) {
      if (SECRET_SETTING_KEYS.includes(k as any)) continue;
      safe[k] = v;
    }

    return {
      ...safe,
      // Always surface the resolved FX rate (falls back to env/default when unset).
      // Write-only secret: report whether a password is configured, not its value.
      MAIL_PASS_SET: !!settings[SETTING_KEYS.MAIL_PASS] || !!(await this.platformSettingsService.getString(SETTING_KEYS.MAIL_PASS)),
      // Same for the AI provider key, so the form can say "configured" without
      // ever sending the key back to the browser.
      AI_API_KEY_SET: !!settings[SETTING_KEYS.AI_API_KEY] || !!(await this.platformSettingsService.getString(SETTING_KEYS.AI_API_KEY)),
      GEMINI_API_KEY_SET: !!(await this.platformSettingsService.getString(SETTING_KEYS.GEMINI_API_KEY)),
    };
  }

  @UseGuards(JwtAuthGuard, RoleGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @Put('settings')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Bulk-update platform settings (Platform Admin only)' })
  async updateSettings(
    @Body() body: Record<string, unknown>,
    @CurrentUser() user: User,
  ) {
    const updated: string[] = [];
    for (const [key, value] of Object.entries(body || {})) {
      // Skip display-only/derived keys the GET response includes for convenience.
      if (key.endsWith('_SET') || key === 'NPR_PER_USD') continue;
      // Write-only secrets: ignore blank submits so we never wipe a stored value.
      if (SECRET_SETTING_KEYS.includes(key as any) && !String(value ?? '').trim()) continue;
      await this.platformSettingsService.set(key, String(value ?? ''), user.id);
      updated.push(key);
    }
    return { message: 'Settings saved', updated };
  }

  @UseGuards(JwtAuthGuard, RoleGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @Put('settings/:key')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update a platform setting (Platform Admin only)' })
  async updateSetting(
    @Param('key') key: string,
    @Body() data: { value: string; description?: string },
    @CurrentUser() user: User,
  ) {
    // Write-only secrets: ignore blank submits so we never wipe a stored password
    // when the field is left empty (the UI shows a placeholder, not the value).
    if (SECRET_SETTING_KEYS.includes(key as any) && !data.value?.trim()) {
      return { key, updated: false };
    }
    return this.platformSettingsService.set(key, data.value, user.id, data.description);
  }

  @UseGuards(JwtAuthGuard, RoleGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @Post('settings/test-email')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Send a test email using the current SMTP settings (Platform Admin only)' })
  async sendTestEmail(@Body() body: { to?: string }, @CurrentUser() user: User) {
    const to = body?.to?.trim() || user.email;
    return this.mailService.sendTest(to);
  }

  // Public endpoints for viewing legal documents
  @Public()
  @Get('legal/:type')
  @ApiOperation({ summary: 'Get legal document (public)' })
  @ApiResponse({ status: 200, description: 'Legal document retrieved successfully' })
  async getLegalDocument(@Param('type') type: string) {
    const documentType = type === 'terms' ? DocumentType.TERMS_AND_CONDITIONS : DocumentType.PRIVACY_POLICY;
    return this.platformService.getLegalDocument(documentType);
  }

  @Public()
  @Get('legal')
  @ApiOperation({ summary: 'Get all legal documents (public)' })
  @ApiResponse({ status: 200, description: 'Legal documents retrieved successfully' })
  async getAllLegalDocuments() {
    return this.platformService.getAllLegalDocuments();
  }

  // Protected endpoints for platform admins
  @UseGuards(JwtAuthGuard, RoleGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @Put('legal/:type')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create or update legal document (Platform Admin only)' })
  @ApiResponse({ status: 200, description: 'Legal document updated successfully' })
  async createOrUpdateLegalDocument(
    @Param('type') type: string,
    @Body() data: {
      content: string;
      version: string;
      effectiveDate?: string;
    },
    @CurrentUser() user: User,
  ) {
    const documentType = type === 'terms' ? DocumentType.TERMS_AND_CONDITIONS : DocumentType.PRIVACY_POLICY;
    const effectiveDate = data.effectiveDate ? new Date(data.effectiveDate) : undefined;

    return this.platformService.createOrUpdateLegalDocument(
      documentType,
      data.content,
      data.version,
      user.id,
      effectiveDate,
    );
  }

  @UseGuards(JwtAuthGuard, RoleGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @Delete('legal/:type')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Delete legal document (Platform Admin only)' })
  @ApiResponse({ status: 200, description: 'Legal document deleted successfully' })
  async deleteLegalDocument(@Param('type') type: string) {
    const documentType = type === 'terms' ? DocumentType.TERMS_AND_CONDITIONS : DocumentType.PRIVACY_POLICY;
    await this.platformService.deleteLegalDocument(documentType);
    return { message: 'Legal document deleted successfully' };
  }
}
