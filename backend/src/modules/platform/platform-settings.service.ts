import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import { PlatformSetting } from './entities/platform-setting.entity';

// Well-known setting keys.
export const SETTING_KEYS = {
  NPR_PER_USD: 'NPR_PER_USD',
  MAIL_HOST: 'MAIL_HOST',
  MAIL_PORT: 'MAIL_PORT',
  MAIL_SECURE: 'MAIL_SECURE',
  MAIL_USER: 'MAIL_USER',
  MAIL_PASS: 'MAIL_PASS',
  MAIL_FROM: 'MAIL_FROM',
  /** 'gemini' or 'openai' (any OpenAI-compatible API). */
  AI_PROVIDER: 'AI_PROVIDER',
  AI_API_URL: 'AI_API_URL',
  AI_API_KEY: 'AI_API_KEY',
  AI_TEXT_MODEL: 'AI_TEXT_MODEL',
  AI_IMAGE_MODEL: 'AI_IMAGE_MODEL',
  // Google Gemini, used to write blog drafts and their cover images.
  GEMINI_API_KEY: 'GEMINI_API_KEY',
  GEMINI_TEXT_MODEL: 'GEMINI_TEXT_MODEL',
  GEMINI_IMAGE_MODEL: 'GEMINI_IMAGE_MODEL',
} as const;

// Keys whose values must never be returned to clients.
export const SECRET_SETTING_KEYS = [SETTING_KEYS.MAIL_PASS, SETTING_KEYS.AI_API_KEY, SETTING_KEYS.GEMINI_API_KEY];

export interface MailConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
}

@Injectable()
export class PlatformSettingsService {
  constructor(
    @InjectRepository(PlatformSetting)
    private readonly settingRepository: Repository<PlatformSetting>,
    private readonly config: ConfigService,
  ) {}

  /** Raw string value for a key, or null if unset. */
  async get(key: string): Promise<string | null> {
    const row = await this.settingRepository.findOne({ where: { key } });
    return row?.value ?? null;
  }

  /** Resolve a string setting: DB value first, then env, then fallback. */
  async getString(key: string, fallback = ''): Promise<string> {
    const fromDb = await this.get(key);
    if (fromDb != null && fromDb !== '') return fromDb;
    const fromEnv = this.config.get<string>(key);
    return fromEnv != null && fromEnv !== '' ? fromEnv : fallback;
  }

  /**
   * Resolve SMTP config: platform settings first, then MAIL_* env vars, then the
   * EMAIL_* names used in .env. Quotes are stripped — EMAIL_ADDRESS is written
   * quoted there and a quoted username fails authentication.
   */
  private env(key: string): string {
    return (this.config.get<string>(key) || '').trim().replace(/^['"]|['"]$/g, '');
  }

  async getMailConfig(): Promise<MailConfig> {
    const address = this.env('EMAIL_ADDRESS');
    const port = Number(
      await this.getString(SETTING_KEYS.MAIL_PORT, this.env('EMAIL_PORT') || '587'),
    ) || 587;

    return {
      host: await this.getString(SETTING_KEYS.MAIL_HOST, this.env('EMAIL_HOST')),
      port,
      // 465 is implicit TLS; 587 is STARTTLS, which nodemailer negotiates with
      // secure=false. Office 365 only accepts 587.
      secure: (await this.getString(SETTING_KEYS.MAIL_SECURE, String(port === 465))) === 'true',
      user: await this.getString(SETTING_KEYS.MAIL_USER, address),
      pass: await this.getString(SETTING_KEYS.MAIL_PASS, this.env('EMAIL_PASSWORD')),
      from: await this.getString(
        SETTING_KEYS.MAIL_FROM,
        address ? `Soocify <${address}>` : 'Soocify <no-reply@soocify.com>',
      ),
    };
  }

  /** All settings as a plain { key: value } map. */
  async getAll(): Promise<Record<string, string | null>> {
    const rows = await this.settingRepository.find();
    return rows.reduce((acc, r) => {
      acc[r.key] = r.value;
      return acc;
    }, {} as Record<string, string | null>);
  }

  /** Upsert a single setting. */
  async set(
    key: string,
    value: string,
    userId?: string,
    description?: string,
  ): Promise<PlatformSetting> {
    let row = await this.settingRepository.findOne({ where: { key } });
    if (!row) {
      row = this.settingRepository.create({ key });
    }
    row.value = value;
    if (userId) row.updatedByUserId = userId;
    if (description !== undefined) row.description = description;
    return this.settingRepository.save(row);
  }
}
