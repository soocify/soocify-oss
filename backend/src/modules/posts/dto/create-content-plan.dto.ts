import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsDateString, IsUUID, IsOptional, IsString, IsArray, IsEnum, IsObject } from 'class-validator';
import { ScheduleFrequency } from '../../../common/enums';

export class CreateContentPlanDto {
  @ApiProperty({ description: 'Planned date for the content' })
  @IsNotEmpty()
  @IsDateString()
  plannedDate: string;

  @ApiPropertyOptional({ description: 'Client ID' })
  @IsOptional()
  @IsUUID()
  clientId?: string;

  @ApiPropertyOptional({ description: 'Title or topic for the planned content' })
  @IsOptional()
  @IsString()
  title?: string;

  @ApiPropertyOptional({ description: 'Description or notes for the planned content' })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional({ description: 'Target platforms', type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  platforms?: string[];

  @ApiPropertyOptional({ description: 'Timezone for the plan' })
  @IsOptional()
  @IsString()
  timezone?: string;

  @ApiPropertyOptional({
    description: 'Frequency of recurring plan',
    enum: ScheduleFrequency,
  })
  @IsOptional()
  @IsEnum(ScheduleFrequency)
  frequency?: ScheduleFrequency;

  @ApiPropertyOptional({
    description: 'Details about frequency (e.g., dayOfWeek, dayOfMonth)',
    type: 'object',
    additionalProperties: true,
  })
  @IsOptional()
  @IsObject()
  frequencyDetails?: Record<string, any>;

  @ApiPropertyOptional({ description: 'End date for recurring plans' })
  @IsOptional()
  @IsDateString()
  endDate?: string;
}
