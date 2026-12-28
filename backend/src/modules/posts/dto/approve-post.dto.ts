import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';

export class ApprovePostDto {
  @ApiPropertyOptional({ description: 'Comments from approver' })
  @IsOptional()
  @IsString()
  comments?: string;
}
