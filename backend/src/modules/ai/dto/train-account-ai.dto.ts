import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsArray, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export class TrainAccountAiDto {
  @ApiPropertyOptional({
    description: 'Extra notes, goals, or instructions to factor into this account training',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1500)
  notes?: string;

  @ApiPropertyOptional({
    description: 'Optional sample captions to include in training when the account has few posts',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  sampleCaptions?: string[];
}

export class UpdateAccountAiProfileDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  summary?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  brandVoice?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(300)
  tone?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(600)
  audience?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(150)
  industry?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(600)
  captionStyle?: string | null;

  @ApiPropertyOptional({ enum: ['none', 'sparing', 'liberal'] })
  @IsOptional()
  @IsIn(['none', 'sparing', 'liberal'])
  emojiPolicy?: 'none' | 'sparing' | 'liberal';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(300)
  defaultCta?: string | null;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  preferredHashtags?: string[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  bannedWords?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1500)
  customInstructions?: string | null;
}
