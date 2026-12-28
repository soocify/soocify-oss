import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsArray, IsBoolean, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export class UpdateAiProfileDto {
  @ApiPropertyOptional({ example: 'Warm and plain-spoken. Short sentences. Never salesy.' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  brandVoice?: string;

  @ApiPropertyOptional({ example: 'Couples planning a wedding in Kathmandu' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  audience?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  industry?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  websiteUrl?: string;

  @ApiPropertyOptional({ type: [String], example: ['en', 'ne'] })
  @IsOptional()
  @IsArray()
  languages?: string[];

  @ApiPropertyOptional({ type: [String], example: ['cheap', 'guaranteed'] })
  @IsOptional()
  @IsArray()
  bannedWords?: string[];

  @ApiPropertyOptional({ enum: ['none', 'sparing', 'liberal'] })
  @IsOptional()
  @IsIn(['none', 'sparing', 'liberal'])
  emojiPolicy?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  defaultCta?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  extraContext?: string;

  @ApiPropertyOptional({ type: [String], description: 'Tool names to run without asking.' })
  @IsOptional()
  @IsArray()
  autoApproveTools?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  usePerformanceSignals?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  useCompetitorSignals?: boolean;
}
