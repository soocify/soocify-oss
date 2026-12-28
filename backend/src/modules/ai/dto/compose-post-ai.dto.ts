import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsArray, IsBoolean, IsIn, IsNumber, IsObject, IsOptional, IsString, IsUUID, MaxLength, ArrayMaxSize } from 'class-validator';

export class ComposePostAiDto {
  @ApiPropertyOptional({
    description: 'Optional topic, rough idea, or existing caption to build on or refine',
  })
  @IsOptional()
  @IsString()
  @MaxLength(3000)
  prompt?: string;

  @ApiPropertyOptional({
    description: 'Existing caption text when refining or rewriting',
  })
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  existingCaption?: string;

  @ApiPropertyOptional({
    enum: [
      'generate',
      'rephrase',
      'improve',
      'shorten',
      'elaborate',
      'engaging',
      'professional',
      'casual',
      'hashtags',
    ],
    default: 'generate',
  })
  @IsOptional()
  @IsIn([
    'generate',
    'rephrase',
    'improve',
    'shorten',
    'elaborate',
    'engaging',
    'professional',
    'casual',
    'hashtags',
  ])
  mode?:
    | 'generate'
    | 'rephrase'
    | 'improve'
    | 'shorten'
    | 'elaborate'
    | 'engaging'
    | 'professional'
    | 'casual'
    | 'hashtags';

  @ApiPropertyOptional({
    description: 'Desired caption style/type',
    enum: [
      'auto',
      'storytelling',
      'promotional',
      'educational',
      'funny',
      'engagement',
      'announcement',
      'minimal',
    ],
    default: 'auto',
  })
  @IsOptional()
  @IsIn([
    'auto',
    'storytelling',
    'promotional',
    'educational',
    'funny',
    'engagement',
    'announcement',
    'minimal',
  ])
  captionType?:
    | 'auto'
    | 'storytelling'
    | 'promotional'
    | 'educational'
    | 'funny'
    | 'engagement'
    | 'announcement'
    | 'minimal';

  @ApiPropertyOptional({
    description: 'Post content type (image, video, reel, carousel, story, text)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  contentType?: string;

  @ApiPropertyOptional({
    description: 'Selected social account IDs so each account uses its own trained profile & platform rules',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  socialAccountIds?: string[];

  @ApiPropertyOptional({
    description: 'Optional client ID for agency workspaces',
  })
  @IsOptional()
  @IsUUID()
  clientId?: string;

  @ApiPropertyOptional({
    description: 'Generate a tailored caption per selected social account',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  tailorPerAccount?: boolean;

  @ApiPropertyOptional({
    description:
      'Up to 4 compact base64 data URLs (`data:image/jpeg;base64,...`) from uploaded images or extracted video frames',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  // Every image is input tokens. The app sends at most 4 (3 for a video's frames);
  // the cap keeps any other client to the same.
  @ArrayMaxSize(4)
  @IsString({ each: true })
  // ~2.5 MB decoded, the same ceiling the service applies when it parses them.
  @MaxLength(3_500_000, { each: true })
  mediaImages?: string[];

  @ApiPropertyOptional({
    description: 'Optional already-hosted media URLs (e.g. stock photos)',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(4)
  @IsString({ each: true })
  @MaxLength(2048, { each: true })
  mediaUrls?: string[];

  @ApiPropertyOptional({
    description: 'Metadata about attached media (video duration, file name, count)',
    type: 'object',
    additionalProperties: true,
  })
  @IsOptional()
  @IsObject()
  mediaMeta?: {
    kind?: 'image' | 'video' | 'carousel';
    fileName?: string;
    durationSeconds?: number;
    count?: number;
  };
}
