import { IsInt, Min, Max } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class UpdateSecuritySettingsDto {
  @ApiProperty({ example: 30, description: 'Auto-logout after N minutes of inactivity (1–1440)' })
  @IsInt()
  @Min(1)
  @Max(1440)
  sessionTimeoutMinutes: number;
}
