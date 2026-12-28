import { IsOptional, IsString, IsUrl } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * Manual fallback for connecting Bluesky with a handle and app password
 * (Settings -> Privacy and security -> App passwords). Quick Connect uses
 * AT Protocol OAuth instead.
 */
export class ConnectBlueskyDto {
  @ApiProperty({ description: 'Bluesky handle or email, e.g. soocify.bsky.social' })
  @IsString()
  identifier: string;

  @ApiProperty({ description: 'App password generated in Bluesky settings (xxxx-xxxx-xxxx-xxxx)' })
  @IsString()
  appPassword: string;

  @ApiPropertyOptional({
    description: 'Personal Data Server URL for self-hosted accounts. Defaults to https://bsky.social',
  })
  @IsOptional()
  @IsUrl({ protocols: ['https'], require_protocol: true, require_tld: true })
  serviceUrl?: string;

  @ApiPropertyOptional({ description: 'Client this account belongs to' })
  @IsOptional()
  @IsString()
  clientId?: string;
}
