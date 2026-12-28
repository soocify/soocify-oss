import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsOptional, IsString, Matches, Max, Min } from 'class-validator';

export class SetScheduleDto {
  @ApiProperty({ description: 'Whether this competitor refreshes automatically each day' })
  @IsBoolean()
  enabled: boolean;

  @ApiPropertyOptional({
    description: 'Local time of day as HH:MM, in the organization timezone',
    example: '05:30',
  })
  @IsOptional()
  @IsString()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'at must be HH:MM in 24-hour form, such as 05:30',
  })
  at?: string;

  @ApiPropertyOptional({
    description: 'How many days back each automatic refresh reads. Larger windows cost more.',
    minimum: 1,
    maximum: 365,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(365)
  days?: number;

  @ApiPropertyOptional({
    description: 'Days between runs: 1 daily, 2 every other day, 7 weekly',
    minimum: 1,
    maximum: 90,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(90)
  intervalDays?: number;
}
