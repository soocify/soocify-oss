import {
  IsString,
  IsOptional,
  IsUrl,
  ValidateIf,
  IsBoolean,
  IsArray,
  Matches,
  ArrayMaxSize,
  ValidateNested,
  IsIn,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';

class ApprovalSettingsDto {
  @ApiPropertyOptional({ description: 'Require approval before a scheduled post can publish.' })
  @IsOptional()
  @IsBoolean()
  requireApproval?: boolean;

  @ApiPropertyOptional({
    description: "What to do when the scheduled time passes and the post is still unapproved.",
    enum: ['reject', 'publish'],
  })
  @IsOptional()
  @IsIn(['reject', 'publish'])
  onMissedSchedule?: 'reject' | 'publish';
}

export class UpdateOrganizationDto {
  @ApiPropertyOptional({ example: 'My Company' })
  @IsOptional()
  @IsString()
  name?: string;

  @ApiPropertyOptional({ example: 'A description of my company' })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional({ example: 'https://example.com' })
  @IsOptional()
  @ValidateIf((o) => o.website !== '')
  @IsUrl({}, { message: 'Please enter a valid URL' })
  website?: string;

  @ApiPropertyOptional({ example: 'contact@example.com' })
  @IsOptional()
  @IsString()
  contactEmail?: string;

  @ApiPropertyOptional({ example: '+1234567890' })
  @IsOptional()
  @IsString()
  contactPhone?: string;

  @ApiPropertyOptional({ example: '123 Main St' })
  @IsOptional()
  @IsString()
  address?: string;

  @ApiPropertyOptional({ example: 'New York' })
  @IsOptional()
  @IsString()
  city?: string;

  @ApiPropertyOptional({ example: 'NY' })
  @IsOptional()
  @IsString()
  state?: string;

  @ApiPropertyOptional({ example: 'USA' })
  @IsOptional()
  @IsString()
  country?: string;

  @ApiPropertyOptional({ example: '10001' })
  @IsOptional()
  @IsString()
  zipCode?: string;

  @ApiPropertyOptional({ example: 'America/New_York' })
  @IsOptional()
  @IsString()
  timezone?: string;

  @ApiPropertyOptional({
    description: 'Whether this organization refreshes its channels on a schedule.',
  })
  @IsOptional()
  @IsBoolean()
  autoSyncEnabled?: boolean;

  @ApiPropertyOptional({
    description:
      "Local times of day to refresh at, as HH:MM in this organization's timezone. How many are allowed is the plan's maxDailySyncs.",
    example: ['02:00', '14:00'],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(24)
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    each: true,
    message: 'Each sync time must be HH:MM in 24-hour form.',
  })
  autoSyncTimes?: string[];

  @ApiPropertyOptional({ example: 'en' })
  @IsOptional()
  @IsString()
  language?: string;

  @ApiPropertyOptional({ example: 'https://example.com/logo.png' })
  @IsOptional()
  @ValidateIf((o) => o.logoUrl !== '')
  @IsUrl({}, { message: 'Please enter a valid logo URL' })
  logoUrl?: string;

  @ApiPropertyOptional({
    description:
      'Approval workflow rules. requireApproval gates users without the posts:publish ' +
      'permission; onMissedSchedule decides what happens to a post still awaiting ' +
      'approval once its scheduled time has passed.',
    example: { requireApproval: true, onMissedSchedule: 'reject' },
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => ApprovalSettingsDto)
  approval?: ApprovalSettingsDto;
}
