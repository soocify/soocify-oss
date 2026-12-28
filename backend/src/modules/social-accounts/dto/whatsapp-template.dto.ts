import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

/** A WhatsApp message template, in the shape a person fills in rather than Meta's components. */
export class CreateWhatsAppTemplateDto {
  @ApiProperty({ description: 'Lowercase letters, numbers and underscores', example: 'order_update' })
  @Matches(/^[a-z0-9_]{1,512}$/, { message: 'Name: lowercase letters, numbers and underscores only.' })
  name: string;

  @ApiProperty({ example: 'en_US' })
  @Matches(/^[a-z]{2,3}(_[A-Z]{2})?$/, { message: 'Language must look like en or en_US.' })
  language: string;

  @ApiProperty({ enum: ['MARKETING', 'UTILITY', 'AUTHENTICATION'] })
  @IsIn(['MARKETING', 'UTILITY', 'AUTHENTICATION'])
  category: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION';

  @ApiPropertyOptional({ description: 'Plain-text header, up to 60 characters' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  header?: string;

  @ApiProperty({ description: 'Message text; variables are written {{1}}, {{2}} …', maxLength: 1024 })
  @IsString()
  @MinLength(1)
  @MaxLength(1024)
  body: string;

  @ApiPropertyOptional({ description: 'Sample value for each body variable, in order (Meta requires them)' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  bodyExamples?: string[];

  @ApiPropertyOptional({ description: 'Footer, up to 60 characters' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  footer?: string;
}
