import { IsBoolean } from 'class-validator';
import { Transform } from 'class-transformer';

export class UpdateOrganizationStatusDto {
  // Implicit conversion would read the string "banana" as true; only real booleans pass.
  @Transform(({ obj }) => obj.isActive)
  @IsBoolean()
  isActive: boolean;
}
