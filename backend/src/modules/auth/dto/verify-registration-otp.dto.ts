import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsString, Length } from 'class-validator';

export class VerifyRegistrationOtpDto {
  @ApiProperty({ example: 'you@example.com' })
  @IsEmail()
  email: string;

  @ApiProperty({ example: '428913', description: 'The six-digit code from the email' })
  @IsString()
  @Length(6, 6)
  code: string;
}
