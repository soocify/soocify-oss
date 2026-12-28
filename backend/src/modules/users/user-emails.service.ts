import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { UserSession } from './entities/user-session.entity';
import { sessionTokenCandidates } from '../../common/utils/session-token.util';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource, Not } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import { UserEmail } from './entities/user-email.entity';
import { User } from './entities/user.entity';
import { MailService } from '../mail/mail.service';

/**
 * Addresses on a user account: the primary sign-in address plus any verified
 * contact addresses.
 *
 * Two rules shape everything here. An address is only ever attached to an
 * account once the person holding it has opened a link sent to it — so adding
 * one grants nothing until verified. And `users.email` stays the sign-in
 * address, written in the same transaction as the primary row, so the auth code
 * keeps reading one column and cannot disagree with this table.
 */
@Injectable()
export class UserEmailsService {
  private readonly logger = new Logger(UserEmailsService.name);

  /** How long a verification link stays good. */
  static readonly TOKEN_TTL_HOURS = 24;
  /** Minimum gap between two verification emails for the same address. */
  static readonly RESEND_COOLDOWN_SECONDS = 60;
  /** An account with an unbounded number of addresses is an abuse vector. */
  static readonly MAX_ADDRESSES = 5;

  constructor(
    @InjectRepository(UserEmail)
    private readonly userEmailRepository: Repository<UserEmail>,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    private readonly mailService: MailService,
    private readonly config: ConfigService,
    private readonly dataSource: DataSource,
  ) {}

  private normalize(email: string): string {
    return email.trim().toLowerCase();
  }

  // Stored hashed and looked up by hash, so a database row is not itself a working
  // link. SHA-256 rather than bcrypt because this has to be indexable.
  private hashToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  /**
   * Every address on the account, primary first.
   *
   * Self-healing for accounts that predate this table: if there is no row at all,
   * the sign-in address is written in as the primary one.
   */
  async list(userId: string): Promise<UserEmail[]> {
    const rows = await this.userEmailRepository.find({
      where: { userId },
      order: { isPrimary: 'DESC', createdAt: 'ASC' },
    });

    if (rows.length > 0) return rows;

    const user = await this.userRepository.findOne({ where: { id: userId } });
    if (!user?.email) return [];

    const primary = await this.userEmailRepository.save(
      this.userEmailRepository.create({
        userId,
        email: this.normalize(user.email),
        isPrimary: true,
        isVerified: Boolean(user.isVerified),
        verifiedAt: user.isVerified ? new Date() : null,
      }),
    );
    return [primary];
  }

  /**
   * Attach a new address and mail it a verification link.
   *
   * `intent` only changes the wording of that email: 'primary' tells the person
   * the address will become their sign-in address once confirmed. Promotion
   * still happens explicitly, after verification.
   */
  async add(
    userId: string,
    rawEmail: string,
    options: { label?: string; intent?: 'contact' | 'primary' } = {},
  ): Promise<UserEmail> {
    const email = this.normalize(rawEmail);
    const existing = await this.list(userId);

    if (existing.length >= UserEmailsService.MAX_ADDRESSES) {
      throw new BadRequestException(
        `An account can hold at most ${UserEmailsService.MAX_ADDRESSES} email addresses.`,
      );
    }

    const mine = existing.find(row => row.email === email);
    if (mine) {
      // Re-adding an address that is attached but unconfirmed is a request for
      // another link, not an error worth stopping on.
      if (!mine.isVerified) return this.resend(userId, mine.id);
      throw new ConflictException('That address is already on your account.');
    }

    await this.assertAddressFree(email);

    const { token, record } = this.issueToken();
    const saved = await this.userEmailRepository.save(
      this.userEmailRepository.create({
        userId,
        email,
        label: options.label?.trim() || null,
        isPrimary: false,
        isVerified: false,
        ...record,
      }),
    );

    await this.sendVerificationEmail(userId, saved, token, options.intent === 'primary');
    return saved;
  }

