import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsString, IsArray, IsOptional, IsEnum, IsObject, IsBoolean, IsNumber, IsUUID, ArrayMaxSize, MaxLength } from 'class-validator';
import { ContentType } from '../../../common/enums';

export class CreatePostDto {
  @ApiPropertyOptional({ description: 'Title of the post' })
  @IsOptional()
  @IsString()
  title?: string;

  @ApiProperty({ description: 'Content of the post' })
  @IsNotEmpty()
  @IsString()
  content: string;

  @ApiPropertyOptional({ description: 'Engagement this post is made for (a hired creator only)' })
  @IsOptional()
  @IsUUID()
  engagementId?: string;

  @ApiPropertyOptional({ description: 'Client ID if posting for a specific client' })
  @IsOptional()
  @IsUUID()
  clientId?: string;

  @ApiPropertyOptional({ description: 'Social account IDs to post on', type: [String] })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  socialAccountIds?: string[];

  @ApiPropertyOptional({ description: 'Media URLs for the post', type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  mediaUrls?: string[];

  @ApiPropertyOptional({
    description: 'Content type',
    enum: ContentType,
    default: ContentType.TEXT,
  })
  @IsOptional()
  @IsEnum(ContentType)
  contentType?: ContentType;

  @ApiPropertyOptional({ description: 'Hashtags', type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  hashtags?: string[];

  @ApiPropertyOptional({ description: 'Mentions', type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  mentions?: string[];

  @ApiPropertyOptional({
    description:
      'Also publish this post as a story on the Facebook and Instagram accounts it goes to. ' +
      'Ignored for a post whose content type is already STORY.',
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

  @ApiPropertyOptional({ description: 'Link URL' })
  @IsOptional()
  @IsString()
  linkUrl?: string;

  @ApiPropertyOptional({
    description:
      'Posted as a comment on the post itself, moments after it publishes. Where a link goes when a link in the caption would cost reach.',
  })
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

  @ApiPropertyOptional({ description: 'Queue this post in a content category instead of scheduling it' })
  @IsOptional()
  @IsString()
  categoryId?: string;

  @ApiPropertyOptional({ description: 'When an evergreen post should stop being recycled' })
  @IsOptional()
  @IsString()
  expiresAt?: string;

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

  @ApiPropertyOptional({
    description: 'TikTok Content Sharing Guidelines options (privacy, interactions, commercial disclosure)',
    type: 'object',
    additionalProperties: true,
  })
  @IsOptional()
  @IsObject()
  tiktokOptions?: Record<string, any>;

  @ApiPropertyOptional({ description: 'Target Pinterest board ID for Pinterest Pins' })
  @IsOptional()
  @IsString()
  pinterestBoardId?: string;

  @ApiPropertyOptional({ description: 'Discord channel to post in (defaults to the server channel chosen when connecting)' })
  @IsOptional()
  @IsString()
  discordChannelId?: string;
}
