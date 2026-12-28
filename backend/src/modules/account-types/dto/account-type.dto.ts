import { ApiProperty, ApiPropertyOptional, PartialType, OmitType } from '@nestjs/swagger';
import { IsString, IsOptional, IsBoolean, IsInt, Length, Matches, Min } from 'class-validator';

export class CreateAccountTypeDto {
  @ApiProperty({ example: 'creator', description: 'Immutable key stored on organizations and plans.' })
  @IsString()
  @Length(2, 50)
  @Matches(/^[a-z0-9]+(_[a-z0-9]+)*$/, {
    message: 'Key must be lowercase letters, numbers and underscores.',
  })
  key: string;

  @ApiProperty({ example: 'Creator' })
  @IsString()
  @Length(1, 100)
  label: string;

  @ApiPropertyOptional({ example: 'Individual creators who post from their own accounts.' })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isSelectableOnSignup?: boolean;

  @ApiPropertyOptional({ default: false, description: 'Signups of this type must be approved before they can publish.' })
  @IsOptional()
  @IsBoolean()
  requiresApproval?: boolean;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  allowsClients?: boolean;

  @ApiPropertyOptional({ default: true, description: 'Whether this type has a company profile to configure.' })
  @IsOptional()
  @IsBoolean()
  managesOrganization?: boolean;

  @ApiPropertyOptional({ example: 'creator-free' })
  @IsOptional()
  @IsString()
  defaultPlanSlug?: string;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  defaultMaxClients?: number;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;
}

/** The key is what other tables store, so it is not editable after creation. */
export class UpdateAccountTypeDto extends PartialType(OmitType(CreateAccountTypeDto, ['key'] as const)) {}
