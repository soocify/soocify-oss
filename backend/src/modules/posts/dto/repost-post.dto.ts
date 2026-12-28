import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
} from 'class-validator';

export class RepostPostDto {
  @ApiProperty({
    description: 'Social account IDs to repost this content to',
    type: [String],
  })
  @IsArray()
  @ArrayMinSize(1, { message: 'Select at least one social account to repost to.' })
  @IsUUID('4', { each: true })
  socialAccountIds: string[];

  @ApiPropertyOptional({
    description: 'Whether to publish immediately, schedule for later, or save as a draft',
    enum: ['now', 'schedule', 'draft'],
    default: 'now',
  })
  @IsOptional()
  @IsIn(['now', 'schedule', 'draft'])
  mode?: 'now' | 'schedule' | 'draft';

  @ApiPropertyOptional({
    description: 'ISO timestamp when mode is "schedule"',
  })
  @IsOptional()
  @IsDateString()
  scheduledFor?: string;

  @ApiPropertyOptional({ description: 'IANA timezone for scheduled reposts' })
  @IsOptional()
  @IsString()
  timezone?: string;

  @ApiPropertyOptional({ description: 'Optional updated title for the repost' })
  @IsOptional()
  @IsString()
  title?: string;

  @ApiPropertyOptional({ description: 'Optional updated caption for the repost' })
  @IsOptional()
  @IsString()
  content?: string;

  @ApiPropertyOptional({ description: 'Optional target Pinterest board ID for this repost' })
  @IsOptional()
  @IsString()
  pinterestBoardId?: string;

  @ApiPropertyOptional({ description: 'Discord channel to post in (defaults to the server channel chosen when connecting)' })
  @IsOptional()
  @IsString()
  discordChannelId?: string;
}
