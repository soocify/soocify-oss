import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { changeStamps } from '../realtime/change-stamps';
import { Controller, Post, Body, UseGuards, Request, HttpCode, HttpStatus, Get, Delete, Patch, Param, Query } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth, ApiTooManyRequestsResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { GoogleRegisterDto, GoogleSignInDto } from './dto/google-auth.dto';
import { AuthService } from './auth.service';
import { LocalAuthGuard } from './guards/local-auth.guard';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { RegisterDto } from './dto/register.dto';
import { VerifyRegistrationOtpDto } from './dto/verify-registration-otp.dto';
import { LoginDto } from './dto/login.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { VerifyTwoFactorDto } from './dto/two-factor.dto';
import { UpdateSecuritySettingsDto } from './dto/update-security-settings.dto';
import { CurrentUser } from './decorators/current-user.decorator';
import { User } from '@/modules/users/entities/user.entity';
import { AuthenticatedRequest } from '@/common/interfaces';
import { getClientIp } from '@/common/utils';
import { PermissionsVersionService } from '@/modules/realtime/permissions-version.service';

function sessionMeta(req: AuthenticatedRequest) {
  return {
    ipAddress: getClientIp(req),
    userAgent: req.headers['user-agent'] || null,
    // The app sends the device's timezone on every request.
    timezone: (req.headers['x-client-timezone'] as string) || null,
  };
}

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly permissionsVersion: PermissionsVersionService,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  /**
   * The newest arrival or read among my notifications here. Read from the table, not
   * from memory: notifications are sent by whichever instance created them.
   */
  private async notificationsChangedAt(userId: string, organizationId?: string): Promise<number | null> {
    if (!organizationId) return null;
    try {
      const [row] = await this.dataSource.query(
        `SELECT EXTRACT(EPOCH FROM MAX(GREATEST(created_at, COALESCE(read_at, created_at)))) * 1000 AS at
           FROM in_app_notifications WHERE user_id = $1 AND organization_id = $2`,
        [userId, organizationId],
      );
      return row?.at ? Math.ceil(Number(row.at)) : null;
    } catch {
      return null;
    }
  }

  @Post('register')
  @Throttle({ default: { limit: 5, ttl: 60000 } }) // 5 registrations per minute per IP
  @ApiOperation({ summary: 'Register a new user and organization' })
  @ApiResponse({ status: 201, description: 'User successfully registered' })
  @ApiResponse({ status: 400, description: 'Bad request' })
  @ApiResponse({ status: 409, description: 'User already exists' })
  @ApiTooManyRequestsResponse({ description: 'Too many registration attempts' })
  register(@Body() registerDto: RegisterDto, @Request() req: AuthenticatedRequest) {
    return this.authService.register(registerDto, sessionMeta(req));
  }

  @Post('register/request-otp')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @ApiOperation({ summary: 'Validate a signup and email a verification code' })
  @ApiResponse({ status: 201, description: 'Code sent' })
  @ApiResponse({ status: 409, description: 'Email or organization name already taken' })
  requestRegistrationOtp(@Body() registerDto: RegisterDto) {
    return this.authService.requestRegistrationOtp(registerDto);
  }

  @Post('register/verify-otp')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperation({ summary: 'Confirm the code and create the account' })
  @ApiResponse({ status: 201, description: 'Account created' })
  @ApiResponse({ status: 400, description: 'Code is wrong or expired' })
  verifyRegistrationOtp(
    @Body() dto: VerifyRegistrationOtpDto,
    @Request() req: AuthenticatedRequest,
  ) {
    return this.authService.verifyRegistrationOtp(dto.email, dto.code, sessionMeta(req));
  }

  @Post('login')
  @Throttle({ default: { limit: 10, ttl: 60000 } }) // 10 login attempts per minute per IP
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Login user' })
  @ApiResponse({ status: 200, description: 'User successfully logged in' })
  @ApiResponse({ status: 401, description: 'Invalid credentials' })
  @ApiTooManyRequestsResponse({ description: 'Too many login attempts' })
  login(@Body() loginDto: LoginDto, @Request() req: AuthenticatedRequest) {
    return this.authService.login(loginDto, sessionMeta(req));
  }

  @Get('google/config')
  @ApiOperation({ summary: 'Whether "Continue with Google" is available, and its client id' })
  googleConfig() {
    return this.authService.googleConfig();
  }

  @Post('google')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Sign in with Google. Existing accounts are signed in; new people get a signupToken and their Google profile',
  })
  google(@Body() dto: GoogleSignInDto, @Request() req: AuthenticatedRequest) {
    return this.authService.signInWithGoogle(dto, sessionMeta(req));
  }

  @Post('google/register')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @ApiOperation({ summary: 'Finish a Google signup with the remaining details, and sign in' })
  @ApiResponse({ status: 409, description: 'Organization name already taken' })
  googleRegister(@Body() dto: GoogleRegisterDto, @Request() req: AuthenticatedRequest) {
    return this.authService.registerWithGoogle(dto, sessionMeta(req));
  }

  @Post('logout')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Logout user' })
  @ApiResponse({ status: 200, description: 'User successfully logged out' })
  logout(@CurrentUser() user: User, @Request() req: AuthenticatedRequest) {
    const token = req.headers.authorization?.replace('Bearer ', '') || '';
    return this.authService.logout(user.id, token);
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Refresh access token' })
  @ApiResponse({ status: 200, description: 'Token successfully refreshed' })
  @ApiResponse({ status: 401, description: 'Invalid refresh token' })
  refreshToken(@Body() refreshTokenDto: RefreshTokenDto, @Request() req: AuthenticatedRequest) {
    return this.authService.refreshToken(refreshTokenDto, sessionMeta(req));
  }

  @Post('change-password')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Change user password' })
  @ApiResponse({ status: 200, description: 'Password successfully changed' })
  @ApiResponse({ status: 401, description: 'Invalid current password' })
  changePassword(@CurrentUser() user: User, @Body() changePasswordDto: ChangePasswordDto) {
    return this.authService.changePassword(user.id, changePasswordDto);
  }

  @Post('forgot-password')
  @Throttle({ default: { limit: 5, ttl: 60000 } }) // 5 reset requests per minute per IP
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Email a password reset link' })
  @ApiResponse({ status: 200, description: 'Reset link sent if the email is registered' })
  @ApiTooManyRequestsResponse({ description: 'Too many reset attempts' })
  forgotPassword(@Body() forgotPasswordDto: ForgotPasswordDto) {
    return this.authService.forgotPassword(forgotPasswordDto);
  }

  @Post('reset-password')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Set a new password using a reset token' })
  @ApiResponse({ status: 200, description: 'Password successfully reset' })
  @ApiResponse({ status: 400, description: 'Token is invalid or expired' })
  resetPassword(@Body() resetPasswordDto: ResetPasswordDto) {
    return this.authService.resetPassword(resetPasswordDto);
  }

  @Post('switch-organization')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Switch the session to another organization you belong to' })
  @ApiResponse({ status: 200, description: 'New tokens for that organization' })
  @ApiResponse({ status: 403, description: 'Not a member of that organization' })
  switchOrganization(
    @CurrentUser() user: User,
    @Body() body: { organizationId: string },
    @Request() req: AuthenticatedRequest,
  ) {
    return this.authService.switchOrganization(user.id, body.organizationId, sessionMeta(req));
  }

  @Get('organizations')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List the organizations this account can work in' })
  @ApiResponse({ status: 200, description: 'Organizations with the role held in each' })
  listOrganizations(@CurrentUser() user: User) {
    return this.authService.listOrganizations(user);
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get current user info' })
  @ApiResponse({ status: 200, description: 'Current user info' })
  async getMe(@CurrentUser() user: User) {
    // For the active organization (user.organizationId is pointed at it per request).
    // The client compares this with the version its cached permissions were loaded
    // under, and refetches if they differ: the backstop for a missed realtime push.
    // Assigned onto the entity rather than spread, so serialization still applies
    // its @Exclude rules.
    const [permissionsVersion, notificationsAt] = await Promise.all([
      this.permissionsVersion.current(user.id, user.organizationId),
      this.notificationsChangedAt(user.id, user.organizationId),
    ]);
    // When each kind of shared data last changed, so the client re-reads only the
    // saved copies that are now out of date (see realtime/change-stamps).
    const changes = changeStamps(user.organizationId);
    if (notificationsAt) changes.resources.notifications = notificationsAt;
    return Object.assign(user, { permissionsVersion, changes });
  }

  @Get('security-settings')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get current user security settings (2FA state, session timeout)' })
  @ApiResponse({ status: 200, description: 'Security settings' })
  getSecuritySettings(@CurrentUser() user: User) {
    return this.authService.getSecuritySettings(user.id);
  }

  @Patch('security-settings')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Update security settings (session timeout)' })
  @ApiResponse({ status: 200, description: 'Security settings updated' })
  updateSecuritySettings(@CurrentUser() user: User, @Body() dto: UpdateSecuritySettingsDto) {
    return this.authService.updateSecuritySettings(user.id, dto);
  }

  @Post('2fa/setup')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Begin 2FA enrollment (returns secret + QR code)' })
  @ApiResponse({ status: 200, description: 'Provisioning secret and QR code' })
  setup2FA(@CurrentUser() user: User) {
    return this.authService.setup2FA(user.id);
  }

  @Post('2fa/enable')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify code and enable 2FA (returns recovery codes)' })
  @ApiResponse({ status: 200, description: '2FA enabled' })
  @ApiResponse({ status: 401, description: 'Invalid code' })
  enable2FA(@CurrentUser() user: User, @Body() dto: VerifyTwoFactorDto) {
    return this.authService.enable2FA(user.id, dto.code);
  }

  @Post('2fa/disable')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify code and disable 2FA' })
  @ApiResponse({ status: 200, description: '2FA disabled' })
  @ApiResponse({ status: 401, description: 'Invalid code' })
  disable2FA(@CurrentUser() user: User, @Body() dto: VerifyTwoFactorDto) {
    return this.authService.disable2FA(user.id, dto.code);
  }

  @Get('sessions')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'List active login sessions / devices for current user' })
  @ApiResponse({ status: 200, description: 'List of active sessions with device and location info' })
  getSessions(@CurrentUser() user: User, @Request() req: AuthenticatedRequest) {
    const token = req.headers.authorization?.replace('Bearer ', '') || '';
    return this.authService.getSessions(user.id, token);
  }

  @Delete('sessions/others')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Revoke all sessions except the current one' })
  @ApiResponse({ status: 200, description: 'Other sessions revoked' })
  revokeOtherSessions(@CurrentUser() user: User, @Request() req: AuthenticatedRequest) {
    const token = req.headers.authorization?.replace('Bearer ', '') || '';
    return this.authService.revokeOtherSessions(user.id, token);
  }

  @Delete('sessions/:id')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Revoke (sign out) a specific session by id' })
  @ApiResponse({ status: 200, description: 'Session revoked' })
  @ApiResponse({ status: 404, description: 'Session not found' })
  revokeSession(@CurrentUser() user: User, @Param('id') id: string) {
    return this.authService.revokeSession(user.id, id);
  }

  @Get('check-slug')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Check if organization slug is available' })
  @ApiResponse({ status: 200, description: 'Slug availability status' })
  async checkSlug(@Query('slug') slug: string) {
    const available = await this.authService.checkSlugAvailability(slug);
    return { available };
  }
}