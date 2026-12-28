import { Type, Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsBoolean,
  IsArray,
  IsEmail,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { LeadStageKind, STAGE_COLORS } from '../inbox-lead-pipeline';

/** A stage key: checked against the workspace's own stages in the service. */
const STAGE_KEY = /^[a-z0-9_]{1,20}$/;

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
/** An empty string clears a field. */
const emptyToNull = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? (value.trim() === '' ? null : value.trim()) : value;

class LeadFields {
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Transform(emptyToNull)
  @IsEmail({}, { message: 'Enter a valid email address' })
  @MaxLength(320)
  email?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Transform(emptyToNull)
  @Matches(/^\+?[0-9 ()\-.]{6,30}$/, { message: 'Enter a valid phone number' })
  phone?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Transform(emptyToNull)
  @IsString()
  @MaxLength(200)
  company?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Transform(emptyToNull)
  @IsString()
  @MaxLength(200)
  jobTitle?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Transform(emptyToNull)
  @Matches(/^(https?:\/\/)?([a-z]{2,3}\.)?linkedin\.com\/(in|company|pub)\/[^\s/?#]+\/?([?#].*)?$/i, {
    message: 'Enter a LinkedIn profile link, like linkedin.com/in/name',
  })
  @MaxLength(500)
  linkedinUrl?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Transform(emptyToNull)
  @Matches(/^(https?:\/\/)?[a-z0-9-]+(\.[a-z0-9-]+)+(\/[^\s]*)?$/i, { message: 'Enter a website, like example.com' })
  @MaxLength(500)
  website?: string | null;

  @IsOptional()
  @IsString()
  @Matches(STAGE_KEY, { message: 'Unknown stage' })
  status?: string;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(9_999_999_999)
  value?: number | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Transform(emptyToNull)
  @Matches(/^[A-Za-z]{3}$/, { message: 'Currency must be a 3-letter code like NPR or USD' })
  currency?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(5000)
  notes?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  tags?: string[];

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  assignedToUserId?: string | null;
}

export class CreateInboxLeadDto extends LeadFields {
  @Transform(trim)
  @IsString()
  @Length(1, 200)
  name: string;
}

export class UpdateInboxLeadDto extends LeadFields {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 200)
  name?: string;
}

export class ListInboxLeadsQueryDto {
  @IsOptional()
  @IsString()
  @Matches(STAGE_KEY, { message: 'Unknown stage' })
  status?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(200)
  search?: string;

  @IsOptional()
  @IsUUID()
  assignedToUserId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class LeadSettingsDto {
  @IsOptional()
  @IsBoolean()
  autoCapture?: boolean;

  /** Phone numbers, emails and @domains that never become a lead. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  @MaxLength(320, { each: true })
  ignored?: string[];

  /** The pipeline, in board order. Stages without a key are new. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(12)
  @ValidateNested({ each: true })
  @Type(() => LeadStageDto)
  stages?: LeadStageDto[];

  /** Workflows from the canvas (boxes and arrows); checked step by step in the service. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  flows?: unknown[];

  /** Where leads in a removed stage go. */
  @IsOptional()
  @IsString()
  @Matches(STAGE_KEY)
  moveRemovedTo?: string;
}

export class LeadStageDto {
  @IsOptional()
  @IsString()
  @Matches(STAGE_KEY)
  key?: string;

  @IsString()
  @Length(1, 40)
  label: string;

  @IsOptional()
  @IsIn(STAGE_COLORS as unknown as string[])
  color?: string;

  @IsOptional()
  @IsIn(['open', 'won', 'lost'])
  kind?: LeadStageKind;
}
