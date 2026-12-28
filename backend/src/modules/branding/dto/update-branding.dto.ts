import { IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export const VIDEO_LOGO_POSITIONS = ['none', 'tl', 'tr', 'bl', 'br'];

export class UpdateBrandingDto {
  @IsOptional() @IsString() @MaxLength(120) productName?: string;
  @IsOptional() @IsString() @MaxLength(2048) logoUrl?: string;
  @IsOptional() @IsString() @MaxLength(20) primaryColor?: string;
  @IsOptional() @IsString() @MaxLength(20) accentColor?: string;
  @IsOptional() @IsString() @MaxLength(120) emailFromName?: string;
  @IsOptional() @IsString() @MaxLength(255) emailFromAddress?: string;
  @IsOptional() @IsString() @MaxLength(5000) emailFooter?: string;
  @IsOptional() @IsString() @MaxLength(255) customDomain?: string;
  @IsOptional() @IsBoolean() hidePlatformBranding?: boolean;

  // Video brand kit
  @IsOptional() @IsString() @MaxLength(2048) videoLogoUrl?: string;
  @IsOptional() @IsIn(VIDEO_LOGO_POSITIONS) videoLogoPosition?: string;
  @IsOptional() @IsInt() @Min(0) @Max(100) videoLogoOpacity?: number;
  @IsOptional() @IsString() @MaxLength(32) videoFont?: string;
  @IsOptional() @IsString() @MaxLength(20) videoTextColor?: string;
  @IsOptional() @IsString() @MaxLength(20) videoCaptionBackground?: string;
  @IsOptional() @IsString() @MaxLength(120) videoCta?: string;
  @IsOptional() @IsBoolean() videoOutroEnabled?: boolean;
  @IsOptional() @IsNumber() @Min(0) @Max(30) videoOutroSeconds?: number;
}
