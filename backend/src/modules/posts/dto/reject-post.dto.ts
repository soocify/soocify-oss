import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class RejectPostDto {
  @ApiProperty({ description: 'Reason for rejection' })
  @IsNotEmpty()
  @IsString()
  reason: string;

  @ApiPropertyOptional({ description: 'Additional comments from reviewer' })
  @IsOptional()
  @IsString()
  comments?: string;
}
