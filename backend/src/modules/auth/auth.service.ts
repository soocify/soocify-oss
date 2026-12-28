import { isValidTimeZone } from '../../common/utils/zoned-time';
import { Injectable, UnauthorizedException, BadRequestException, ConflictException, NotFoundException, ForbiddenException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource } from 'typeorm';
import * as bcrypt from 'bcrypt';
import { randomInt } from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import { randomBytes, createHash } from 'crypto';
import { authenticator } from 'otplib';
import * as QRCode from 'qrcode';
import { User } from '../users/entities/user.entity';
import { UserSession } from '../users/entities/user-session.entity';
import { LoginAlertService } from './login-alert.service';
import { Organization } from '../organizations/entities/organization.entity';
import { AccountType, UserRole, PaymentStatus, BillingCycle, OrganizationApprovalStatus } from '../../common/enums';
import { AccountTypesService } from '../account-types/account-types.service';
import { LegalDocument, DocumentType } from '../platform/entities/legal-document.entity';
import { RegisterDto } from './dto/register.dto';
import { GoogleRegisterDto, GoogleSignInDto } from './dto/google-auth.dto';
import { GoogleIdentityService, GoogleProfile } from './google-identity.service';
import { LoginDto } from './dto/login.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { PendingRegistration } from './entities/pending-registration.entity';
import { MailService } from '../mail/mail.service';
import { OrganizationMembersService } from '../organizations/organization-members.service';
import { OrganizationMember } from '../organizations/entities/organization-member.entity';
import { UpdateSecuritySettingsDto } from './dto/update-security-settings.dto';
import { parseUserAgent, lookupLocation } from '../../common/utils';

export interface SessionMeta {
  ipAddress?: string | null;
  userAgent?: string | null;
  /** The device's IANA timezone, from the X-Client-Timezone header. */
  timezone?: string | null;
}

@Injectable()
export class AuthService {
  constructor(
    @InjectRepository(User)
    private userRepository: Repository<User>,
    @InjectRepository(UserSession)
    private sessionRepository: Repository<UserSession>,
    @InjectRepository(Organization)
    private organizationRepository: Repository<Organization>,
    @InjectRepository(PendingRegistration)
    private pendingRegistrationRepository: Repository<PendingRegistration>,
    @InjectRepository(LegalDocument)
    private legalDocumentRepository: Repository<LegalDocument>,
    private accountTypesService: AccountTypesService,
    private jwtService: JwtService,
    private configService: ConfigService,
    private dataSource: DataSource,
    private mailService: MailService,
    private membersService: OrganizationMembersService,
    private loginAlerts: LoginAlertService,
    private googleIdentity: GoogleIdentityService,
  ) { }

  /** How long a signup code stays valid, and how long before another may be sent. */
  private static readonly OTP_TTL_MINUTES = 10;
  private static readonly OTP_RESEND_SECONDS = 60;

  /** How long a password-reset link stays valid. */
  private static readonly RESET_TTL_MINUTES = 60;
  private static readonly OTP_MAX_ATTEMPTS = 5;

  /**
   * Step one of signup: validate everything, hold it, and email a code.
   *
   * Nothing is written to organizations or users here — an unverified signup
   * must not squat an email address or an organization's name.
   */
  async requestRegistrationOtp(registerDto: RegisterDto): Promise<{ email: string; expiresInMinutes: number }> {
    const email = registerDto.email.toLowerCase().trim();

    const existingUser = await this.userRepository.findOne({ where: { email } });
    if (existingUser) {
      throw new ConflictException('User with this email already exists');
    }

    // Resolve the workspace now so the code that is about to be emailed belongs to
    // a signup that can actually complete.
    const identity = await this.resolveWorkspaceIdentity(registerDto);

    // Only a slug the person typed is refused; a derived one was already
    // resolved to something free.
    if (registerDto.organizationSlug) {
      const existingOrg = await this.organizationRepository.findOne({
        where: { slug: identity.organizationSlug },
      });
      if (existingOrg) {
        throw new ConflictException('That organization name is already taken');
      }
    }

    const pending = await this.pendingRegistrationRepository.findOne({ where: { email } });

    // Don't let the endpoint be turned into a mail bomb aimed at someone else.
    if (pending && Date.now() - pending.lastSentAt.getTime() < AuthService.OTP_RESEND_SECONDS * 1000) {
      const wait = Math.ceil(
        (AuthService.OTP_RESEND_SECONDS * 1000 - (Date.now() - pending.lastSentAt.getTime())) / 1000,
      );
      throw new BadRequestException(`Please wait ${wait}s before requesting another code.`);
    }

    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const record = pending || this.pendingRegistrationRepository.create({ email });

    record.email = email;
    // The password is hashed now, so a pending row never holds it in the clear.
    record.payload = {
      ...registerDto,
      ...identity,
      email,
      password: await bcrypt.hash(registerDto.password, 10),
    };
    record.codeHash = await bcrypt.hash(code, 10);
    record.expiresAt = new Date(Date.now() + AuthService.OTP_TTL_MINUTES * 60 * 1000);
    record.attempts = 0;
    record.lastSentAt = new Date();

    await this.pendingRegistrationRepository.save(record);

    await this.mailService.sendTemplate({
      to: email,
      subject: `${code} is your Soocify verification code`,
      template: 'verify-email',
      data: {
        heading: 'Confirm your email',
        preheader: `Your code is ${code}`,
        accent: undefined,
        firstName: registerDto.firstName,
        code,
        expiryMinutes: AuthService.OTP_TTL_MINUTES,
      },
    });

    return { email, expiresInMinutes: AuthService.OTP_TTL_MINUTES };
  }

