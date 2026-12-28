import { IsArray, IsBoolean, IsNotEmpty, IsOptional, IsString, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class MediaMetadata {
  @ApiProperty({ description: 'Media URL' })
  @IsString()
  @IsNotEmpty()
  url: string;

  @ApiProperty({ description: 'Media type (image or video)' })
  @IsString()
  @IsNotEmpty()
  type: 'image' | 'video';

  @ApiPropertyOptional({ description: 'File name' })
  @IsString()
  @IsOptional()
  filename?: string;

  @ApiPropertyOptional({ description: 'File size in bytes' })
  @IsOptional()
  size?: number;

  @ApiPropertyOptional({ description: 'MIME type' })
  @IsString()
  @IsOptional()
  mimeType?: string;

  @ApiPropertyOptional({ description: 'Thumbnail URL for videos' })
  @IsString()
  @IsOptional()
  thumbnailUrl?: string;

  @ApiPropertyOptional({ description: 'Video duration in seconds' })
  @IsOptional()
  duration?: number;

  @ApiPropertyOptional({ description: 'Image/video width' })
  @IsOptional()
  width?: number;

  @ApiPropertyOptional({ description: 'Image/video height' })
  @IsOptional()
  height?: number;
}

export class CreatePostDto {
  @ApiProperty({
    description: 'Array of social account IDs to post to',
    example: ['account-id-1', 'account-id-2']
  })
  @IsArray()
  @IsString({ each: true })
  @IsNotEmpty()
  accountIds: string[];

  @ApiProperty({
    description: 'Post content/caption',
    example: 'Check out this amazing content! #social #media'
  })
  @IsString()
  @IsNotEmpty()
  content: string;

  @ApiPropertyOptional({
    description: 'Array of media items with metadata',
    type: [MediaMetadata]
  })
  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => MediaMetadata)
  media?: MediaMetadata[];

  @ApiPropertyOptional({
    description: 'Legacy: Simple array of media URLs (deprecated, use media instead)',
    example: ['https://example.com/image.jpg']
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  mediaUrls?: string[];

  @ApiPropertyOptional({
    description: 'Organization ID (optional, defaults to user organization)',
    example: 'org-123'
  })
  @IsOptional()
  @IsString()
  organizationId?: string;

  @ApiPropertyOptional({
    description: 'Is this a short-form video (YouTube Short, Instagram Reel)',
    example: false,
    default: false
  })
  @IsOptional()
  @IsBoolean()
  isShort?: boolean;

  @ApiPropertyOptional({
    description: 'Schedule time for the post (ISO 8601 format)',
    example: '2024-12-25T10:00:00Z'
  })
  @IsOptional()
  @IsString()
  scheduledAt?: string;
}
