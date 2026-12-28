import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { RegisterDto } from './register.dto';

export class GoogleSignInDto {
  @ApiProperty({ description: 'The ID token (credential) from the "Sign in with Google" button' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  credential: string;

  @ApiPropertyOptional({ description: '2FA code, when the account has 2FA on' })
  @IsOptional()
  @IsString()
  twoFactorCode?: string;

  @ApiPropertyOptional({ description: 'Organization to sign in to, when the account is in several' })
  @IsOptional()
  @IsString()
  organizationSlug?: string;
}

/**
 * The rest of a signup that started with Google: the Google account has already
 * given (and verified) the email, name and picture, so they are not asked again,
 * and there is no password; one can be set later from "Forgot password".
 */
export class GoogleRegisterDto extends OmitType(RegisterDto, ['email', 'password', 'firstName', 'lastName'] as const) {
  @ApiProperty({ description: 'The signupToken returned by POST /auth/google for a new account' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  signupToken: string;

  @ApiPropertyOptional({ description: 'Changes the first name Google gave' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  firstName?: string;

  @ApiPropertyOptional({ description: 'Changes the last name Google gave' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  lastName?: string;
}
