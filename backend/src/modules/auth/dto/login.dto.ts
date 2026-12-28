import { IsEmail, IsString, MinLength, IsNotEmpty, IsOptional } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class LoginDto {
  @ApiProperty({ example: 'user@example.com' })
  @IsEmail()
  email: string;

  @ApiProperty({ example: 'SecurePassword123!' })
  @IsString()
  @IsNotEmpty({ message: 'Password is required' })
  @MinLength(1, { message: 'Password cannot be empty' })
  password: string;

  @ApiProperty({ example: '123456', required: false, description: '2FA code (TOTP or recovery code) when the account has 2FA enabled' })
  @IsString()
  @IsOptional()
  twoFactorCode?: string;

  @ApiProperty({
    example: 'acme',
    required: false,
    description:
      'Subdomain the sign-in came from. An account in several organizations signs in to this one when it is a member of it.',
  })
  @IsString()
  @IsOptional()
  organizationSlug?: string;
}