import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';

/** What Meta's Embedded Signup popup hands back to the browser. */
export class WhatsAppEmbeddedSignupDto {
  @ApiProperty({ description: 'One-time code from FB.login (valid for 5 minutes)' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2048)
  code: string;

  @ApiProperty({ description: 'WhatsApp Business Account ID from the WA_EMBEDDED_SIGNUP FINISH event' })
  @Matches(/^\d{5,25}$/)
  wabaId: string;

  @ApiPropertyOptional({
    description: 'Phone number ID from the FINISH event. The Business app flow does not send one; the server looks it up.',
  })
  @IsOptional()
  @Matches(/^\d{5,25}$/)
  phoneNumberId?: string;

  @ApiPropertyOptional({ description: 'The number stays on the WhatsApp Business app (coexistence)' })
  @IsOptional()
  @IsBoolean()
  businessApp?: boolean;

  @ApiPropertyOptional({ description: 'Client this account belongs to' })
  @IsOptional()
  @IsUUID()
  clientId?: string;
}