  /** Another link for an address that has not been confirmed yet. */
  async resend(userId: string, emailId: string): Promise<UserEmail> {
    const row = await this.findOwned(userId, emailId);

    if (row.isVerified) {
      throw new BadRequestException('That address is already verified.');
    }

    const sentAt = row.verificationSentAt?.getTime() ?? 0;
    const waitedFor = (Date.now() - sentAt) / 1000;
    if (waitedFor < UserEmailsService.RESEND_COOLDOWN_SECONDS) {
      throw new BadRequestException(
        `Please wait ${Math.ceil(
          UserEmailsService.RESEND_COOLDOWN_SECONDS - waitedFor,
        )} seconds before asking for another link.`,
      );
    }

    const { token, record } = this.issueToken();
    Object.assign(row, record);
    const saved = await this.userEmailRepository.save(row);

    await this.sendVerificationEmail(userId, saved, token, false);
    return saved;
  }

  /**
   * Open a verification link. Public — the token is the only credential, so the
   * person clicking need not be signed in, and may well be on another device.
   */
  async verify(token: string): Promise<{ email: string; isPrimary: boolean }> {
    if (!token) throw new BadRequestException('This link is not valid.');

    const row = await this.userEmailRepository.findOne({
      where: { verificationToken: this.hashToken(token) },
    });

    if (!row) {
      throw new BadRequestException('This link is not valid or has already been used.');
    }
    if (row.verificationExpiresAt && row.verificationExpiresAt < new Date()) {
      throw new BadRequestException('This link has expired. Ask for a new one from Settings.');
    }

    row.isVerified = true;
    row.verifiedAt = new Date();
    row.verificationToken = null;
    row.verificationExpiresAt = null;
    await this.userEmailRepository.save(row);

    // Confirming the sign-in address also settles the account's own verified flag,
    // which is what the rest of the app checks.
    if (row.isPrimary) {
      await this.userRepository.update({ id: row.userId }, { isVerified: true });
    }

    return { email: row.email, isPrimary: row.isPrimary };
  }

  /**
   * Make a verified address the sign-in address.
   *
   * The swap and `users.email` move together in one transaction: a half-applied
   * change would leave somebody unable to sign in at all.
   */
  async setPrimary(
    userId: string,
    emailId: string,
    currentPassword?: string,
    currentToken?: string,
  ): Promise<UserEmail[]> {
    const row = await this.findOwned(userId, emailId);

    // A stolen session must not be enough to move the account to another inbox.
    const account = await this.userRepository.findOne({ where: { id: userId } });
    if (!account || !currentPassword || !(await account.validatePassword(currentPassword))) {
      throw new UnauthorizedException('Your current password is incorrect.');
    }

    if (!row.isVerified) {
      throw new BadRequestException(
        'Verify this address before making it your sign-in address.',
      );
    }
    if (row.isPrimary) return this.list(userId);

    const previous = (await this.list(userId)).find(item => item.isPrimary);

    await this.dataSource.transaction(async manager => {
      // Cleared first: the partial unique index allows only one primary per user,
      // so setting the new one before releasing the old one would collide.
      await manager.update(UserEmail, { userId, isPrimary: true }, { isPrimary: false });
      await manager.update(UserEmail, { id: row.id }, { isPrimary: true });
      await manager.update(User, { id: userId }, { email: row.email, isVerified: true });
    });

    // Every other device is signed out: whoever else held a session no longer holds
    // the account's address.
    const keep = currentToken ? sessionTokenCandidates(currentToken) : [];
    const others = this.userRepository.manager
      .createQueryBuilder()
      .delete()
      .from(UserSession)
      .where('user_id = :userId', { userId });
    if (keep.length) others.andWhere('token NOT IN (:...keep)', { keep });
    await others.execute();

    if (previous && previous.email !== row.email) {
      // The address losing the account is the one that needs to hear about it —
      // that notice is how a hijacked account gets noticed.
      await this.notifyPreviousPrimary(userId, previous.email, row.email);
    }

    return this.list(userId);
  }

