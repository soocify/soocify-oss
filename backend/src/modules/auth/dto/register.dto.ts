import { IsEmail, IsString, MinLength, IsNotEmpty, IsEnum, Matches, Length, IsOptional, IsNumber, IsBoolean, Equals, ValidateIf } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export enum AccountTypeDto {
  COMPANY = 'company',
  AGENCY = 'agency',
  CREATOR = 'creator',
}

export class RegisterDto {
  @ApiProperty({ enum: AccountTypeDto, example: 'company' })
  @IsEnum(AccountTypeDto)
  accountType: AccountTypeDto;

  @ApiProperty({ example: 'user@example.com' })
  @IsEmail()
  email: string;

  @ApiProperty({ example: 'SecurePassword123!' })
  @IsString()
  @MinLength(8)
  password: string;

  @ApiProperty({ example: 'John' })
  @IsString()
  @IsNotEmpty()
  firstName: string;

  @ApiProperty({ example: 'Doe' })
  @IsString()
  @IsNotEmpty()
  lastName: string;

  /**
   * Optional for a creator: they are signing up as themselves, so the workspace
   * is named after them and given a slug to match. A company or agency still
   * has to say what it is called.
   */
  @ApiProperty({ example: 'My Company', required: false })
  @ValidateIf((dto: RegisterDto) => dto.accountType !== AccountTypeDto.CREATOR)
  @IsString()
  @IsNotEmpty()
  organizationName?: string;

  @ApiProperty({ example: 'acme', required: false })
  @ValidateIf((dto: RegisterDto) => dto.accountType !== AccountTypeDto.CREATOR)
  @IsString()
  @Length(3, 50)
  @Matches(/^[a-z0-9]+(-[a-z0-9]+)*$/, {
    message: 'Slug can only contain lowercase letters, numbers, and hyphens (not at start/end, no consecutive hyphens, no underscores)',
  })
  organizationSlug?: string;

  @ApiProperty({ example: 'professional', required: false })
  @IsString()
  @IsOptional()
  selectedPlan?: string;

  @ApiProperty({ example: 99, required: false })
  @IsNumber()
  @IsOptional()
  planPrice?: number;

  @ApiProperty({ example: 'monthly', required: false })
  @IsString()
  @IsOptional()
  billingCycle?: 'monthly' | 'yearly';

  @ApiProperty({
    example: true,
    description: 'Must be true. Records that the signup accepted the current privacy policy.',
  })
  @IsBoolean()
  @Equals(true, { message: 'You must accept the privacy policy to create an account.' })
  acceptedPrivacyPolicy: boolean;

  @ApiProperty({ example: 'NP', required: false, description: 'ISO 3166-1 alpha-2 country code. NP routes to manual invoice billing.' })
  @IsString()
  @IsOptional()
  @Length(2, 2)
  country?: string;

  @ApiProperty({
    example: 'Asia/Kathmandu',
    required: false,
    description: 'IANA timezone. Drives when a scheduled post or category queue slot actually fires.',
  })
  @IsString()
  @IsOptional()
  timezone?: string;

  @ApiPropertyOptional({
    description: 'Referral code this signup came through, from ?ref= on the register link',
  })
  @IsOptional()
  @IsString()
  referralCode?: string;
}
