import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class CreatePinterestBoardDto {
  @ApiProperty({ description: 'Name of the new Pinterest board' })
  @IsNotEmpty({ message: 'Board name is required.' })
  @IsString()
  @MaxLength(180)
  name: string;

  @ApiPropertyOptional({ description: 'Optional description of the board' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiPropertyOptional({
    description: 'Board visibility',
    enum: ['PUBLIC', 'SECRET'],
    default: 'PUBLIC',
  })
  @IsOptional()
  @IsIn(['PUBLIC', 'SECRET'])
  privacy?: 'PUBLIC' | 'SECRET';
}
