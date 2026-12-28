import { IsString, IsOptional, IsObject } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class ConnectAccountDto {
  @ApiPropertyOptional({
    description:
      'Access token for the social platform. Optional for platforms that authenticate ' +
      'with their own credentials, such as Bluesky (handle + app password).',
  })
  @IsOptional()
  @IsString()
  accessToken?: string;

  @ApiPropertyOptional({ description: 'Refresh token if available' })
  @IsOptional()
  @IsString()
  refreshToken?: string;

  @ApiPropertyOptional({ description: 'Account name or username' })
  @IsOptional()
  @IsString()
  accountName?: string;

  @ApiPropertyOptional({ description: 'Account ID on the platform' })
  @IsOptional()
  @IsString()
  accountId?: string;

  @ApiPropertyOptional({ description: 'Client this account belongs to' })
  @IsOptional()
  @IsString()
  clientId?: string;

  @ApiPropertyOptional({ description: 'Additional platform-specific data' })
  @IsOptional()
  @IsObject()
  additionalData?: Record<string, any>;
}