  /** Detach an address. The sign-in address cannot be removed — promote another first. */
  async remove(userId: string, emailId: string): Promise<UserEmail[]> {
    const row = await this.findOwned(userId, emailId);

    if (row.isPrimary) {
      throw new BadRequestException(
        'This is your sign-in address. Make another address primary before removing it.',
      );
    }

    await this.userEmailRepository.delete({ id: row.id });
    return this.list(userId);
  }

  // ---------------------------------------------------------------- internals

  private async findOwned(userId: string, emailId: string): Promise<UserEmail> {
    const row = await this.userEmailRepository.findOne({ where: { id: emailId, userId } });
    if (!row) throw new NotFoundException('Email address not found on this account.');
    return row;
  }

  /**
   * An address may belong to one account only — including as somebody else's
   * sign-in address, which lives in `users` rather than here.
   */
  private async assertAddressFree(email: string): Promise<void> {
    const takenAsSignIn = await this.userRepository
      .createQueryBuilder('user')
      .where('LOWER(user.email) = :email', { email })
      .getCount();

    const takenAsContact = await this.userEmailRepository
      .createQueryBuilder('user_email')
      .where('LOWER(user_email.email) = :email', { email })
      .getCount();

    if (takenAsSignIn > 0 || takenAsContact > 0) {
      throw new ConflictException('That address is already in use on another account.');
    }
  }

  private issueToken() {
    const token = crypto.randomBytes(32).toString('hex');
    return {
      token,
      record: {
        verificationToken: this.hashToken(token),
        verificationExpiresAt: new Date(
          Date.now() + UserEmailsService.TOKEN_TTL_HOURS * 60 * 60 * 1000,
        ),
        verificationSentAt: new Date(),
      },
    };
  }

  private verifyUrl(token: string): string {
    const base = (
      this.config.get<string>('FRONTEND_URL') || 'http://localhost:3000'
    ).replace(/\/+$/, '');
    return `${base}/verify-email?token=${token}`;
  }

  private async sendVerificationEmail(
    userId: string,
    row: UserEmail,
    token: string,
    isPrimaryChange: boolean,
  ): Promise<void> {
    const user = await this.userRepository.findOne({ where: { id: userId } });

    // A mail failure must not lose the row that was just written — the person can
    // always ask for another link from Settings.
    try {
      await this.mailService.sendTemplate({
        to: row.email,
        subject: isPrimaryChange
          ? 'Confirm your new Soocify sign-in address'
          : 'Confirm your email address',
        template: 'verify-email-address',
        data: {
          heading: 'Confirm your email',
          preheader: 'One click and this address is confirmed.',
          firstName: user?.firstName,
          email: row.email,
          verifyUrl: this.verifyUrl(token),
          expiryHours: UserEmailsService.TOKEN_TTL_HOURS,
          isPrimaryChange,
        },
      });
    } catch (err: any) {
      this.logger.error(`Verification email to ${row.email} failed: ${err.message}`);
    }
  }

  private async notifyPreviousPrimary(
    userId: string,
    previousEmail: string,
    newEmail: string,
  ): Promise<void> {
    const user = await this.userRepository.findOne({ where: { id: userId } });

    try {
      await this.mailService.sendTemplate({
        to: previousEmail,
        subject: 'Your Soocify sign-in address was changed',
        template: 'email-primary-changed',
        data: {
          heading: 'Sign-in address changed',
          accent: '#d32f2f',
          preheader: `Now signing in as ${newEmail}`,
          firstName: user?.firstName,
          previousEmail,
          newEmail,
          supportEmail: 'support@soocify.com',
        },
      });
    } catch (err: any) {
      this.logger.error(`Change notice to ${previousEmail} failed: ${err.message}`);
    }
  }
}
