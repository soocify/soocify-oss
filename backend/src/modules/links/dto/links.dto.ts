import { IsBoolean, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength, ValidateIf } from 'class-validator';

export class CreateShortLinkDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  url: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  label?: string;

  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== '')
  @IsUUID()
  postId?: string;

  @IsOptional()
  @IsBoolean()
  applyUtm?: boolean;
}

export class UpdateLinkSettingsDto {
  @IsOptional()
  @IsBoolean()
  autoShorten?: boolean;

  @IsOptional()
  @IsBoolean()
  autoUtm?: boolean;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(120)
  utmSource?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(120)
  utmMedium?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(120)
  utmCampaign?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(120)
  utmContent?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(120)
  utmTerm?: string | null;
}
