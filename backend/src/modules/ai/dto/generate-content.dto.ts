import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';

export class GenerateContentDto {
  @ApiProperty({ enum: ['text', 'image', 'video', 'enhance'] })
  @IsIn(['text', 'image', 'video', 'enhance'])
  modality: 'text' | 'image' | 'video' | 'enhance';

  @ApiProperty({ example: 'A post announcing our Mangsir wedding venue offer' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  prompt: string;

  /** Capped: each variant is charged, and nobody means to buy fifty. */
  @ApiPropertyOptional({ minimum: 1, maximum: 4, default: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(4)
  variants?: number;

  /**
   * The post template to generate against.
   *
   * Omitted means the organization's default template, if it has one — which
   * is what makes a run of posts look like each other without anyone having
   * to remember to ask.
   */
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  templateId?: string;

  /** Borrows the category's description and hashtags as direction. */
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  /** For agencies: applies this client's brand parameters instead of the agency default. */
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  clientId?: string;

  /** A platform key, or 'all' for one version per platform in a single run. */
  @ApiPropertyOptional({ example: 'instagram', description: "Use 'all' for every platform at once." })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  platform?: string;

  @ApiPropertyOptional({ example: '1024x1024', description: 'Images only.' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  size?: string;

  @ApiPropertyOptional({ example: 'ne', description: 'Overrides the brand profile languages.' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  language?: string;

  /**
   * The asset to work from.
   *
   * Required for `enhance`, which improves something that exists rather than
   * inventing it. Optional for `video`, where supplying a still means animating
   * the user's own frame instead of generating a scene.
   */
  @ApiPropertyOptional({ description: 'Source asset URL. Required for enhance.' })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  sourceImageUrl?: string;

  /** Which improvement to apply. Enhance only. */
  @ApiPropertyOptional({
    enum: ['upscale', 'denoise', 'remove_background', 'relight', 'outpaint'],
  })
  @IsOptional()
  @IsIn(['upscale', 'denoise', 'remove_background', 'relight', 'outpaint'])
  enhancement?: 'upscale' | 'denoise' | 'remove_background' | 'relight' | 'outpaint';

  /** Upscale factor. Two or four — the models take a discrete step, not a ratio. */
  @ApiPropertyOptional({ enum: [2, 4] })
  @IsOptional()
  @IsInt()
  @IsIn([2, 4])
  scale?: number;

  /** The frame to produce, e.g. '9:16'. Used by video and by outpaint. */
  @ApiPropertyOptional({ example: '9:16' })
  @IsOptional()
  @IsString()
  @MaxLength(12)
  aspect?: string;

  /** Clip length. Capped, because cost scales with it and 50 credits is per clip. */
  @ApiPropertyOptional({ minimum: 1, maximum: 15, default: 4 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(15)
  durationSeconds?: number;
}
