import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, IsArray, IsOptional, IsEnum, IsDateString, IsObject, ValidateIf, ArrayMaxSize, MaxLength } from 'class-validator';
import { ScheduleFrequency, PostStatus } from '../../../common/enums';

export class UpdatePostDto {
  @ApiPropertyOptional({ description: 'Title of the post' })
  @IsOptional()
  @IsString()
  title?: string;

  @ApiPropertyOptional({ description: 'Content of the post' })
  @IsOptional()
  @IsString()
  content?: string;

  @ApiPropertyOptional({ description: 'Scheduled date and time for the post' })
  @IsOptional()
  @IsDateString()
  scheduledFor?: Date;

  @ApiPropertyOptional({ description: 'Platforms to post on', type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  platforms?: string[];

  @ApiPropertyOptional({ description: 'Media URLs for the post', type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  mediaUrls?: string[];

  @ApiPropertyOptional({ description: 'Hashtags, without the leading #', type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  hashtags?: string[];

  /**
   * Posted as a comment immediately after publishing.
   *
   * Where a long hashtag list belongs on Instagram: it keeps the caption readable while
   * the tags still count. Nullable so it can be cleared, not only set — `whitelist` would
   * otherwise leave no way to remove one.
   */
  @ApiPropertyOptional({ description: 'Comment posted right after publishing' })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  firstComment?: string | null;

  @ApiPropertyOptional({ description: 'Follow-up posts published as a reply chain (X, Bluesky, Threads, Mastodon)', type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(25)
  @IsString({ each: true })
  @MaxLength(2000, { each: true })
  thread?: string[];

  @ApiPropertyOptional({ description: 'Post status', enum: PostStatus })
  @IsOptional()
  @IsEnum(PostStatus)
  status?: PostStatus;

  @ApiPropertyOptional({
    description: 'Frequency of recurring post',
    enum: ScheduleFrequency,
  })
  @IsOptional()
  @IsEnum(ScheduleFrequency)
  frequency?: ScheduleFrequency;

  @ApiPropertyOptional({
    description: 'Details about frequency',
    type: 'object',
    additionalProperties: true,
  })
  @IsOptional()
  @IsObject()
  frequencyDetails?: Record<string, any>;

  @ApiPropertyOptional({ description: 'End date for recurring posts' })
  @IsOptional()
  @IsDateString()
  endDate?: Date;

  @ApiPropertyOptional({ description: 'Timezone for scheduling' })
  @IsOptional()
  @IsString()
  timezone?: string;
}
