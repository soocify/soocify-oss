import { ApiPropertyOptional, ApiProperty } from '@nestjs/swagger';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class PostTemplateDto {
  @ApiProperty({ example: 'Venue offer' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @ApiPropertyOptional({
    enum: ['photographic', 'illustration', 'flat-graphic', '3d-render', 'minimal', 'collage'],
  })
  @IsOptional()
  @IsIn(['photographic', 'illustration', 'flat-graphic', '3d-render', 'minimal', 'collage'])
  visualStyle?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  composition?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  mood?: string;

  @ApiPropertyOptional({ enum: ['brand', 'accent', 'free'] })
  @IsOptional()
  @IsIn(['brand', 'accent', 'free'])
  paletteMode?: string;

  @ApiPropertyOptional({ type: [String], example: ['#0F3D2E', '#D4A017'] })
  @IsOptional()
  @IsArray()
  palette?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  subjectGuidance?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  negativePrompt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  allowText?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  textGuidance?: string;

  @ApiPropertyOptional({ example: '1024x1024' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  size?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  referenceImageUrls?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  captionTemplate?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  hashtags?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  ctaOverride?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;
}
