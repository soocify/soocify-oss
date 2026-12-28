import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

export class SwitchOrganizationDto {
  @ApiProperty({ description: 'The organization to switch the session to' })
  @IsUUID()
  organizationId: string;
}
