import { Injectable, Logger, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as sanitizeHtml from 'sanitize-html';
import { User } from '../users/entities/user.entity';
import { MailService } from '../mail/mail.service';
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  NotificationPreferences,
} from './notification-preferences.service';

export interface MarketingEmailPayload {
  subject: string;
  heading?: string;
  /** HTML body composed by a platform admin. Inserted unescaped. */
  bodyHtml: string;
  actionUrl?: string;
  actionText?: string;
  /** Render and count recipients without sending. */
  dryRun?: boolean;
}

export interface MarketingEmailResult {
  recipients: number;
  sent: number;
  failed: number;
  dryRun: boolean;
}

/**
 * Product updates and announcements, broadcast to users who opted in.
 *
 * Unlike the other notification emails this is not event-driven — a platform
 * admin composes and sends it. Only users with both `emailNotifications` and
 * `marketingEmails` enabled are included, and each is sent its own message so
 * addresses are never disclosed between recipients.
 */
@Injectable()
export class MarketingEmailService {
  private readonly logger = new Logger(MarketingEmailService.name);

  constructor(
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    private readonly mailService: MailService,
  ) {}

  /** Everyone who has opted into marketing email, across all organizations. */
  async recipients(): Promise<User[]> {
    const users = await this.userRepository.find({ where: { isActive: true } });
    return users.filter((user) => {
      const prefs: NotificationPreferences = {
        ...DEFAULT_NOTIFICATION_PREFERENCES,
        ...(user.notificationPreferences || {}),
      };
      return !!user.email && prefs.emailNotifications && prefs.marketingEmails;
    });
  }

  async send(payload: MarketingEmailPayload): Promise<MarketingEmailResult> {
    if (payload.actionUrl) {
      let validAction = false;
      try {
        const parsed = new URL(payload.actionUrl);
        validAction = parsed.protocol === 'https:' || parsed.protocol === 'http:';
      } catch {
        validAction = false;
      }
      if (!validAction) {
        throw new BadRequestException('actionUrl must be a valid http(s) URL');
      }
    }

    const safeBodyHtml = sanitizeHtml(payload.bodyHtml || '', {
      allowedTags: [
        'p', 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'a', 'ul', 'ol', 'li',
        'h1', 'h2', 'h3', 'h4', 'blockquote', 'hr', 'span', 'div', 'img',
      ],
      allowedAttributes: {
        a: ['href', 'title', 'target', 'rel'],
        img: ['src', 'alt', 'width', 'height'],
        '*': ['style'],
      },
      allowedSchemes: ['https', 'http', 'mailto'],
      allowedSchemesByTag: { img: ['https', 'http'] },
    });

    const recipients = await this.recipients();
    const dryRun = !!payload.dryRun;

    this.logger.log(
      `[Marketing] "${payload.subject}" → ${recipients.length} opted-in recipient(s)${dryRun ? ' (dry run)' : ''}`,
    );

    if (dryRun || recipients.length === 0) {
      return { recipients: recipients.length, sent: 0, failed: 0, dryRun };
    }

    let sent = 0;
    let failed = 0;

    for (const user of recipients) {
      const ok = await this.mailService.sendTemplate({
        to: user.email,
        subject: payload.subject,
        template: 'marketing-email',
        data: {
          heading: payload.heading || payload.subject,
          accent: '#F0682A',
          // Personalised per recipient, which is why these go one at a time.
          greetingName: user.firstName || null,
          bodyHtml: safeBodyHtml,
          actionUrl: payload.actionUrl,
          actionText: payload.actionText,
          footerNote:
            'You receive this because product updates are on in your notification settings.',
        },
      });
      ok ? sent++ : failed++;
    }

    this.logger.log(`[Marketing] "${payload.subject}" sent=${sent} failed=${failed}`);
    return { recipients: recipients.length, sent, failed, dryRun: false };
  }
}
