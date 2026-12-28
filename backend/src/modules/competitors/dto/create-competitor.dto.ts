import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsNotIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { PlatformType } from '../../../common/enums';

export class CreateCompetitorDto {
  @ApiProperty({
    description: 'Platform the competitor is on. Only channels with a public read API can be tracked.',
    enum: PlatformType,
  })
  @IsEnum(PlatformType)
  @IsNotIn([PlatformType.EMAIL], { message: 'Email cannot be tracked as a competitor channel' })
  platform: PlatformType;

  @ApiProperty({
    description: 'Public handle: @name, a YouTube channel id or @handle, or user@instance for Mastodon',
    example: '@nike',
  })
  @IsString()
  @MaxLength(255)
  handle: string;

  @ApiPropertyOptional({
    description:
      'Client this competitor belongs to. Omit for organization-level tracking, which is ' +
      'how company accounts use it.',
  })
  @IsOptional()
  @IsUUID()
  clientId?: string;
}
