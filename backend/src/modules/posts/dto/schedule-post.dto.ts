import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsString, IsArray, IsOptional, IsEnum, IsDateString, IsObject, IsBoolean, IsNumber, IsUUID, ArrayMaxSize, MaxLength } from 'class-validator';
import { Type } from 'class-transformer';
import { ScheduleFrequency } from '../../../common/enums';

export class SchedulePostDto {
  @ApiPropertyOptional({ description: 'Title of the post, if it has one' })
  @IsOptional()
  @IsString()
  title?: string;

  @ApiProperty({ description: 'Content of the post' })
  @IsNotEmpty()
  @IsString()
  content: string;

  @ApiPropertyOptional({ description: 'Client ID if posting for a specific client' })
  @IsOptional()
  @IsUUID()
  clientId?: string;

  @ApiProperty({ description: 'Scheduled date and time for the post', example: '2024-11-07T15:30:00.000Z' })
  @IsNotEmpty()
  @IsDateString()
  scheduledFor: string;

  @ApiProperty({ description: 'Platforms to post on', type: [String] })
  @IsNotEmpty()
  @IsArray()
  @IsString({ each: true })
  platforms: string[];

  @ApiPropertyOptional({ description: 'Media URLs for the post', type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  mediaUrls?: string[];

  @ApiPropertyOptional({ description: 'Content type', default: 'TEXT' })
  @IsOptional()
  @IsString()
  contentType?: string;

  @ApiPropertyOptional({
    description: 'Frequency of recurring post',
    enum: ScheduleFrequency,
    default: ScheduleFrequency.ONCE,
  })
  @IsOptional()
  @IsEnum(ScheduleFrequency)
  frequency?: ScheduleFrequency;

  @ApiPropertyOptional({
    description: 'Details about frequency (e.g., days of week for weekly)',
    type: 'object',
  })
  @IsOptional()
  @IsObject()
  frequencyDetails?: Record<string, any>;

  @ApiPropertyOptional({ description: 'End date for recurring posts' })
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiPropertyOptional({ description: 'Timezone for scheduling', default: 'UTC' })
  @IsOptional()
  @IsString()
  timezone?: string;

  @ApiPropertyOptional({
    description:
      'Also publish this post as a story on the Facebook and Instagram accounts it goes to.',
  })
  @IsOptional()
  @IsBoolean()
  shareToStory?: boolean;

  @ApiPropertyOptional({ description: 'Cover image URL for a video (the frame chosen in the editor)' })
  @IsOptional()
  @IsString()
  coverUrl?: string;

  @ApiPropertyOptional({ description: 'Seconds into the published video the cover was taken from' })
  @IsOptional()
  @IsNumber()
  coverAtSec?: number;

  @ApiPropertyOptional({
    description:
      'Per-channel caption overrides, keyed by social account id. An account without an ' +
      'entry publishes the shared content.',
    type: 'object',
    additionalProperties: { type: 'string' },
  })
  @IsOptional()
  @IsObject()
  platformContent?: Record<string, string>;

  @ApiPropertyOptional({ description: 'Hashtags, without the leading #' })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  hashtags?: string[];

  @ApiPropertyOptional({ description: 'Accounts to mention, without the leading @' })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  mentions?: string[];

  @ApiPropertyOptional({ description: 'A link to put in the caption, or on the link card where the platform has one' })
  @IsOptional()
  @IsString()
  linkUrl?: string;

  @ApiPropertyOptional({
    description: 'TikTok Content Sharing Guidelines options (privacy, interactions, commercial disclosure)',
    type: 'object',
  })
  @IsOptional()
  @IsObject()
  tiktokOptions?: Record<string, any>;

  @ApiPropertyOptional({ description: 'Posted as the first comment where the platform allows it' })
  @IsOptional()
  @IsString()
  firstComment?: string;

  @ApiPropertyOptional({ description: 'Follow-up posts published as a reply chain (X, Bluesky, Threads, Mastodon)', type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(25)
  @IsString({ each: true })
  @MaxLength(2000, { each: true })
  thread?: string[];

  @ApiPropertyOptional({ description: 'Target Pinterest board ID for Pinterest Pins' })
  @IsOptional()
  @IsString()
  pinterestBoardId?: string;

  @ApiPropertyOptional({ description: 'Discord channel to post in (defaults to the server channel chosen when connecting)' })
  @IsOptional()
  @IsString()
  discordChannelId?: string;
}