  /**
   * Step two: check the code, then create the account for real.
   */
  async verifyRegistrationOtp(email: string, code: string, meta?: SessionMeta) {
    const normalizedEmail = email.toLowerCase().trim();
    const pending = await this.pendingRegistrationRepository.findOne({
      where: { email: normalizedEmail },
    });

    if (!pending) {
      throw new BadRequestException('No pending signup for this email. Start again.');
    }

    if (pending.expiresAt.getTime() < Date.now()) {
      await this.pendingRegistrationRepository.remove(pending);
      throw new BadRequestException('That code has expired. Request a new one.');
    }

    if (pending.attempts >= AuthService.OTP_MAX_ATTEMPTS) {
      await this.pendingRegistrationRepository.remove(pending);
      throw new BadRequestException('Too many incorrect codes. Start again.');
    }

    const matches = await bcrypt.compare(String(code).trim(), pending.codeHash);
    if (!matches) {
      pending.attempts += 1;
      await this.pendingRegistrationRepository.save(pending);
      throw new BadRequestException('That code is not correct.');
    }

    // Verified: hand the stored payload to the normal registration path. Its
    // password is already a bcrypt hash, which the User entity's hash hook
    // passes through untouched.
    const result = await this.register(pending.payload as RegisterDto, meta, {
      emailVerified: true,
    });

    await this.pendingRegistrationRepository.remove(pending);

    // The account exists now, so welcome them to it. A failure here must not
    // undo a successful signup.
    try {
      await this.mailService.sendTemplate({
        to: normalizedEmail,
        subject: 'Welcome to Soocify',
        template: 'welcome',
        data: {
          heading: 'Welcome to Soocify',
          preheader: `${result.organization?.name} is ready`,
          firstName: pending.payload.firstName,
          organizationName: result.organization?.name,
          // Actual trial length; free plans have no trial end and get no trial line.
          trialDays: result.organization?.trialEndDate
            ? Math.round((new Date(result.organization.trialEndDate).getTime() - Date.now()) / 86_400_000)
            : undefined,
          dashboardUrl: `${process.env.FRONTEND_URL || ''}/dashboard`,
        },
      });
    } catch {
      // Logged by MailService; the signup stands either way.
    }

    return result;
  }

