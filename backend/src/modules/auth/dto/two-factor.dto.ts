import { IsString, IsNotEmpty, Length } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class VerifyTwoFactorDto {
  @ApiProperty({ example: '123456', description: 'TOTP code or recovery code' })
  @IsString()
  @IsNotEmpty()
  @Length(6, 20)
  code: string;
}
