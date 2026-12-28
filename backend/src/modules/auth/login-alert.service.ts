import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'crypto';
import { UserKnownDevice } from './entities/user-known-device.entity';
import { User } from '@/modules/users/entities/user.entity';
import { MailService } from '@/modules/mail/mail.service';
import { parseUserAgent, lookupLocation } from '@/common/utils';
import { getErrorMessage } from '@/common/utils';

export interface LoginContext {
  ipAddress?: string | null;
  userAgent?: string | null;
}

/**
 * Tells someone when their account is used from a device it has not been used
 * from before.
 *
 * What counts as "a device" is browser family + operating system + form factor,
 * with version numbers deliberately left out — see UserKnownDevice. That is
 * coarse: signing in from a second Windows laptop running the same Chrome will
 * not be flagged. It is the right trade for an unsolicited security email,
 * where a false alarm costs more than a missed one, because people who are
 * warned about their own routine logins stop reading the warnings.
 *
 * Nothing here is allowed to interfere with signing in. Every path is caught
 * and logged: an account must not be locked out because a mail server is down.
 */
@Injectable()
export class LoginAlertService {
  private readonly logger = new Logger(LoginAlertService.name);

  constructor(
    @InjectRepository(UserKnownDevice)
    private readonly deviceRepository: Repository<UserKnownDevice>,
    private readonly mailService: MailService,
    private readonly config: ConfigService,
  ) {}

  /** Browser family + OS + form factor, hashed to a short stable key. */
  private signatureFor(userAgent?: string | null): {
    signature: string;
    browser: string;
    os: string;
    device: string;
    deviceType: string;
  } {
    const parsed = parseUserAgent(userAgent);
    // Chrome 140 and Chrome 141 are the same browser on the same machine.
    const browserFamily = parsed.browser.replace(/\s+[\d.]+$/, '');
    const raw = `${browserFamily}|${parsed.os}|${parsed.deviceType}`;

    return {
      signature: createHash('sha256').update(raw).digest('hex').slice(0, 64),
      browser: parsed.browser,
      os: parsed.os,
      device: parsed.device,
      deviceType: parsed.deviceType,
    };
  }

  /**
   * Record the device this login came from, and email the account holder if it
   * is one we have not seen.
   *
   * Call it without awaiting: the caller has already authenticated the person,
   * and this must never hold up or fail their sign-in.
   */
  async recordLogin(user: User, context: LoginContext): Promise<void> {
    try {
      const { signature, browser, os, device, deviceType } = this.signatureFor(context.userAgent);
      const now = new Date();

      const existing = await this.deviceRepository.findOne({
        where: { userId: user.id, signature },
      });

      if (existing) {
        existing.lastSeenAt = now;
        existing.lastIpAddress = context.ipAddress ?? existing.lastIpAddress;
        await this.deviceRepository.save(existing);
        return;
      }

      // Nothing was recorded before this feature existed, so on an established
      // account the first device to appear is almost certainly one they have
      // always used. Record it, stay quiet, and alert from the next one on.
      const isFirstEverDevice = (await this.deviceRepository.count({ where: { userId: user.id } })) === 0;

      const record = await this.deviceRepository.save(
        this.deviceRepository.create({
          userId: user.id,
          signature,
          browser,
          os,
          deviceType,
          lastIpAddress: context.ipAddress ?? null,
          firstSeenAt: now,
          lastSeenAt: now,
          alertSent: false,
        }),
      );

      if (isFirstEverDevice) return;

      // Geolocation is a courtesy for the reader, not part of the decision, so a
      // slow or failed lookup still leaves a useful email.
      const location = await lookupLocation(context.ipAddress ?? null);

      const sent = await this.mailService.sendTemplate({
        to: user.email,
        subject: 'New sign-in to your Soocify account',
        template: 'new-device-login',
        // Deliberately sent as the platform, not as an organization. A session
        // belongs to the account, not to whichever workspace it happened to
        // open — and by the time login calls this, `user.organizationId` has
        // already been repointed at the organization being signed in to, so
        // branding on it would make the same security warning arrive dressed as
        // a different company depending on which workspace was chosen. It would
        // also file an account-level warning under one organization's name in
        // the email log.
        data: {
          firstName: user.firstName,
          browser,
          os,
          device,
          location,
          ipAddress: context.ipAddress ?? null,
          signedInAt: now.toUTCString(),
          securityUrl: `${this.appUrl()}/settings?tab=security`,
        },
        category: 'transactional',
        userId: user.id,
        relatedType: 'user_known_device',
        relatedId: record.id,
      });

      if (sent) {
        record.alertSent = true;
        record.lastLocation = location;
        await this.deviceRepository.save(record);
      }
    } catch (error) {
      // A failure here means one missing notification, never a failed login.
      this.logger.error(`New-device check failed for user ${user.id}: ${getErrorMessage(error)}`);
    }
  }

  private appUrl(): string {
    return (this.config.get<string>('FRONTEND_URL') || 'http://localhost:3000').replace(/\/+$/, '');
  }
}
