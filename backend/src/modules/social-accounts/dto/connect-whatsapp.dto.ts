import { IsOptional, IsString } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * WhatsApp does not connect through the usual OAuth redirect.
 *
 * A number belongs to a WhatsApp Business Account inside Meta Business Manager,
 * and access to it comes either from Meta's Embedded Signup flow or from a
 * permanent system-user token created there. Both end at the same two values:
 * the phone number ID and a token that can act for it.
 */
export class ConnectWhatsAppDto {
  @ApiProperty({
    description: 'Phone number ID from the WhatsApp section of your Meta app (not the phone number itself)',
    example: '123456789012345',
  })
  @IsString()
  phoneNumberId: string;

  @ApiProperty({
    description: 'Permanent system-user token, or the token returned by Embedded Signup',
  })
  @IsString()
  accessToken: string;

  @ApiPropertyOptional({
    description: 'WhatsApp Business Account ID. Stored for reference; webhooks arrive keyed by it.',
  })
  @IsOptional()
  @IsString()
  wabaId?: string;

  @ApiPropertyOptional({ description: 'Client this account belongs to' })
  @IsOptional()
  @IsString()
  clientId?: string;
}
