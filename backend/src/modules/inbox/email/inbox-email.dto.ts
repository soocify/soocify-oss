import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Length,
  MaxLength,
  ValidateNested,
  Matches,
} from 'class-validator';
import { EmailImportMode } from '../entities/inbox-email-account.entity';
import { IMAP_PORTS, SMTP_PORTS } from './email-transport';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export const SIGNATURE_LINK_PLATFORMS = [
  'website',
  'instagram',
  'facebook',
  'linkedin',
  'twitter',
  'whatsapp',
  'youtube',
  'tiktok',
  'threads',
  'pinterest',
  'bluesky',
  'mastodon',
  'google_business',
  'discord',
] as const;

export class SignatureLinkDto {
  @Transform(trim)
  @IsIn(SIGNATURE_LINK_PLATFORMS)
  platform: string;

  @Transform(trim)
  @IsUrl(
    { protocols: ['http', 'https'], require_protocol: true, allow_underscores: true },
    { message: 'Social link must be a valid http(s) URL' },
  )
  @MaxLength(500)
  url: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(120)
  label?: string;
}

class EmailAccountFields {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(200)
  displayName?: string | null;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(253)
  imapHost?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsIn(IMAP_PORTS, { message: `IMAP port must be ${IMAP_PORTS.join(' or ')}` })
  imapPort?: number;

  @IsOptional()
  @IsBoolean()
  imapSecure?: boolean;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(320)
  imapUser?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  imapPassword?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(253)
  smtpHost?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsIn(SMTP_PORTS, { message: `SMTP port must be ${SMTP_PORTS.join(', ')}` })
  smtpPort?: number;

  @IsOptional()
  @IsBoolean()
  smtpSecure?: boolean;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(320)
  smtpUser?: string;

  /** Left empty: the IMAP password is used for SMTP too, as most providers expect. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  smtpPassword?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  signature?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => SignatureLinkDto)
  signatureLinks?: SignatureLinkDto[] | null;

  @IsOptional()
  @IsIn(Object.values(EmailImportMode))
  importMode?: EmailImportMode;
}

export class EmailAccountDto extends EmailAccountFields {
  @Transform(trim)
  @IsEmail({}, { message: 'Enter the email address of the mailbox' })
  @MaxLength(320)
  emailAddress: string;
}

export class UpdateEmailAccountDto extends EmailAccountFields {
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  // Accepted for the test endpoint, where the form sends the whole thing.
  @IsOptional()
  @Transform(trim)
  @IsEmail()
  @MaxLength(320)
  emailAddress?: string;
}

export class ImportHistoryDto {
  /** First day to import, YYYY-MM-DD. */
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Pick the first day to import, like 2026-06-01.' })
  since: string;
}

export class SendEmailDto {
  @IsUUID()
  accountId: string;

  @Transform(trim)
  @IsEmail({}, { message: 'Enter a valid email address to send to' })
  @MaxLength(320)
  to: string;

  @Transform(trim)
  @IsString()
  @Length(1, 300, { message: 'Give the email a subject' })
  subject: string;

  @IsString()
  @Length(1, 20000, { message: 'Write the email before sending' })
  text: string;

  @IsOptional()
  @IsUUID()
  leadId?: string;
}

export const DRAFT_TONES = ['friendly', 'professional', 'short', 'persuasive', 'formal'] as const;

export class DraftEmailDto {
  @IsOptional()
  @IsUUID()
  leadId?: string;

  /** Draft a reply in this conversation instead of a first email. */
  @IsOptional()
  @IsUUID()
  threadId?: string;

  @IsOptional()
  @IsUUID()
  accountId?: string;

  /** What the email should achieve: "offer a site visit next week", "send the price list". */
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  goal?: string;

  @IsOptional()
  @IsIn(DRAFT_TONES)
  tone?: (typeof DRAFT_TONES)[number];
}