  async register(
    registerDto: RegisterDto,
    meta?: SessionMeta,
    options?: { emailVerified?: boolean; avatarUrl?: string | null },
  ) {
    const { password, firstName, lastName, accountType, country, timezone, acceptedPrivacyPolicy } = registerDto;
    const email = (registerDto.email || '').trim().toLowerCase();

    // A creator does not name a workspace; theirs is named after them.
    const identity = await this.resolveWorkspaceIdentity(registerDto);
    const organizationName = identity.organizationName;
    let organizationSlug = identity.organizationSlug;

    // An account may only exist if its owner accepted the privacy policy.
    if (!acceptedPrivacyPolicy) {
      throw new BadRequestException('You must accept the privacy policy to create an account.');
    }

    // Check if user already exists case-insensitively (before transaction)
    const existingUser = await this.userRepository
      .createQueryBuilder('u')
      .where('LOWER(u.email) = :email', { email })
      .getOne();
    if (existingUser) {
      throw new ConflictException('User with this email already exists');
    }

    // Check if slug is already taken (before transaction). A derived slug has
    // already been resolved to a free one, so only a chosen one can clash — and the
    // pending row from the OTP step can go stale if someone took it meanwhile.
    const existingOrg = await this.organizationRepository.findOne({ where: { slug: organizationSlug } });
    if (existingOrg) {
      if (registerDto.organizationSlug) {
        throw new ConflictException('That organization name is already taken');
      }
      // Derived, and taken since the code was emailed: take the next one free
      // rather than fail a signup the person has already verified.
      organizationSlug = await this.findAvailableSlug(this.generateSlug(organizationName));
    }

    // The set of account types lives in the database, so what a signup may ask
    // for is whatever the platform owner has published for self-serve signup.
    const accountTypeDefinition = await this.accountTypesService.resolveForSignup(accountType);
    const accountTypeKey = accountTypeDefinition.key;

    // Use transaction for all database operations
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      // Which version of the policy they accepted, as published right now.
      const privacyPolicy = await this.legalDocumentRepository.findOne({
        where: { type: DocumentType.PRIVACY_POLICY, isActive: true },
      });

      // Types the owner marked as needing review (creator, by default) cannot
      // publish anywhere until a platform admin approves them.
      const approvalStatus = accountTypeDefinition.requiresApproval
        ? OrganizationApprovalStatus.PENDING
        : OrganizationApprovalStatus.APPROVED;

      const organizationData: Partial<Organization> = {
        name: organizationName,
        slug: organizationSlug,
        accountType: accountTypeKey,
        approvalStatus,
        approvedAt: approvalStatus === OrganizationApprovalStatus.APPROVED ? new Date() : null,
        privacyPolicyAcceptedAt: new Date(),
        privacyPolicyVersion: privacyPolicy?.version ?? null,
        isOnTrial: false,
        subscriptionStatus: 'active',
        planType: accountTypeKey,
        country: country ? country.toUpperCase() : undefined,
        timezone: timezone || undefined,
        maxClients: accountTypeDefinition.allowsClients ? -1 : 0,
      };
      const organization = queryRunner.manager.create(Organization, organizationData);
      const savedOrganization = await queryRunner.manager.save(organization) as Organization;

      // Give the organization its own copy of the system roles, and their grants.
      //
      // Done inline on the transaction rather than through RolesService: that would run
      // on a separate connection and could not see this organization until the commit,
      // leaving a window where a new signup has no roles at all.
      await queryRunner.manager.query(
        `INSERT INTO "roles" ("organization_id", "name", "slug", "description", "base_role", "is_system", "is_default", "sort_order", "applies_to_account_types")
         SELECT $1, t."name", t."slug", t."description", t."base_role", true, t."is_default", t."sort_order", t."applies_to_account_types"
         FROM "roles" t
         WHERE t."organization_id" IS NULL
           AND (t."applies_to_account_types" IS NULL OR t."applies_to_account_types" @> to_jsonb($2::text))`,
        [savedOrganization.id, accountTypeKey],
      );

      await queryRunner.manager.query(
        `INSERT INTO "role_permissions" ("role", "permission_id", "organization_id", "is_granted", "role_id")
         SELECT rp."role", rp."permission_id", $1, rp."is_granted", r."id"
         FROM "role_permissions" rp
         JOIN "roles" r ON r."slug" = rp."role"::text AND r."organization_id" = $1
         WHERE rp."role_id" IS NULL AND rp."organization_id" IS NULL
         ON CONFLICT DO NOTHING`,
        [savedOrganization.id],
      );

      const [adminRole] = await queryRunner.manager.query(
        `SELECT "id" FROM "roles" WHERE "organization_id" = $1 AND "slug" = 'admin' LIMIT 1`,
        [savedOrganization.id],
      );

      // Create user
      const user = queryRunner.manager.create(User, {
        email,
        passwordHash: password, // Will be hashed by entity hook
        firstName,
        lastName,
        avatarUrl: options?.avatarUrl ?? undefined,
        organizationId: savedOrganization.id,
        isActive: true,
        // A signup that came through the emailed code has already proved the
        // address; only the link-based path still has something to verify.
        isVerified: options?.emailVerified === true,
        verificationToken: options?.emailVerified === true ? undefined : uuidv4(),
      });

      // role and roleId are derived, not columns, so `create` drops them — they
      // have to be set on the instance for the membership below to carry the
      // founder's admin access rather than the viewer default.
      user.role = UserRole.ADMIN;
      user.roleId = adminRole?.id ?? null;

      await queryRunner.manager.save(user);

      // The founder's place in the organization they just created. Access lives on
      // the membership from here on, so the account has to have one.
      await queryRunner.manager.save(
        queryRunner.manager.create(OrganizationMember, {
          userId: user.id,
          organizationId: savedOrganization.id,
          role: user.role,
          roleId: user.roleId ?? null,
          isActive: true,
          joinedAt: new Date(),
        }),
      );

      // Generate tokens
      const tokens = await this.generateTokens(user);

      // Create session
      const session = new UserSession();
      session.userId = user.id;
      session.token = tokens.accessToken;
      session.refreshToken = tokens.refreshToken;
      session.ipAddress = meta?.ipAddress || null;
      session.userAgent = meta?.userAgent || null;
      session.expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days
      await queryRunner.manager.save(session);

      // Commit transaction
      await queryRunner.commitTransaction();

      return {
        user: this.sanitizeUser(user),
        landingPage: undefined,
        organization: {
          id: savedOrganization.id,
          name: savedOrganization.name,
          slug: savedOrganization.slug,
          accountType: savedOrganization.accountType,
          accountTypeDefinition: {
            key: accountTypeDefinition.key,
            label: accountTypeDefinition.label,
            allowsClients: accountTypeDefinition.allowsClients,
            requiresApproval: accountTypeDefinition.requiresApproval,
            managesOrganization: accountTypeDefinition.managesOrganization,
          },
          approvalStatus: savedOrganization.approvalStatus,
          selectedPlan: savedOrganization.selectedPlan,
          planType: savedOrganization.planType,
          planPrice: savedOrganization.planPrice,
          billingCycle: savedOrganization.billingCycle,
          maxClients: savedOrganization.maxClients,
          trialStartDate: savedOrganization.trialStartDate,
          trialEndDate: savedOrganization.trialEndDate,
          isOnTrial: savedOrganization.isOnTrial,
          subscriptionStatus: savedOrganization.subscriptionStatus,
          createdAt: savedOrganization.createdAt,
          updatedAt: savedOrganization.updatedAt,
        },
        plan: null,
        ...tokens,
      };
    } catch (error) {
      // Rollback transaction on any error
      await queryRunner.rollbackTransaction();
      throw error;
    } finally {
      // Release query runner
      await queryRunner.release();
    }
  }

  async login(loginDto: LoginDto, meta?: SessionMeta) {
    const { email, password } = loginDto;

    const user = await this.userRepository.findOne({
      where: { email, isActive: true },
      relations: ['organization'],
    });

    if (!user || !(await user.validatePassword(password))) {
      throw new UnauthorizedException('Invalid credentials');
    }

    // A temporary password from an invitation is only good for its window. Say so
    // plainly — the credentials were right, so "invalid credentials" would just
    // send the person round in circles.
    if (user.invitationExpired) {
      throw new UnauthorizedException(
        'Your invitation has expired. Ask an admin in your organization to send you a new one.',
      );
    }

    // Enforce 2FA when enabled: require a valid TOTP / recovery code.
    if (user.twoFactorEnabled) {
      const code = loginDto.twoFactorCode;
      if (!code) {
        return { requiresTwoFactor: true };
      }
      const ok = await this.verifyTwoFactorCode(user, code);
      if (!ok) {
        throw new UnauthorizedException('Invalid authentication code');
      }
    }

    return this.completeSignIn(user, loginDto.organizationSlug, meta);
  }

  /** Everything after the person has proved who they are, shared by password and Google sign-in. */
  private async completeSignIn(user: User, organizationSlug: string | undefined, meta?: SessionMeta) {
    // Update last login
    user.lastLoginAt = new Date();
    await this.userRepository.save(user);

    // An account can belong to several organizations. Sign in to the one the client
    // asked for when they are a member of it, and to their home organization otherwise.
    // The switcher moves them between the rest once they are in.
    await this.activateOrganization(user, organizationSlug);

    // Issue tokens for that organization, and let the client know which others
    // this account can switch to.
    const tokens = await this.generateTokens(user, user.organizationId);
    await this.createSession(user, tokens.accessToken, tokens.refreshToken, meta);

    // Not awaited: the person is already signed in, and a mail server having a
    // bad day must not become a failed login. Only this path is hooked —
    // registration is someone's own first device, and switching organization is
    // the device they are already on, so neither is worth an email.
    void this.loginAlerts.recordLogin(user, {
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    return this.buildAuthResponse(user, tokens);
  }

  // ---------------------------------------------------------------------------
  // Sign in / sign up with Google
  // ---------------------------------------------------------------------------

  /** Whether the Google button can be shown, and the client id it needs. */
  googleConfig() {
    const clientId = this.googleIdentity.clientId();
    return { enabled: Boolean(clientId), clientId };
  }

  /**
   * Sign in with a Google ID token. An existing account (matched by the email
   * Google has verified) is signed in; a new person gets a short-lived signup
   * token and their Google profile, to finish signing up with.
   */
  async signInWithGoogle(dto: GoogleSignInDto, meta?: SessionMeta) {
    const profile = await this.googleIdentity.verify(dto.credential);

    const user = await this.userRepository
      .createQueryBuilder('user')
      .leftJoinAndSelect('user.organization', 'organization')
      .where('LOWER(user.email) = :email', { email: profile.email })
      .andWhere('user.isActive = true')
      .getOne();

    if (!user) {
      return {
        needsSignup: true,
        signupToken: this.signGoogleSignup(profile),
        profile: {
          email: profile.email,
          firstName: profile.firstName,
          lastName: profile.lastName,
          avatarUrl: profile.avatarUrl,
        },
      };
    }

    if (user.twoFactorEnabled) {
      if (!dto.twoFactorCode) return { requiresTwoFactor: true };
      if (!(await this.verifyTwoFactorCode(user, dto.twoFactorCode))) {
        throw new UnauthorizedException('Invalid authentication code');
      }
    }

    // Google has just proved the address, and a missing picture can be filled in.
    // Never over one the person chose themselves.
    let changed = false;
    if (!user.isVerified) {
      // Prevent pre-account takeover: if someone pre-registered this unverified
      // email with a password/2FA/sessions before the true owner signed in with
      // Google, wipe the unverified credentials and revoke all prior sessions.
      user.isVerified = true;
      user.passwordHash = randomBytes(32).toString('base64url');
      user.twoFactorEnabled = false;
      user.twoFactorSecret = null as any;
      user.twoFactorRecoveryCodes = null as any;
      user.mustChangePassword = false;
      await this.sessionRepository.delete({ userId: user.id });
      changed = true;
    }
    if (!user.avatarUrl && profile.avatarUrl) {
      user.avatarUrl = profile.avatarUrl;
      changed = true;
    }
    // An invited account still on its mailed temporary password: Google has proved
    // the address, which is what the invitation was checking. Retire the temporary
    // password (it was sent by email) instead of asking for a new one.
    if (user.mustChangePassword) {
      user.passwordHash = randomBytes(32).toString('base64url');
      user.mustChangePassword = false;
      changed = true;
    }
    if (changed) await this.userRepository.save(user);

    return this.completeSignIn(user, dto.organizationSlug, meta);
  }

  /** Finish a signup that started with Google: create the account and sign in. */
  async registerWithGoogle(dto: GoogleRegisterDto, meta?: SessionMeta) {
    const profile = this.readGoogleSignup(dto.signupToken);
    const { signupToken, firstName, lastName, ...rest } = dto;

    return this.register(
      {
        ...rest,
        email: profile.email,
        // No password: the account signs in with Google. A random one fills the
        // column; "Forgot password" sets a real one if they ever want it.
        password: randomBytes(32).toString('base64url'),
        firstName: firstName?.trim() || profile.firstName || profile.email.split('@')[0],
        lastName: lastName?.trim() || profile.lastName || '',
      } as RegisterDto,
      meta,
      { emailVerified: true, avatarUrl: profile.avatarUrl },
    );
  }

  private signGoogleSignup(profile: GoogleProfile): string {
    return this.jwtService.sign(
      { purpose: 'google_signup', ...profile },
      { expiresIn: '30m', secret: this.googleSignupSecret() },
    );
  }

  private readGoogleSignup(token: string): GoogleProfile {
    try {
      const payload: any = this.jwtService.verify(token, { secret: this.googleSignupSecret() });
      if (payload?.purpose !== 'google_signup' || !payload?.email) throw new Error('wrong token');
      return payload as GoogleProfile;
    } catch {
      throw new UnauthorizedException('Your Google sign-up has expired. Continue with Google again.');
    }
  }

  /** Its own secret (derived), so a signup token can never pass as an access token. */
  private googleSignupSecret(): string {
    const base = this.configService.get<string>('auth.jwt.secret') || this.configService.get<string>('JWT_SECRET') || '';
    return createHash('sha256').update(`google-signup:${base}`).digest('hex');
  }

  /** Organizations this account belongs to, with the role held in each. */
  listOrganizations(user: User) {
    return this.membersService.listForUser(user);
  }

  /**
   * Point the in-memory user at the organization this session should act in.
   *
   * A slug the account is not a member of is not an error — it falls back to one they
   * do belong to, which is the right answer for a stale or guessed link.
   */
  private async activateOrganization(user: User, organizationSlug?: string): Promise<void> {
    let requested: string | undefined;

    if (organizationSlug) {
      const org = await this.organizationRepository.findOne({
        where: { slug: organizationSlug },
      });
      if (org && (await this.membersService.findMembership(user.id, org.id))) {
        requested = org.id;
      }
    }

    const membership = await this.membersService.resolveActive(user, requested);
    if (membership.organizationId !== user.organizationId) {
      user.organizationId = membership.organizationId;
      user.organization = (await this.membersService.findOrganization(membership.organizationId))!;
    }
    user.role = membership.role;
    user.roleId = membership.roleId;
  }

  /**
   * Move a session to another organization the account belongs to.
   *
   * Access is re-checked against the membership table rather than trusted from the
   * client, and fresh tokens are issued so every later request carries the new
   * organization.
   */
  async switchOrganization(userId: string, organizationId: string, meta?: SessionMeta) {
    const user = await this.userRepository.findOne({ where: { id: userId, isActive: true } });
    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    const membership = await this.membersService.findMembership(userId, organizationId);
    if (!membership) {
      throw new ForbiddenException('You are not a member of that organization.');
    }

    const organization = await this.membersService.findOrganization(organizationId);
    if (!organization) {
      throw new NotFoundException('Organization not found');
    }

    user.organizationId = organizationId;
    user.organization = organization;
    user.role = membership.role;
    user.roleId = membership.roleId;

    const tokens = await this.generateTokens(user, organizationId);
    await this.createSession(user, tokens.accessToken, tokens.refreshToken, meta);

    return this.buildAuthResponse(user, tokens);
  }

  /**
   * What a client needs to run: who you are, the organization this session is
   * working in, its plan, and the other organizations you can switch to.
   */
  private async buildAuthResponse(
    user: User,
    tokens: { accessToken: string; refreshToken: string },
    landingPage?: string,
  ) {
    const org = user.organization;

    return {
      user: this.sanitizeUser(user),
      organization: {
        id: org.id,
        name: org.name,
        slug: org.slug,
        accountType: org.accountType,
        accountTypeDefinition: await this.accountTypesService.describe(org.accountType),
        approvalStatus: org.approvalStatus,
        rejectionReason: org.rejectionReason,
        selectedPlan: org.selectedPlan,
        planType: org.planType,
        planPrice: org.planPrice,
        billingCycle: org.billingCycle,
        maxClients: org.maxClients,
        trialStartDate: org.trialStartDate,
        trialEndDate: org.trialEndDate,
        isOnTrial: org.isOnTrial,
        subscriptionStatus: org.subscriptionStatus,
        creditBalance: org.creditBalance,
        createdAt: org.createdAt,
        updatedAt: org.updatedAt,
      },
      plan: null,
      subscription: null,
      organizations: await this.membersService.listForUser(user),
      landingPage,
      ...tokens,
    };
  }

  async logout(userId: string, token: string) {
    await this.sessionRepository.delete({ userId, token });
    return { message: 'Logged out successfully' };
  }

  /**
   * List all active (non-expired) sessions for a user, enriched with parsed
   * device/browser info and a best-effort geolocation. The session matching
   * `currentToken` is flagged so the UI can label "This device".
   */
  async getSessions(userId: string, currentToken?: string) {
    const now = new Date();
    const sessions = await this.sessionRepository.find({
      where: { userId },
      order: { createdAt: 'DESC' },
    });

    const active = sessions.filter((s) => !s.expiresAt || s.expiresAt > now);

    const enriched = await Promise.all(
      active.map(async (s) => {
        const parsed = parseUserAgent(s.userAgent);
        const location = await lookupLocation(s.ipAddress);
        return {
          id: s.id,
          ipAddress: s.ipAddress || null,
          location,
          userAgent: s.userAgent || null,
          browser: parsed.browser,
          os: parsed.os,
          device: parsed.device,
          deviceType: parsed.deviceType,
          isCurrent: !!currentToken && s.token === currentToken,
          createdAt: s.createdAt,
          lastActiveAt: s.lastActiveAt ?? s.updatedAt,
          expiresAt: s.expiresAt,
        };
      }),
    );

    // Ensure the current device sorts to the top.
    enriched.sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent));

    return enriched;
  }

  /**
   * Revoke (sign out) a single session by id. Only sessions owned by the
   * requesting user can be revoked.
   */
  async revokeSession(userId: string, sessionId: string) {
    const session = await this.sessionRepository.findOne({
      where: { id: sessionId, userId },
    });
    if (!session) {
      throw new NotFoundException('Session not found');
    }
    await this.sessionRepository.delete({ id: sessionId, userId });
    return { message: 'Session revoked successfully' };
  }

  /**
   * Revoke every session for the user except the one making the request
   * (identified by its access token). Used for "sign out all other devices".
   */
  async revokeOtherSessions(userId: string, currentToken?: string) {
    const sessions = await this.sessionRepository.find({ where: { userId } });
    const toDelete = sessions.filter((s) => s.token !== currentToken);
    if (toDelete.length > 0) {
      await this.sessionRepository.remove(toDelete);
    }
    return { message: 'Other sessions revoked successfully', revoked: toDelete.length };
  }

  async refreshToken(refreshTokenDto: RefreshTokenDto, meta?: SessionMeta) {
    const { refreshToken } = refreshTokenDto;

    try {
      const payload = this.jwtService.verify(refreshToken, {
        secret: this.configService.get('auth.refresh.secret'),
      });

      const session = await this.sessionRepository.findOne({
        where: { refreshToken, userId: payload.sub },
      });

      if (!session) {
        throw new UnauthorizedException('Invalid refresh token');
      }

      const user = await this.userRepository.findOne({
        where: { id: payload.sub, isActive: true },
        relations: ['organization'],
      });

      if (!user) {
        throw new UnauthorizedException('User not found');
      }

      // Generate new tokens
      const tokens = await this.generateTokens(user);
      // People already signed in reach here rather than through login.
      await this.adoptDeviceTimezone(user.organizationId, meta);

      // Update session
      session.token = tokens.accessToken;
      session.refreshToken = tokens.refreshToken;
      session.expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days
      await this.sessionRepository.save(session);

      return tokens;
    } catch (error) {
      throw new UnauthorizedException('Invalid refresh token');
    }
  }

  async changePassword(userId: string, changePasswordDto: ChangePasswordDto) {
    const { currentPassword, newPassword } = changePasswordDto;

    const user = await this.userRepository.findOne({ where: { id: userId } });
    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    const isPasswordValid = await user.validatePassword(currentPassword);
    if (!isPasswordValid) {
      throw new UnauthorizedException('Current password is incorrect');
    }

    user.passwordHash = newPassword; // Will be hashed by entity hook
    // An invited user has now replaced the password they were mailed, so neither
    // the forced change-password step nor the invitation deadline applies.
    user.mustChangePassword = false;
    user.invitationExpiresAt = null;
    await this.userRepository.save(user);

    // Invalidate all sessions
    await this.sessionRepository.delete({ userId });

    return { message: 'Password changed successfully' };
  }

  /**
   * Start a password reset: mail a one-time link to the address if it belongs to
   * an active account.
   *
   * The response is identical whether or not the account exists — telling a
   * stranger which addresses are registered is an account-enumeration leak. Only
   * a hash of the token is stored, so a leaked database cannot be used to reset
   * anyone's password.
   */
  async forgotPassword(dto: ForgotPasswordDto) {
    const email = dto.email.trim().toLowerCase();
    const genericResponse = {
      message: 'If that email is registered, a reset link is on its way.',
    };

    // Addresses are stored as they were typed at signup, so match case-insensitively
    // rather than miss a "Sam@Example.com" account.
    const user = await this.userRepository
      .createQueryBuilder('user')
      .leftJoinAndSelect('user.organization', 'organization')
      .where('LOWER(user.email) = :email', { email })
      .andWhere('user.isActive = true')
      .getOne();

    if (!user) {
      return genericResponse;
    }

    const token = randomBytes(32).toString('hex');
    user.resetToken = this.hashResetToken(token);
    user.resetTokenExpires = new Date(Date.now() + AuthService.RESET_TTL_MINUTES * 60 * 1000);
    await this.userRepository.save(user);

    try {
      await this.mailService.sendTemplate({
        to: user.email,
        subject: 'Reset your Soocify password',
        template: 'password-reset',
        data: {
          heading: 'Reset your password',
          preheader: 'This link expires in an hour',
          firstName: user.firstName,
          resetUrl: this.buildFrontendUrl(`/reset-password?token=${token}`),
          expiryMinutes: AuthService.RESET_TTL_MINUTES,
        },
      });
    } catch {
      // Logged by MailService. The response stays generic either way.
    }

    return genericResponse;
  }

  /**
   * Finish a password reset. Consumes the token, sets the new password and
   * revokes every session, so anyone signed in with the old password is out.
   */
  async resetPassword(dto: ResetPasswordDto) {
    const { token, newPassword } = dto;

    const user = await this.userRepository.findOne({
      where: { resetToken: this.hashResetToken(token), isActive: true },
    });

    if (!user || !user.resetTokenExpires || user.resetTokenExpires < new Date()) {
      throw new BadRequestException('This reset link is invalid or has expired.');
    }

    user.passwordHash = newPassword; // Will be hashed by entity hook
    user.resetToken = null;
    user.resetTokenExpires = null;
    // Resetting counts as choosing your own password, so an invited user who came
    // this way does not get asked to change it again.
    user.mustChangePassword = false;
    user.invitationExpiresAt = null;
    await this.userRepository.save(user);

    await this.sessionRepository.delete({ userId: user.id });

    return { message: 'Your password has been reset. You can sign in with it now.' };
  }

  /**
   * Reset tokens are stored as a digest, never in the clear. SHA-256 (not bcrypt)
   * so the token can be looked up directly; it is 256 bits of randomness, not a
   * guessable secret, so there is nothing for a slow hash to protect.
   */
  private hashResetToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  /**
   * Build a link into the frontend.
   *
   * One origin for everybody. This used to put the organization's slug in front of the
   * hostname, which meant a password-reset link only worked on that organization's
   * subdomain — and an account belonging to several had to pick one.
   */
  private buildFrontendUrl(path: string): string {
    const base = process.env.FRONTEND_URL || '';
    return base ? `${base}${path}` : '';
  }

  // ---------------------------------------------------------------------------
  // Security settings (session timeout + 2FA)
  // ---------------------------------------------------------------------------

  async getSecuritySettings(userId: string) {
    const user = await this.userRepository.findOne({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    return {
      twoFactorEnabled: user.twoFactorEnabled,
      sessionTimeoutMinutes: user.sessionTimeoutMinutes ?? 30,
    };
  }

  async updateSecuritySettings(userId: string, dto: UpdateSecuritySettingsDto) {
    const user = await this.userRepository.findOne({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    user.sessionTimeoutMinutes = dto.sessionTimeoutMinutes;
    await this.userRepository.save(user);
    return {
      message: 'Security settings updated successfully',
      twoFactorEnabled: user.twoFactorEnabled,
      sessionTimeoutMinutes: user.sessionTimeoutMinutes,
    };
  }

  /**
   * Begin 2FA enrollment: generate a fresh TOTP secret, persist it (but keep
   * 2FA disabled until the user proves they can generate a valid code), and
   * return the provisioning URI + a QR data URL for the authenticator app.
   */
  async setup2FA(userId: string) {
    const user = await this.userRepository.findOne({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    if (user.twoFactorEnabled) {
      throw new BadRequestException('Two-factor authentication is already enabled');
    }

    const secret = authenticator.generateSecret();
    user.twoFactorSecret = secret;
    await this.userRepository.save(user);

    const appName = this.configService.get('APP_NAME', 'Soocify');
    const otpauthUrl = authenticator.keyuri(user.email, appName, secret);
    const qrCode = await QRCode.toDataURL(otpauthUrl);

    return { secret, otpauthUrl, qrCode };
  }

  /**
   * Complete 2FA enrollment by verifying a code against the pending secret.
   * On success, enable 2FA and return one-time recovery codes (shown once).
   */
  async enable2FA(userId: string, code: string) {
    const user = await this.userRepository.findOne({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    if (user.twoFactorEnabled) {
      throw new BadRequestException('Two-factor authentication is already enabled');
    }
    if (!user.twoFactorSecret) {
      throw new BadRequestException('Start 2FA setup before enabling');
    }

    const isValid = authenticator.verify({ token: code.trim(), secret: user.twoFactorSecret });
    if (!isValid) {
      throw new UnauthorizedException('Invalid authentication code');
    }

    const recoveryCodes = this.generateRecoveryCodes();
    user.twoFactorEnabled = true;
    user.twoFactorRecoveryCodes = await Promise.all(
      recoveryCodes.map((c) => bcrypt.hash(c, 10)),
    );
    await this.userRepository.save(user);

    return {
      message: 'Two-factor authentication enabled',
      recoveryCodes,
    };
  }

  /**
   * Disable 2FA after re-verifying the user with a valid TOTP or recovery code.
   */
  async disable2FA(userId: string, code: string) {
    const user = await this.userRepository.findOne({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    if (!user.twoFactorEnabled) {
      throw new BadRequestException('Two-factor authentication is not enabled');
    }

    const ok = await this.verifyTwoFactorCode(user, code);
    if (!ok) {
      throw new UnauthorizedException('Invalid authentication code');
    }

    user.twoFactorEnabled = false;
    user.twoFactorSecret = null;
    user.twoFactorRecoveryCodes = null;
    await this.userRepository.save(user);

    return { message: 'Two-factor authentication disabled' };
  }

  private generateRecoveryCodes(count = 10): string[] {
    return Array.from({ length: count }, () =>
      randomBytes(5).toString('hex').toUpperCase().replace(/(.{5})(.{5})/, '$1-$2'),
    );
  }

  /**
   * Verify a submitted code against the user's TOTP secret first, then fall
   * back to recovery codes. A matched recovery code is consumed (removed).
   */
  private async verifyTwoFactorCode(user: User, code: string): Promise<boolean> {
    const trimmed = (code || '').trim();
    if (!trimmed) return false;

    // TOTP codes are 6 digits. Only attempt TOTP verification for numeric
    // input — authenticator.verify() throws on non-numeric tokens (e.g. a
    // hyphenated recovery code), so guard both the shape and exceptions.
    const numeric = trimmed.replace(/\s/g, '');
    if (user.twoFactorSecret && /^\d{6}$/.test(numeric)) {
      try {
        if (authenticator.verify({ token: numeric, secret: user.twoFactorSecret })) {
          return true;
        }
      } catch {
        // fall through to recovery-code check
      }
    }

    const normalized = trimmed.toUpperCase();
    const codes = user.twoFactorRecoveryCodes || [];
    for (let i = 0; i < codes.length; i++) {
      if (await bcrypt.compare(normalized, codes[i])) {
        // Consume the used recovery code.
        codes.splice(i, 1);
        user.twoFactorRecoveryCodes = codes;
        await this.userRepository.save(user);
        return true;
      }
    }
    return false;
  }

  async validateUser(email: string, password: string): Promise<User | null> {
    const user = await this.userRepository.findOne({
      where: { email, isActive: true },
      relations: ['organization'],
    });

    if (user && (await user.validatePassword(password))) {
      return user;
    }

    return null;
  }

  async validateJwtPayload(payload: any, token?: string): Promise<User | null> {
    const user = await this.userRepository.findOne({
      where: { id: payload.sub, isActive: true },
      relations: ['organization'],
    });

    if (!user) {
      return null;
    }

    // The session this request belongs to, found by its own access token.
    //
    // This used to take whichever session was newest, which made revoking a
    // device cosmetic — its token kept working against somebody else's row —
    // and meant the newest session expiring signed every device out at once.
    // The lookup falls back to the old behaviour only for a caller that has no
    // token to offer, so nothing that authenticates differently breaks.
    const session = token
      ? await this.sessionRepository.findOne({ where: { userId: user.id, token } })
      : await this.sessionRepository.findOne({
        where: { userId: user.id },
        order: { createdAt: 'DESC' },
      });

    if (!session || session.expiresAt < new Date()) {
      return null;
    }

    // Not awaited: activity tracking is bookkeeping, and a request should not
    // wait on it or fail because of it.
    void this.touchSession(session);

    // An invitation that lapsed mid-session ends the session too, otherwise the
    // deadline only holds until the next login.
    if (user.invitationExpired) {
      return null;
    }

    // The token says which organization this session is working in. Everything
    // downstream reads `user.organizationId` and `user.role`, so point them at the
    // active membership for the length of the request — the row in the database is
    // not touched.
    let membership: Awaited<ReturnType<OrganizationMembersService['resolveActive']>>;
    try {
      membership = await this.membersService.resolveActive(user, payload.organizationId);
    } catch {
      // No membership anywhere: the account has been removed from every
      // organization, so there is nothing for it to do.
      return null;
    }

    // The role held in the account's own organization, read from that membership (the
    // role column on the account can lag behind it): an admin of their own organization
    // stays one while working elsewhere. Only costs a query when working elsewhere.
    (user as any).homeRole =
      membership.organizationId === user.organizationId
        ? membership.role
        : ((await this.membersService.findMembership(user.id, user.organizationId))?.role ??
          null);
    if (membership.organizationId !== user.organizationId) {
      user.organizationId = membership.organizationId;
      user.organization = (await this.membersService.findOrganization(membership.organizationId))!;
    }
    user.role = membership.role;
    user.roleId = membership.roleId;

    return user;
  }

  /**
   * Tokens name the organization the session is acting in. An account can belong
   * to several, so "which one" is part of the session rather than a property of
   * the person — switching organizations issues new tokens.
   */
  private async generateTokens(user: User, organizationId?: string) {
    const payload = {
      sub: user.id,
      email: user.email,
      organizationId: organizationId || user.organizationId,
      role: user.role,
      // A unique id per token. JWTs carry their issue time only to the second, so
      // two sign-ins in the same second would otherwise mint identical tokens and
      // collide on the sessions table's unique token column.
      jti: randomBytes(16).toString('hex'),
    };

    const accessToken = this.jwtService.sign(payload);
    const refreshToken = this.jwtService.sign(payload, {
      secret: this.configService.get('auth.refresh.secret'),
      expiresIn: this.configService.get('auth.refresh.expiresIn'),
    });

    return { accessToken, refreshToken };
  }

  /**
   * How stale `lastActiveAt` may get before a request writes it again.
   *
   * A few minutes of drift is invisible to someone reading their device list,
   * and it keeps activity at roughly one write per session instead of one per
   * request.
   */
  private static readonly ACTIVITY_WRITE_INTERVAL_MS = 5 * 60 * 1000;

  private async touchSession(session: UserSession): Promise<void> {
    // Everything is inside the guard, including reading the existing value: the
    // driver does not always hand back a Date (which is why BaseEntity carries a
    // transformer for exactly this), and calling getTime() on a string here
    // would reject a promise nobody awaits — which on Node 22 takes the process
    // down rather than the request.
    try {
      const now = Date.now();
      const previous = session.lastActiveAt ? new Date(session.lastActiveAt).getTime() : 0;
      const last = Number.isNaN(previous) ? 0 : previous;
      if (now - last < AuthService.ACTIVITY_WRITE_INTERVAL_MS) return;

      await this.sessionRepository.update({ id: session.id }, { lastActiveAt: new Date(now) });
    } catch {
      // Never let bookkeeping fail, or crash, the request it was recording.
    }
  }

  /**
   * Give a workspace still on the default UTC the timezone of the device signing
   * in, so scheduled times mean what the person typing them meant. Only once,
   * and never over a timezone someone chose in Settings: a member travelling
   * must not move the whole team's schedule.
   */
  private async adoptDeviceTimezone(organizationId: string | null | undefined, meta?: SessionMeta) {
    const zone = meta?.timezone;
    if (!organizationId || !isValidTimeZone(zone) || zone === 'UTC' || zone === 'Etc/UTC') return;
    try {
      const organization = await this.organizationRepository.findOne({
        where: { id: organizationId },
        select: ['id', 'timezone', 'settings'],
      });
      if (!organization || (organization.timezone && organization.timezone !== 'UTC')) return;
      if (organization.settings?.timezoneChosen) return;
      // Conditional on still being UTC, so two simultaneous sign-ins cannot race.
      await this.organizationRepository
        .createQueryBuilder()
        .update()
        .set({ timezone: zone })
        .where('id = :id AND (timezone IS NULL OR timezone = :utc)', { id: organizationId, utc: 'UTC' })
        .execute();
    } catch (error: any) {
      // A timezone is a convenience; it must never fail a sign-in.
    }
  }

  private async createSession(
    user: User,
    accessToken: string,
    refreshToken: string,
    meta?: SessionMeta,
  ) {
    await this.adoptDeviceTimezone(user.organizationId, meta);
    const session = this.sessionRepository.create({
      userId: user.id,
      token: accessToken,
      refreshToken,
      ipAddress: meta?.ipAddress || null,
      userAgent: meta?.userAgent || null,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000), // 7 days
    });
    await this.sessionRepository.save(session);
  }

  private sanitizeUser(user: User) {
    const { passwordHash, verificationToken, resetToken, ...sanitizedUser } = user;
    return sanitizedUser;
  }

  async checkSlugAvailability(slug: string): Promise<boolean> {
    const existingOrg = await this.organizationRepository.findOne({ where: { slug } });
    return !existingOrg;
  }

  /**
   * The workspace a signup lands in.
   *
   * A creator signs up as themselves, so asking them to invent an organization
   * name is a question with no real answer — the workspace is named after them and
   * the slug follows. A company or agency still says what it is called.
   *
   * The slug is an identifier, not a hostname: everything is served from one origin.
   * A taken slug is resolved rather than refused for a derived one — two people called
   * Bibash Poudel both get a workspace, the second at bibash-poudel-2 — while one
   * somebody typed themselves is left alone, so they are told it is taken instead of
   * quietly being given something else.
   */
  private async resolveWorkspaceIdentity(registerDto: RegisterDto): Promise<{
    organizationName: string;
    organizationSlug: string;
  }> {
    const chosenName = registerDto.organizationName?.trim();
    const chosenSlug = registerDto.organizationSlug?.trim();

    if (chosenName && chosenSlug) {
      return { organizationName: chosenName, organizationSlug: chosenSlug };
    }

    const fullName = `${registerDto.firstName} ${registerDto.lastName}`.trim();
    const organizationName = chosenName || fullName || registerDto.email.split('@')[0];

    if (chosenSlug) {
      return { organizationName, organizationSlug: chosenSlug };
    }

    const base = this.generateSlug(organizationName) || this.generateSlug(registerDto.email.split('@')[0]);
    return {
      organizationName,
      organizationSlug: await this.findAvailableSlug(base || 'workspace'),
    };
  }

  /**
   * `base`, or the first of base-2, base-3 … that nobody holds. Slugs are capped
   * at 50 characters, so the base is trimmed to leave room for the suffix.
   */
  private async findAvailableSlug(base: string): Promise<string> {
    const candidate = base.slice(0, 50);
    if (await this.checkSlugAvailability(candidate)) {
      return candidate;
    }

    for (let suffix = 2; suffix < 1000; suffix++) {
      const tail = `-${suffix}`;
      const next = `${base.slice(0, 50 - tail.length)}${tail}`;
      if (await this.checkSlugAvailability(next)) {
        return next;
      }
    }

    // Vanishingly unlikely; a random tail still beats failing the signup.
    return `${base.slice(0, 44)}-${randomBytes(3).toString('hex')}`;
  }

  private generateSlug(name: string): string {
    return name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .substring(0, 50);
  }
}